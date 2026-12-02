/**
 * Link-aware entry checks used by the layout service and the transcript reader (in-memory file system, so
 * junctions and special files are covered on every host).
 */
import { describe, expect, it } from 'vitest';

import {
  entryKindOf,
  linkRefused,
  requireSessionFolder,
  requireTranscriptFile,
  sessionNotFound,
} from '../../../../../src/adapters/claude/storage/fs-entries';
import type { FileStat } from '../../../../../src/infrastructure/fs/types';
import { MemoryFileSystem } from '../../../../fixtures/transcripts/memory-file-system';
import { expectAwmError } from '../../../../fixtures/transcripts/support';

function stat(type: FileStat['type']): FileStat {
  return { type, sizeBytes: 0, mtimeMs: 0, birthtimeMs: 0, mode: 0, dev: 0, ino: 0 };
}

describe('entryKindOf', () => {
  it.each([
    ['symlink', 'link'],
    ['junction', 'link'],
    ['file', 'file'],
    ['directory', 'directory'],
    ['other', 'other'],
  ] as const)('%s -> %s', (type, kind) => {
    expect(entryKindOf(stat(type))).toBe(kind);
  });

  it('reports a missing entry', () => {
    expect(entryKindOf(undefined)).toBe('missing');
  });
});

describe('error factories', () => {
  it('builds AWM-FS-005 for links and AWM-SES-001 with a reason and cause', () => {
    expect(linkRefused().code).toBe('AWM-FS-005');
    expect(linkRefused().details).toEqual({ reason: 'link-refused' });
    const cause = new Error('gone');
    const missing = sessionNotFound('transcript-vanished', cause);
    expect(missing.code).toBe('AWM-SES-001');
    expect(missing.details).toEqual({ reason: 'transcript-vanished' });
    expect(missing.cause).toBe(cause);
  });
});

describe('requireSessionFolder', () => {
  const fs = new MemoryFileSystem()
    .dir('/cfg/projects/real')
    .link('/cfg/projects/symlinked', 'symlink')
    .link('/cfg/projects/junctioned', 'junction')
    .file('/cfg/projects/file', 'x');

  it('accepts a real directory', async () => {
    await expect(requireSessionFolder(fs, '/cfg/projects/real')).resolves.toBeUndefined();
  });

  it('refuses symbolic links and junctions with AWM-FS-005', async () => {
    await expectAwmError(requireSessionFolder(fs, '/cfg/projects/symlinked'), 'AWM-FS-005');
    await expectAwmError(requireSessionFolder(fs, '/cfg/projects/junctioned'), 'AWM-FS-005');
  });

  it('reports missing folders and non-directories as AWM-SES-001', async () => {
    await expectAwmError(requireSessionFolder(fs, '/cfg/projects/absent'), 'AWM-SES-001');
    await expectAwmError(requireSessionFolder(fs, '/cfg/projects/file'), 'AWM-SES-001');
  });
});

describe('requireTranscriptFile', () => {
  const fs = new MemoryFileSystem()
    .file('/p/real.jsonl', '{}\n')
    .link('/p/link.jsonl')
    .link('/p/junction.jsonl', 'junction')
    .dir('/p/folder.jsonl')
    .other('/p/fifo.jsonl');

  it('returns the stat of a regular file', async () => {
    const result = await requireTranscriptFile(fs, '/p/real.jsonl');
    expect(result.type).toBe('file');
    expect(result.sizeBytes).toBe(3);
  });

  it('refuses links (AWM-FS-005), reports missing files (AWM-SES-001) and non-files (AWM-FS-002)', async () => {
    await expectAwmError(requireTranscriptFile(fs, '/p/link.jsonl'), 'AWM-FS-005');
    await expectAwmError(requireTranscriptFile(fs, '/p/junction.jsonl'), 'AWM-FS-005');
    await expectAwmError(requireTranscriptFile(fs, '/p/absent.jsonl'), 'AWM-SES-001');
    const folder = await expectAwmError(requireTranscriptFile(fs, '/p/folder.jsonl'), 'AWM-FS-002');
    expect(folder.details).toEqual({ reason: 'not-a-regular-file' });
    await expectAwmError(requireTranscriptFile(fs, '/p/fifo.jsonl'), 'AWM-FS-002');
  });
});
