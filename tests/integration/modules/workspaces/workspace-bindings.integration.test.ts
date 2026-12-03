/**
 * Workspace bindings end to end on this machine: the real NodeFileSystem, PathService and git
 * fingerprint reader on real temp directories (created under os.tmpdir() and removed afterwards; the
 * home folder is redirected there). Git layouts are written by hand - git itself is never run.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPlatformAdapter, type PathService } from '../../../../src/adapters/platforms';
import { createLogger, MemoryLogSink } from '../../../../src/core/logger';
import type { AccountRecord } from '../../../../src/domain/account';
import type { WorkspaceDescriptor } from '../../../../src/domain/workspace';
import { NodeFileSystem } from '../../../../src/infrastructure/fs';
import {
  FileGitFingerprintReader,
  RegistryWorkspaceBindingService,
  remoteHashOf,
} from '../../../../src/modules/workspaces';
import {
  createTempDir,
  fixedClock,
  MemoryPresenceStore,
  MemoryRegistryStore,
  sequentialIds,
  type FakeClock,
  type TempDir,
} from '../../../support/fakes';
import {
  isCaseInsensitiveVolume,
  linkDirectory,
  listTree,
  writeLinkedWorktree,
  writeMainCheckout,
  writeText,
} from '../../../unit/modules/workspaces/git-layout';

const T0 = '2026-12-02T12:00:00.000Z';
const CLIENT_A = '00000000-0000-4000-8000-0000000000aa';
const CLIENT_B = '00000000-0000-4000-8000-0000000000bb';
const ORIGIN = 'https://github.com/acme/billing.git';
/** "مشروع-أحمد" (the hamza letter has a distinct NFD spelling). */
const ARABIC_NFC = 'مشروع-أحمد';
const ARABIC_NFD = ARABIC_NFC.normalize('NFD');

function account(id: string, label: string): AccountRecord {
  return {
    id,
    label,
    configDir: { kind: 'custom', path: `/accounts/${label}` },
    rememberIdentity: false,
    managedDirectory: true,
    createdAt: T0,
    updatedAt: T0,
  };
}

function folder(path: string): WorkspaceDescriptor {
  return { kind: 'folder', folders: [path], trusted: true, hasNonFileFolders: false };
}

let tmp: TempDir;
let root: string;
let nfs: NodeFileSystem;
let paths: PathService;
let clock: FakeClock;
let registry: MemoryRegistryStore;
let presence: MemoryPresenceStore;
let service: RegistryWorkspaceBindingService;

beforeEach(async () => {
  tmp = await createTempDir('awm-bindings-it-');
  root = fs.realpathSync.native(tmp.path);
  nfs = new NodeFileSystem();
  paths = createPlatformAdapter({ homeDir: root }).paths;
  clock = fixedClock(T0);
  registry = new MemoryRegistryStore(
    { accounts: [account(CLIENT_A, 'Client A'), account(CLIENT_B, 'Client B')] },
    clock,
  );
  presence = new MemoryPresenceStore();
  const logger = createLogger(new MemoryLogSink());
  service = new RegistryWorkspaceBindingService({
    registry,
    presence,
    fs: nfs,
    paths,
    git: new FileGitFingerprintReader({ fs: nfs, paths, logger }),
    clock,
    ids: sequentialIds(),
    logger,
  });
});

afterEach(async () => {
  service.dispose();
  await tmp.cleanup();
});

function at(...segments: string[]): string {
  return nodePath.join(root, ...segments);
}

async function real(path: string): Promise<string> {
  return (await nfs.realpath(path)).normalize('NFC');
}

