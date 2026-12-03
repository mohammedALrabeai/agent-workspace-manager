/**
 * Built-in step handlers for every STEP_ACTIONS entry. A step is plain journaled data, so each handler
 * re-derives everything from its params and the current state of the disk:
 *  - params are validated before anything executes (absolute paths without ".." segments, required keys,
 *    portable quarantine names; credential files are never copied);
 *  - execute() never replaces anything: occupied destinations fail with AWM-FS-010;
 *  - undo() is idempotent and checks the actual state instead of assuming it, so running it twice, after a
 *    partial earlier undo, or after the user changed things is safe. Undo never deletes user data: copies
 *    are moved into the quarantine, and the only removal is a non-recursive rmdir of an EMPTY directory.
 * Undo raises AWM-FS-010 only for a real conflict it must not resolve on its own (both the original and
 * the moved item exist); the transaction then ends as 'failed' for manual recovery.
 */
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

import { AwmError, errnoOf, toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { FileStat, FileSystem } from '../../infrastructure/fs/types';
import { isSensitiveRelativePath } from '../../shared/sensitive-files';
import {
  requireAbsolutePath,
  requireSafeName,
  samePath,
  type Quarantine,
  type QuarantineEntry,
} from './quarantine';
import type { ValidatingStepHandler } from './transaction-manager';
import { STEP_ACTIONS } from './types';

/** Quarantine label of copies moved aside by the undo of fs.copy-file / fs.copy-dir. */
export const ROLLBACK_QUARANTINE_LABEL = 'rollback';
/** Quarantine label of items moved by the fs.quarantine step (at <label>/<quarantineName>). */
export const STEP_QUARANTINE_LABEL = 'transactions';

type StepParams = Readonly<Record<string, string>>;

export interface StepHandlerDeps {
  readonly fs: FileSystem;
  readonly quarantine: Quarantine;
  readonly logger: Logger;
  /** Platform whose case-folding rules apply to path comparisons (default: the host). Paths are validated with host rules. */
  readonly platform?: NodeJS.Platform;
  /**
   * Removes an EMPTY directory and must fail (ENOTEMPTY/EEXIST) otherwise. Default: non-recursive
   * fs.promises.rmdir. Injectable so failure paths are testable.
   */
  readonly removeEmptyDirectory?: (directory: string) => Promise<void>;
}

interface HandlerContext {
  readonly fs: FileSystem;
  readonly quarantine: Quarantine;
  readonly logger: Logger;
  readonly platform: NodeJS.Platform;
  readonly removeEmptyDirectory: (directory: string) => Promise<void>;
}

/** Creates one handler per STEP_ACTIONS entry. */
export function createBuiltInStepHandlers(deps: StepHandlerDeps): readonly ValidatingStepHandler[] {
  const ctx: HandlerContext = {
    fs: deps.fs,
    quarantine: deps.quarantine,
    logger: deps.logger.child('steps'),
    platform: deps.platform ?? process.platform,
    removeEmptyDirectory: deps.removeEmptyDirectory ?? removeEmptyDirectoryNonRecursive,
  };
  return [
    mkdirHandler(ctx),
    moveHandler(ctx),
    copyFileHandler(ctx),
    copyDirHandler(ctx),
    createLinkHandler(ctx),
    removeLinkHandler(ctx),
    quarantineHandler(ctx),
  ];
}

/**
 * Default for {@link StepHandlerDeps.removeEmptyDirectory}.
 * rmdir(2) without recursion removes only an EMPTY directory (ENOTEMPTY/EEXIST otherwise), so it can
 * never delete user data; the fs.mkdir undo uses it for the directory the step itself created.
 */
async function removeEmptyDirectoryNonRecursive(directory: string): Promise<void> {
  // eslint-disable-next-line no-restricted-syntax -- non-recursive rmdir can only remove an EMPTY directory (it fails otherwise), so no user data can be deleted; required by the fs.mkdir undo.
  await fsp.rmdir(directory);
}

// ------------------------------------------------------------------------------------------------
// Handler plumbing
// ------------------------------------------------------------------------------------------------

interface ParsedHandler<P> {
  readonly parse: (params: StepParams) => P;
  readonly execute: (params: P) => Promise<void>;
  readonly undo: (params: P) => Promise<void>;
}

/** Every entry point parses (validates) the params first, so a bad journal entry never touches the disk. */
function defineHandler<P>(action: string, handler: ParsedHandler<P>): ValidatingStepHandler {
  return {
    action,
    validate: (params) => {
      handler.parse(params);
    },
    execute: async (params) => handler.execute(handler.parse(params)),
    undo: async (params) => handler.undo(handler.parse(params)),
  };
}

function invalidParam(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

function requireParams(params: unknown): StepParams {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw invalidParam('params', 'not-an-object');
  }
  return params as StepParams;
}

function absoluteParam(params: StepParams, key: string): string {
  return requireAbsolutePath(requireParams(params)[key], key);
}

/** Credential material is never copied, whatever a step asks for (shared/sensitive-files). */
function requireNotSensitive(value: string, field: string): string {
  if (isSensitiveRelativePath(path.basename(value))) throw invalidParam(field, 'sensitive-file');
  return value;
}

interface FromTo {
  readonly from: string;
  readonly to: string;
}

function parseFromTo(params: StepParams): FromTo {
  const from = absoluteParam(params, 'from');
  const to = absoluteParam(params, 'to');
  if (from === to) throw invalidParam('to', 'same-as-from');
  return { from, to };
}

function parseCopy(params: StepParams): FromTo {
  const { from, to } = parseFromTo(params);
  return { from: requireNotSensitive(from, 'from'), to: requireNotSensitive(to, 'to') };
}

interface LinkParams {
  readonly target: string;
  readonly link: string;
}

function parseLink(params: StepParams): LinkParams {
  const target = absoluteParam(params, 'target');
  const link = absoluteParam(params, 'link');
  if (target === link) throw invalidParam('link', 'same-as-target');
  return { target, link };
}

function isLink(info: FileStat | undefined): boolean {
  return info?.type === 'symlink' || info?.type === 'junction';
}

/** True when the link at `link` currently resolves (lexically) to `target`. */
async function linkPointsTo(ctx: HandlerContext, link: string, target: string): Promise<boolean> {
  const raw = await ctx.fs.readLink(link);
  return samePath(path.resolve(path.dirname(link), raw), target, ctx.platform);
}

async function requireFree(ctx: HandlerContext, target: string, field: string): Promise<void> {
  if ((await ctx.fs.lstat(target)) !== undefined) {
    throw new AwmError('AWM-FS-010', { details: { field, reason: 'destination-exists' } });
  }
}

function undoConflict(action: string): AwmError {
  return new AwmError('AWM-FS-010', { details: { action, reason: 'undo-conflict' } });
}

/** Undo of a copy: the copy goes to the quarantine (never deleted); nothing there means already undone. */
async function quarantineIfPresent(ctx: HandlerContext, target: string): Promise<void> {
  if ((await ctx.fs.lstat(target)) === undefined) return;
  await ctx.quarantine.moveIn(target, ROLLBACK_QUARANTINE_LABEL);
}

/**
 * Runs a copy whose destination was verified free. On failure the partial copy (if any) is moved to the
 * quarantine so a retry does not trip over it; a destination that appeared concurrently (AWM-FS-010) is
 * someone else's and is left alone.
 */
async function copyOrDiscardPartial(
  ctx: HandlerContext,
  action: string,
  to: string,
  copy: () => Promise<void>,
): Promise<void> {
  try {
    await copy();
  } catch (error) {
    const mapped = toAwmError(error, 'AWM-FS-003');
    if (mapped.code !== 'AWM-FS-010') {
      try {
        await quarantineIfPresent(ctx, to);
      } catch (cleanupError) {
        ctx.logger.warn('Could not move a partial copy into the quarantine', {
          action,
          code: toAwmError(cleanupError).code,
        });
      }
    }
    throw mapped;
  }
}

// ------------------------------------------------------------------------------------------------
// fs.mkdir — params: path
// ------------------------------------------------------------------------------------------------

function mkdirHandler(ctx: HandlerContext): ValidatingStepHandler {
  const action = STEP_ACTIONS.mkdir;
  return defineHandler(action, {
    parse: (params) => absoluteParam(params, 'path'),
    // Refusing an existing path is what makes the undo safe: a done step created this directory.
    execute: async (directory) => {
      await requireFree(ctx, directory, 'path');
      await ctx.fs.mkdirp(directory);
    },
    undo: async (directory) => {
      const info = await ctx.fs.lstat(directory);
      if (info === undefined) return;
      if (info.type !== 'directory') {
        ctx.logger.warn('Undo kept an entry that replaced a created directory', { action });
        return;
      }
      await removeIfEmpty(ctx, directory);
    },
  });
}

async function removeIfEmpty(ctx: HandlerContext, directory: string): Promise<void> {
  try {
    await ctx.removeEmptyDirectory(directory);
  } catch (error) {
    const errno = errnoOf(error);
    if (errno === 'ENOENT') return;
    if (errno === 'ENOTEMPTY' || errno === 'EEXIST') {
      ctx.logger.info('Undo kept a created directory because it is not empty', {
        action: STEP_ACTIONS.mkdir,
      });
      return;
    }
    throw toAwmError(error, 'AWM-FS-003');
  }
}

// ------------------------------------------------------------------------------------------------
// fs.move — params: from, to
// ------------------------------------------------------------------------------------------------

function moveHandler(ctx: HandlerContext): ValidatingStepHandler {
  const action = STEP_ACTIONS.move;
  return defineHandler(action, {
    parse: (params) => parseFromTo(params),
    execute: async ({ from, to }) => {
      await ctx.fs.rename(from, to);
    },
    undo: async ({ from, to }) => {
      const moved = await ctx.fs.lstat(to);
      const original = await ctx.fs.lstat(from);
      if (moved === undefined) {
        if (original === undefined) {
          ctx.logger.warn('Undo found neither the moved item nor its original', { action });
        }
        return;
      }
      if (original !== undefined && !isSameEntry(moved, original)) throw undoConflict(action);
      await ctx.fs.mkdirp(path.dirname(from));
      await ctx.fs.rename(to, from);
    },
  });
}

/** Same directory entry (a case-only rename on a case-insensitive volume reports both names). */
function isSameEntry(a: FileStat, b: FileStat): boolean {
  return a.ino !== 0 && a.dev === b.dev && a.ino === b.ino;
}

// ------------------------------------------------------------------------------------------------
// fs.copy-file / fs.copy-dir — params: from, to
// ------------------------------------------------------------------------------------------------

function copyFileHandler(ctx: HandlerContext): ValidatingStepHandler {
  const action = STEP_ACTIONS.copyFile;
  return defineHandler(action, {
    parse: (params) => parseCopy(params),
    execute: async ({ from, to }) => {
      await requireFree(ctx, to, 'to');
      await copyOrDiscardPartial(ctx, action, to, () => ctx.fs.copyFile(from, to));
    },
    undo: async ({ to }) => quarantineIfPresent(ctx, to),
  });
}

function copyDirHandler(ctx: HandlerContext): ValidatingStepHandler {
  const action = STEP_ACTIONS.copyDir;
  return defineHandler(action, {
    parse: (params) => parseCopy(params),
    execute: async ({ from, to }) => {
      await requireFree(ctx, to, 'to');
      await copyOrDiscardPartial(ctx, action, to, async () => {
        const report = await ctx.fs.copyDir(from, to, {
          noOverwrite: true,
          // Each segment is checked on the way down, so a sensitive folder is skipped as a whole.
          filter: (_relativePath, entry) => !isSensitiveRelativePath(entry.name),
        });
        if (report.skipped.length > 0) {
          ctx.logger.debug('Directory copy skipped entries (links are never followed)', {
            action,
            skipped: report.skipped.length,
          });
        }
      });
    },
    undo: async ({ to }) => quarantineIfPresent(ctx, to),
  });
}

// ------------------------------------------------------------------------------------------------
// fs.create-link — params: target, link / fs.remove-link — params: link, target
// ------------------------------------------------------------------------------------------------

function createLinkHandler(ctx: HandlerContext): ValidatingStepHandler {
  const action = STEP_ACTIONS.createLink;
  return defineHandler(action, {
    parse: (params) => parseLink(params),
    execute: async ({ target, link }) => {
      await ctx.fs.createDirectoryLink(target, link);
    },
    undo: async ({ target, link }) => {
      const info = await ctx.fs.lstat(link);
      if (info === undefined) return;
      if (isLink(info) && (await linkPointsTo(ctx, link, target))) {
        await ctx.fs.removeLink(link);
        return;
      }
      ctx.logger.warn('Undo kept an entry that replaced a created link', { action });
    },
  });
}

function removeLinkHandler(ctx: HandlerContext): ValidatingStepHandler {
  const action = STEP_ACTIONS.removeLink;
  return defineHandler(action, {
    parse: (params) => parseLink(params),
    // The journal must describe the link exactly, otherwise its undo would recreate something else.
    execute: async ({ target, link }) => {
      if (!isLink(await ctx.fs.lstat(link))) throw invalidParam('link', 'not-a-link');
      if (!(await linkPointsTo(ctx, link, target)))
        throw invalidParam('target', 'link-target-mismatch');
      await ctx.fs.removeLink(link);
    },
    undo: async ({ target, link }) => {
      const info = await ctx.fs.lstat(link);
      if (info === undefined) {
        await ctx.fs.createDirectoryLink(target, link);
        return;
      }
      if (!isLink(info) || !(await linkPointsTo(ctx, link, target))) throw undoConflict(action);
    },
  });
}

// ------------------------------------------------------------------------------------------------
// fs.quarantine — params: path, quarantineName
// ------------------------------------------------------------------------------------------------

function quarantineHandler(ctx: HandlerContext): ValidatingStepHandler {
  const action = STEP_ACTIONS.quarantine;
  const entryOf = (params: StepParams): QuarantineEntry => {
    const originalPath = absoluteParam(params, 'path');
    const name = requireSafeName(requireParams(params).quarantineName, 'quarantineName');
    return {
      originalPath,
      quarantinedPath: ctx.quarantine.locate(STEP_QUARANTINE_LABEL, name),
    };
  };
  return defineHandler(action, {
    parse: entryOf,
    execute: async (entry) => {
      await ctx.quarantine.moveInAs(
        entry.originalPath,
        STEP_QUARANTINE_LABEL,
        path.basename(entry.quarantinedPath),
      );
    },
    undo: async (entry) => {
      const outcome = await ctx.quarantine.moveBack(entry);
      if (outcome === 'original-occupied') throw undoConflict(action);
      if (
        outcome === 'not-in-quarantine' &&
        (await ctx.fs.lstat(entry.originalPath)) === undefined
      ) {
        ctx.logger.warn('Undo found neither the quarantined item nor its original', { action });
      }
    },
  });
}
