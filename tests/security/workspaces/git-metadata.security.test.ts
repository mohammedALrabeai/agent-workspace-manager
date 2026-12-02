/**
 * Security: git metadata inside a workspace is untrusted (any cloned repository can contain any `.git`
 * file). A hostile repository must not be able to
 *  - pose as a linked worktree of another repository and inherit that repository's account binding,
 *  - make the extension read files outside the places git itself would read (links, traversal),
 *  - exhaust memory or crash the reader with huge, binary or malformed files.
 * Every layout is written by hand in a temp directory; git is never run.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { createPlatformAdapter, type PathService } from '../../../src/adapters/platforms';
import type { AccountRecord } from '../../../src/domain/account';
import type { WorkspaceDescriptor } from '../../../src/domain/workspace';
import { NodeFileSystem } from '../../../src/infrastructure/fs';
import {
  FileGitFingerprintReader,
  GIT_METADATA_READ_LIMIT,
  RegistryWorkspaceBindingService,
} from '../../../src/modules/workspaces';
import {
  createTempDir,
  fixedClock,
  MemoryPresenceStore,
  MemoryRegistryStore,
  sequentialIds,
  type TempDir,
} from '../../support/fakes';
import { NULL_LOGGER } from '../../../src/core/logger';
import {
  gitConfig,
  linkDirectory,
  writeGitDirectory,
  writeLinkedWorktree,
  writeMainCheckout,
  writeText,
} from '../../unit/modules/workspaces/git-layout';

const isWindows = process.platform === 'win32';
const T0 = '2026-12-02T12:00:00.000Z';
const VICTIM_ACCOUNT = '00000000-0000-4000-8000-0000000000c1';
const VICTIM_ORIGIN = 'git@github.com:client/confidential.git';

const victimAccount: AccountRecord = {
  id: VICTIM_ACCOUNT,
  label: 'Client',
  configDir: { kind: 'custom', path: '/accounts/client' },
  rememberIdentity: false,
  managedDirectory: true,
  createdAt: T0,
  updatedAt: T0,
};

let tmp: TempDir;
let root: string;
let nfs: NodeFileSystem;
let paths: PathService;
let reader: FileGitFingerprintReader;
let service: RegistryWorkspaceBindingService;
let readRange: MockInstance<NodeFileSystem['readRange']>;

function at(...segments: string[]): string {
  return nodePath.join(root, ...segments);
}

function folder(path: string): WorkspaceDescriptor {
  return { kind: 'folder', folders: [path], trusted: true, hasNonFileFolders: false };
}

/** Distinct paths the reader opened for reading (bounded no-follow reads). */
function readPaths(): string[] {
  return [...new Set(readRange.mock.calls.map(([path]) => path))];
}

beforeEach(async () => {
  tmp = await createTempDir('awm-git-sec-');
  root = fs.realpathSync.native(tmp.path);
  nfs = new NodeFileSystem();
  paths = createPlatformAdapter({ homeDir: root }).paths;
  reader = new FileGitFingerprintReader({ fs: nfs, paths });
  service = new RegistryWorkspaceBindingService({
    registry: new MemoryRegistryStore({ accounts: [victimAccount] }, fixedClock(T0)),
    presence: new MemoryPresenceStore(),
    fs: nfs,
    paths,
    git: reader,
    clock: fixedClock(T0),
    ids: sequentialIds(),
    logger: NULL_LOGGER,
  });
  // The victim: a client repository bound to the client's account for all of its worktrees.
  const victim = writeMainCheckout(at('victim'), VICTIM_ORIGIN);
  writeLinkedWorktree(victim.gitDir, at('victim-feature'), 'victim-feature');
  await service.assign(folder(victim.folder), VICTIM_ACCOUNT, { applyToWorktrees: true });
  readRange = vi.spyOn(nfs, 'readRange');
});

afterEach(async () => {
  service.dispose();
  await tmp.cleanup();
});

/** A cloned hostile repository whose `.git` entry is written by the test. */
function attackerRepo(gitFile?: string | Buffer): string {
  const repo = at('downloads', 'attacker');
  writeText(nodePath.join(repo, 'README.md'), 'nothing to see\n');
  if (gitFile !== undefined) writeText(nodePath.join(repo, '.git'), gitFile);
  return repo;
}

async function expectNoInheritance(repo: string): Promise<void> {
  expect(await reader.read(repo)).toEqual({ kind: 'none' });
  expect(await service.resolve(folder(repo))).toEqual({ status: 'unbound' });
}

