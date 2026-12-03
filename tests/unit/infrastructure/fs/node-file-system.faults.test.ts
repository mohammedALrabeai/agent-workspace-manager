/**
 * Fault injection for NodeFileSystem: errors that cannot be produced on a single local temp volume
 * (EXDEV, EPERM from symlink, ENOSPC while writing, transient Windows errors, directory-fsync failures,
 * entries replaced between listing and copying). `node:fs/promises` is mocked with pass-through
 * functions that delegate to the real implementation unless a test injects a failure.
 */
import * as fs from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NodeFileSystem } from '../../../../src/infrastructure/fs/node-file-system';
import {
  errnoError,
  expectAwmError,
  failCloseAfterClosing,
  isCaseInsensitiveVolume,
  isWindowsHost,
  linkDirectory,
  makeTempDir,
  modeOf,
  readFile,
  removeTempDir,
  tempFilesIn,
  useTempDir,
  writeFile,
} from './fs-test-support';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    copyFile: vi.fn(actual.copyFile),
    link: vi.fn(actual.link),
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
    realpath: vi.fn(actual.realpath),
    rename: vi.fn(actual.rename),
    rm: vi.fn(actual.rm),
    rmdir: vi.fn(actual.rmdir),
    stat: vi.fn(actual.stat),
    symlink: vi.fn(actual.symlink),
    unlink: vi.fn(actual.unlink),
  };
});

const actualFs = await vi.importActual<typeof FsPromises>('node:fs/promises');
const posixIt = it.skipIf(isWindowsHost);
const tmp = useTempDir('awm-nfs-faults-');
const nfs = new NodeFileSystem({ platform: 'linux' });
const winFs = new NodeFileSystem({ platform: 'win32' });

const tempVolumeIsCaseInsensitive = ((): boolean => {
  const probeDir = makeTempDir('awm-case-');
  try {
    return isCaseInsensitiveVolume(probeDir);
  } finally {
    removeTempDir(probeDir);
  }
})();

afterEach(() => {
  // Back to pass-through behaviour, including unconsumed "once" failures.
  vi.resetAllMocks();
});

/** Lets `open` fail for one specific path while every other call reaches the real file system. */
function failOpenFor(target: string, code: string): void {
  vi.mocked(fsp.open).mockImplementation(async (file, flags, mode) =>
    String(file) === target ? Promise.reject(errnoError(code)) : actualFs.open(file, flags, mode),
  );
}

/** Makes the next opened handle fail in `method` (the handle itself is real and gets closed). */
function failNextHandle(method: 'writeFile' | 'sync', code: string): void {
  vi.mocked(fsp.open).mockImplementationOnce(async (file, flags, mode) => {
    const handle = await actualFs.open(file, flags, mode);
    vi.spyOn(handle, method).mockRejectedValueOnce(errnoError(code));
    return handle;
  });
}

function withIno(stats: fs.Stats, ino: number): fs.Stats {
  return Object.assign(Object.create(Object.getPrototypeOf(stats) as object) as fs.Stats, stats, {
    ino,
  });
}

