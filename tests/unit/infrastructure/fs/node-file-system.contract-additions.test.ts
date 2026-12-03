import { mkdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isAwmError } from '../../../../src/core/errors';
import { NodeFileSystem } from '../../../../src/infrastructure/fs';
import { createTempDir, type TempDir } from '../../../support/fakes';

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return isAwmError(e) ? e.code : 'non-awm-error';
  }
  return 'no-error';
}

describe('NodeFileSystem contract additions (readRange noFollow, setTimes)', () => {
  let tmp: TempDir;
  const fs = new NodeFileSystem();

  beforeEach(async () => {
    tmp = await createTempDir();
  });
  afterEach(async () => {
    await tmp.cleanup();
  });

  it('readRange with noFollow reads regular files like the default mode', async () => {
    const file = join(tmp.path, 's.jsonl');
    await writeFile(file, 'hello world');
    expect((await fs.readRange(file, 6, 5, { noFollow: true })).toString()).toBe('world');
    expect((await fs.readRange(file, 0, 100, { noFollow: true })).toString()).toBe('hello world');
    expect((await fs.readRange(file, 50, 10, { noFollow: true })).length).toBe(0);
  });

  it('readRange with noFollow refuses a symbolic link (default mode follows it)', async () => {
    const file = join(tmp.path, 'real.jsonl');
    const link = join(tmp.path, 'link.jsonl');
    await writeFile(file, 'secret');
    await symlink(file, link);
    expect((await fs.readRange(link, 0, 6)).toString()).toBe('secret');
    expect(await codeOf(fs.readRange(link, 0, 6, { noFollow: true }))).toBe('AWM-FS-005');
  });

  it('readRange with noFollow refuses directories and missing files', async () => {
    const dir = join(tmp.path, 'd');
    await mkdir(dir);
    expect(await codeOf(fs.readRange(dir, 0, 1, { noFollow: true }))).toBe('AWM-FS-002');
    expect(await codeOf(fs.readRange(join(tmp.path, 'missing'), 0, 1, { noFollow: true }))).toBe(
      'AWM-FS-001',
    );
  });

  it('setTimes updates the modification time', async () => {
    const file = join(tmp.path, 'copy.jsonl');
    await writeFile(file, 'x');
    const when = new Date('2025-01-02T03:04:05.000Z');
    await fs.setTimes(file, when, when);
    expect((await stat(file)).mtime.toISOString()).toBe(when.toISOString());
  });

  it.skipIf(process.platform === 'win32')(
    'setTimes on a link changes the link, never the target',
    async () => {
      const file = join(tmp.path, 'target.jsonl');
      const link = join(tmp.path, 'link.jsonl');
      await writeFile(file, 'x');
      await symlink(file, link);
      const before = (await stat(file)).mtimeMs;
      await fs.setTimes(link, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
      expect((await stat(file)).mtimeMs).toBe(before);
    },
  );

  it('setTimes validates input and maps missing files', async () => {
    const file = join(tmp.path, 'f');
    await writeFile(file, 'x');
    expect(await codeOf(fs.setTimes('relative/path', new Date(), new Date()))).toBe('AWM-VAL-001');
    expect(await codeOf(fs.setTimes(file, new Date('invalid'), new Date()))).toBe('AWM-VAL-001');
    expect(await codeOf(fs.setTimes(join(tmp.path, 'missing'), new Date(), new Date()))).toBe(
      'AWM-FS-001',
    );
  });
});