describe('folders', () => {
  it('round trip: bound by canonical key, stored only in the registry, nothing written to the folder', async () => {
    const app = at('client-app');
    writeText(nodePath.join(app, 'src', 'index.ts'), 'export {};\n');
    const before = listTree(root);
    const record = await service.assign(folder(app), CLIENT_A);
    expect(record).toMatchObject({
      kind: 'folder',
      path: await real(app),
      displayName: 'client-app',
    });
    expect(await service.resolve(folder(app))).toEqual({
      status: 'bound',
      binding: record,
      via: 'exact',
    });
    await service.touch(record.id);
    await service.changeAccount(record.id, CLIENT_B);
    expect(listTree(root)).toEqual(before);
    expect(listTree(root).some((entry) => entry.split(nodePath.sep).includes('.vscode'))).toBe(
      false,
    );
  });

  it('a symlinked (junction on Windows) spelling resolves to the same key and stores the real path', async () => {
    fs.mkdirSync(at('projects', 'real'), { recursive: true });
    linkDirectory(at('projects', 'real'), at('shortcut'));
    const viaLink = await service.identify(folder(at('shortcut')));
    const direct = await service.identify(folder(at('projects', 'real')));
    expect(viaLink).toEqual(direct);
    const record = await service.assign(folder(at('shortcut')), CLIENT_A);
    expect(record.path).toBe(await real(at('projects', 'real')));
    expect(await service.resolve(folder(at('projects', 'real')))).toMatchObject({
      status: 'bound',
      via: 'exact',
    });
  });

  it('case variants share one key on case-insensitive volumes and differ on case-sensitive ones', async () => {
    fs.mkdirSync(at('CaseApp'));
    const caseInsensitive = isCaseInsensitiveVolume(root);
    const original = await service.identify(folder(at('CaseApp')));
    const variant = await service.identify(folder(at('caseapp')));
    if (caseInsensitive) {
      expect(variant).toEqual(original);
      await service.assign(folder(at('CASEAPP')), CLIENT_A);
      expect(await service.resolve(folder(at('caseApp')))).toMatchObject({
        status: 'bound',
        via: 'exact',
      });
    } else {
      expect(variant.bindable && original.bindable && variant.key !== original.key).toBe(true);
    }
  });

  it('Arabic names: NFC and NFD spellings are one workspace, stored in NFC and still found on disk', async () => {
    fs.mkdirSync(at(ARABIC_NFD));
    const nfd = await service.identify(folder(at(ARABIC_NFD)));
    const nfc = await service.identify(folder(at(ARABIC_NFC)));
    expect(nfd).toEqual(nfc);
    const record = await service.assign(folder(at(ARABIC_NFD)), CLIENT_A);
    expect(record.displayName).toBe(ARABIC_NFC);
    expect(record.path).toBe(record.path.normalize('NFC'));
    expect(await service.resolve(folder(at(ARABIC_NFC)))).toMatchObject({
      status: 'bound',
      via: 'exact',
    });
    expect((await service.list(folder(at(ARABIC_NFC))))[0]).toMatchObject({
      pathExists: true,
      isCurrent: true,
    });
  });
});

describe('.code-workspace files', () => {
  it('are keyed by the file, named without the extension, with git facts of their folder', async () => {
    const repo = writeMainCheckout(at('platform'), ORIGIN);
    fs.mkdirSync(at('platform', 'api'));
    fs.mkdirSync(at('platform', 'web'));
    const file = at('platform', 'platform.code-workspace');
    writeText(file, '{"folders":[{"path":"api"},{"path":"web"}]}\n');
    const descriptor: WorkspaceDescriptor = {
      kind: 'workspace-file',
      folders: [at('platform', 'api'), at('platform', 'web')],
      workspaceFile: file,
      name: 'platform (Workspace)',
      trusted: true,
      hasNonFileFolders: false,
    };
    const record = await service.assign(descriptor, CLIENT_B);
    expect(record.workspaceKey.startsWith('workspace:')).toBe(true);
    expect(record).toMatchObject({
      kind: 'workspace-file',
      displayName: 'platform',
      path: await real(file),
    });
    expect(record.git).toEqual({
      kind: 'main',
      commonDir: await real(repo.gitDir),
      remoteHash: remoteHashOf(ORIGIN),
    });
    expect(await service.resolve(descriptor)).toMatchObject({ status: 'bound', via: 'exact' });
    expect(await service.resolve(folder(at('platform')))).toEqual({ status: 'unbound' });
  });
});

describe('git worktrees (hand-written layouts)', () => {
  it('a linked worktree inherits the repository binding only when allowed', async () => {
    const main = writeMainCheckout(at('billing'), ORIGIN);
    const wt = writeLinkedWorktree(main.gitDir, at('billing-hotfix'), 'billing-hotfix');
    const record = await service.assign(folder(main.folder), CLIENT_A, { applyToWorktrees: true });
    expect(record.git).toEqual({
      kind: 'main',
      commonDir: await real(main.gitDir),
      remoteHash: remoteHashOf(ORIGIN),
    });
    expect(await service.resolve(folder(wt.folder))).toEqual({
      status: 'bound',
      binding: record,
      via: 'worktree',
    });

    await service.assign(folder(main.folder), CLIENT_A, { applyToWorktrees: false });
    expect(await service.resolve(folder(wt.folder))).toEqual({ status: 'unbound' });
  });

  it('relative worktree pointers (worktree.useRelativePaths) work the same way', async () => {
    const main = writeMainCheckout(at('repos', 'api'));
    const wt = writeLinkedWorktree(main.gitDir, at('trees', 'api-feature'), 'api-feature', {
      relative: true,
    });
    await service.assign(folder(main.folder), CLIENT_B, { applyToWorktrees: true });
    expect(await service.resolve(folder(wt.folder))).toMatchObject({
      status: 'bound',
      via: 'worktree',
    });
  });

  it('worktrees of another repository do not inherit', async () => {
    const billing = writeMainCheckout(at('billing'), ORIGIN);
    const other = writeMainCheckout(at('other'), 'https://github.com/acme/other.git');
    const wt = writeLinkedWorktree(other.gitDir, at('other-wt'), 'other-wt');
    await service.assign(folder(billing.folder), CLIENT_A, { applyToWorktrees: true });
    expect(await service.resolve(folder(wt.folder))).toEqual({ status: 'unbound' });
  });

  it('an explicit binding of the worktree wins over inheritance', async () => {
    const main = writeMainCheckout(at('billing'), ORIGIN);
    const wt = writeLinkedWorktree(main.gitDir, at('billing-wt'), 'billing-wt');
    await service.assign(folder(main.folder), CLIENT_A, { applyToWorktrees: true });
    const own = await service.assign(folder(wt.folder), CLIENT_B);
    expect(own.git).toMatchObject({ kind: 'worktree', commonDir: await real(main.gitDir) });
    expect(await service.resolve(folder(wt.folder))).toEqual({
      status: 'bound',
      binding: own,
      via: 'exact',
    });
  });
});

