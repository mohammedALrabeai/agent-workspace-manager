/**
 * Built-in step handlers for every STEP_ACTIONS entry. A step is plain journaled data, so each handler
 * re-derives everything from its params and the current state of the disk:
 *  - params are validated before anything executes (absolute paths without ".." segments, required keys,
 *    portable quarantine names; credential files are never copied);
 *  - execute() never replaces anything: occupied destinations fail with AWM-FS-010;
 *  - copies are crash-safe: the data goes to a temporary sibling (`.<name>.<token>.awm-tmp`, journaled in
 *    the params), is fsynced and - when the params carry the expected SHA-256 / tree digest - verified,
 *    and only then published under the final name without replacing anything. A reader never sees a
 *    partial copy under the final name and a crash leaves at most the temporary entry;
 *  - a failed execute() takes away what it created itself; when it cannot, its error is marked with
 *    withResidue so the transaction ends 'failed';
 *  - undo() is idempotent and checks the actual state instead of assuming it, so running it twice, after a
 *    partial earlier undo, after a crash in the middle of execute() or after the user changed things is
 *    safe. Undo never deletes user data: copies are moved into the quarantine - and only while they still
 *    are what the step created (journaled digest; for journals of older versions: nothing but bytes of the
 *    copy's source) - and the only removal is a non-recursive rmdir of an EMPTY directory.
 * Undo raises AWM-FS-010 for a conflict it must not resolve on its own (both the original and the moved
 * item exist, or a copy that was changed since); the transaction then ends as 'failed' for manual recovery.
 */
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

import { AwmError, errnoOf, toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import { NodeFilePublisher, type FilePublisher } from '../../infrastructure/fs/file-publish';
import type { FileStat, FileSystem } from '../../infrastructure/fs/types';
import { isSensitiveRelativePath } from '../../shared/sensitive-files';
import {
  isCopiedEntryName,
  isFileMadeOfSource,
  isTemporarySiblingOf,
  isTreeMadeOfSource,
  TEMP_NAME_SUFFIX,
  treeDigest,
} from './copy-identity';
import {
  requireAbsolutePath,
  requireSafeName,
  samePath,
  type Quarantine,
  type QuarantineEntry,
} from './quarantine';
import type { ValidatingStepHandler } from './transaction-manager';
import { STEP_ACTIONS, withResidue, type UndoContext } from './types';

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
  /** Publishes finished temporary copies under their final name (default: NodeFilePublisher). */
  readonly publisher?: FilePublisher;
}

interface HandlerContext {
  readonly fs: FileSystem;
  readonly quarantine: Quarantine;
  readonly logger: Logger;
  readonly platform: NodeJS.Platform;
  readonly removeEmptyDirectory: (directory: string) => Promise<void>;
  readonly publisher: FilePublisher;
}

