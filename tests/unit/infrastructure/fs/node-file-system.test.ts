import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { DirEntry } from '../../../../src/infrastructure/fs/types';
import {
  DEFAULT_MAX_READ_BYTES,
  NodeFileSystem,
  stripWindowsNamespacePrefix,
} from '../../../../src/infrastructure/fs/node-file-system';
import {
  expectAwmError,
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

/** POSIX permission bits, file symlinks, sockets and ELOOP are not available on Windows hosts. */
const posixIt = it.skipIf(isWindowsHost);

const tempVolumeIsCaseInsensitive = ((): boolean => {
  const probeDir = makeTempDir('awm-case-');
  try {
    return isCaseInsensitiveVolume(probeDir);
  } finally {
    removeTempDir(probeDir);
  }
})();

const nfs = new NodeFileSystem();
const tmp = useTempDir('awm-nfs-');

/** Starts a Unix domain socket server so that a socket file (type "other") exists at `socketPath`. */
async function withSocketFile<T>(socketPath: string, run: () => Promise<T>): Promise<T> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  try {
    return await run();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('NodeFileSystem input validation', () => {
  const owned = { roots: ['/owned'] };
  const calls: Array<[string, (p: string) => Promise<unknown>]> = [
    ['readText', (p) => nfs.readText(p)],
    ['readRange', (p) => nfs.readRange(p, 0, 1)],
    ['sha256File', (p) => nfs.sha256File(p)],
    ['exists', (p) => nfs.exists(p)],
    ['stat', (p) => nfs.stat(p)],
    ['lstat', (p) => nfs.lstat(p)],
    ['realpath', (p) => nfs.realpath(p)],
    ['readdir', (p) => nfs.readdir(p)],
    ['readLink', (p) => nfs.readLink(p)],
    ['writeTextAtomic', (p) => nfs.writeTextAtomic(p, 'x')],
    ['mkdirp', (p) => nfs.mkdirp(p)],
    ['copyFile source', (p) => nfs.copyFile(p, '/abs/destination')],
    ['copyFile destination', (p) => nfs.copyFile('/abs/source', p)],
    ['copyDir source', (p) => nfs.copyDir(p, '/abs/destination')],
    ['copyDir destination', (p) => nfs.copyDir('/abs/source', p)],
    ['rename source', (p) => nfs.rename(p, '/abs/destination')],
    ['rename destination', (p) => nfs.rename('/abs/source', p)],
    ['createDirectoryLink target', (p) => nfs.createDirectoryLink(p, '/abs/link')],
    ['createDirectoryLink link', (p) => nfs.createDirectoryLink('/abs/target', p)],
    ['removeLink', (p) => nfs.removeLink(p)],
    ['removeOwned path', (p) => nfs.removeOwned(p, owned)],
    ['removeOwned root', (p) => nfs.removeOwned('/owned/x', { roots: [p] })],
    ['chmod', (p) => nfs.chmod(p, 0o600)],
  ];

  it.each(calls)(
    '%s refuses relative, empty and NUL-containing paths with AWM-VAL-001',
    async (_name, call) => {
      for (const bad of ['relative/path', '', `${path.sep}abs${path.sep}nul\0byte`]) {
        const error = await expectAwmError(call(bad), 'AWM-VAL-001');
        expect(error.details.reason).toBe('path-not-absolute');
      }
    },
  );

  it('refuses invalid byte counts and modes with AWM-VAL-001', async () => {
    const file = path.join(tmp(), 'f.txt');
    writeFile(file, 'content');
    for (const maxBytes of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expectAwmError(nfs.readText(file, { maxBytes }), 'AWM-VAL-001');
    }
    await expectAwmError(nfs.readRange(file, -1, 1), 'AWM-VAL-001');
    await expectAwmError(nfs.readRange(file, 0, Number.NaN), 'AWM-VAL-001');
    for (const mode of [-1, 0o10000, 1.5]) {
      await expectAwmError(nfs.writeTextAtomic(file, 'x', { mode }), 'AWM-VAL-001');
      await expectAwmError(nfs.mkdirp(path.join(tmp(), 'd'), mode), 'AWM-VAL-001');
      await expectAwmError(nfs.chmod(file, mode), 'AWM-VAL-001');
    }
    expect(readFile(file)).toBe('content');
    expect(fs.existsSync(path.join(tmp(), 'd'))).toBe(false);
  });
});

describe('readText', () => {
  it('decodes UTF-8 and preserves a byte-order mark', async () => {
    const file = path.join(tmp(), 'text.txt');
    writeFile(file, '\uFEFFمرحبا – héllo ✓');
    expect(await nfs.readText(file)).toBe('\uFEFFمرحبا – héllo ✓');
  });

  it('accepts a file of exactly maxBytes and refuses one byte more with AWM-FS-008', async () => {
    const file = path.join(tmp(), 'sized.txt');
    writeFile(file, 'a'.repeat(10));
    expect(await nfs.readText(file, { maxBytes: 10 })).toBe('a'.repeat(10));
    const error = await expectAwmError(nfs.readText(file, { maxBytes: 9 }), 'AWM-FS-008');
    expect(error.details).toMatchObject({ sizeBytes: 10, maxBytes: 9 });
  });

  it('applies a 5 MiB default cap', async () => {
    const file = path.join(tmp(), 'big.txt');
    writeFile(file, Buffer.alloc(DEFAULT_MAX_READ_BYTES, 0x61));
    expect((await nfs.readText(file)).length).toBe(DEFAULT_MAX_READ_BYTES);
    fs.appendFileSync(file, 'b');
    await expectAwmError(nfs.readText(file), 'AWM-FS-008');
  });

  it('maps a missing file to AWM-FS-001 and a directory to AWM-FS-002', async () => {
    await expectAwmError(nfs.readText(path.join(tmp(), 'missing.txt')), 'AWM-FS-001');
    const error = await expectAwmError(nfs.readText(tmp()), 'AWM-FS-002');
    expect(error.details.reason).toBe('not-a-regular-file');
  });

  it('reads through a directory link', async () => {
    writeFile(path.join(tmp(), 'store', 'a.txt'), 'shared');
    linkDirectory(path.join(tmp(), 'store'), path.join(tmp(), 'link'));
    expect(await nfs.readText(path.join(tmp(), 'link', 'a.txt'))).toBe('shared');
  });
});

describe('readRange', () => {
  const content = Buffer.from('0123456789');

  it('returns exactly the requested slice', async () => {
    const file = path.join(tmp(), 'r.bin');
    writeFile(file, content);
    expect((await nfs.readRange(file, 2, 3)).toString()).toBe('234');
    expect((await nfs.readRange(file, 0, 10)).toString()).toBe('0123456789');
  });

  it('clamps to the file size and returns an empty buffer past the end', async () => {
    const file = path.join(tmp(), 'r.bin');
    writeFile(file, content);
    expect((await nfs.readRange(file, 7, 100)).toString()).toBe('789');
    expect((await nfs.readRange(file, 10, 5)).length).toBe(0);
    expect((await nfs.readRange(file, 50, 5)).length).toBe(0);
    expect((await nfs.readRange(file, 3, 0)).length).toBe(0);
  });

  it('reads large ranges across chunks without exceeding length', async () => {
    const file = path.join(tmp(), 'large.bin');
    const data = randomBytes(300 * 1024);
    writeFile(file, data);
    const slice = await nfs.readRange(file, 1000, 200 * 1024);
    expect(slice.length).toBe(200 * 1024);
    expect(slice.equals(data.subarray(1000, 1000 + 200 * 1024))).toBe(true);
  });

  it('maps a missing file to AWM-FS-001 and a directory to AWM-FS-002', async () => {
    await expectAwmError(nfs.readRange(path.join(tmp(), 'nope'), 0, 4), 'AWM-FS-001');
    await expectAwmError(nfs.readRange(tmp(), 0, 4), 'AWM-FS-002');
  });
});

describe('sha256File', () => {
  it('hashes known content', async () => {
    const abc = path.join(tmp(), 'abc.txt');
    const empty = path.join(tmp(), 'empty.txt');
    writeFile(abc, 'abc');
    writeFile(empty, '');
    expect(await nfs.sha256File(abc)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(await nfs.sha256File(empty)).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('streams multi-chunk files', async () => {
    const file = path.join(tmp(), 'big.bin');
    const data = randomBytes(1024 * 1024 + 123);
    writeFile(file, data);
    expect(await nfs.sha256File(file)).toBe(createHash('sha256').update(data).digest('hex'));
  });

  it('maps a missing file to AWM-FS-001 and a directory to AWM-FS-002', async () => {
    await expectAwmError(nfs.sha256File(path.join(tmp(), 'missing')), 'AWM-FS-001');
    await expectAwmError(nfs.sha256File(tmp()), 'AWM-FS-002');
  });
});

describe('stat, lstat and exists', () => {
  it('describes files and directories', async () => {
    const file = path.join(tmp(), 'f.txt');
    writeFile(file, 'hello');
    const info = await nfs.stat(file);
    expect(info).toMatchObject({ type: 'file', sizeBytes: 5 });
    expect(info?.mtimeMs).toBeGreaterThan(0);
    expect(typeof info?.birthtimeMs).toBe('number');
    expect(info?.ino).toBe(fs.statSync(file).ino);
    expect(info?.dev).toBe(fs.statSync(file).dev);
    expect(info?.mode).toBe(fs.statSync(file).mode);
    expect((await nfs.lstat(tmp()))?.type).toBe('directory');
  });

  it('follows links in stat but not in lstat', async () => {
    fs.mkdirSync(path.join(tmp(), 'target'));
    linkDirectory(path.join(tmp(), 'target'), path.join(tmp(), 'link'));
    expect((await nfs.stat(path.join(tmp(), 'link')))?.type).toBe('directory');
    expect((await nfs.lstat(path.join(tmp(), 'link')))?.type).toBe('symlink');
  });

  it('reports a dangling link as existing only without following it', async () => {
    fs.mkdirSync(path.join(tmp(), 'gone'));
    linkDirectory(path.join(tmp(), 'gone'), path.join(tmp(), 'dangling'));
    fs.rmdirSync(path.join(tmp(), 'gone'));
    expect(await nfs.stat(path.join(tmp(), 'dangling'))).toBeUndefined();
    expect((await nfs.lstat(path.join(tmp(), 'dangling')))?.type).toBe('symlink');
    expect(await nfs.exists(path.join(tmp(), 'dangling'))).toBe(true);
  });

  it('returns undefined for missing paths, including paths below a file', async () => {
    const file = path.join(tmp(), 'file.txt');
    writeFile(file, 'x');
    expect(await nfs.stat(path.join(tmp(), 'missing'))).toBeUndefined();
    expect(await nfs.lstat(path.join(file, 'child'))).toBeUndefined();
    expect(await nfs.exists(path.join(tmp(), 'missing'))).toBe(false);
    expect(await nfs.exists(file)).toBe(true);
  });

  posixIt('maps a link loop to AWM-FS-006', async () => {
    const a = path.join(tmp(), 'a');
    const b = path.join(tmp(), 'b');
    linkDirectory(b, a);
    linkDirectory(a, b);
    await expectAwmError(nfs.stat(a), 'AWM-FS-006');
  });

  posixIt('reports sockets as "other"', async () => {
    const socketPath = path.join(tmp(), 's.sock');
    await withSocketFile(socketPath, async () => {
      expect((await nfs.lstat(socketPath))?.type).toBe('other');
    });
  });
});

describe('realpath', () => {
  it('resolves links to the canonical path', async () => {
    fs.mkdirSync(path.join(tmp(), 'real'));
    linkDirectory(path.join(tmp(), 'real'), path.join(tmp(), 'alias'));
    expect(await nfs.realpath(path.join(tmp(), 'alias'))).toBe(path.join(tmp(), 'real'));
  });

  it('maps a missing path to AWM-FS-001', async () => {
    await expectAwmError(nfs.realpath(path.join(tmp(), 'missing')), 'AWM-FS-001');
  });
});

describe('readdir', () => {
  it('lists typed entries sorted by name without following links', async () => {
    writeFile(path.join(tmp(), 'b.txt'), 'b');
    fs.mkdirSync(path.join(tmp(), 'a-dir'));
    fs.mkdirSync(path.join(tmp(), 'target'));
    linkDirectory(path.join(tmp(), 'target'), path.join(tmp(), 'c-link'));
    expect(await nfs.readdir(tmp())).toEqual<DirEntry[]>([
      { name: 'a-dir', type: 'directory' },
      { name: 'b.txt', type: 'file' },
      { name: 'c-link', type: 'symlink' },
      { name: 'target', type: 'directory' },
    ]);
  });

  posixIt('reports file links as symlink and sockets as other', async () => {
    writeFile(path.join(tmp(), 'f.txt'), 'f');
    fs.symlinkSync(path.join(tmp(), 'f.txt'), path.join(tmp(), 'f-link'));
    await withSocketFile(path.join(tmp(), 's.sock'), async () => {
      expect(await nfs.readdir(tmp())).toEqual<DirEntry[]>([
        { name: 'f-link', type: 'symlink' },
        { name: 'f.txt', type: 'file' },
        { name: 's.sock', type: 'other' },
      ]);
    });
  });

  it('maps a missing directory to AWM-FS-001 and a file to AWM-FS-002', async () => {
    writeFile(path.join(tmp(), 'f.txt'), 'f');
    await expectAwmError(nfs.readdir(path.join(tmp(), 'missing')), 'AWM-FS-001');
    const error = await expectAwmError(nfs.readdir(path.join(tmp(), 'f.txt')), 'AWM-FS-002');
    expect(error.details.errno).toBe('ENOTDIR');
  });
});

describe('readLink and stripWindowsNamespacePrefix', () => {
  it('returns the absolute target of a directory link', async () => {
    fs.mkdirSync(path.join(tmp(), 'store'));
    await nfs.createDirectoryLink(path.join(tmp(), 'store'), path.join(tmp(), 'link'));
    expect(await nfs.readLink(path.join(tmp(), 'link'))).toBe(path.join(tmp(), 'store'));
  });

  it('refuses a non-link with AWM-VAL-001 and maps a missing path to AWM-FS-001', async () => {
    writeFile(path.join(tmp(), 'f.txt'), 'f');
    const error = await expectAwmError(nfs.readLink(path.join(tmp(), 'f.txt')), 'AWM-VAL-001');
    expect(error.details.reason).toBe('not-a-link');
    await expectAwmError(nfs.readLink(path.join(tmp(), 'missing')), 'AWM-FS-001');
  });

  posixIt('strips the \\\\?\\ prefix only under Windows rules', async () => {
    const link = path.join(tmp(), 'win-link');
    fs.symlinkSync('\\\\?\\C:\\Users\\store', link);
    expect(await new NodeFileSystem({ platform: 'win32' }).readLink(link)).toBe('C:\\Users\\store');
    expect(await new NodeFileSystem({ platform: 'linux' }).readLink(link)).toBe(
      '\\\\?\\C:\\Users\\store',
    );
  });

  it.each([
    ['\\\\?\\C:\\data\\x', 'C:\\data\\x'],
    ['\\??\\D:\\data', 'D:\\data'],
    ['\\\\?\\c:', 'c:'],
    ['\\\\?\\UNC\\server\\share\\x', '\\\\server\\share\\x'],
    ['\\\\?\\unc\\server\\share', '\\\\server\\share'],
    [
      '\\\\?\\Volume{0b1c2d3e-0000-0000-0000-000000000000}\\x',
      '\\\\?\\Volume{0b1c2d3e-0000-0000-0000-000000000000}\\x',
    ],
    ['C:\\plain', 'C:\\plain'],
    ['/posix/path', '/posix/path'],
  ])('stripWindowsNamespacePrefix(%s) = %s', (input, expected) => {
    expect(stripWindowsNamespacePrefix(input)).toBe(expected);
  });
});

describe('writeTextAtomic', () => {
  it('creates missing parents and writes the text', async () => {
    const file = path.join(tmp(), 'a', 'b', 'registry.json');
    await nfs.writeTextAtomic(file, '{"ok":true}');
    expect(readFile(file)).toBe('{"ok":true}');
    expect(tempFilesIn(path.dirname(file))).toEqual([]);
  });

  posixIt(
    'uses 0o700 for created directories and 0o600 (or the given mode) for files',
    async () => {
      const file = path.join(tmp(), 'private', 'nested', 'state.json');
      await nfs.writeTextAtomic(file, 'x');
      expect(modeOf(path.join(tmp(), 'private'))).toBe(0o700);
      expect(modeOf(path.join(tmp(), 'private', 'nested'))).toBe(0o700);
      expect(modeOf(file)).toBe(0o600);
      await nfs.writeTextAtomic(file, 'y', { mode: 0o640 });
      expect(modeOf(file)).toBe(0o640);
    },
  );

  it('replaces existing content without leaving temp files', async () => {
    const file = path.join(tmp(), 'doc.json');
    writeFile(file, 'old');
    await nfs.writeTextAtomic(file, 'new content');
    expect(readFile(file)).toBe('new content');
    expect(tempFilesIn(tmp())).toEqual([]);
  });

  it('keeps temp names short enough for long multi-byte destination names', async () => {
    const file = path.join(tmp(), `${'é'.repeat(120)}.json`);
    await nfs.writeTextAtomic(file, 'long');
    expect(readFile(file)).toBe('long');
    expect(tempFilesIn(tmp())).toEqual([]);
  });

  it('creates a missing file exclusively', async () => {
    const file = path.join(tmp(), 'new', 'manifest.json');
    await nfs.writeTextAtomic(file, 'first', { exclusive: true });
    expect(readFile(file)).toBe('first');
    expect(tempFilesIn(path.dirname(file))).toEqual([]);
  });

  it('refuses an existing destination in exclusive mode with AWM-FS-010', async () => {
    const file = path.join(tmp(), 'manifest.json');
    writeFile(file, 'original');
    await expectAwmError(nfs.writeTextAtomic(file, 'second', { exclusive: true }), 'AWM-FS-010');
    expect(readFile(file)).toBe('original');
    expect(tempFilesIn(tmp())).toEqual([]);
  });

  it('fails without leaving temp files when the destination is a directory', async () => {
    const destination = path.join(tmp(), 'occupied');
    writeFile(path.join(destination, 'keep.txt'), 'keep');
    await expect(nfs.writeTextAtomic(destination, 'text')).rejects.toMatchObject({
      name: 'AwmError',
    });
    expect(readFile(path.join(destination, 'keep.txt'))).toBe('keep');
    expect(tempFilesIn(tmp())).toEqual([]);
  });

  it('fails when a parent segment is a file', async () => {
    writeFile(path.join(tmp(), 'blocker'), 'file');
    await expect(
      nfs.writeTextAtomic(path.join(tmp(), 'blocker', 'x.json'), 'x'),
    ).rejects.toMatchObject({
      name: 'AwmError',
    });
    expect(readFile(path.join(tmp(), 'blocker'))).toBe('file');
  });
});

describe('mkdirp', () => {
  it('creates nested directories and accepts existing ones', async () => {
    const dir = path.join(tmp(), 'x', 'y', 'z');
    await nfs.mkdirp(dir);
    await nfs.mkdirp(dir);
    expect(fs.statSync(dir).isDirectory()).toBe(true);
  });

  posixIt('uses mode 0o700 by default and honours an explicit mode', async () => {
    await nfs.mkdirp(path.join(tmp(), 'default'));
    await nfs.mkdirp(path.join(tmp(), 'custom'), 0o750);
    expect(modeOf(path.join(tmp(), 'default'))).toBe(0o700);
    expect(modeOf(path.join(tmp(), 'custom'))).toBe(0o750);
  });

  it('maps an existing file at the path to AWM-FS-010', async () => {
    writeFile(path.join(tmp(), 'file'), 'x');
    await expectAwmError(nfs.mkdirp(path.join(tmp(), 'file')), 'AWM-FS-010');
  });
});

describe('copyFile', () => {
  it('copies content and refuses an existing destination unless overwrite is set', async () => {
    const source = path.join(tmp(), 'source.txt');
    const destination = path.join(tmp(), 'destination.txt');
    writeFile(source, 'payload');
    await nfs.copyFile(source, destination);
    expect(readFile(destination)).toBe('payload');
    writeFile(source, 'updated');
    await expectAwmError(nfs.copyFile(source, destination), 'AWM-FS-010');
    expect(readFile(destination)).toBe('payload');
    await nfs.copyFile(source, destination, true);
    expect(readFile(destination)).toBe('updated');
  });

  posixIt('keeps the permission bits of the source and drops setuid', async () => {
    const source = path.join(tmp(), 'tool.sh');
    writeFile(source, '#!/bin/sh');
    fs.chmodSync(source, 0o640);
    await nfs.copyFile(source, path.join(tmp(), 'copy-640'));
    expect(modeOf(path.join(tmp(), 'copy-640'))).toBe(0o640);
    fs.chmodSync(source, 0o4755);
    await nfs.copyFile(source, path.join(tmp(), 'copy-755'));
    expect(modeOf(path.join(tmp(), 'copy-755'))).toBe(0o755);
  });

  it('copies without touching modes under Windows rules', async () => {
    const source = path.join(tmp(), 'source.txt');
    writeFile(source, 'win');
    await new NodeFileSystem({ platform: 'win32' }).copyFile(source, path.join(tmp(), 'copy.txt'));
    expect(readFile(path.join(tmp(), 'copy.txt'))).toBe('win');
  });

  it('refuses link sources with AWM-FS-005 and non-files with AWM-VAL-001', async () => {
    fs.mkdirSync(path.join(tmp(), 'dir'));
    linkDirectory(path.join(tmp(), 'dir'), path.join(tmp(), 'dir-link'));
    const linkError = await expectAwmError(
      nfs.copyFile(path.join(tmp(), 'dir-link'), path.join(tmp(), 'out')),
      'AWM-FS-005',
    );
    expect(linkError.details.reason).toBe('source-is-link');
    await expectAwmError(
      nfs.copyFile(path.join(tmp(), 'dir'), path.join(tmp(), 'out')),
      'AWM-VAL-001',
    );
    await expectAwmError(
      nfs.copyFile(path.join(tmp(), 'missing'), path.join(tmp(), 'out')),
      'AWM-FS-001',
    );
    expect(fs.existsSync(path.join(tmp(), 'out'))).toBe(false);
  });

  it('refuses to overwrite through a link destination', async () => {
    const source = path.join(tmp(), 'source.txt');
    writeFile(source, 'attack');
    fs.mkdirSync(path.join(tmp(), 'victim'));
    linkDirectory(path.join(tmp(), 'victim'), path.join(tmp(), 'dest-link'));
    const error = await expectAwmError(
      nfs.copyFile(source, path.join(tmp(), 'dest-link'), true),
      'AWM-FS-005',
    );
    expect(error.details.reason).toBe('destination-is-link');
    expect(fs.readdirSync(path.join(tmp(), 'victim'))).toEqual([]);
  });
});

describe('copyDir', () => {
  function buildSource(root: string): void {
    writeFile(path.join(root, 'a.txt'), 'aaa');
    writeFile(path.join(root, 'nested', 'b.txt'), 'bb');
    writeFile(path.join(root, 'nested', 'deeper', 'c.txt'), 'c');
    fs.mkdirSync(path.join(root, 'empty'));
  }

  it('copies a tree and reports files and bytes', async () => {
    const source = path.join(tmp(), 'src');
    const destination = path.join(tmp(), 'out', 'copy');
    buildSource(source);
    const report = await nfs.copyDir(source, destination);
    expect(report).toEqual({ filesCopied: 3, bytesCopied: 6, skipped: [] });
    expect(readFile(path.join(destination, 'nested', 'deeper', 'c.txt'))).toBe('c');
    expect(fs.statSync(path.join(destination, 'empty')).isDirectory()).toBe(true);
  });

  posixIt('creates directories with 0o700 and keeps file modes', async () => {
    const source = path.join(tmp(), 'src');
    buildSource(source);
    fs.chmodSync(path.join(source, 'a.txt'), 0o640);
    await nfs.copyDir(source, path.join(tmp(), 'copy'));
    expect(modeOf(path.join(tmp(), 'copy', 'nested'))).toBe(0o700);
    expect(modeOf(path.join(tmp(), 'copy', 'a.txt'))).toBe(0o640);
  });

  it('passes forward-slash relative paths to the filter and skips rejected entries silently', async () => {
    const source = path.join(tmp(), 'src');
    buildSource(source);
    const seen: Array<[string, DirEntry['type']]> = [];
    const report = await nfs.copyDir(source, path.join(tmp(), 'copy'), {
      filter: (relativePath, entry) => {
        seen.push([relativePath, entry.type]);
        return relativePath !== 'nested/deeper';
      },
    });
    expect(seen).toEqual([
      ['a.txt', 'file'],
      ['empty', 'directory'],
      ['nested', 'directory'],
      ['nested/b.txt', 'file'],
      ['nested/deeper', 'directory'],
    ]);
    expect(report).toEqual({ filesCopied: 2, bytesCopied: 5, skipped: [] });
    expect(fs.existsSync(path.join(tmp(), 'copy', 'nested', 'deeper'))).toBe(false);
  });

  it('reports links as link:<rel> and never copies what they point to', async () => {
    const source = path.join(tmp(), 'src');
    writeFile(path.join(tmp(), 'outside', 'secret.txt'), 'secret');
    writeFile(path.join(source, 'keep.txt'), 'keep');
    fs.mkdirSync(path.join(source, 'sub'));
    linkDirectory(path.join(tmp(), 'outside'), path.join(source, 'sub', 'escape'));
    const report = await nfs.copyDir(source, path.join(tmp(), 'copy'));
    expect(report.skipped).toEqual(['link:sub/escape']);
    expect(report.filesCopied).toBe(1);
    expect(fs.existsSync(path.join(tmp(), 'copy', 'sub', 'escape'))).toBe(false);
  });

  it('keeps existing destination files by default and reports them as exists:<rel>', async () => {
    const source = path.join(tmp(), 'src');
    const destination = path.join(tmp(), 'copy');
    buildSource(source);
    writeFile(path.join(destination, 'nested', 'b.txt'), 'local edit');
    const report = await nfs.copyDir(source, destination);
    expect(report).toEqual({ filesCopied: 2, bytesCopied: 4, skipped: ['exists:nested/b.txt'] });
    expect(readFile(path.join(destination, 'nested', 'b.txt'))).toBe('local edit');
  });

  it('overwrites regular files when noOverwrite is false but never writes through links or over directories', async () => {
    const source = path.join(tmp(), 'src');
    const destination = path.join(tmp(), 'copy');
    buildSource(source);
    writeFile(path.join(destination, 'a.txt'), 'stale');
    fs.mkdirSync(path.join(destination, 'nested', 'b.txt'), { recursive: true }); // directory where a file goes
    writeFile(path.join(destination, 'empty'), 'file where a directory goes');
    const report = await nfs.copyDir(source, destination, { noOverwrite: false });
    expect(readFile(path.join(destination, 'a.txt'))).toBe('aaa');
    expect(report.skipped).toEqual(['exists:empty', 'exists:nested/b.txt']);
    expect(report.filesCopied).toBe(2);
    expect(readFile(path.join(destination, 'empty'))).toBe('file where a directory goes');
  });

  posixIt('reports a link in the destination as exists:<rel> when overwriting', async () => {
    const source = path.join(tmp(), 'src');
    const destination = path.join(tmp(), 'copy');
    writeFile(path.join(source, 'a.txt'), 'new');
    writeFile(path.join(tmp(), 'victim.txt'), 'victim');
    fs.mkdirSync(destination);
    fs.symlinkSync(path.join(tmp(), 'victim.txt'), path.join(destination, 'a.txt'));
    const report = await nfs.copyDir(source, destination, { noOverwrite: false });
    expect(report.skipped).toEqual(['exists:a.txt']);
    expect(readFile(path.join(tmp(), 'victim.txt'))).toBe('victim');
  });

  posixIt('reports special files as other:<rel>', async () => {
    const source = path.join(tmp(), 'src');
    writeFile(path.join(source, 'a.txt'), 'a');
    await withSocketFile(path.join(source, 's.sock'), async () => {
      const report = await nfs.copyDir(source, path.join(tmp(), 'copy'));
      expect(report.skipped).toEqual(['other:s.sock']);
    });
  });

  it('refuses invalid sources and destinations', async () => {
    const source = path.join(tmp(), 'src');
    buildSource(source);
    linkDirectory(source, path.join(tmp(), 'src-link'));
    fs.mkdirSync(path.join(tmp(), 'elsewhere'));
    linkDirectory(path.join(tmp(), 'elsewhere'), path.join(tmp(), 'dest-link'));
    writeFile(path.join(tmp(), 'dest-file'), 'f');

    await expectAwmError(
      nfs.copyDir(path.join(tmp(), 'src-link'), path.join(tmp(), 'o1')),
      'AWM-FS-005',
    );
    await expectAwmError(
      nfs.copyDir(path.join(source, 'a.txt'), path.join(tmp(), 'o2')),
      'AWM-VAL-001',
    );
    await expectAwmError(
      nfs.copyDir(path.join(tmp(), 'missing'), path.join(tmp(), 'o3')),
      'AWM-FS-001',
    );
    await expectAwmError(nfs.copyDir(source, path.join(tmp(), 'dest-link')), 'AWM-FS-005');
    await expectAwmError(nfs.copyDir(source, path.join(tmp(), 'dest-file')), 'AWM-FS-010');
    for (const inside of [source, path.join(source, 'nested'), path.join(source, 'new', 'deep')]) {
      const error = await expectAwmError(nfs.copyDir(source, inside), 'AWM-VAL-001');
      expect(error.details.reason).toBe('destination-inside-source');
    }
    expect(fs.readdirSync(path.join(tmp(), 'elsewhere'))).toEqual([]);
    expect(fs.existsSync(path.join(source, 'new'))).toBe(false);
  });
});

describe('rename', () => {
  it('moves files and directories', async () => {
    writeFile(path.join(tmp(), 'dir', 'f.txt'), 'f');
    await nfs.rename(path.join(tmp(), 'dir'), path.join(tmp(), 'moved'));
    expect(readFile(path.join(tmp(), 'moved', 'f.txt'))).toBe('f');
    expect(fs.existsSync(path.join(tmp(), 'dir'))).toBe(false);
  });

  it('refuses to replace an existing destination with AWM-FS-010', async () => {
    writeFile(path.join(tmp(), 'a.txt'), 'a');
    writeFile(path.join(tmp(), 'b.txt'), 'b');
    const error = await expectAwmError(
      nfs.rename(path.join(tmp(), 'a.txt'), path.join(tmp(), 'b.txt')),
      'AWM-FS-010',
    );
    expect(error.details.reason).toBe('destination-exists');
    expect(readFile(path.join(tmp(), 'a.txt'))).toBe('a');
    expect(readFile(path.join(tmp(), 'b.txt'))).toBe('b');
  });

  it('refuses a destination that is another hard link of the source instead of silently doing nothing', async () => {
    // rename(2) between two names of the same file succeeds without changing anything.
    writeFile(path.join(tmp(), 'a.txt'), 'a');
    fs.linkSync(path.join(tmp(), 'a.txt'), path.join(tmp(), 'b.txt'));
    const error = await expectAwmError(
      nfs.rename(path.join(tmp(), 'a.txt'), path.join(tmp(), 'b.txt')),
      'AWM-FS-010',
    );
    expect(error.details.reason).toBe('destination-exists');
    expect(fs.readdirSync(tmp()).sort()).toEqual(['a.txt', 'b.txt']);
  });

  it('allows a case-only rename of the same entry', async () => {
    writeFile(path.join(tmp(), 'notes.txt'), 'n');
    await nfs.rename(path.join(tmp(), 'notes.txt'), path.join(tmp(), 'Notes.txt'));
    expect(fs.readdirSync(tmp())).toEqual(['Notes.txt']);
  });

  it('maps a missing source to AWM-FS-001', async () => {
    await expectAwmError(
      nfs.rename(path.join(tmp(), 'missing'), path.join(tmp(), 'x')),
      'AWM-FS-001',
    );
  });
});

describe('createDirectoryLink', () => {
  it('creates a symlink on POSIX hosts and a junction on Windows hosts', async () => {
    fs.mkdirSync(path.join(tmp(), 'store'));
    writeFile(path.join(tmp(), 'store', 'x.txt'), 'x');
    const kind = await nfs.createDirectoryLink(path.join(tmp(), 'store'), path.join(tmp(), 'link'));
    expect(kind).toBe(isWindowsHost ? 'junction' : 'symlink');
    expect(fs.lstatSync(path.join(tmp(), 'link')).isSymbolicLink()).toBe(true);
    expect(readFile(path.join(tmp(), 'link', 'x.txt'))).toBe('x');
  });

  it('creates a junction under Windows rules', async () => {
    fs.mkdirSync(path.join(tmp(), 'store'));
    const winFs = new NodeFileSystem({ platform: 'win32' });
    expect(
      await winFs.createDirectoryLink(path.join(tmp(), 'store'), path.join(tmp(), 'junction')),
    ).toBe('junction');
    expect((await winFs.stat(path.join(tmp(), 'junction')))?.type).toBe('directory');
    expect((await winFs.lstat(path.join(tmp(), 'junction')))?.type).toBe('symlink');
  });

  it('validates the target and refuses an existing link path', async () => {
    writeFile(path.join(tmp(), 'file.txt'), 'f');
    fs.mkdirSync(path.join(tmp(), 'store'));
    fs.mkdirSync(path.join(tmp(), 'taken'));
    fs.mkdirSync(path.join(tmp(), 'gone'));
    linkDirectory(path.join(tmp(), 'gone'), path.join(tmp(), 'dangling'));
    fs.rmdirSync(path.join(tmp(), 'gone'));

    await expectAwmError(
      nfs.createDirectoryLink(path.join(tmp(), 'missing'), path.join(tmp(), 'l1')),
      'AWM-FS-001',
    );
    const notDir = await expectAwmError(
      nfs.createDirectoryLink(path.join(tmp(), 'file.txt'), path.join(tmp(), 'l2')),
      'AWM-VAL-001',
    );
    expect(notDir.details.reason).toBe('link-target-not-directory');
    for (const existing of ['taken', 'file.txt', 'dangling']) {
      await expectAwmError(
        nfs.createDirectoryLink(path.join(tmp(), 'store'), path.join(tmp(), existing)),
        'AWM-FS-010',
      );
    }
    await expectAwmError(
      nfs.createDirectoryLink(path.join(tmp(), 'store'), path.join(tmp(), 'no-parent', 'link')),
      'AWM-FS-001',
    );
    expect(fs.readdirSync(path.join(tmp(), 'taken'))).toEqual([]);
  });
});

describe('removeLink', () => {
  it('removes a directory link and keeps the target contents', async () => {
    writeFile(path.join(tmp(), 'store', 'session.jsonl'), 'data');
    linkDirectory(path.join(tmp(), 'store'), path.join(tmp(), 'link'));
    await nfs.removeLink(path.join(tmp(), 'link'));
    expect(fs.existsSync(path.join(tmp(), 'link'))).toBe(false);
    expect(readFile(path.join(tmp(), 'store', 'session.jsonl'))).toBe('data');
  });

  it('removes directory links under Windows rules without touching the target', async () => {
    writeFile(path.join(tmp(), 'store', 'session.jsonl'), 'data');
    linkDirectory(path.join(tmp(), 'store'), path.join(tmp(), 'link'));
    fs.mkdirSync(path.join(tmp(), 'empty-store'));
    linkDirectory(path.join(tmp(), 'empty-store'), path.join(tmp(), 'link-to-empty'));
    const winFs = new NodeFileSystem({ platform: 'win32' });
    await winFs.removeLink(path.join(tmp(), 'link'));
    await winFs.removeLink(path.join(tmp(), 'link-to-empty'));
    expect(fs.readdirSync(tmp()).sort()).toEqual(['empty-store', 'store']);
    expect(readFile(path.join(tmp(), 'store', 'session.jsonl'))).toBe('data');
  });

  it('removes dangling links on every platform rule set', async () => {
    for (const platform of ['linux', 'win32'] as const) {
      fs.mkdirSync(path.join(tmp(), 'gone'));
      linkDirectory(path.join(tmp(), 'gone'), path.join(tmp(), 'dangling'));
      fs.rmdirSync(path.join(tmp(), 'gone'));
      await new NodeFileSystem({ platform }).removeLink(path.join(tmp(), 'dangling'));
      expect(fs.readdirSync(tmp())).toEqual([]);
    }
  });

  posixIt('unlinks file links under Windows rules', async () => {
    writeFile(path.join(tmp(), 'f.txt'), 'f');
    fs.symlinkSync(path.join(tmp(), 'f.txt'), path.join(tmp(), 'f-link'));
    await new NodeFileSystem({ platform: 'win32' }).removeLink(path.join(tmp(), 'f-link'));
    expect(fs.readdirSync(tmp())).toEqual(['f.txt']);
  });

  it('refuses directories and files with AWM-VAL-001 and maps missing paths to AWM-FS-001', async () => {
    writeFile(path.join(tmp(), 'dir', 'keep.txt'), 'keep');
    const error = await expectAwmError(nfs.removeLink(path.join(tmp(), 'dir')), 'AWM-VAL-001');
    expect(error.details.reason).toBe('not-a-link');
    await expectAwmError(nfs.removeLink(path.join(tmp(), 'dir', 'keep.txt')), 'AWM-VAL-001');
    await expectAwmError(nfs.removeLink(path.join(tmp(), 'missing')), 'AWM-FS-001');
    expect(readFile(path.join(tmp(), 'dir', 'keep.txt'))).toBe('keep');
  });
});

describe('removeOwned', () => {
  it('removes files, directory trees and links strictly inside an owned root', async () => {
    const root = path.join(tmp(), 'owned');
    writeFile(path.join(root, 'file.txt'), 'f');
    writeFile(path.join(root, 'tree', 'deep', 'x.txt'), 'x');
    writeFile(path.join(tmp(), 'target', 'keep.txt'), 'keep');
    linkDirectory(path.join(tmp(), 'target'), path.join(root, 'link'));
    const owned = { roots: [root] };

    await nfs.removeOwned(path.join(root, 'file.txt'), owned);
    await nfs.removeOwned(path.join(root, 'tree'), owned);
    await nfs.removeOwned(path.join(root, 'link'), owned);

    expect(fs.readdirSync(root)).toEqual([]);
    expect(readFile(path.join(tmp(), 'target', 'keep.txt'))).toBe('keep');
  });

  it('is idempotent for missing paths and missing parents', async () => {
    const root = path.join(tmp(), 'owned');
    fs.mkdirSync(root);
    await nfs.removeOwned(path.join(root, 'missing.txt'), { roots: [root] });
    await nfs.removeOwned(path.join(root, 'no', 'such', 'dir'), { roots: [root] });
    await nfs.removeOwned(path.join(tmp(), 'not-yet', 'x'), {
      roots: [path.join(tmp(), 'not-yet')],
    });
    expect(fs.readdirSync(tmp())).toEqual(['owned']);
  });

  it('refuses the root itself, paths outside and an empty root list with AWM-FS-004', async () => {
    const root = path.join(tmp(), 'owned');
    writeFile(path.join(root, 'keep.txt'), 'keep');
    writeFile(path.join(tmp(), 'outside.txt'), 'outside');
    for (const [target, roots] of [
      [root, [root]],
      [path.join(tmp(), 'outside.txt'), [root]],
      [path.join(root, 'keep.txt'), []],
    ] as const) {
      const error = await expectAwmError(nfs.removeOwned(target, { roots }), 'AWM-FS-004');
      expect(error.details.reason).toBe('outside-owned-roots');
    }
    expect(readFile(path.join(root, 'keep.txt'))).toBe('keep');
    expect(readFile(path.join(tmp(), 'outside.txt'))).toBe('outside');
  });

  it('accepts a path inside any of several roots', async () => {
    const first = path.join(tmp(), 'first');
    const second = path.join(tmp(), 'second');
    fs.mkdirSync(first);
    writeFile(path.join(second, 'x.txt'), 'x');
    await nfs.removeOwned(path.join(second, 'x.txt'), { roots: [first, second] });
    expect(fs.readdirSync(second)).toEqual([]);
  });

  it('refuses link roots with AWM-FS-005 and the file-system root with AWM-VAL-001', async () => {
    writeFile(path.join(tmp(), 'real', 'x.txt'), 'x');
    linkDirectory(path.join(tmp(), 'real'), path.join(tmp(), 'root-link'));
    const linkError = await expectAwmError(
      nfs.removeOwned(path.join(tmp(), 'root-link', 'x.txt'), {
        roots: [path.join(tmp(), 'root-link')],
      }),
      'AWM-FS-005',
    );
    expect(linkError.details.reason).toBe('owned-root-is-link');
    const fsRoot = path.parse(tmp()).root;
    const rootError = await expectAwmError(
      nfs.removeOwned(path.join(tmp(), 'real', 'x.txt'), { roots: [fsRoot] }),
      'AWM-VAL-001',
    );
    expect(rootError.details.reason).toBe('owned-root-is-filesystem-root');
    expect(readFile(path.join(tmp(), 'real', 'x.txt'))).toBe('x');
  });

  it('refuses the file-system root as a target', async () => {
    const fsRoot = path.parse(tmp()).root;
    await expectAwmError(nfs.removeOwned(fsRoot, { roots: [tmp()] }), 'AWM-FS-004');
  });

  it.runIf(tempVolumeIsCaseInsensitive)(
    'matches roots case-insensitively on case-insensitive volumes',
    async () => {
      const root = path.join(tmp(), 'Owned');
      writeFile(path.join(root, 'x.txt'), 'x');
      await nfs.removeOwned(path.join(tmp(), 'OWNED', 'x.txt'), {
        roots: [path.join(tmp(), 'owned')],
      });
      expect(fs.readdirSync(root)).toEqual([]);
    },
  );
});

describe('chmod', () => {
  posixIt('changes POSIX permission bits', async () => {
    const file = path.join(tmp(), 'f.txt');
    writeFile(file, 'f');
    await nfs.chmod(file, 0o640);
    expect(modeOf(file)).toBe(0o640);
  });

  it('is a no-op under Windows rules but still requires the path to exist', async () => {
    const file = path.join(tmp(), 'f.txt');
    writeFile(file, 'f');
    const before = modeOf(file);
    const winFs = new NodeFileSystem({ platform: 'win32' });
    await winFs.chmod(file, 0o400);
    expect(modeOf(file)).toBe(before);
    await expectAwmError(winFs.chmod(path.join(tmp(), 'missing'), 0o600), 'AWM-FS-001');
    await expectAwmError(nfs.chmod(path.join(tmp(), 'missing'), 0o600), 'AWM-FS-001');
  });
});
