/**
 * Link-aware inspection of entries below `<configDir>/projects`. Claude Code refuses links there (tool-result
 * saves, transcript readers with O_NOFOLLOW, the ID scan and the retention sweep all skip or refuse them,
 * SESSION_STORAGE_RESEARCH.md §6.2), and so does this adapter: every entry is inspected with `lstat` and a
 * symbolic link or junction is never followed.
 */
import { AwmError } from '../../../core/errors';
import type { FileStat, FileSystem } from '../../../infrastructure/fs/types';

export type EntryKind = 'missing' | 'file' | 'directory' | 'link' | 'other';

export function entryKindOf(stat: FileStat | undefined): EntryKind {
  if (stat === undefined) return 'missing';
  switch (stat.type) {
    case 'symlink':
    case 'junction':
      return 'link';
    case 'file':
    case 'directory':
    case 'other':
      return stat.type;
  }
}

/** AWM-FS-005: a link was found where only a real file or folder is accepted. */
export function linkRefused(): AwmError {
  return new AwmError('AWM-FS-005', { details: { reason: 'link-refused' } });
}

export function sessionNotFound(reason: string, cause?: unknown): AwmError {
  return new AwmError('AWM-SES-001', { details: { reason }, cause });
}

/** The folder holding a transcript must be a real directory: AWM-FS-005 for a link, AWM-SES-001 otherwise. */
export async function requireSessionFolder(fs: FileSystem, folder: string): Promise<void> {
  const kind = entryKindOf(await fs.lstat(folder));
  if (kind === 'link') throw linkRefused();
  if (kind !== 'directory') throw sessionNotFound('folder-missing');
}

/**
 * The transcript must be a regular file. Links are refused (AWM-FS-005) before anything is read; a missing
 * file is AWM-SES-001; anything else (folder, FIFO, device) is AWM-FS-002 and is never opened.
 */
export async function requireTranscriptFile(fs: FileSystem, file: string): Promise<FileStat> {
  const stat = await fs.lstat(file);
  if (stat?.type === 'file') return stat;
  const kind = entryKindOf(stat);
  if (kind === 'missing') throw sessionNotFound('transcript-missing');
  if (kind === 'link') throw linkRefused();
  throw new AwmError('AWM-FS-002', { details: { reason: 'not-a-regular-file' } });
}