/** Creates one handler per STEP_ACTIONS entry. */
export function createBuiltInStepHandlers(deps: StepHandlerDeps): readonly ValidatingStepHandler[] {
  const ctx: HandlerContext = {
    fs: deps.fs,
    quarantine: deps.quarantine,
    logger: deps.logger.child('steps'),
    platform: deps.platform ?? process.platform,
    removeEmptyDirectory: deps.removeEmptyDirectory ?? removeEmptyDirectoryNonRecursive,
    publisher: deps.publisher ?? new NodeFilePublisher(),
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
  readonly undo: (params: P, context: UndoContext) => Promise<void>;
}

const COMPLETED: UndoContext = { executed: 'completed' };

/** Every entry point parses (validates) the params first, so a bad journal entry never touches the disk. */
function defineHandler<P>(action: string, handler: ParsedHandler<P>): ValidatingStepHandler {
  return {
    action,
    validate: (params) => {
      handler.parse(params);
    },
    execute: async (params) => handler.execute(handler.parse(params)),
    undo: async (params, context = COMPLETED) => handler.undo(handler.parse(params), context),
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

const SHA256_HEX = /^[0-9a-f]{64}$/;

interface CopyParams extends FromTo {
  /**
   * Temporary sibling of `to` the copy is written to first. Callers that run several transactions at once
   * journal a unique one (temporarySiblingOf); without the param it is `.<name of to>.awm-tmp`.
   */
  readonly temp: string;
  /** Journaled identity of the copy: SHA-256 of the file, or the tree digest of the folder. */
  readonly expected: string | undefined;
}

function parseCopy(params: StepParams, expectedKey: 'sha256' | 'tree'): CopyParams {
  const { from, to } = parseFromTo(params);
  requireNotSensitive(from, 'from');
  requireNotSensitive(to, 'to');
  const raw = requireParams(params);
  const temp = Object.hasOwn(raw, 'temp')
    ? absoluteParam(params, 'temp')
    : path.join(path.dirname(to), `.${path.basename(to)}${TEMP_NAME_SUFFIX}`);
  if (!isTemporarySiblingOf(temp, to)) throw invalidParam('temp', 'not-a-temporary-sibling');
  const expected = Object.hasOwn(raw, expectedKey) ? raw[expectedKey] : undefined;
  if (expected !== undefined && (typeof expected !== 'string' || !SHA256_HEX.test(expected))) {
    throw invalidParam(expectedKey, 'not-a-sha256');
  }
  return { from, to, temp, expected };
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

function copyChanged(action: string): AwmError {
  return new AwmError('AWM-FS-010', {
    details: { action, reason: 'undo-conflict', item: 'not-what-the-step-created' },
  });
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

/** What differs between copying a file and copying a folder. */
interface CopyKind {
  readonly action: string;
  readonly type: 'file' | 'directory';
  /** Copies `from` into the free temporary path `temp` and makes the data durable. */
  readonly copy: (from: string, temp: string) => Promise<void>;
  /** Journaled identity of an item of this kind (SHA-256 of a file, tree digest of a folder). */
  readonly digest: (item: string) => Promise<string>;
  /** Gives the finished temporary item its final name; AWM-FS-010 when that name is taken. */
  readonly publish: (temp: string, to: string) => Promise<void>;
  /** True when `item` consists of bytes of the copy's source only (journals without a digest). */
  readonly madeOfSource: (item: string, info: FileStat, from: string) => Promise<boolean>;
}

function copyHandler(ctx: HandlerContext, kind: CopyKind, expectedKey: 'sha256' | 'tree') {
  return defineHandler(kind.action, {
    parse: (params) => parseCopy(params, expectedKey),
    execute: (params) => executeCopy(ctx, kind, params),
    undo: (params, context) => undoCopy(ctx, kind, params, context),
  });
}

/**
 * temp copy -> verify -> publish. Both names were free when the step began and the temporary name is
 * unique to this step, so whatever is at `temp` afterwards is this step's own work; the item at `to` is
 * this step's only when it is the very entry that was copied (same device and inode).
 */
async function executeCopy(ctx: HandlerContext, kind: CopyKind, params: CopyParams): Promise<void> {
  const temp = params.temp;
  await requireFree(ctx, params.to, 'to');
  await requireFree(ctx, temp, 'temp');
  let created: FileStat | undefined;
  try {
    await kind.copy(params.from, temp);
    created = await ctx.fs.lstat(temp);
    if (params.expected !== undefined && (await kind.digest(temp)) !== params.expected) {
      throw new AwmError('AWM-FS-009', {
        details: { action: kind.action, reason: 'copy-checksum-mismatch' },
      });
    }
    await kind.publish(temp, params.to);
  } catch (error) {
    const failure = toAwmError(error, 'AWM-FS-003');
    try {
      await takeAwayOwnWork(ctx, temp, params.to, created);
    } catch (cleanupError) {
      ctx.logger.error(
        'A failed copy could not be cleaned up; it is left for recovery',
        cleanupError,
        {
          action: kind.action,
        },
      );
      throw withResidue(failure);
    }
    throw failure;
  }
}

/** Moves the temporary item, and the published one if it is the same entry, into the quarantine. */
async function takeAwayOwnWork(
  ctx: HandlerContext,
  temp: string,
  to: string,
  created: FileStat | undefined,
): Promise<void> {
  const unfinished = await ctx.fs.lstat(temp);
  const identity = created ?? unfinished;
  const published = await ctx.fs.lstat(to);
  if (unfinished !== undefined) await ctx.quarantine.moveIn(temp, ROLLBACK_QUARANTINE_LABEL);
  if (published !== undefined && identity !== undefined && isSameEntry(published, identity)) {
    await ctx.quarantine.moveIn(to, ROLLBACK_QUARANTINE_LABEL);
  }
}

/**
 * Undo of a copy. The temporary item is the step's own and always goes to the quarantine. The item at `to`
 * goes there only while it still is what the step created; an item that cannot be shown to be the step's
 * stays where it is and the undo fails (AWM-FS-010), unless the step was interrupted before publishing -
 * its temporary item still exists and is a different entry - in which case `to` belongs to someone else.
 */
async function undoCopy(
  ctx: HandlerContext,
  kind: CopyKind,
  params: CopyParams,
  context: UndoContext,
): Promise<void> {
  const unfinished = await ctx.fs.lstat(params.temp);
  const current = await ctx.fs.lstat(params.to);
  const verdict =
    current === undefined
      ? 'absent'
      : await copyVerdict(ctx, kind, params, current, context, unfinished);
  if (unfinished !== undefined) {
    await ctx.quarantine.moveIn(params.temp, ROLLBACK_QUARANTINE_LABEL);
  }
  if (verdict === 'changed') throw copyChanged(kind.action);
  if (verdict === 'own') await ctx.quarantine.moveIn(params.to, ROLLBACK_QUARANTINE_LABEL);
}

async function copyVerdict(
  ctx: HandlerContext,
  kind: CopyKind,
  params: CopyParams,
  current: FileStat,
  context: UndoContext,
  unfinished: FileStat | undefined,
): Promise<'own' | 'foreign' | 'changed'> {
  if (await isWhatTheStepCreated(kind, params, current)) return 'own';
  if (
    context.executed === 'interrupted' &&
    unfinished !== undefined &&
    !isSameEntry(current, unfinished)
  ) {
    ctx.logger.info('Undo left an item alone that the interrupted copy never published', {
      action: kind.action,
    });
    return 'foreign';
  }
  ctx.logger.warn('Undo kept a copy that is no longer what the step created', {
    action: kind.action,
  });
  return 'changed';
}

async function isWhatTheStepCreated(
  kind: CopyKind,
  params: CopyParams,
  current: FileStat,
): Promise<boolean> {
  if (current.type !== kind.type) return false;
  if (params.expected !== undefined) return (await kind.digest(params.to)) === params.expected;
  return kind.madeOfSource(params.to, current, params.from);
}

function copyFileHandler(ctx: HandlerContext): ValidatingStepHandler {
  return copyHandler(
    ctx,
    {
      action: STEP_ACTIONS.copyFile,
      type: 'file',
      // The data is fsynced by publish(), right before the file gets its final name.
      copy: (from, temp) => ctx.fs.copyFile(from, temp),
      digest: (item) => ctx.fs.sha256File(item),
      publish: (temp, to) => ctx.publisher.publishFile(temp, to),
      madeOfSource: (item, info, from) => isFileMadeOfSource(ctx.fs, item, info, from),
    },
    'sha256',
  );
}

function copyDirHandler(ctx: HandlerContext): ValidatingStepHandler {
  const action = STEP_ACTIONS.copyDir;
  return copyHandler(
    ctx,
    {
      action,
      type: 'directory',
      copy: async (from, temp) => {
        const report = await ctx.fs.copyDir(from, temp, {
          noOverwrite: true,
          // Each segment is checked on the way down, so a sensitive folder is skipped as a whole.
          filter: (_relativePath, entry) => isCopiedEntryName(entry.name),
        });
        if (report.skipped.length > 0) {
          ctx.logger.debug('Directory copy skipped entries (links are never followed)', {
            action,
            skipped: report.skipped.length,
          });
        }
        await syncTree(ctx, temp);
      },
      digest: (item) => treeDigest(ctx.fs, item, { foreignEntries: 'include' }),
      // A same-folder rename: atomic, and the port refuses an occupied destination.
      publish: (temp, to) => ctx.fs.rename(temp, to),
      madeOfSource: (item, _info, from) => isTreeMadeOfSource(ctx.fs, item, from),
    },
    'tree',
  );
}

/** fsyncs every regular file below `folder` (links are never followed). */
async function syncTree(ctx: HandlerContext, folder: string): Promise<void> {
  for (const entry of await ctx.fs.readdir(folder)) {
    const child = path.join(folder, entry.name);
    if (entry.type === 'directory') await syncTree(ctx, child);
    else if (entry.type === 'file') await ctx.publisher.syncFile(child);
  }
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