describe('rename fault handling', () => {
  it('maps EXDEV to AWM-FS-003 with reason cross-device', async () => {
    writeFile(path.join(tmp(), 'a.txt'), 'a');
    vi.mocked(fsp.rename).mockRejectedValueOnce(errnoError('EXDEV'));
    const error = await expectAwmError(
      nfs.rename(path.join(tmp(), 'a.txt'), path.join(tmp(), 'b.txt')),
      'AWM-FS-003',
    );
    expect(error.details).toEqual({ errno: 'EXDEV', reason: 'cross-device' });
    expect(readFile(path.join(tmp(), 'a.txt'))).toBe('a');
  });

  it('retries transient errors under Windows rules', async () => {
    writeFile(path.join(tmp(), 'a.txt'), 'a');
    vi.mocked(fsp.rename)
      .mockRejectedValueOnce(errnoError('EPERM'))
      .mockRejectedValueOnce(errnoError('EBUSY'));
    await winFs.rename(path.join(tmp(), 'a.txt'), path.join(tmp(), 'b.txt'));
    expect(vi.mocked(fsp.rename)).toHaveBeenCalledTimes(3);
    expect(readFile(path.join(tmp(), 'b.txt'))).toBe('a');
  });

  it('gives up after bounded retries under Windows rules', async () => {
    writeFile(path.join(tmp(), 'a.txt'), 'a');
    vi.mocked(fsp.rename).mockRejectedValue(errnoError('EBUSY'));
    const error = await expectAwmError(
      winFs.rename(path.join(tmp(), 'a.txt'), path.join(tmp(), 'b.txt')),
      'AWM-FS-003',
    );
    expect(error.details.errno).toBe('EBUSY');
    expect(vi.mocked(fsp.rename)).toHaveBeenCalledTimes(6);
  });

  it('does not retry permission errors under POSIX rules', async () => {
    writeFile(path.join(tmp(), 'a.txt'), 'a');
    vi.mocked(fsp.rename).mockRejectedValueOnce(errnoError('EPERM'));
    await expectAwmError(
      nfs.rename(path.join(tmp(), 'a.txt'), path.join(tmp(), 'b.txt')),
      'AWM-PERM-001',
    );
    expect(vi.mocked(fsp.rename)).toHaveBeenCalledTimes(1);
  });

  it('neither retries nor misclassifies errors that carry no errno code', async () => {
    writeFile(path.join(tmp(), 'a.txt'), 'a');
    vi.mocked(fsp.rename).mockRejectedValueOnce(new Error('opaque failure'));
    const error = await expectAwmError(
      winFs.rename(path.join(tmp(), 'a.txt'), path.join(tmp(), 'b.txt')),
      'AWM-FS-003',
    );
    expect(error.details).toEqual({});
    expect(vi.mocked(fsp.rename)).toHaveBeenCalledTimes(1);
  });
});

describe('lookup failures', () => {
  it('propagates lstat failures other than "missing" instead of treating the path as absent', async () => {
    const source = path.join(tmp(), 'source.txt');
    const destination = path.join(tmp(), 'destination.txt');
    writeFile(source, 's');
    vi.mocked(fsp.lstat).mockImplementation(async (target, options) =>
      String(target) === destination
        ? Promise.reject(errnoError('EACCES'))
        : actualFs.lstat(target, options),
    );
    await expectAwmError(nfs.copyFile(source, destination, true), 'AWM-PERM-001');
    expect(fs.existsSync(destination)).toBe(false);
  });
});

