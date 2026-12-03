/**
 * NodeFilePublisher: a finished temporary file gets its final name without replacing anything.
 * `node:fs/promises` is mocked with pass-through functions so that volumes without hard links and
 * failing directory syncs can be simulated; everything else runs on a real temp directory.
 */
import * as fs from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NodeFilePublisher } from '../../../../src/infrastructure/fs/file-publish';
import {
  errnoError,
  expectAwmError,
  isWindowsHost,
  readFile,
  useTempDir,
  writeFile,
} from './fs-test-support';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    link: vi.fn(actual.link),
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
    unlink: vi.fn(actual.unlink),
  };
});

const actualFs = await vi.importActual<typeof FsPromises>('node:fs/promises');
const posixIt = it.skipIf(isWindowsHost);
const tmp = useTempDir('awm-publish-');
const publisher = new NodeFilePublisher();

afterEach(() => {
  vi.mocked(fsp.link).mockImplementation(actualFs.link);
  vi.mocked(fsp.lstat).mockImplementation(actualFs.lstat);
  vi.mocked(fsp.open).mockImplementation(actualFs.open);
  vi.mocked(fsp.unlink).mockImplementation(actualFs.unlink);
});

function names(): { temp: string; destination: string } {
  return {
    temp: path.join(tmp(), '.session.jsonl.token.awm-tmp'),
    destination: path.join(tmp(), 'session.jsonl'),
  };
}