describe('moved and renamed workspaces', () => {
  it('a moved repository is suggested by its remote, relinked, and found under the new key', async () => {
    const main = writeMainCheckout(at('old-place', 'billing'), ORIGIN);
    const record = await service.assign(folder(main.folder), CLIENT_B);
    fs.mkdirSync(at('new-place'));
    fs.renameSync(main.folder, at('new-place', 'billing-v2'));
    const moved = at('new-place', 'billing-v2');
    expect(await service.resolve(folder(moved))).toEqual({
      status: 'possibly-moved',
      candidates: [record],
    });

    const relinked = await service.relink(record.id, folder(moved));
    expect(relinked).toMatchObject({
      id: record.id,
      accountId: CLIENT_B,
      displayName: 'billing-v2',
    });
    expect(relinked.git?.commonDir).toBe(await real(nodePath.join(moved, '.git')));
    expect(await service.resolve(folder(moved))).toMatchObject({ status: 'bound', via: 'exact' });
    expect((await registry.read()).bindings).toHaveLength(1);
    expect((await service.list())[0]).toMatchObject({ pathExists: true });
  });

  it('without git, a folder moved under the same name is suggested; a renamed one is not', async () => {
    fs.mkdirSync(at('a', 'notes'), { recursive: true });
    const record = await service.assign(folder(at('a', 'notes')), CLIENT_A);
    fs.mkdirSync(at('b'));
    fs.renameSync(at('a', 'notes'), at('b', 'notes'));
    expect(await service.resolve(folder(at('b', 'notes')))).toEqual({
      status: 'possibly-moved',
      candidates: [record],
    });
    fs.renameSync(at('b', 'notes'), at('b', 'journal'));
    expect(await service.resolve(folder(at('b', 'journal')))).toEqual({ status: 'unbound' });
    expect((await service.list())[0]).toMatchObject({
      pathExists: false,
      accountLabel: 'Client A',
    });
  });

  it('relink refuses a workspace that already has its own binding', async () => {
    fs.mkdirSync(at('x'));
    fs.mkdirSync(at('y'));
    const x = await service.assign(folder(at('x')), CLIENT_A);
    await service.assign(folder(at('y')), CLIENT_B);
    await expect(service.relink(x.id, folder(at('y')))).rejects.toMatchObject({
      code: 'AWM-CFG-010',
      details: { reason: 'already-bound' },
    });
  });
});

describe('several windows', () => {
  it('counts other live windows showing the same workspace', async () => {
    fs.mkdirSync(at('shared'));
    const record = await service.assign(folder(at('shared')), CLIENT_A);
    await presence.publish({
      windowId: 'this',
      pid: 1,
      workspaceKey: record.workspaceKey,
      appliedTargets: [],
      updatedAt: T0,
    });
    presence.records.set('other', {
      windowId: 'other',
      pid: 2,
      workspaceKey: record.workspaceKey,
      appliedTargets: ['terminal'],
      updatedAt: T0,
    });
    expect((await service.list(folder(at('shared'))))[0]).toMatchObject({
      isCurrent: true,
      otherWindows: 1,
    });
  });

  it('a binding made in another window resolves here and fires onDidChange', async () => {
    fs.mkdirSync(at('app'));
    const key = await service.identify(folder(at('app')));
    if (!key.bindable) throw new Error('expected a bindable workspace');
    let changes = 0;
    service.onDidChange(() => {
      changes += 1;
    });
    registry.externalChange((doc) => ({
      ...doc,
      bindings: [
        {
          id: 'from-other-window',
          workspaceKey: key.key,
          kind: 'folder',
          path: key.path,
          displayName: key.displayName,
          accountId: CLIENT_B,
          applyToWorktrees: false,
          createdAt: T0,
          updatedAt: T0,
        },
      ],
    }));
    expect(changes).toBe(1);
    expect(await service.resolve(folder(at('app')))).toMatchObject({
      status: 'bound',
      binding: { id: 'from-other-window', accountId: CLIENT_B },
    });
  });
});
