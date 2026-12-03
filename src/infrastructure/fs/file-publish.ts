/**
 * Publishing a finished temporary file or folder under its final name without ever replacing anything
 * (used by the journaled copy steps, ADR-0004): readers never see a partially written file under the final
 * name, and a crash leaves at most the temporary entry.
 *
 *  - syncFile(): fsync of a regular file (links are refused);
 *  - publishFile(): fsync the temp file, then link(temp, destination) - which fails atomically with EEXIST
 *    (AWM-FS-010) when anything, even a dangling link, is at the destination - and remove the temp NAME
 *    (the file itself lives on under the destination name). On volumes without hard links the temp file is
 *    renamed after an existence check (not atomic with respect to concurrent creators);
 *  - the parent directory is fsynced afterwards (best effort).
 * Every path must be absolute and both names must be in the same directory, so a publish can never move
 * data between folders or volumes.
 */
import { constants as fsConstants, type Stats } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

import { AwmError, errnoOf, toAwmError } from '../../core/errors';

export interface FilePublisher {
  /** fsyncs a regular file; AWM-FS-005 for links, AWM-FS-002 for anything that is not a regular file. */
  syncFile(file: string): Promise<void>;
  /**
   * Gives the regular file `temp` the name `destination` (same directory) without replacing anything:
   * AWM-FS-010 when the destination exists. Afterwards only the destination name is left.
   */
  publishFile(temp: string, destination: string): Promise<void>;
}

/** errno codes; `undefined` (an error without a code) is simply never a member. */
type ErrnoSet = ReadonlySet<string | undefined>;

/** The volume does not support hard links (FAT/exFAT, some network shares). */
const HARD_LINKS_UNSUPPORTED: ErrnoSet = new Set([
  'EPERM',
  'ENOTSUP',
  'EOPNOTSUPP',
  'ENOSYS',
  'EISDIR',
]);
/** The volume cannot fsync a directory (Windows, some network/FUSE file systems). */
const IGNORABLE_DIRECTORY_SYNC_ERRORS: ErrnoSet = new Set([
  'EISDIR',
  'EPERM',
  'EACCES',
  'EINVAL',
  'ENOTSUP',
  'EOPNOTSUPP',
]);

export class NodeFilePublisher implements FilePublisher {
  async syncFile(file: string): Promise<void> {
    const target = requireAbsolutePath(file, 'file');
    try {
      await syncRegularFile(target);
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  async publishFile(temp: string, destination: string): Promise<void> {
    const from = requireAbsolutePath(temp, 'temp');
    const to = requireAbsolutePath(destination, 'destination');
    if (from === to || path.dirname(from) !== path.dirname(to)) {
      throw new AwmError('AWM-VAL-001', {
        details: { field: 'destination', reason: 'not-a-sibling-of-temp' },
      });
    }
    try {
      await syncRegularFile(from);
      await giveName(from, to);
      await syncDirectory(path.dirname(to));
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
  }
}

function requireAbsolutePath(value: string, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.includes('\0') ||
    !path.isAbsolute(value)
  ) {
    throw new AwmError('AWM-VAL-001', { details: { field, reason: 'path-not-absolute' } });
  }
  return path.resolve(value);
}

async function syncRegularFile(file: string): Promise<void> {
  requireRegularFile(await fsp.lstat(file));
  // POSIX can fsync a read-only descriptor (the copy keeps the source's mode, which may be read-only);
  // Windows can only flush a handle that was opened for writing.
  const flags =
    process.platform === 'win32' ? 'r+' : fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await fsp.open(file, flags);
  try {
    requireRegularFile(await handle.stat());
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function requireRegularFile(info: Stats): void {
  if (info.isSymbolicLink()) {
    throw new AwmError('AWM-FS-005', { details: { reason: 'link-refused' } });
  }
  if (!info.isFile()) {
    throw new AwmError('AWM-FS-002', { details: { reason: 'not-a-regular-file' } });
  }
}

/** link + removal of the temp name; rename after an existence check where hard links do not exist. */
async function giveName(temp: string, destination: string): Promise<void> {
  try {
    await fsp.link(temp, destination);
  } catch (error) {
    if (errnoOf(error) === 'EEXIST') throw occupied();
    if (!HARD_LINKS_UNSUPPORTED.has(errnoOf(error))) throw error;
    await renameIntoFreeName(temp, destination);
    return;
  }
  // Both names are the same file now; only the temporary NAME is removed.
  await fsp.unlink(temp);
}

async function renameIntoFreeName(temp: string, destination: string): Promise<void> {
  try {
    await fsp.lstat(destination);
  } catch (error) {
    if (errnoOf(error) !== 'ENOENT') throw error;
    await fsp.rename(temp, destination);
    return;
  }
  throw occupied();
}

function occupied(): AwmError {
  return new AwmError('AWM-FS-010', { details: { reason: 'destination-exists' } });
}

async function syncDirectory(directory: string): Promise<void> {
  try {
    const handle = await fsp.open(directory, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!IGNORABLE_DIRECTORY_SYNC_ERRORS.has(errnoOf(error))) throw error;
  }
}