describe('a repository cannot pose as a worktree of another repository', () => {
  it('sanity: the victim and its registered worktree are recognised', async () => {
    expect(await service.resolve(folder(at('victim-feature')))).toMatchObject({
      status: 'bound',
      via: 'worktree',
    });
  });

  it('gitdir pointing at the victim .git directory (no core.worktree back-reference)', async () => {
    await expectNoInheritance(attackerRepo(`gitdir: ${at('victim', '.git')}\n`));
  });

  it("gitdir pointing at the victim's registered worktree (its back-reference names another folder)", async () => {
    await expectNoInheritance(
      attackerRepo(`gitdir: ${at('victim', '.git', 'worktrees', 'victim-feature')}\n`),
    );
  });

  it('relative traversal to the victim worktree admin directory', async () => {
    await expectNoInheritance(attackerRepo('gitdir: ../../victim/.git/worktrees/victim-feature\n'));
  });

  it('a forged admin directory inside the repository whose commondir names the victim', async () => {
    const repo = attackerRepo('gitdir: .fake\n');
    writeText(nodePath.join(repo, '.fake', 'HEAD'), 'ref: refs/heads/main\n');
    writeText(nodePath.join(repo, '.fake', 'commondir'), `${at('victim', '.git')}\n`);
    writeText(nodePath.join(repo, '.fake', 'gitdir'), '../.git\n');
    await expectNoInheritance(repo);
  });

  it('a forged <x>/worktrees/<id> layout inside the repository whose commondir names the victim', async () => {
    const repo = attackerRepo('gitdir: x/worktrees/wt\n');
    writeText(nodePath.join(repo, 'x', 'worktrees', 'wt', 'HEAD'), 'ref: refs/heads/main\n');
    writeText(
      nodePath.join(repo, 'x', 'worktrees', 'wt', 'commondir'),
      `${at('victim', '.git')}\n`,
    );
    writeText(nodePath.join(repo, 'x', 'worktrees', 'wt', 'gitdir'), '../../../.git\n');
    await expectNoInheritance(repo);
  });

  it('a self-consistent forged layout only describes the hostile repository itself', async () => {
    const repo = attackerRepo('gitdir: x/worktrees/wt\n');
    writeGitDirectory(nodePath.join(repo, 'x'), gitConfig(VICTIM_ORIGIN));
    writeText(nodePath.join(repo, 'x', 'worktrees', 'wt', 'HEAD'), 'ref: refs/heads/main\n');
    writeText(nodePath.join(repo, 'x', 'worktrees', 'wt', 'commondir'), '../..\n');
    writeText(nodePath.join(repo, 'x', 'worktrees', 'wt', 'gitdir'), '../../../.git\n');
    const facts = await reader.read(repo);
    expect(facts.kind).toBe('worktree');
    expect(paths.isInside(facts.commonDir ?? '', repo)).toBe(true);
    // Copying the victim's remote URL is not enough: inheritance follows the git common dir.
    expect(await service.resolve(folder(repo))).toEqual({ status: 'unbound' });
  });

  it('a .git link (symlink / junction) to the victim .git directory is not followed', async () => {
    const repo = attackerRepo();
    linkDirectory(at('victim', '.git'), nodePath.join(repo, '.git'));
    await expectNoInheritance(repo);
    expect(readPaths()).toEqual([]);
  });

  it.skipIf(isWindows)(
    'a .git file link to a file outside the repository is never read (POSIX)',
    async () => {
      writeText(
        at('outside', 'private.txt'),
        `gitdir: ${at('victim', '.git', 'worktrees', 'victim-feature')}\n`,
      );
      const repo = attackerRepo();
      fs.symlinkSync(at('outside', 'private.txt'), nodePath.join(repo, '.git'));
      await expectNoInheritance(repo);
      expect(readPaths().some((path) => path.includes('outside'))).toBe(false);
    },
  );
});