describe('writeTextAtomic fault handling', () => {
  it.each([
    ['writeFile', 'ENOSPC'],
    ['sync', 'EIO'],
  ] as const)(
    'removes the temp file when %s fails (%s) and keeps the old content',
    async (method, code) => {
      const file = path.join(tmp(), 'state.json');
      writeFile(file, 'old');
      failNextHandle(method, code);
      const error = await expectAwmError(nfs.writeTextAtomic(file, 'new'), 'AWM-FS-003');
      expect(error.details.errno).toBe(code);
      expect(readFile(file)).toBe('old');
      expect(tempFilesIn(tmp())).toEqual([]);
    },
  );

  it('reports the original error when closing the failed temp file also fails', async () => {
    const file = path.join(tmp(), 'state.json');
    vi.mocked(fsp.open).mockImplementationOnce(async (target, flags, mode) => {
      const handle = await actualFs.open(target, flags, mode);
      vi.spyOn(handle, 'writeFile').mockRejectedValueOnce(errnoError('ENOSPC'));
      failCloseAfterClosing(handle, 'EIO');
      return handle;
    });
    const error = await expectAwmError(nfs.writeTextAtomic(file, 'x'), 'AWM-FS-003');
    expect(error.details.errno).toBe('ENOSPC');
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('removes the temp file when the final rename fails', async () => {
    const file = path.join(tmp(), 'state.json');
    vi.mocked(fsp.rename).mockRejectedValueOnce(errnoError('EACCES'));
    await expectAwmError(nfs.writeTextAtomic(file, 'new'), 'AWM-PERM-001');
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('retries a transient rename failure under Windows rules', async () => {
    const file = path.join(tmp(), 'state.json');
    vi.mocked(fsp.rename).mockRejectedValueOnce(errnoError('EACCES'));
    await winFs.writeTextAtomic(file, 'new');
    expect(readFile(file)).toBe('new');
    expect(tempFilesIn(tmp())).toEqual([]);
  });

  it('ignores directory fsync errors that mean "unsupported"', async () => {
    const file = path.join(tmp(), 'state.json');
    failOpenFor(tmp(), 'EISDIR');
    await winFs.writeTextAtomic(file, 'content');
    expect(readFile(file)).toBe('content');
  });

  it('reports real directory fsync failures', async () => {
    const file = path.join(tmp(), 'state.json');
    failOpenFor(tmp(), 'EIO');
    const error = await expectAwmError(nfs.writeTextAtomic(file, 'content'), 'AWM-FS-003');
    expect(error.details.errno).toBe('EIO');
  });

  it('falls back to an exclusive create when hard links are unsupported', async () => {
    const file = path.join(tmp(), 'manifest.json');
    vi.mocked(fsp.link).mockRejectedValueOnce(errnoError('ENOTSUP'));
    await nfs.writeTextAtomic(file, 'exclusive', { exclusive: true });
    expect(readFile(file)).toBe('exclusive');
    expect(tempFilesIn(tmp())).toEqual([]);
    if (!isWindowsHost) expect(modeOf(file)).toBe(0o600);
  });

  it('still refuses an existing destination in the fallback', async () => {
    const file = path.join(tmp(), 'manifest.json');
    writeFile(file, 'original');
    vi.mocked(fsp.link).mockRejectedValueOnce(errnoError('EPERM'));
    await expectAwmError(nfs.writeTextAtomic(file, 'second', { exclusive: true }), 'AWM-FS-010');
    expect(readFile(file)).toBe('original');
    expect(tempFilesIn(tmp())).toEqual([]);
  });

  it('removes a partially written destination when the fallback write fails', async () => {
    const file = path.join(tmp(), 'manifest.json');
    vi.mocked(fsp.link).mockRejectedValueOnce(errnoError('ENOSYS'));
    vi.mocked(fsp.open).mockImplementationOnce((file2, flags, mode) =>
      actualFs.open(file2, flags, mode),
    );
    failNextHandle('writeFile', 'ENOSPC');
    await expectAwmError(nfs.writeTextAtomic(file, 'x', { exclusive: true }), 'AWM-FS-003');
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('does not fall back for other link errors', async () => {
    const file = path.join(tmp(), 'manifest.json');
    vi.mocked(fsp.link).mockRejectedValueOnce(errnoError('EACCES'));
    await expectAwmError(nfs.writeTextAtomic(file, 'x', { exclusive: true }), 'AWM-PERM-001');
    expect(fs.readdirSync(tmp())).toEqual([]);
  });
});

describe('readText growth guard', () => {
  it('refuses a file that grew beyond maxBytes after stat()', async () => {
    const file = path.join(tmp(), 'growing.log');
    writeFile(file, 'x'.repeat(64));
    vi.mocked(fsp.stat).mockImplementationOnce(async (target) => {
      const real = await actualFs.stat(target);
      return Object.assign(Object.create(Object.getPrototypeOf(real) as object) as fs.Stats, real, {
        size: 8,
      });
    });
    const error = await expectAwmError(nfs.readText(file, { maxBytes: 16 }), 'AWM-FS-008');
    expect(error.details).toEqual({ sizeBytes: 17, maxBytes: 16 });
  });
});

describe('readRange noFollow races', () => {
  /** Runs `swap` right after the link check (lstat) of `file`, i.e. before the file is opened. */
  function swapAfterLinkCheck(file: string, swap: () => void): void {
    vi.mocked(fsp.lstat).mockImplementationOnce(async (target, options) => {
      const before = await actualFs.lstat(target, options);
      if (String(target) === file) swap();
      return before;
    });
  }

  it('refuses a file that was replaced by another file between the check and the open', async () => {
    const file = path.join(tmp(), 'session.jsonl');
    writeFile(file, 'original');
    swapAfterLinkCheck(file, () => {
      // A new inode is created before the old one is released, so the numbers cannot be reused.
      writeFile(path.join(tmp(), 'other.jsonl'), 'replacement');
      fs.renameSync(path.join(tmp(), 'other.jsonl'), file);
    });
    const error = await expectAwmError(
      nfs.readRange(file, 0, 64, { noFollow: true }),
      'AWM-FS-005',
    );
    expect(error.details.reason).toBe('link-refused');
  });

  posixIt('refuses a link swapped in between the check and the open (O_NOFOLLOW)', async () => {
    const file = path.join(tmp(), 'session.jsonl');
    writeFile(file, 'original');
    writeFile(path.join(tmp(), 'secret.txt'), 'secret');
    swapAfterLinkCheck(file, () => {
      fs.unlinkSync(file);
      fs.symlinkSync(path.join(tmp(), 'secret.txt'), file);
    });
    const error = await expectAwmError(
      nfs.readRange(file, 0, 64, { noFollow: true }),
      'AWM-FS-005',
    );
    expect(error.details.reason).toBe('link-refused');
  });

  it('checks the opened handle under Windows rules too (no O_NOFOLLOW there)', async () => {
    const file = path.join(tmp(), 'session.jsonl');
    writeFile(file, 'original');
    swapAfterLinkCheck(file, () => {
      writeFile(path.join(tmp(), 'other.jsonl'), 'replacement');
      fs.renameSync(path.join(tmp(), 'other.jsonl'), file);
    });
    await expectAwmError(winFs.readRange(file, 0, 64, { noFollow: true }), 'AWM-FS-005');
    expect(vi.mocked(fsp.open).mock.calls.map((call) => call[1])).toEqual(['r']);
  });
});

describe('createDirectoryLink fault mapping', () => {
  it.each(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'])('maps %s to AWM-FS-007', async (code) => {
    fs.mkdirSync(path.join(tmp(), 'store'));
    vi.mocked(fsp.symlink).mockRejectedValueOnce(errnoError(code));
    const error = await expectAwmError(
      winFs.createDirectoryLink(path.join(tmp(), 'store'), path.join(tmp(), 'link')),
      'AWM-FS-007',
    );
    expect(error.details.errno).toBe(code);
    expect(fs.existsSync(path.join(tmp(), 'link'))).toBe(false);
  });

  it.each([
    ['EACCES', 'AWM-PERM-001'],
    ['EEXIST', 'AWM-FS-010'],
  ] as const)('maps %s to %s', async (code, expected) => {
    fs.mkdirSync(path.join(tmp(), 'store'));
    vi.mocked(fsp.symlink).mockRejectedValueOnce(errnoError(code));
    await expectAwmError(
      nfs.createDirectoryLink(path.join(tmp(), 'store'), path.join(tmp(), 'link')),
      expected,
    );
  });

  posixIt('passes the link kind matching the platform rules', async () => {
    fs.mkdirSync(path.join(tmp(), 'store'));
    await nfs.createDirectoryLink(path.join(tmp(), 'store'), path.join(tmp(), 'posix-link'));
    await winFs.createDirectoryLink(path.join(tmp(), 'store'), path.join(tmp(), 'junction'));
    expect(vi.mocked(fsp.symlink).mock.calls.map((call) => call[2])).toEqual(['dir', 'junction']);
  });
});

describe('removeOwned case folding', () => {
  /** Owned root "<tmp>/owned" addressed as "<tmp>/OWNED/x.txt" under macOS rules. */
  const darwinFs = new NodeFileSystem({ platform: 'darwin' });

  it('refuses a case-folded match whose directory is not the root itself', async () => {
    const root = path.join(tmp(), 'owned');
    writeFile(path.join(root, 'x.txt'), 'x');
    const lookalike = path.join(tmp(), 'OWNED');
    // Simulates a case-sensitive volume: realpath keeps the spelling and the look-alike is another inode.
    vi.mocked(fsp.realpath).mockImplementation(async (target) => String(target));
    vi.mocked(fsp.lstat).mockImplementation(async (target, options) => {
      const real = await actualFs.lstat(target, options);
      // Not "ino + 1": NTFS file ids often exceed 2^53, where adding 1 to a double changes nothing.
      const otherIno = Number(real.ino) === 1 ? 2 : 1;
      return String(target) === lookalike ? withIno(real as fs.Stats, otherIno) : real;
    });
    await expectAwmError(
      darwinFs.removeOwned(path.join(lookalike, 'x.txt'), { roots: [root] }),
      'AWM-FS-004',
    );
    expect(readFile(path.join(root, 'x.txt'))).toBe('x');
  });

  it.runIf(tempVolumeIsCaseInsensitive)(
    'accepts a case-folded match that is the same directory',
    async () => {
      const root = path.join(tmp(), 'owned');
      writeFile(path.join(root, 'x.txt'), 'x');
      vi.mocked(fsp.realpath).mockImplementation(async (target) => String(target));
      await darwinFs.removeOwned(path.join(tmp(), 'OWNED', 'x.txt'), { roots: [root] });
      expect(fs.readdirSync(root)).toEqual([]);
    },
  );

  it.skipIf(tempVolumeIsCaseInsensitive)(
    'refuses a distinct look-alike directory on case-sensitive volumes',
    async () => {
      writeFile(path.join(tmp(), 'owned', 'x.txt'), 'owned');
      writeFile(path.join(tmp(), 'OWNED', 'x.txt'), 'not owned');
      await expectAwmError(
        darwinFs.removeOwned(path.join(tmp(), 'OWNED', 'x.txt'), {
          roots: [path.join(tmp(), 'owned')],
        }),
        'AWM-FS-004',
      );
      expect(readFile(path.join(tmp(), 'OWNED', 'x.txt'))).toBe('not owned');
    },
  );

  it('refuses a case-folded match against a root that does not exist yet', async () => {
    await expectAwmError(
      darwinFs.removeOwned(path.join(tmp(), 'GHOST', 'x.txt'), {
        roots: [path.join(tmp(), 'ghost')],
      }),
      'AWM-FS-004',
    );
  });
});

describe('deletion fault handling', () => {
  it('removes trees with retries under Windows rules only', async () => {
    const root = path.join(tmp(), 'owned');
    writeFile(path.join(root, 'tree', 'x.txt'), 'x');
    writeFile(path.join(root, 'file.txt'), 'f');
    await winFs.removeOwned(path.join(root, 'tree'), { roots: [root] });
    await nfs.removeOwned(path.join(root, 'file.txt'), { roots: [root] });
    expect(vi.mocked(fsp.rm).mock.calls.map((call) => call[1])).toEqual([
      { recursive: true, force: true, maxRetries: 3 },
      { recursive: false, force: true, maxRetries: 0 },
    ]);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('maps an rm failure and keeps the tree', async () => {
    const root = path.join(tmp(), 'owned');
    writeFile(path.join(root, 'tree', 'x.txt'), 'x');
    vi.mocked(fsp.rm).mockRejectedValueOnce(errnoError('EBUSY'));
    const error = await expectAwmError(
      nfs.removeOwned(path.join(root, 'tree'), { roots: [root] }),
      'AWM-FS-003',
    );
    expect(error.details.errno).toBe('EBUSY');
    expect(readFile(path.join(root, 'tree', 'x.txt'))).toBe('x');
  });

  it('propagates canonicalization failures other than "missing"', async () => {
    const root = path.join(tmp(), 'owned');
    writeFile(path.join(root, 'x.txt'), 'x');
    vi.mocked(fsp.realpath).mockRejectedValueOnce(errnoError('EACCES'));
    await expectAwmError(
      nfs.removeOwned(path.join(root, 'x.txt'), { roots: [root] }),
      'AWM-PERM-001',
    );
    expect(readFile(path.join(root, 'x.txt'))).toBe('x');
  });

  it('removes a Windows directory link with rmdir alone when rmdir succeeds', async () => {
    writeFile(path.join(tmp(), 'store', 'keep.txt'), 'keep');
    linkDirectory(path.join(tmp(), 'store'), path.join(tmp(), 'link'));
    // Emulates RemoveDirectoryW on a junction: the link entry goes away, the target stays.
    vi.mocked(fsp.rmdir).mockImplementationOnce((target) => actualFs.unlink(target));
    await winFs.removeLink(path.join(tmp(), 'link'));
    expect(vi.mocked(fsp.rmdir)).toHaveBeenCalledWith(path.join(tmp(), 'link'));
    expect(vi.mocked(fsp.unlink)).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(tmp(), 'link'))).toBe(false);
    expect(readFile(path.join(tmp(), 'store', 'keep.txt'))).toBe('keep');
  });

  it('unlinks a Windows link when rmdir reports its entry as ENOENT (no directory attribute)', async () => {
    // libuv's Windows rmdir answers ENOENT - not ENOTDIR - for an entry without the directory
    // attribute, e.g. a file symlink whose target is a directory.
    writeFile(path.join(tmp(), 'store', 'keep.txt'), 'keep');
    linkDirectory(path.join(tmp(), 'store'), path.join(tmp(), 'link'));
    vi.mocked(fsp.rmdir).mockRejectedValueOnce(errnoError('ENOENT'));
    await winFs.removeLink(path.join(tmp(), 'link'));
    expect(vi.mocked(fsp.unlink)).toHaveBeenCalledWith(path.join(tmp(), 'link'));
    expect(fs.readdirSync(tmp())).toEqual(['store']);
    expect(readFile(path.join(tmp(), 'store', 'keep.txt'))).toBe('keep');
  });

  it('does not fall back to unlink when rmdir of a Windows directory link fails', async () => {
    fs.mkdirSync(path.join(tmp(), 'store'));
    linkDirectory(path.join(tmp(), 'store'), path.join(tmp(), 'link'));
    vi.mocked(fsp.rmdir).mockRejectedValueOnce(errnoError('EBUSY'));
    const error = await expectAwmError(winFs.removeLink(path.join(tmp(), 'link')), 'AWM-FS-003');
    expect(error.details.errno).toBe('EBUSY');
    expect(vi.mocked(fsp.unlink)).not.toHaveBeenCalled();
    expect(fs.lstatSync(path.join(tmp(), 'link')).isSymbolicLink()).toBe(true);
  });
});

describe('copyDir races and failures', () => {
  function sourceWithFile(): { source: string; file: string } {
    const source = path.join(tmp(), 'src');
    const file = path.join(source, 'a.txt');
    writeFile(file, 'a');
    return { source, file };
  }

  it('skips a file that became a link after listing', async () => {
    const { source, file } = sourceWithFile();
    fs.mkdirSync(path.join(tmp(), 'outside'));
    linkDirectory(path.join(tmp(), 'outside'), path.join(tmp(), 'some-link'));
    vi.mocked(fsp.lstat).mockImplementation(async (target, options) =>
      actualFs.lstat(String(target) === file ? path.join(tmp(), 'some-link') : target, options),
    );
    const report = await nfs.copyDir(source, path.join(tmp(), 'copy'));
    expect(report).toEqual({ filesCopied: 0, bytesCopied: 0, skipped: ['link:a.txt'] });
  });

  it('skips a file that became a special entry after listing', async () => {
    const { source, file } = sourceWithFile();
    vi.mocked(fsp.lstat).mockImplementation(async (target, options) =>
      actualFs.lstat(String(target) === file ? tmp() : target, options),
    );
    const report = await nfs.copyDir(source, path.join(tmp(), 'copy'));
    expect(report.skipped).toEqual(['other:a.txt']);
  });

  it('propagates copy failures other than "exists"', async () => {
    const { source } = sourceWithFile();
    vi.mocked(fsp.copyFile).mockRejectedValueOnce(errnoError('EACCES'));
    await expectAwmError(nfs.copyDir(source, path.join(tmp(), 'copy')), 'AWM-PERM-001');
  });
});

posixIt('keeps the effective permission bits when the copy itself does not', async () => {
  // Some volumes (and older libuv versions) do not carry the mode over; the explicit chmod must.
  const source = path.join(tmp(), 'source.txt');
  writeFile(source, 'x');
  fs.chmodSync(source, 0o640);
  vi.mocked(fsp.copyFile).mockImplementationOnce(async (from, to) => {
    await actualFs.writeFile(to, await actualFs.readFile(from), { mode: 0o666 });
    fs.chmodSync(String(to), 0o666);
  });
  await nfs.copyFile(source, path.join(tmp(), 'copy.txt'));
  expect(modeOf(path.join(tmp(), 'copy.txt'))).toBe(0o640);
});