describe('publishFile', () => {
  it('gives the temporary file its final name and removes the temporary name', async () => {
    const { temp, destination } = names();
    writeFile(temp, 'complete\n');
    const inode = fs.statSync(temp).ino;
    await publisher.publishFile(temp, destination);
    expect(fs.readdirSync(tmp())).toEqual(['session.jsonl']);
    expect(readFile(destination)).toBe('complete\n');
    // The same file under a new name: nothing was copied.
    expect(fs.statSync(destination).ino).toBe(inode);
  });

  it('never replaces an existing destination, not even a dangling link (AWM-FS-010)', async () => {
    const { temp, destination } = names();
    writeFile(temp, 'new');
    writeFile(destination, 'existing');
    const error = await expectAwmError(publisher.publishFile(temp, destination), 'AWM-FS-010');
    expect(error.details.reason).toBe('destination-exists');
    expect(readFile(destination)).toBe('existing');
    expect(readFile(temp)).toBe('new');
    if (!isWindowsHost) {
      fs.rmSync(destination);
      fs.symlinkSync(path.join(tmp(), 'missing'), destination);
      await expectAwmError(publisher.publishFile(temp, destination), 'AWM-FS-010');
      expect(fs.lstatSync(destination).isSymbolicLink()).toBe(true);
    }
  });

  it('refuses relative paths, names in different folders and identical names', async () => {
    const { temp, destination } = names();
    writeFile(temp, 'x');
    await expectAwmError(publisher.publishFile('relative.tmp', destination), 'AWM-VAL-001');
    await expectAwmError(publisher.publishFile(temp, 'relative'), 'AWM-VAL-001');
    await expectAwmError(publisher.publishFile(temp, temp), 'AWM-VAL-001');
    const elsewhere = await expectAwmError(
      publisher.publishFile(temp, path.join(tmp(), 'other', 'session.jsonl')),
      'AWM-VAL-001',
    );
    expect(elsewhere.details.reason).toBe('not-a-sibling-of-temp');
    expect(fs.readdirSync(tmp())).toEqual([path.basename(temp)]);
  });

  it('refuses a missing temp file, a directory and a link', async () => {
    const { temp, destination } = names();
    await expectAwmError(publisher.publishFile(temp, destination), 'AWM-FS-001');
    fs.mkdirSync(temp);
    const directory = await expectAwmError(publisher.publishFile(temp, destination), 'AWM-FS-002');
    expect(directory.details.reason).toBe('not-a-regular-file');
    if (!isWindowsHost) {
      fs.rmdirSync(temp);
      writeFile(path.join(tmp(), 'real'), 'x');
      fs.symlinkSync(path.join(tmp(), 'real'), temp);
      await expectAwmError(publisher.publishFile(temp, destination), 'AWM-FS-005');
    }
    expect(fs.existsSync(destination)).toBe(false);
  });

  it('renames into a free name on volumes without hard links, and still never replaces', async () => {
    const { temp, destination } = names();
    writeFile(temp, 'data');
    vi.mocked(fsp.link).mockRejectedValue(errnoError('ENOTSUP'));
    await publisher.publishFile(temp, destination);
    expect(fs.readdirSync(tmp())).toEqual(['session.jsonl']);
    expect(readFile(destination)).toBe('data');

    writeFile(temp, 'second');
    await expectAwmError(publisher.publishFile(temp, destination), 'AWM-FS-010');
    expect(readFile(destination)).toBe('data');
    expect(readFile(temp)).toBe('second');
  });

  it('reports other link and lookup failures', async () => {
    const { temp, destination } = names();
    writeFile(temp, 'data');
    vi.mocked(fsp.link).mockRejectedValueOnce(errnoError('EIO'));
    await expectAwmError(publisher.publishFile(temp, destination), 'AWM-FS-003');
    vi.mocked(fsp.link).mockRejectedValue(errnoError('EPERM'));
    vi.mocked(fsp.lstat).mockImplementation(async (target, options) => {
      if (target === destination) throw errnoError('EIO');
      return actualFs.lstat(target, options);
    });
    await expectAwmError(publisher.publishFile(temp, destination), 'AWM-FS-003');
    expect(fs.existsSync(destination)).toBe(false);
  });

  it('reports a temporary name that cannot be removed after the file got its final name', async () => {
    const { temp, destination } = names();
    writeFile(temp, 'data');
    vi.mocked(fsp.unlink).mockRejectedValueOnce(errnoError('EIO'));
    await expectAwmError(publisher.publishFile(temp, destination), 'AWM-FS-003');
    // Both names exist: the caller decides what to do with them.
    expect(fs.readdirSync(tmp()).sort()).toEqual([path.basename(temp), 'session.jsonl'].sort());
  });

  it('ignores volumes that cannot fsync a directory but reports real directory sync failures', async () => {
    const { temp, destination } = names();
    const failDirectoryOpen = (code: string): void => {
      vi.mocked(fsp.open).mockImplementation(async (target, ...rest) => {
        if (target === tmp()) throw errnoError(code);
        return actualFs.open(target, ...rest);
      });
    };
    writeFile(temp, 'data');
    failDirectoryOpen('EISDIR');
    await publisher.publishFile(temp, destination);
    expect(readFile(destination)).toBe('data');

    fs.rmSync(destination);
    writeFile(temp, 'data');
    failDirectoryOpen('EIO');
    await expectAwmError(publisher.publishFile(temp, destination), 'AWM-FS-003');
  });
});

describe('syncFile', () => {
  it('syncs a regular file and refuses anything else', async () => {
    const file = path.join(tmp(), 'data.bin');
    writeFile(file, 'x');
    await publisher.syncFile(file);
    await expectAwmError(publisher.syncFile('relative'), 'AWM-VAL-001');
    await expectAwmError(publisher.syncFile(path.join(tmp(), 'missing')), 'AWM-FS-001');
    await expectAwmError(publisher.syncFile(tmp()), 'AWM-FS-002');
  });

  posixIt(
    'syncs a read-only file (a copy keeps the mode of its source) and refuses links',
    async () => {
      const file = path.join(tmp(), 'read-only.jsonl');
      writeFile(file, 'x');
      fs.chmodSync(file, 0o400);
      await publisher.syncFile(file);
      const link = path.join(tmp(), 'link');
      fs.symlinkSync(file, link);
      await expectAwmError(publisher.syncFile(link), 'AWM-FS-005');
    },
  );

  posixIt(
    'refuses a file that was swapped for something else between the check and the open',
    async () => {
      const file = path.join(tmp(), 'swapped');
      writeFile(file, 'x');
      vi.mocked(fsp.open).mockImplementationOnce(async () => actualFs.open(tmp(), 'r'));
      await expectAwmError(publisher.syncFile(file), 'AWM-FS-002');
    },
  );
});
