/**
 * Identity of what a journaled copy step creates (ADR-0004). An undo may only move an item into the
 * quarantine when it can show that the item still IS what the step created:
 *  - files: the SHA-256 journaled in the step's params;
 *  - folders: a digest of the folder's file list (relative paths, sizes, SHA-256) journaled the same way;
 *  - steps journaled without such a value (journals of older versions): the item must consist of bytes
 *    of the copy's source only - identical to it, or a prefix of it as an interrupted copy leaves it.
 * Temporary names of unfinished copies are recognizable (`.<final name>.<token>.awm-tmp`), live next to
 * the final name and are never listed by Claude Code as a conversation.
 */
import { createHash } from 'node:crypto';
import * as path from 'node:path';

import { AwmError } from '../../core/errors';
import type { DirEntry, FileStat, FileSystem } from '../../infrastructure/fs/types';
import { isSensitiveRelativePath } from '../../shared/sensitive-files';

export const TEMP_NAME_SUFFIX = '.awm-tmp';

const TEMP_NAME = /^\.[^/\\\0]{1,200}\.awm-tmp$/;
/** Tokens are generated ids: letters, digits and dashes only. */
const TEMP_TOKEN = /^[A-Za-z0-9-]{8,64}$/;
const READ_CHUNK_BYTES = 1024 * 1024;

type TreeFs = Pick<FileSystem, 'readdir' | 'lstat' | 'sha256File'>;
type RangeFs = Pick<FileSystem, 'readRange'>;

/** `.<final name>.<token>.awm-tmp` next to `destination` (AWM-VAL-001 for an unusable token). */
export function temporarySiblingOf(destination: string, token: string): string {
  if (!TEMP_TOKEN.test(token)) {
    throw new AwmError('AWM-VAL-001', { details: { field: 'token', reason: 'invalid-token' } });
  }
  return path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${token}${TEMP_NAME_SUFFIX}`,
  );
}

/** True when `temp` is a temporary name in the folder of `destination`. */
export function isTemporarySiblingOf(temp: string, destination: string): boolean {
  return (
    path.dirname(temp) === path.dirname(destination) &&
    temp !== destination &&
    TEMP_NAME.test(path.basename(temp))
  );
}

/** The entries a directory copy takes along: credential-like names are never copied. */
export function isCopiedEntryName(name: string): boolean {
  return !isSensitiveRelativePath(name);
}

export interface TreeDigestOptions {
  /**
   * Links, sockets and other entries a copy never contains: 'skip' for the SOURCE of a copy (they are not
   * copied), 'include' for a copy (their presence changes the digest: the folder is no longer what the
   * step created).
   */
  readonly foreignEntries: 'skip' | 'include';
}

/**
 * SHA-256 over the sorted list of folders and regular files below `root` (relative path, size and
 * content hash of every file). Links are never followed.
 */
export async function treeDigest(
  fs: TreeFs,
  root: string,
  options: TreeDigestOptions,
): Promise<string> {
  const hash = createHash('sha256');
  await digestFolder(fs, root, '', options, (line) => hash.update(line, 'utf8'));
  return hash.digest('hex');
}

async function digestFolder(
  fs: TreeFs,
  folder: string,
  relativeFolder: string,
  options: TreeDigestOptions,
  emit: (line: string) => void,
): Promise<void> {
  for (const entry of await fs.readdir(folder)) {
    if (options.foreignEntries === 'skip' && !isCopiedEntryName(entry.name)) continue;
    const relative = relativeFolder === '' ? entry.name : `${relativeFolder}/${entry.name}`;
    const child = path.join(folder, entry.name);
    if (entry.type === 'directory') {
      emit(`d\0${relative}\n`);
      await digestFolder(fs, child, relative, options, emit);
    } else if (entry.type === 'file') {
      const info = await fs.lstat(child);
      emit(`f\0${relative}\0${info?.sizeBytes ?? -1}\0${await fs.sha256File(child)}\n`);
    } else if (options.foreignEntries === 'include') {
      emit(`x\0${relative}\n`);
    }
  }
}

/** SHA-256 of the first `length` bytes of a regular file (links refused). */
export async function sha256OfPrefix(fs: RangeFs, file: string, length: number): Promise<string> {
  const hash = createHash('sha256');
  let position = 0;
  while (position < length) {
    const chunk = await fs.readRange(
      file,
      position,
      Math.min(READ_CHUNK_BYTES, length - position),
      {
        noFollow: true,
      },
    );
    if (chunk.length === 0) break;
    hash.update(chunk);
    position += chunk.length;
  }
  return hash.digest('hex');
}

type SourceFs = TreeFs & RangeFs;

/**
 * True when the regular file `copy` holds nothing but bytes of the regular file `source`: it is identical
 * to it, or a prefix of it (what an interrupted copy leaves behind, or a copy whose source grew since).
 */
export async function isFileMadeOfSource(
  fs: SourceFs,
  copy: string,
  copyInfo: FileStat,
  source: string,
): Promise<boolean> {
  const sourceInfo = await fs.lstat(source);
  if (copyInfo.type !== 'file' || sourceInfo?.type !== 'file') return false;
  if (copyInfo.sizeBytes > sourceInfo.sizeBytes) return false;
  const [copyHash, sourceHash] = await Promise.all([
    sha256OfPrefix(fs, copy, copyInfo.sizeBytes),
    sha256OfPrefix(fs, source, copyInfo.sizeBytes),
  ]);
  return copyHash === sourceHash;
}

/**
 * True when the folder `copy` holds nothing but (parts of) the folder `source`: every folder in it exists
 * in the source and every file is identical to, or a prefix of, the source file of the same relative
 * path. Any link or other entry, and any file the source does not have, makes it false.
 */
export async function isTreeMadeOfSource(
  fs: SourceFs,
  copy: string,
  source: string,
): Promise<boolean> {
  if ((await fs.lstat(source))?.type !== 'directory') return false;
  for (const entry of await fs.readdir(copy)) {
    if (!(await isEntryMadeOfSource(fs, entry, copy, source))) return false;
  }
  return true;
}

async function isEntryMadeOfSource(
  fs: SourceFs,
  entry: DirEntry,
  copyFolder: string,
  sourceFolder: string,
): Promise<boolean> {
  const copy = path.join(copyFolder, entry.name);
  const source = path.join(sourceFolder, entry.name);
  if (!isCopiedEntryName(entry.name)) return false;
  if (entry.type === 'directory') return isTreeMadeOfSource(fs, copy, source);
  if (entry.type !== 'file') return false;
  const info = await fs.lstat(copy);
  return info !== undefined && (await isFileMadeOfSource(fs, copy, info, source));
}