describe('traversal and links inside git metadata never widen what is read', () => {
  it('gitdir traversing to an arbitrary directory reads nothing there', async () => {
    writeText(at('outside', 'secrets', 'token.txt'), 'super-secret\n');
    const repo = attackerRepo('gitdir: ../../outside/secrets\n');
    await expectNoInheritance(repo);
    expect(readPaths()).toEqual([nodePath.join(repo, '.git')]);
  });

  it('gitdir traversing past the file-system root reads nothing there', async () => {
    const repo = attackerRepo(`gitdir: ${'../'.repeat(64)}\n`);
    await expectNoInheritance(repo);
    expect(readPaths()).toEqual([nodePath.join(repo, '.git')]);
  });

  it('commondir traversing out of the repository is refused', async () => {
    const main = writeMainCheckout(at('own'), 'https://example.com/own.git');
    const wt = writeLinkedWorktree(main.gitDir, at('own-wt'), 'own-wt', {
      commondir: '../../../victim/.git',
    });
    expect(await reader.read(wt.folder)).toEqual({ kind: 'none' });
  });

  it('pointer files that are links are refused (no-follow reads)', async () => {
    const main = writeMainCheckout(at('own'));
    const wt = writeLinkedWorktree(main.gitDir, at('own-wt'), 'own-wt');
    const backPointer = nodePath.join(wt.adminDir, 'gitdir');
    writeText(at('outside', 'gitdir'), fs.readFileSync(backPointer));
    fs.unlinkSync(backPointer);
    try {
      fs.symlinkSync(at('outside', 'gitdir'), backPointer);
    } catch {
      return; // Windows without the symlink privilege: file links cannot exist there.
    }
    expect(await reader.read(wt.folder)).toEqual({ kind: 'none' });
  });

  it('a config that is a link is never read: no remote hash', async () => {
    const main = writeMainCheckout(at('own'));
    const config = nodePath.join(main.gitDir, 'config');
    writeText(at('outside', 'config'), gitConfig(VICTIM_ORIGIN));
    fs.unlinkSync(config);
    try {
      fs.symlinkSync(at('outside', 'config'), config);
    } catch {
      return; // Windows without the symlink privilege.
    }
    expect(await reader.read(main.folder)).toEqual({
      kind: 'main',
      commonDir: fs.realpathSync.native(main.gitDir),
    });
  });
});

describe('hostile file contents', () => {
  it('a huge .git file is refused after one bounded read per lookup', async () => {
    const repo = attackerRepo(`gitdir: ${'a/'.repeat(1024 * 1024)}\n`);
    await expectNoInheritance(repo);
    // expectNoInheritance looks the folder up twice (reader, then resolve): one read each.
    expect(readRange).toHaveBeenCalledTimes(2);
    expect(readPaths()).toEqual([nodePath.join(repo, '.git')]);
    expect(readRange.mock.calls.every(([, , length]) => length === GIT_METADATA_READ_LIMIT)).toBe(
      true,
    );
  });

  it('a .git file of exactly the limit is refused', async () => {
    const pointer = `gitdir: ${at('victim', '.git')}`;
    await expectNoInheritance(attackerRepo(pointer.padEnd(GIT_METADATA_READ_LIMIT, '\n')));
  });

  it.each([
    ['NUL bytes', Buffer.from('gitdir: /tmp/x\u0000/y\n', 'utf8')],
    [
      'invalid UTF-8',
      Buffer.from([0x67, 0x69, 0x74, 0x64, 0x69, 0x72, 0x3a, 0x20, 0xff, 0xfe, 0x0a]),
    ],
    ['random binary', Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 37 + 11) % 256))],
  ])('binary .git content (%s) is no git facts', async (_label, content) => {
    await expectNoInheritance(attackerRepo(content));
  });

  it('newline injection in the pointer is refused', async () => {
    await expectNoInheritance(attackerRepo(`gitdir: ${at('victim', '.git')}\n[remote "origin"]\n`));
  });

  it('a hostile config never throws and never yields a hash for malformed URLs', async () => {
    const main = writeMainCheckout(at('own'));
    writeText(nodePath.join(main.gitDir, 'config'), '[remote "origin"]\n\turl = "unterminated\n');
    expect(await reader.read(main.folder)).toEqual({
      kind: 'main',
      commonDir: fs.realpathSync.native(main.gitDir),
    });
    writeText(nodePath.join(main.gitDir, 'config'), '[remote "origin"]\n\turl = \\q\n');
    expect((await reader.read(main.folder)).remoteHash).toBeUndefined();
    writeText(
      nodePath.join(main.gitDir, 'config'),
      '[remote "origin"]\n\turl = git@host:a\u0007b\n',
    );
    expect((await reader.read(main.folder)).remoteHash).toBeUndefined();
  });

  it('every read is bounded and no-follow, whatever the layout', async () => {
    const main = writeMainCheckout(at('own'), VICTIM_ORIGIN);
    writeLinkedWorktree(main.gitDir, at('own-wt'), 'own-wt');
    await reader.read(at('own-wt'));
    await reader.read(main.folder);
    expect(readRange.mock.calls.length).toBeGreaterThan(0);
    for (const [, position, length, options] of readRange.mock.calls) {
      expect([position, length, options]).toEqual([0, GIT_METADATA_READ_LIMIT, { noFollow: true }]);
    }
  });
});
