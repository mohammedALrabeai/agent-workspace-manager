/**
 * Quarantine: the extension's recycle bin (ADR-0004). Whatever undo or restore has to get out of the way is
 * MOVED, never deleted, to
 *
 *   <dataRoot>/quarantine/<label>/<name>              the item itself (file, directory or link)
 *   <dataRoot>/quarantine/<label>/.meta/<name>.json   { originalPath, movedAt, ... }
 *
 * Guarantees:
 *  - moves are same-volume renames through the FileSystem port: a cross-device move fails with
 *    AWM-FS-003 (details.reason 'cross-device') and the source stays exactly where it was;
 *  - an occupied destination is never replaced (AWM-FS-010) and moveBack() only restores into a FREE
 *    original path;
 *  - labels and names are single, portable path segments, so nothing can escape the quarantine root.
 *
 * The module also exports the small path helpers shared by the recovery and backup modules: strict
 * absolute-path validation and segment-aware comparisons that fold case where the platform's default
 * volumes are case-insensitive (Windows, macOS). Paths are host paths, so splitting always follows the
 * host `node:path`; only the case-folding policy follows the injected platform.
 */
import * as path from 'node:path';

import { AwmError, isAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { FileStat, FileSystem } from '../../infrastructure/fs/types';
import { fileStamp, type Clock, type IdGenerator } from '../../shared/clock';

/** Name of the quarantine folder inside the extension's data root (<dataRoot>/quarantine). */
export const QUARANTINE_DIRECTORY = 'quarantine';
const METADATA_DIRECTORY = '.meta';
const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;
/** Generated names embed a timestamp and 48 random bits; a clash is retried with a fresh id. */
const MAX_NAME_ATTEMPTS = 3;
/** Budget for the original file name inside a generated name (keeps names far below NAME_MAX). */
const MAX_ORIGINAL_NAME_BYTES = 96;

/** Portable single segment: no separators, no leading/trailing dot, at most 128 characters. */
const SAFE_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$/;
/** Names Windows reserves for devices, with or without an extension. */
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;
/** Fully qualified on Windows: drive root ("C:\") or UNC ("\\server\share"); never drive- or cwd-relative. */
const WINDOWS_QUALIFIED = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const HOST_SEPARATORS = path.sep === '\\' ? /[\\/]+/ : /\/+/;

// ------------------------------------------------------------------------------------------------
// Path helpers (shared with the backup module)
// ------------------------------------------------------------------------------------------------

function invalidField(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

/**
 * Validates an absolute path and returns its normalized host form (path.resolve). Rejects non-strings,
 * empty values, NUL bytes, relative paths (on Windows also drive- or cwd-relative ones) and any ".."
 * segment, so a caller that concatenated untrusted input can never escape its intended base.
 */
export function requireAbsolutePath(
  value: unknown,
  field: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (typeof value !== 'string' || value.length === 0) throw invalidField(field, 'missing');
  if (value.includes('\0')) throw invalidField(field, 'nul-byte');
  const qualified = platform === 'win32' ? WINDOWS_QUALIFIED.test(value) : path.isAbsolute(value);
  if (!qualified) throw invalidField(field, 'not-absolute');
  if (value.split(/[\\/]/).includes('..')) throw invalidField(field, 'parent-segment');
  return path.resolve(value);
}

/** Validates a quarantine label or name: one portable segment (see SAFE_NAME), never a device name. */
export function requireSafeName(value: unknown, field: string): string {
  if (typeof value !== 'string' || !SAFE_NAME.test(value) || WINDOWS_DEVICE_NAME.test(value)) {
    throw invalidField(field, 'unsafe-name');
  }
  return value;
}

/** True on platforms whose default volumes compare names case-insensitively. */
export function foldsCase(platform: NodeJS.Platform): boolean {
  return platform === 'win32' || platform === 'darwin';
}

function rawSegments(value: string): string[] {
  return path
    .resolve(value)
    .split(HOST_SEPARATORS)
    .filter((segment) => segment.length > 0);
}

function foldSegments(segments: readonly string[], platform: NodeJS.Platform): string[] {
  return foldsCase(platform)
    ? segments.map((segment) => segment.normalize('NFC').toLowerCase())
    : [...segments];
}

/** Identity key of an absolute path for maps and sets (segment-wise, folded like the platform). */
export function pathKey(value: string, platform: NodeJS.Platform = process.platform): string {
  return foldSegments(rawSegments(value), platform).join('\0');
}

/** True when both absolute paths name the same location (segment-wise, folded like the platform). */
export function samePath(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return pathKey(a, platform) === pathKey(b, platform);
}

/**
 * The segments of `child` below `parent` (original spelling), or undefined when `child` is neither
 * `parent` nor inside it. Segment-aware: "/a/bc" is not inside "/a/b".
 */
export function segmentsBelow(
  child: string,
  parent: string,
  platform: NodeJS.Platform = process.platform,
): readonly string[] | undefined {
  const raw = rawSegments(child);
  const childKey = foldSegments(raw, platform);
  const parentKey = foldSegments(rawSegments(parent), platform);
  if (childKey.length < parentKey.length) return undefined;
  if (!parentKey.every((segment, index) => childKey[index] === segment)) return undefined;
  return raw.slice(parentKey.length);
}

export function isSameOrInside(
  child: string,
  parent: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return segmentsBelow(child, parent, platform) !== undefined;
}

// ------------------------------------------------------------------------------------------------
// Quarantine
// ------------------------------------------------------------------------------------------------

export interface QuarantineDeps {
  readonly fs: FileSystem;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Absolute extension data root; the quarantine lives in <dataRoot>/quarantine. */
  readonly dataRoot: string;
  readonly logger: Logger;
  /** Platform whose case-folding rules apply to path comparisons (default: the host). */
  readonly platform?: NodeJS.Platform;
}

/** Where a quarantined item came from and where it is now. */
export interface QuarantineEntry {
  readonly originalPath: string;
  readonly quarantinedPath: string;
}

/**
 * - 'restored': the item was moved back to its original path;
 * - 'original-occupied': something else lives at the original path now (nothing was moved);
 * - 'not-in-quarantine': the quarantined item no longer exists (e.g. it was already moved back).
 */
export type MoveBackOutcome = 'restored' | 'original-occupied' | 'not-in-quarantine';

/** Content of <label>/.meta/<name>.json. */
interface QuarantineRecord {
  readonly schemaVersion: 1;
  readonly originalPath: string;
  readonly label: string;
  readonly name: string;
  readonly entryType: FileStat['type'];
  readonly movedAt: string;
}

export class Quarantine {
  /** Absolute path of <dataRoot>/quarantine. */
  readonly rootPath: string;
  private readonly fs: FileSystem;
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly logger: Logger;
  private readonly platform: NodeJS.Platform;

  constructor(deps: QuarantineDeps) {
    this.platform = deps.platform ?? process.platform;
    this.rootPath = path.join(requireAbsolutePath(deps.dataRoot, 'dataRoot'), QUARANTINE_DIRECTORY);
    this.fs = deps.fs;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.logger = deps.logger.child('quarantine');
  }

  /** Location of the item placed by {@link moveInAs} with this label and name (both validated). */
  locate(label: string, name: string): string {
    return path.join(this.rootPath, requireSafeName(label, 'label'), requireSafeName(name, 'name'));
  }

  /**
   * Moves a file, directory or link (never followed) to <label>/<unique name>, where the unique name is
   * "<timestamp>-<random>-<original name>". Retries with a fresh name if one is taken.
   */
  async moveIn(source: string, label: string): Promise<QuarantineEntry> {
    const from = this.requireSource(source);
    requireSafeName(label, 'label');
    const type = await this.requireEntryType(from);
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.place(from, type, label, this.uniqueName(from));
      } catch (error) {
        if (!isNameTaken(error) || attempt >= MAX_NAME_ATTEMPTS) throw error;
      }
    }
  }

  /**
   * Moves an item to the deterministic location {@link locate}(label, name), for callers that must find
   * it again from persisted data alone (journaled transaction steps). AWM-FS-010 when the name is taken.
   */
  async moveInAs(source: string, label: string, name: string): Promise<QuarantineEntry> {
    const from = this.requireSource(source);
    requireSafeName(label, 'label');
    requireSafeName(name, 'name');
    return this.place(from, await this.requireEntryType(from), label, name);
  }

  /** Moves a quarantined item back when its original path is free (missing parents are recreated). */
  async moveBack(entry: QuarantineEntry): Promise<MoveBackOutcome> {
    const original = requireAbsolutePath(entry.originalPath, 'originalPath');
    const location = this.parseQuarantinedPath(entry.quarantinedPath);
    if ((await this.fs.lstat(location.path)) === undefined) {
      // A move interrupted between writing the record and the rename leaves a record without an item.
      await this.discardOrphanRecord(this.recordPath(location.label, location.name));
      return 'not-in-quarantine';
    }
    if ((await this.fs.lstat(original)) !== undefined) return 'original-occupied';
    await this.fs.mkdirp(path.dirname(original));
    await this.fs.rename(location.path, original);
    await this.discardRecord(this.recordPath(location.label, location.name));
    this.logger.info('Moved an item back from the quarantine', { label: location.label });
    return 'restored';
  }

  private requireSource(source: string): string {
    const from = requireAbsolutePath(source, 'path');
    if (isSameOrInside(from, this.rootPath, this.platform)) {
      throw invalidField('path', 'inside-quarantine');
    }
    if (isSameOrInside(this.rootPath, from, this.platform)) {
      throw invalidField('path', 'contains-quarantine');
    }
    return from;
  }

  private async requireEntryType(from: string): Promise<FileStat['type']> {
    const info = await this.fs.lstat(from);
    if (info === undefined) {
      throw new AwmError('AWM-FS-001', { details: { reason: 'quarantine-source-missing' } });
    }
    return info.type;
  }

  /**
   * Metadata first (so a crash never leaves an item without its origin), then the rename. `label` and
   * `name` are already validated single segments (or a generated name that cannot start with a dot).
   */
  private async place(
    from: string,
    type: FileStat['type'],
    label: string,
    name: string,
  ): Promise<QuarantineEntry> {
    const destination = path.join(this.rootPath, label, name);
    const recordPath = this.recordPath(label, name);
    await this.fs.mkdirp(path.dirname(recordPath), DIRECTORY_MODE);
    await this.fs.writeTextAtomic(recordPath, this.serializeRecord(from, type, label, name), {
      mode: FILE_MODE,
      exclusive: true,
    });
    try {
      await this.fs.rename(from, destination);
    } catch (error) {
      await this.discardRecord(recordPath);
      if (isCrossDevice(error)) {
        this.logger.warn(
          'Cannot move an item into the quarantine across volumes; it was left in place',
          {
            label,
          },
        );
      }
      throw error;
    }
    this.logger.info('Moved an item into the quarantine', { label, type });
    return { originalPath: from, quarantinedPath: destination };
  }

  private serializeRecord(
    originalPath: string,
    entryType: FileStat['type'],
    label: string,
    name: string,
  ): string {
    const record: QuarantineRecord = {
      schemaVersion: 1,
      originalPath,
      label,
      name,
      entryType,
      movedAt: this.clock.now().toISOString(),
    };
    return `${JSON.stringify(record, null, 2)}\n`;
  }

  private uniqueName(source: string): string {
    const random = this.ids
      .uuid()
      .replace(/[^0-9A-Za-z]/g, '')
      .slice(-12)
      .toLowerCase();
    return `${fileStamp(this.clock.now())}-${random}-${shortenName(path.basename(source))}`;
  }

  private recordPath(label: string, name: string): string {
    return path.join(this.rootPath, label, METADATA_DIRECTORY, `${name}.json`);
  }

  /** Accepts only <root>/<label>/<name>; refuses anything else (including the metadata folder). */
  private parseQuarantinedPath(value: unknown): { path: string; label: string; name: string } {
    const resolved = requireAbsolutePath(value, 'quarantinedPath');
    const below = segmentsBelow(resolved, this.rootPath, this.platform);
    const [label, name] = below ?? [];
    if (below?.length !== 2 || label === undefined || name === undefined || name.startsWith('.')) {
      throw invalidField('quarantinedPath', 'outside-quarantine');
    }
    requireSafeName(label, 'quarantinedPath');
    return { path: resolved, label, name };
  }

  private async discardOrphanRecord(recordPath: string): Promise<void> {
    if ((await this.fs.lstat(recordPath)) !== undefined) await this.discardRecord(recordPath);
  }

  private async discardRecord(recordPath: string): Promise<void> {
    try {
      await this.fs.removeOwned(recordPath, { roots: [this.rootPath] });
    } catch (error) {
      this.logger.warn('Could not remove a quarantine metadata record', {
        code: isAwmError(error) ? error.code : 'unknown',
      });
    }
  }
}

function isNameTaken(error: unknown): boolean {
  return isAwmError(error) && error.code === 'AWM-FS-010';
}

function isCrossDevice(error: unknown): boolean {
  return isAwmError(error) && error.details.reason === 'cross-device';
}

/** Keeps at most MAX_ORIGINAL_NAME_BYTES of UTF-8 (whole code points) and no trailing dots/spaces. */
function shortenName(name: string): string {
  let result = '';
  let bytes = 0;
  for (const char of name) {
    bytes += Buffer.byteLength(char, 'utf8');
    if (bytes > MAX_ORIGINAL_NAME_BYTES) break;
    result += char;
  }
  const trimmed = result.replace(/[. ]+$/, '');
  return trimmed.length > 0 ? trimmed : 'item';
}
