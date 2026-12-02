/**
 * FileGitFingerprintReader on hand-written git layouts (no git process): real temp directories with the
 * real NodeFileSystem, plus Windows path rules through an in-memory file system.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createPathService,
  createPlatformAdapter,
  type PathService,
} from '../../../../src/adapters/platforms';
import { AwmError } from '../../../../src/core/errors';
import { createLogger, MemoryLogSink } from '../../../../src/core/logger';
import { NodeFileSystem } from '../../../../src/infrastructure/fs';
import {
  FileGitFingerprintReader,
  GIT_METADATA_READ_LIMIT,
  parseGitFile,
  pointerValue,
  resolvePointer,
} from '../../../../src/modules/workspaces/git-fingerprint';
import { remoteHashOf } from '../../../../src/modules/workspaces/remote-url';
import { createTempDir, type TempDir } from '../../../support/fakes';
import {
  gitConfig,
  linkDirectory,
  writeGitDirectory,
  writeLinkedWorktree,
  writeMainCheckout,
  writeSeparateGitDir,
  writeText,
} from './git-layout';
import { MemoryGitFs } from './memory-git-fs';

const isWindows = process.platform === 'win32';
const ORIGIN = 'git@github.com:acme/app.git';

let tmp: TempDir;
let root: string;
let nfs: NodeFileSystem;
let sink: MemoryLogSink;
let reader: FileGitFingerprintReader;

beforeEach(async () => {
  tmp = await createTempDir('awm-git-unit-');
  root = fs.realpathSync.native(tmp.path);
  nfs = new NodeFileSystem();
  sink = new MemoryLogSink();
  reader = new FileGitFingerprintReader({
    fs: nfs,
    paths: createPlatformAdapter({ homeDir: root }).paths,
    logger: createLogger(sink),
  });
});

afterEach(async () => {
  await tmp.cleanup();
});

function at(...segments: string[]): string {
  return nodePath.join(root, ...segments);
}

async function real(path: string): Promise<string> {
  return (await nfs.realpath(path)).normalize('NFC');
}

describe('parseGitFile / pointerValue', () => {
  it('reads "gitdir: <path>" and ignores trailing CR/LF like git', () => {
    expect(parseGitFile('gitdir: /r/.git/worktrees/a\n')).toBe('/r/.git/worktrees/a');
    expect(parseGitFile('gitdir: C:/r/.git/worktrees/a\r\n')).toBe('C:/r/.git/worktrees/a');
    expect(parseGitFile('gitdir: ../main/.git/worktrees/a')).toBe('../main/.git/worktrees/a');
    expect(parseGitFile('gitdir: /path with trailing space \n')).toBe('/path with trailing space ');
  });

  it.each([
    ['no prefix', '/r/.git\n'],
    ['prefix without the space git requires', 'gitdir:/r/.git\n'],
    ['an empty path', 'gitdir: \n'],
    ['several lines', 'gitdir: /r/.git\nextra\n'],
    ['control characters', 'gitdir: /r/\u0007.git\n'],
    ['upper-case prefix', 'GITDIR: /r/.git\n'],
  ])('rejects %s', (_label, text) => {
    expect(parseGitFile(text)).toBeUndefined();
  });

  it('pointerValue accepts one non-empty line without control characters', () => {
    expect(pointerValue('../..')).toBe('../..');
    expect(pointerValue('')).toBeUndefined();
    expect(pointerValue('a\tb')).toBeUndefined();
    expect(pointerValue('a\u007fb')).toBeUndefined();
  });
});

describe('resolvePointer', () => {
  it('POSIX: absolute pointers stay, relative ones resolve against the base', () => {
    expect(resolvePointer('/w/app', '/r/.git', 'linux')).toBe('/r/.git');
    expect(resolvePointer('/w/app', '../main/.git/worktrees/x', 'darwin')).toBe(
      '/w/main/.git/worktrees/x',
    );
    expect(resolvePointer('/w/app', '//host/share/x', 'linux')).toBe('/host/share/x');
  });

  it('Windows: forward-slash drive paths (as git writes them) and relative paths', () => {
    expect(resolvePointer('C:\\w\\app', 'C:/r/.git/worktrees/x', 'win32')).toBe(
      'C:\\r\\.git\\worktrees\\x',
    );
    expect(resolvePointer('C:\\w\\app', '..\\main\\.git', 'win32')).toBe('C:\\w\\main\\.git');
    expect(resolvePointer('C:\\w\\app', '\\r\\.git', 'win32')).toBe('C:\\r\\.git');
  });

  it('Windows: drive-relative pointers are refused', () => {
    expect(resolvePointer('C:\\w\\app', 'D:repo\\.git', 'win32')).toBeUndefined();
  });

  it('Windows: UNC pointers only on the share of the base, never device paths', () => {
    const base = '\\\\nas\\code\\wt';
    expect(resolvePointer(base, '//NAS/Code/main/.git', 'win32')).toBe('\\\\NAS\\Code\\main\\.git');
    expect(resolvePointer(base, '..\\main\\.git', 'win32')).toBe('\\\\nas\\code\\main\\.git');
    expect(resolvePointer(base, '//attacker.example/share/x', 'win32')).toBeUndefined();
    expect(resolvePointer(base, '//nas/other-share/x', 'win32')).toBeUndefined();
    expect(resolvePointer('C:\\w\\app', '\\\\nas\\code\\x', 'win32')).toBeUndefined();
    expect(resolvePointer('C:\\w\\app', '\\\\.\\pipe\\git', 'win32')).toBeUndefined();
    expect(resolvePointer('C:\\w\\app', '//?/C:/r/.git', 'win32')).toBeUndefined();
    expect(resolvePointer('\\\\.\\pipe\\x', '..\\y', 'win32')).toBeUndefined();
  });
});

describe('FileGitFingerprintReader: no git facts', () => {
  it('a folder without .git, and a missing folder', async () => {
    fs.mkdirSync(at('plain'));
    expect(await reader.read(at('plain'))).toEqual({ kind: 'none' });
    expect(await reader.read(at('missing'))).toEqual({ kind: 'none' });
  });

  it('an incomplete .git directory (no objects/ or refs/)', async () => {
    writeText(at('broken', '.git', 'HEAD'), 'ref: refs/heads/main\n');
    expect(await reader.read(at('broken'))).toEqual({ kind: 'none' });
    fs.mkdirSync(at('broken', '.git', 'objects'));
    expect(await reader.read(at('broken'))).toEqual({ kind: 'none' });
  });

  it('a .git directory without HEAD', async () => {
    writeGitDirectory(at('nohead', '.git'));
    fs.unlinkSync(at('nohead', '.git', 'HEAD'));
    expect(await reader.read(at('nohead'))).toEqual({ kind: 'none' });
  });

  it('an empty or unparsable .git file', async () => {
    writeText(at('empty', '.git'), '');
    expect(await reader.read(at('empty'))).toEqual({ kind: 'none' });
    writeText(at('junk', '.git'), 'not a gitfile\n');
    expect(await reader.read(at('junk'))).toEqual({ kind: 'none' });
  });

  it('a gitfile pointing at nothing, or at a file', async () => {
    writeText(at('dangling', '.git'), `gitdir: ${at('nowhere')}\n`);
    expect(await reader.read(at('dangling'))).toEqual({ kind: 'none' });
    writeText(at('target.txt'), 'x');
    writeText(at('tofile', '.git'), `gitdir: ${at('target.txt')}\n`);
    expect(await reader.read(at('tofile'))).toEqual({ kind: 'none' });
  });

  it('refuses relative folders as invalid input', async () => {
    await expect(reader.read('relative/folder')).rejects.toMatchObject({ code: 'AWM-VAL-001' });
  });

  it('never throws for I/O failures: logs the code and reports no facts', async () => {
    writeMainCheckout(at('app'), ORIGIN);
    vi.spyOn(nfs, 'lstat').mockRejectedValueOnce(new AwmError('AWM-PERM-001'));
    expect(await reader.read(at('app'))).toEqual({ kind: 'none' });
    expect(sink.lines.some((l) => l.line.includes('AWM-PERM-001'))).toBe(true);
  });

  it('surfaces non-"missing" realpath failures as no facts as well', async () => {
    const { folder } = writeLinkedWorktree(writeMainCheckout(at('main')).gitDir, at('wt'), 'wt');
    vi.spyOn(nfs, 'realpath').mockImplementation(async (path) => {
      if (path.includes('worktrees')) throw new AwmError('AWM-FS-006');
      return fs.realpathSync.native(path);
    });
    expect(await reader.read(folder)).toEqual({ kind: 'none' });
  });
});

describe('FileGitFingerprintReader: main checkouts', () => {
  it('reports the real .git directory and the origin hash', async () => {
    const { folder, gitDir } = writeMainCheckout(at('app'), ORIGIN);
    expect(await reader.read(folder)).toEqual({
      kind: 'main',
      commonDir: await real(gitDir),
      remoteHash: remoteHashOf(ORIGIN),
    });
  });

  it('has no remote hash without an origin, without a config, or with a malformed config', async () => {
    const { folder, gitDir } = writeMainCheckout(at('local'));
    expect(await reader.read(folder)).toEqual({ kind: 'main', commonDir: await real(gitDir) });
    writeText(
      nodePath.join(gitDir, 'config'),
      gitConfig(undefined, '[remote "upstream"]\n\turl = x\n'),
    );
    expect((await reader.read(folder)).remoteHash).toBeUndefined();
    writeText(nodePath.join(gitDir, 'config'), '[remote "origin"\nurl = broken');
    expect(await reader.read(folder)).toEqual({ kind: 'main', commonDir: await real(gitDir) });
    fs.unlinkSync(nodePath.join(gitDir, 'config'));
    expect(await reader.read(folder)).toEqual({ kind: 'main', commonDir: await real(gitDir) });
  });

  it('uses the first origin url (the fetch url)', async () => {
    const { folder, gitDir } = writeMainCheckout(at('multi'));
    writeText(
      nodePath.join(gitDir, 'config'),
      '[remote "origin"]\n\turl = git@a.example:x/one.git\n\turl = git@b.example:x/two.git\n',
    );
    expect((await reader.read(folder)).remoteHash).toBe(remoteHashOf('git@a.example:x/one.git'));
  });

  it('resolves a folder reached through a link to its real .git directory', async () => {
    const { gitDir } = writeMainCheckout(at('real-app'), ORIGIN);
    linkDirectory(at('real-app'), at('alias'));
    expect(await reader.read(at('alias'))).toMatchObject({
      kind: 'main',
      commonDir: await real(gitDir),
    });
  });

  it('follows a .git link that stays inside the folder', async () => {
    fs.mkdirSync(at('linked'));
    writeGitDirectory(at('linked', '.repository'), gitConfig(ORIGIN));
    linkDirectory(at('linked', '.repository'), at('linked', '.git'));
    expect(await reader.read(at('linked'))).toEqual({
      kind: 'main',
      commonDir: await real(at('linked', '.repository')),
      remoteHash: remoteHashOf(ORIGIN),
    });
  });

  it('ignores a .git link to the folder itself and a dangling .git link', async () => {
    fs.mkdirSync(at('self'));
    linkDirectory(at('self'), at('self', '.git'));
    expect(await reader.read(at('self'))).toEqual({ kind: 'none' });
    fs.mkdirSync(at('dangling'));
    linkDirectory(at('dangling', 'gone'), at('dangling', '.git'));
    expect(await reader.read(at('dangling'))).toEqual({ kind: 'none' });
  });
});

describe('FileGitFingerprintReader: linked worktrees', () => {
  it('absolute pointers: the main repository is the common dir', async () => {
    const main = writeMainCheckout(at('main'), ORIGIN);
    const { folder } = writeLinkedWorktree(main.gitDir, at('wt-feature'), 'wt-feature');
    expect(await reader.read(folder)).toEqual({
      kind: 'worktree',
      commonDir: await real(main.gitDir),
      remoteHash: remoteHashOf(ORIGIN),
    });
  });

  it('relative pointers (worktree.useRelativePaths)', async () => {
    const main = writeMainCheckout(at('main'), ORIGIN);
    const { folder } = writeLinkedWorktree(main.gitDir, at('wt-rel'), 'wt-rel', { relative: true });
    expect(await reader.read(folder)).toMatchObject({
      kind: 'worktree',
      commonDir: await real(main.gitDir),
    });
  });

  it('pointers spelled through linked directories still match', async () => {
    const main = writeMainCheckout(at('repos', 'main'), ORIGIN);
    linkDirectory(at('repos'), at('repos-link'));
    fs.mkdirSync(at('wt'));
    linkDirectory(at('wt'), at('wt-link'));
    const { folder } = writeLinkedWorktree(main.gitDir, at('wt'), 'wt', {
      gitFile: `gitdir: ${at('repos-link', 'main', '.git', 'worktrees', 'wt')}\n`,
      backPointer: at('wt-link', '.git'),
    });
    expect(await reader.read(folder)).toMatchObject({
      kind: 'worktree',
      commonDir: await real(main.gitDir),
    });
  });

  it('without a commondir file the common dir is <admin>/../..', async () => {
    const main = writeMainCheckout(at('main'));
    const { folder } = writeLinkedWorktree(main.gitDir, at('wt'), 'wt', { commondir: null });
    expect(await reader.read(folder)).toEqual({
      kind: 'worktree',
      commonDir: await real(main.gitDir),
    });
  });

  it('an absolute commondir naming the same directory is accepted', async () => {
    const main = writeMainCheckout(at('main'));
    const { folder } = writeLinkedWorktree(main.gitDir, at('wt'), 'wt', { commondir: main.gitDir });
    expect(await reader.read(folder)).toMatchObject({ kind: 'worktree' });
  });

  it.each([
    ['commondir names another repository', { commondir: '../../../other/.git' }],
    ['commondir is empty', { commondir: '' }],
    ['the back-reference names another worktree', { backPointer: '/somewhere/else/.git' }],
    ['the back-reference is empty', { backPointer: '' }],
    ['the admin directory has no HEAD', { withoutHead: true }],
  ] as const)('none when %s', async (_label, options) => {
    writeMainCheckout(at('other'));
    const main = writeMainCheckout(at('main'));
    const { folder } = writeLinkedWorktree(main.gitDir, at('wt'), 'wt', options);
    expect(await reader.read(folder)).toEqual({ kind: 'none' });
  });

  it('none when the back-reference file is missing', async () => {
    const main = writeMainCheckout(at('main'));
    const { folder, adminDir } = writeLinkedWorktree(main.gitDir, at('wt'), 'wt');
    fs.unlinkSync(nodePath.join(adminDir, 'gitdir'));
    expect(await reader.read(folder)).toEqual({ kind: 'none' });
  });

  it('none when the common dir is not a repository', async () => {
    const main = writeMainCheckout(at('main'));
    const { folder } = writeLinkedWorktree(main.gitDir, at('wt'), 'wt');
    fs.rmSync(nodePath.join(main.gitDir, 'objects'), { recursive: true });
    expect(await reader.read(folder)).toEqual({ kind: 'none' });
  });

  it('none when an admin directory with a commondir file is not inside <common dir>/worktrees/', async () => {
    const main = writeMainCheckout(at('main'));
    const admin = nodePath.join(main.gitDir, 'elsewhere', 'wt');
    writeText(nodePath.join(admin, 'HEAD'), 'ref: refs/heads/x\n');
    writeText(nodePath.join(admin, 'commondir'), '../..\n');
    writeText(nodePath.join(admin, 'gitdir'), `${at('wt', '.git')}\n`);
    writeText(at('wt', '.git'), `gitdir: ${admin}\n`);
    expect(await reader.read(at('wt'))).toEqual({ kind: 'none' });
  });

  it.skipIf(isWindows)(
    'a .git file link inside the folder is read like the file itself (POSIX)',
    async () => {
      const main = writeMainCheckout(at('main'), ORIGIN);
      const { folder, adminDir } = writeLinkedWorktree(main.gitDir, at('wt'), 'wt');
      fs.renameSync(nodePath.join(folder, '.git'), nodePath.join(folder, '.gitfile'));
      fs.symlinkSync('.gitfile', nodePath.join(folder, '.git'));
      writeText(nodePath.join(adminDir, 'gitdir'), `${nodePath.join(folder, '.git')}\n`);
      expect(await reader.read(folder)).toMatchObject({
        kind: 'worktree',
        commonDir: await real(main.gitDir),
      });
    },
  );
});

describe('FileGitFingerprintReader: repositories kept elsewhere', () => {
  it('a submodule (core.worktree relative to its git dir) is its own main repository', async () => {
    const superproject = writeMainCheckout(at('super'), ORIGIN);
    const moduleDir = nodePath.join(superproject.gitDir, 'modules', 'lib');
    writeSeparateGitDir(moduleDir, at('super', 'lib'), {
      originUrl: 'https://example.com/lib.git',
    });
    expect(await reader.read(at('super', 'lib'))).toEqual({
      kind: 'main',
      commonDir: await real(moduleDir),
      remoteHash: remoteHashOf('https://example.com/lib.git'),
    });
  });

  it('a --separate-git-dir repository with an absolute core.worktree', async () => {
    const gitDir = at('store', 'app.git');
    writeSeparateGitDir(gitDir, at('app'), { worktree: at('app') });
    expect(await reader.read(at('app'))).toEqual({ kind: 'main', commonDir: await real(gitDir) });
  });

  it('a separate git dir stored in a folder named "worktrees" is still a repository', async () => {
    const gitDir = at('worktrees', 'app.git');
    writeSeparateGitDir(gitDir, at('app'), { originUrl: ORIGIN });
    expect(await reader.read(at('app'))).toEqual({
      kind: 'main',
      commonDir: await real(gitDir),
      remoteHash: remoteHashOf(ORIGIN),
    });
  });

  it('none without core.worktree, or when core.worktree names another folder', async () => {
    writeSeparateGitDir(at('store', 'a.git'), at('a'), { worktree: null });
    expect(await reader.read(at('a'))).toEqual({ kind: 'none' });
    fs.mkdirSync(at('elsewhere'));
    writeSeparateGitDir(at('store', 'b.git'), at('b'), { worktree: at('elsewhere') });
    expect(await reader.read(at('b'))).toEqual({ kind: 'none' });
    writeSeparateGitDir(at('store', 'c.git'), at('c'), { worktree: at('c-missing') });
    expect(await reader.read(at('c'))).toEqual({ kind: 'none' });
  });

  it('none when the gitfile points at a directory that is not a repository', async () => {
    fs.mkdirSync(at('plain-dir'));
    writeText(at('x', '.git'), `gitdir: ${at('plain-dir')}\n`);
    expect(await reader.read(at('x'))).toEqual({ kind: 'none' });
  });
});

describe('FileGitFingerprintReader: bounded, no-follow reads', () => {
  it('every read asks for at most 64 KiB and refuses links', async () => {
    const readRange = vi.spyOn(nfs, 'readRange');
    const main = writeMainCheckout(at('main'), ORIGIN);
    const { folder } = writeLinkedWorktree(main.gitDir, at('wt'), 'wt');
    await reader.read(folder);
    expect(readRange).toHaveBeenCalled();
    for (const [, position, length, options] of readRange.mock.calls) {
      expect(position).toBe(0);
      expect(length).toBeLessThanOrEqual(64 * 1024);
      expect(options).toEqual({ noFollow: true });
    }
  });

  it('a config of 64 KiB or more yields no remote hash; just below the limit still does', async () => {
    const { folder, gitDir } = writeMainCheckout(at('app'));
    const body = gitConfig(ORIGIN);
    const padding = (size: number): string => `#${'x'.repeat(size - body.length - 2)}\n`;
    writeText(nodePath.join(gitDir, 'config'), body + padding(GIT_METADATA_READ_LIMIT - 1));
    expect(fs.statSync(nodePath.join(gitDir, 'config')).size).toBe(GIT_METADATA_READ_LIMIT - 1);
    expect((await reader.read(folder)).remoteHash).toBe(remoteHashOf(ORIGIN));
    writeText(nodePath.join(gitDir, 'config'), body + padding(GIT_METADATA_READ_LIMIT));
    expect(await reader.read(folder)).toEqual({ kind: 'main', commonDir: await real(gitDir) });
  });
});

describe('FileGitFingerprintReader: Windows rules (in-memory file system)', () => {
  function windowsReader(memory: MemoryGitFs): FileGitFingerprintReader {
    const unused = vi.fn(async (): Promise<never> => {
      throw new Error('the reader must not do I/O through the path service');
    });
    const paths: PathService = createPathService({
      platform: { id: 'win32', arch: 'x64', release: 'test' },
      homeDir: 'C:\\Users\\Tester',
      realpath: unused,
      stat: unused,
    });
    return new FileGitFingerprintReader({ fs: memory, paths });
  }

  function windowsRepository(memory: MemoryGitFs, gitDir: string, origin?: string): void {
    memory
      .directory(`${gitDir}\\objects`)
      .directory(`${gitDir}\\refs`)
      .file(`${gitDir}\\HEAD`, 'ref: refs/heads/main\n')
      .file(`${gitDir}\\config`, gitConfig(origin));
  }

  it('a worktree whose pointers use forward slashes and other letter case', async () => {
    const memory = new MemoryGitFs();
    windowsRepository(memory, 'C:\\Repos\\Main\\.git', ORIGIN);
    memory
      .file('C:\\Repos\\Main\\.git\\worktrees\\feature\\HEAD', 'ref: refs/heads/feature\n')
      .file('C:\\Repos\\Main\\.git\\worktrees\\feature\\commondir', '../..\n')
      .file('C:\\Repos\\Main\\.git\\worktrees\\feature\\gitdir', 'c:/repos/feature/.git\n')
      .file('C:\\Repos\\feature\\.git', 'gitdir: C:/Repos/Main/.git/worktrees/feature\n');
    expect(await windowsReader(memory).read('C:\\Repos\\feature')).toEqual({
      kind: 'worktree',
      commonDir: 'C:\\Repos\\Main\\.git',
      remoteHash: remoteHashOf(ORIGIN),
    });
    expect(
      memory.reads.every((read) => read.noFollow && read.length === GIT_METADATA_READ_LIMIT),
    ).toBe(true);
  });

  it('repositories on a UNC share, with worktree pointers on the same share', async () => {
    const memory = new MemoryGitFs();
    windowsRepository(memory, '\\\\nas\\code\\main\\.git');
    memory
      .file('\\\\nas\\code\\main\\.git\\worktrees\\wt\\HEAD', 'ref: refs/heads/wt\n')
      .file('\\\\nas\\code\\main\\.git\\worktrees\\wt\\commondir', '../..\n')
      .file('\\\\nas\\code\\main\\.git\\worktrees\\wt\\gitdir', '//nas/code/wt/.git\n')
      .file('\\\\nas\\code\\wt\\.git', 'gitdir: //nas/code/main/.git/worktrees/wt\n');
    const reader = windowsReader(memory);
    expect(await reader.read('\\\\nas\\code\\main')).toEqual({
      kind: 'main',
      commonDir: '\\\\nas\\code\\main\\.git',
    });
    expect(await reader.read('\\\\nas\\code\\wt')).toEqual({
      kind: 'worktree',
      commonDir: '\\\\nas\\code\\main\\.git',
    });
  });

  it('a pointer to another server is never touched', async () => {
    const memory = new MemoryGitFs();
    memory.file('C:\\w\\app\\.git', 'gitdir: //attacker.example/share/x\n');
    expect(await windowsReader(memory).read('C:\\w\\app')).toEqual({ kind: 'none' });
    expect(memory.touched.some((path) => path.toLowerCase().includes('attacker'))).toBe(false);
  });

  it('device paths and drive-relative pointers are never touched', async () => {
    for (const pointer of ['//./pipe/git', '\\\\?\\C:\\r\\.git', 'D:repo']) {
      const memory = new MemoryGitFs();
      memory.file('C:\\w\\app\\.git', `gitdir: ${pointer}\n`);
      expect(await windowsReader(memory).read('C:\\w\\app')).toEqual({ kind: 'none' });
      expect(memory.touched).toEqual(['C:\\w\\app', 'C:\\w\\app\\.git', 'C:\\w\\app\\.git']);
    }
  });

  it('special .git entries (devices, sockets) mean no facts', async () => {
    const memory = new MemoryGitFs();
    memory.other('C:\\w\\app\\.git');
    expect(await windowsReader(memory).read('C:\\w\\app')).toEqual({ kind: 'none' });
  });

  it('a junction .git inside the folder is followed like a symlink', async () => {
    const memory = new MemoryGitFs();
    windowsRepository(memory, 'C:\\w\\app\\.repo', ORIGIN);
    memory.link('C:\\w\\app\\.git', 'C:\\w\\app\\.repo');
    const lstat = memory.lstat.bind(memory);
    vi.spyOn(memory, 'lstat').mockImplementation(async (path) => {
      const info = await lstat(path);
      return info?.type === 'symlink' ? { ...info, type: 'junction' } : info;
    });
    expect(await windowsReader(memory).read('C:\\w\\app')).toMatchObject({
      kind: 'main',
      commonDir: 'C:\\w\\app\\.repo',
    });
  });

  it('a .git junction leaving the folder is ignored', async () => {
    const memory = new MemoryGitFs();
    windowsRepository(memory, 'C:\\victim\\.git', ORIGIN);
    memory.directory('C:\\w\\app').link('C:\\w\\app\\.git', 'C:\\victim\\.git');
    expect(await windowsReader(memory).read('C:\\w\\app')).toEqual({ kind: 'none' });
  });
});
