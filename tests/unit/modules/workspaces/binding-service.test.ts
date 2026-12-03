/**
 * RegistryWorkspaceBindingService with the shared in-memory registry/presence fakes, a fixed clock,
 * sequential ids, real temp-dir folders (so path existence and canonical keys are real) and a scripted
 * git reader (git facts are covered by the reader's own tests).
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPlatformAdapter, type PathService } from '../../../../src/adapters/platforms';
import { AwmError } from '../../../../src/core/errors';
import { createLogger, MemoryLogSink } from '../../../../src/core/logger';
import type { AccountRecord } from '../../../../src/domain/account';
import type { RegistryDocument } from '../../../../src/domain/registry';
import type {
  GitFingerprint,
  WorkspaceBindingRecord,
  WorkspaceDescriptor,
} from '../../../../src/domain/workspace';
import { NodeFileSystem } from '../../../../src/infrastructure/fs';
import {
  LAST_SEEN_THROTTLE_MS,
  RegistryWorkspaceBindingService,
} from '../../../../src/modules/workspaces/binding-service';
import type { GitFingerprintReader } from '../../../../src/modules/workspaces/types';
import {
  createTempDir,
  fixedClock,
  MemoryPresenceStore,
  MemoryRegistryStore,
  sequentialIds,
  type FakeClock,
  type TempDir,
} from '../../../support/fakes';
import { isCaseInsensitiveVolume, linkDirectory, writeText } from './git-layout';

const T0 = '2026-12-02T12:00:00.000Z';
const ACCOUNT_A = '00000000-0000-4000-8000-00000000000a';
const ACCOUNT_B = '00000000-0000-4000-8000-00000000000b';

class ScriptedGitReader implements GitFingerprintReader {
  readonly facts = new Map<string, GitFingerprint>();
  readonly calls: string[] = [];
  failure: Error | undefined;

  async read(folder: string): Promise<GitFingerprint> {
    this.calls.push(folder);
    if (this.failure !== undefined) throw this.failure;
    return this.facts.get(folder) ?? { kind: 'none' };
  }
}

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

function folderDescriptor(
  path: string,
  overrides: Partial<WorkspaceDescriptor> = {},
): WorkspaceDescriptor {
  return { kind: 'folder', folders: [path], trusted: true, hasNonFileFolders: false, ...overrides };
}

interface Harness {
  readonly service: RegistryWorkspaceBindingService;
  readonly registry: MemoryRegistryStore;
  readonly presence: MemoryPresenceStore;
  readonly clock: FakeClock;
  readonly git: ScriptedGitReader;
  readonly nfs: NodeFileSystem;
  readonly paths: PathService;
  readonly sink: MemoryLogSink;
  readonly changes: { count: number };
}

let tmp: TempDir;
let root: string;
const services: RegistryWorkspaceBindingService[] = [];

beforeEach(async () => {
  tmp = await createTempDir('awm-bindings-unit-');
  root = fs.realpathSync.native(tmp.path);
});

afterEach(async () => {
  for (const service of services.splice(0)) service.dispose();
  await tmp.cleanup();
});

function harness(initial: Partial<RegistryDocument> = {}): Harness {
  const clock = fixedClock(T0);
  const registry = new MemoryRegistryStore(
    { accounts: [account(ACCOUNT_A, 'Client A'), account(ACCOUNT_B, 'Client B')], ...initial },
    clock,
  );
  const presence = new MemoryPresenceStore();
  const git = new ScriptedGitReader();
  const nfs = new NodeFileSystem();
  const paths = createPlatformAdapter({ homeDir: root }).paths;
  const sink = new MemoryLogSink();
  const service = new RegistryWorkspaceBindingService({
    registry,
    presence,
    fs: nfs,
    paths,
    git,
    clock,
    ids: sequentialIds(),
    logger: createLogger(sink),
  });
  services.push(service);
  const changes = { count: 0 };
  service.onDidChange(() => {
    changes.count += 1;
  });
  return { service, registry, presence, clock, git, nfs, paths, sink, changes };
}

/** Creates a folder under the temp root and returns its canonical path. */
function makeFolder(...segments: string[]): string {
  const path = nodePath.join(root, ...segments);
  fs.mkdirSync(path, { recursive: true });
  return fs.realpathSync.native(path).normalize('NFC');
}

async function keyOf(
  h: Harness,
  path: string,
  kind: 'folder' | 'workspace-file' = 'folder',
): Promise<string> {
  const identity = await h.service.identify(
    kind === 'folder'
      ? folderDescriptor(path)
      : { kind, folders: [], workspaceFile: path, trusted: true, hasNonFileFolders: false },
  );
  if (!identity.bindable) throw new Error('not bindable');
  return identity.key;
}

function binding(
  overrides: Partial<WorkspaceBindingRecord> &
    Pick<WorkspaceBindingRecord, 'id' | 'workspaceKey' | 'path'>,
): WorkspaceBindingRecord {
  return {
    kind: 'folder',
    displayName: nodePath.basename(overrides.path),
    accountId: ACCOUNT_A,
    applyToWorktrees: false,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

async function rejection(promise: Promise<unknown>): Promise<AwmError> {
  const outcome = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(outcome).toBeInstanceOf(AwmError);
  return outcome as AwmError;
}

describe('resolve', () => {
  it.each([
    [{ kind: 'empty', folders: [] }, 'empty-window'],
    [{ kind: 'untitled-multi-root', folders: [] }, 'untitled-multi-root'],
    [{ kind: 'folder', folders: ['/remote'], hasNonFileFolders: true }, 'non-file'],
  ] as const)('%o is not bindable (%s)', async (partial, reason) => {
    const h = harness();
    const descriptor: WorkspaceDescriptor = { trusted: true, hasNonFileFolders: false, ...partial };
    expect(await h.service.resolve(descriptor)).toEqual({ status: 'not-bindable', reason });
  });

  it('is unbound without bindings and does not read git facts', async () => {
    const h = harness();
    expect(await h.service.resolve(folderDescriptor(makeFolder('app')))).toEqual({
      status: 'unbound',
    });
    expect(h.git.calls).toEqual([]);
  });

  it('exact key -> bound via exact, also through a symlinked spelling', async () => {
    const h = harness();
    const app = makeFolder('app');
    const record = await h.service.assign(folderDescriptor(app), ACCOUNT_A);
    expect(await h.service.resolve(folderDescriptor(app))).toEqual({
      status: 'bound',
      binding: record,
      via: 'exact',
    });
    linkDirectory(app, nodePath.join(root, 'alias'));
    expect(await h.service.resolve(folderDescriptor(nodePath.join(root, 'alias')))).toMatchObject({
      status: 'bound',
      via: 'exact',
      binding: { id: record.id },
    });
  });

  it('exact key with a removed account -> account-unavailable, never another account', async () => {
    const h = harness();
    const app = makeFolder('app');
    const record = await h.service.assign(folderDescriptor(app), ACCOUNT_B);
    h.registry.externalChange((doc) => ({
      ...doc,
      accounts: doc.accounts.filter((a) => a.id !== ACCOUNT_B),
      preferences: { defaultAccountId: ACCOUNT_A },
    }));
    expect(await h.service.resolve(folderDescriptor(app))).toEqual({
      status: 'account-unavailable',
      binding: record,
    });
  });

  describe('linked worktrees', () => {
    const COMMON = (): string => nodePath.join(root, 'main', '.git');

    async function setup(
      applyToWorktrees: boolean,
    ): Promise<{ h: Harness; wt: string; record: WorkspaceBindingRecord }> {
      const h = harness();
      const main = makeFolder('main');
      makeFolder('main', '.git');
      const wt = makeFolder('wt-feature');
      h.git.facts.set(main, { kind: 'main', commonDir: COMMON(), remoteHash: 'a'.repeat(64) });
      h.git.facts.set(wt, { kind: 'worktree', commonDir: COMMON(), remoteHash: 'a'.repeat(64) });
      const record = await h.service.assign(folderDescriptor(main), ACCOUNT_A, {
        applyToWorktrees,
      });
      return { h, wt, record };
    }

    it('inherit the binding that allows worktrees -> bound via worktree', async () => {
      const { h, wt, record } = await setup(true);
      expect(await h.service.resolve(folderDescriptor(wt))).toEqual({
        status: 'bound',
        binding: record,
        via: 'worktree',
      });
    });

    it('do not inherit when the binding does not allow worktrees', async () => {
      const { h, wt } = await setup(false);
      expect(await h.service.resolve(folderDescriptor(wt))).toEqual({ status: 'unbound' });
    });

    it('report account-unavailable when the inherited account is gone', async () => {
      const { h, wt, record } = await setup(true);
      h.registry.externalChange((doc) => ({ ...doc, accounts: [] }));
      expect(await h.service.resolve(folderDescriptor(wt))).toEqual({
        status: 'account-unavailable',
        binding: record,
      });
    });

    it('only linked worktrees inherit (another main checkout of the same common dir does not)', async () => {
      const { h } = await setup(true);
      const other = makeFolder('other-main');
      h.git.facts.set(other, { kind: 'main', commonDir: COMMON() });
      expect(await h.service.resolve(folderDescriptor(other))).toEqual({ status: 'unbound' });
    });

    it('prefer the main checkout binding, then the most recently updated binding', async () => {
      const { h, wt, record } = await setup(true);
      const sibling = makeFolder('wt-sibling');
      h.git.facts.set(sibling, { kind: 'worktree', commonDir: COMMON() });
      h.clock.advance(60_000);
      await h.service.assign(folderDescriptor(sibling), ACCOUNT_B, { applyToWorktrees: true });
      expect(await h.service.resolve(folderDescriptor(wt))).toMatchObject({
        binding: { id: record.id },
      });

      await h.service.unassign(record.id);
      const third = makeFolder('wt-third');
      h.git.facts.set(third, { kind: 'worktree', commonDir: COMMON() });
      h.clock.advance(60_000);
      const newest = await h.service.assign(folderDescriptor(third), ACCOUNT_A, {
        applyToWorktrees: true,
      });
      expect(await h.service.resolve(folderDescriptor(wt))).toMatchObject({
        status: 'bound',
        via: 'worktree',
        binding: { id: newest.id },
      });
    });

    it('with equal update times the lower binding id wins (deterministic)', async () => {
      const { h, wt, record } = await setup(true);
      await h.service.unassign(record.id);
      const first = makeFolder('wt-1');
      const second = makeFolder('wt-2');
      h.git.facts.set(first, { kind: 'worktree', commonDir: COMMON() });
      h.git.facts.set(second, { kind: 'worktree', commonDir: COMMON() });
      const b2 = await h.service.assign(folderDescriptor(second), ACCOUNT_B, {
        applyToWorktrees: true,
      });
      const b1 = await h.service.assign(folderDescriptor(first), ACCOUNT_A, {
        applyToWorktrees: true,
      });
      expect(b2.id < b1.id).toBe(true);
      expect(await h.service.resolve(folderDescriptor(wt))).toMatchObject({
        binding: { id: b2.id },
      });
    });

    it('a worktree fingerprint without a common dir inherits nothing', async () => {
      const { h, wt } = await setup(true);
      h.git.facts.set(wt, { kind: 'worktree' });
      expect(await h.service.resolve(folderDescriptor(wt))).toEqual({ status: 'unbound' });
    });

    it.runIf(process.platform !== 'linux')(
      'compare common dirs case-insensitively on case-insensitive volumes',
      async () => {
        if (!isCaseInsensitiveVolume(root)) return;
        const { h, wt, record } = await setup(true);
        h.git.facts.set(wt, { kind: 'worktree', commonDir: COMMON().toUpperCase() });
        expect(await h.service.resolve(folderDescriptor(wt))).toMatchObject({
          binding: { id: record.id },
        });
      },
    );
  });

  describe('possibly-moved', () => {
    async function seed(
      h: Harness,
      record: Partial<WorkspaceBindingRecord> & { path: string },
    ): Promise<WorkspaceBindingRecord> {
      const full = binding({
        id: `b-${h.registry.writes}-${record.path.length}`,
        workspaceKey: `folder:${record.path}`,
        ...record,
      });
      await h.registry.update((doc) => ({ ...doc, bindings: [...doc.bindings, full] }));
      return full;
    }

    it('a vanished binding with the same remote hash is a candidate, whatever its name', async () => {
      const h = harness();
      const gone = await seed(h, {
        path: nodePath.join(root, 'old-name'),
        git: { kind: 'main', remoteHash: 'r1' },
      });
      const current = makeFolder('new-name');
      h.git.facts.set(current, {
        kind: 'main',
        commonDir: nodePath.join(current, '.git'),
        remoteHash: 'r1',
      });
      expect(await h.service.resolve(folderDescriptor(current))).toEqual({
        status: 'possibly-moved',
        candidates: [gone],
      });
    });

    it('different remote hashes rule a candidate out even with the same name', async () => {
      const h = harness();
      await seed(h, {
        path: nodePath.join(root, 'gone', 'app'),
        git: { kind: 'main', remoteHash: 'r1' },
      });
      const current = makeFolder('here', 'app');
      h.git.facts.set(current, { kind: 'main', remoteHash: 'r2' });
      expect(await h.service.resolve(folderDescriptor(current))).toEqual({ status: 'unbound' });
    });

    it('the same common dir (no remotes) is a candidate', async () => {
      const h = harness();
      const common = nodePath.join(root, 'main', '.git');
      const gone = await seed(h, {
        path: nodePath.join(root, 'old-wt'),
        git: { kind: 'worktree', commonDir: common },
      });
      const current = makeFolder('new-wt');
      h.git.facts.set(current, { kind: 'worktree', commonDir: common });
      expect(await h.service.resolve(folderDescriptor(current))).toEqual({
        status: 'possibly-moved',
        candidates: [gone],
      });
    });

    it('without git facts the same display name and kind is a candidate', async () => {
      const h = harness();
      const gone = await seed(h, { path: nodePath.join(root, 'before', 'site') });
      await seed(h, { path: nodePath.join(root, 'before', 'other') });
      await seed(h, {
        path: nodePath.join(root, 'w', 'site.code-workspace'),
        kind: 'workspace-file',
        displayName: 'site',
      });
      const current = makeFolder('after', 'site');
      expect(await h.service.resolve(folderDescriptor(current))).toEqual({
        status: 'possibly-moved',
        candidates: [gone],
      });
    });

    it('bindings whose path still exists are not candidates', async () => {
      const h = harness();
      const still = makeFolder('still', 'site');
      await seed(h, { path: still });
      const current = makeFolder('copy', 'site');
      expect(await h.service.resolve(folderDescriptor(current))).toEqual({ status: 'unbound' });
    });

    it('a path that cannot be checked counts as present', async () => {
      const h = harness();
      await seed(h, { path: nodePath.join(root, 'gone', 'site') });
      vi.spyOn(h.nfs, 'exists').mockRejectedValue(new AwmError('AWM-PERM-001'));
      expect(await h.service.resolve(folderDescriptor(makeFolder('site')))).toEqual({
        status: 'unbound',
      });
    });

    it('candidates seen at the same time are ordered by id', async () => {
      const h = harness();
      const z = await seed(h, { id: 'z', path: nodePath.join(root, 'z', 'site'), lastSeenAt: T0 });
      const a = await seed(h, { id: 'a', path: nodePath.join(root, 'a', 'site'), lastSeenAt: T0 });
      const result = await h.service.resolve(folderDescriptor(makeFolder('d', 'site')));
      expect(result).toEqual({ status: 'possibly-moved', candidates: [a, z] });
    });

    it('candidates are ordered by the most recent use', async () => {
      const h = harness();
      const older = await seed(h, {
        path: nodePath.join(root, 'a', 'site'),
        lastSeenAt: '2026-11-01T00:00:00.000Z',
      });
      const newer = await seed(h, {
        path: nodePath.join(root, 'b', 'site'),
        lastSeenAt: '2026-12-01T00:00:00.000Z',
      });
      const never = await seed(h, {
        path: nodePath.join(root, 'c', 'site'),
        updatedAt: '2026-10-01T00:00:00.000Z',
      });
      const result = await h.service.resolve(folderDescriptor(makeFolder('d', 'site')));
      expect(result).toEqual({ status: 'possibly-moved', candidates: [newer, older, never] });
    });
  });

  it('an unusable common dir from a reader is ignored (hints only)', async () => {
    const h = harness();
    await h.service.assign(folderDescriptor(makeFolder('app')), ACCOUNT_A, {
      applyToWorktrees: true,
    });
    const wt = makeFolder('wt');
    h.git.facts.set(wt, { kind: 'worktree', commonDir: 'relative/.git' });
    expect(await h.service.resolve(folderDescriptor(wt))).toEqual({ status: 'unbound' });
    expect(h.sink.lines.some((l) => l.level === 'warn' && l.line.includes('AWM-VAL-001'))).toBe(
      true,
    );
  });

  it('git failures are hints only: resolution continues without git facts', async () => {
    const h = harness();
    const app = makeFolder('app');
    await h.service.assign(folderDescriptor(app), ACCOUNT_A);
    h.git.failure = new AwmError('AWM-FS-002');
    expect(await h.service.resolve(folderDescriptor(makeFolder('other')))).toEqual({
      status: 'unbound',
    });
    expect(h.sink.lines.some((l) => l.level === 'warn' && l.line.includes('AWM-FS-002'))).toBe(
      true,
    );
  });
});

describe('assign', () => {
  it('stores the canonical identity, git facts and timestamps, and fires onDidChange once', async () => {
    const h = harness();
    const app = makeFolder('My App');
    h.git.facts.set(app, {
      kind: 'main',
      commonDir: nodePath.join(app, '.git'),
      remoteHash: 'f'.repeat(64),
    });
    const record = await h.service.assign(folderDescriptor(app), ACCOUNT_A);
    expect(record).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      workspaceKey: await keyOf(h, app),
      kind: 'folder',
      path: app,
      displayName: 'My App',
      accountId: ACCOUNT_A,
      git: { kind: 'main', commonDir: nodePath.join(app, '.git'), remoteHash: 'f'.repeat(64) },
      applyToWorktrees: false,
      createdAt: T0,
      updatedAt: T0,
      lastSeenAt: T0,
    });
    expect((await h.registry.read()).bindings).toEqual([record]);
    expect(h.changes.count).toBe(1);
  });

  it('reads git facts of the folder that holds a workspace file', async () => {
    const h = harness();
    const dir = makeFolder('multi');
    const file = nodePath.join(dir, 'team.code-workspace');
    writeText(file, '{"folders":[]}');
    const record = await h.service.assign(
      {
        kind: 'workspace-file',
        folders: [dir],
        workspaceFile: file,
        trusted: true,
        hasNonFileFolders: false,
      },
      ACCOUNT_B,
    );
    expect(record).toMatchObject({ kind: 'workspace-file', displayName: 'team', path: file });
    expect(record.workspaceKey.startsWith('workspace:')).toBe(true);
    expect(h.git.calls).toEqual([dir]);
    expect(record.git).toBeUndefined();
  });

  it('upserts by key: same id and createdAt, new account, one binding per key', async () => {
    const h = harness();
    const app = makeFolder('app');
    const first = await h.service.assign(folderDescriptor(app), ACCOUNT_A, {
      applyToWorktrees: true,
    });
    h.clock.advance(5_000);
    const second = await h.service.assign(folderDescriptor(app), ACCOUNT_B);
    expect(second).toMatchObject({
      id: first.id,
      accountId: ACCOUNT_B,
      createdAt: T0,
      updatedAt: '2026-12-02T12:00:05.000Z',
      applyToWorktrees: true,
    });
    const third = await h.service.assign(folderDescriptor(app), ACCOUNT_B, {
      applyToWorktrees: false,
    });
    expect(third.applyToWorktrees).toBe(false);
    expect((await h.registry.read()).bindings).toHaveLength(1);
  });

  it('collapses duplicate bindings of one key left by older data', async () => {
    const h = harness();
    const app = makeFolder('app');
    const key = await keyOf(h, app);
    const other = binding({ id: 'other', workspaceKey: 'folder:/elsewhere', path: '/elsewhere' });
    await h.registry.update((doc) => ({
      ...doc,
      bindings: [
        binding({ id: 'dup-1', workspaceKey: key, path: app }),
        other,
        binding({ id: 'dup-2', workspaceKey: key, path: app }),
      ],
    }));
    const record = await h.service.assign(folderDescriptor(app), ACCOUNT_B);
    expect((await h.registry.read()).bindings.map((b) => b.id)).toEqual(['dup-1', 'other']);
    expect(record.id).toBe('dup-1');
  });

  it('refuses unknown accounts (AWM-CFG-006) without writing', async () => {
    const h = harness();
    const error = await rejection(
      h.service.assign(folderDescriptor(makeFolder('app')), 'no-such-account'),
    );
    expect(error.code).toBe('AWM-CFG-006');
    expect(h.registry.writes).toBe(0);
    expect(h.changes.count).toBe(0);
  });

  it('refuses windows that cannot be bound (AWM-VAL-001) and untrusted windows (AWM-PERM-002)', async () => {
    const h = harness();
    const empty = await rejection(
      h.service.assign(
        { kind: 'empty', folders: [], trusted: true, hasNonFileFolders: false },
        ACCOUNT_A,
      ),
    );
    expect(empty.code).toBe('AWM-VAL-001');
    expect(empty.details).toMatchObject({ field: 'workspace', reason: 'empty-window' });
    const untrusted = await rejection(
      h.service.assign(folderDescriptor(makeFolder('app'), { trusted: false }), ACCOUNT_A),
    );
    expect(untrusted.code).toBe('AWM-PERM-002');
    expect(untrusted.params).toEqual({ operation: 'assign-workspace' });
    expect(h.registry.writes).toBe(0);
  });

  it('binds even when git facts cannot be read (stored without git)', async () => {
    const h = harness();
    h.git.failure = new Error('unexpected');
    const record = await h.service.assign(folderDescriptor(makeFolder('app')), ACCOUNT_A);
    expect(record.git).toBeUndefined();
    expect(h.sink.lines.some((l) => l.level === 'warn')).toBe(true);
  });

  it('stores a remote hash without a common dir as given', async () => {
    const h = harness();
    const app = makeFolder('app');
    h.git.facts.set(app, { kind: 'main', remoteHash: 'c'.repeat(64) });
    expect((await h.service.assign(folderDescriptor(app), ACCOUNT_A)).git).toEqual({
      kind: 'main',
      remoteHash: 'c'.repeat(64),
    });
  });

  it('stores only the documented git fields', async () => {
    const h = harness();
    const app = makeFolder('app');
    h.git.facts.set(app, {
      kind: 'worktree',
      commonDir: '/c/.git',
      extra: 'not stored',
    } as GitFingerprint);
    expect((await h.service.assign(folderDescriptor(app), ACCOUNT_A)).git).toEqual({
      kind: 'worktree',
      commonDir: '/c/.git',
    });
  });

  it('reports a registry that lost the binding as an internal error', async () => {
    const h = harness();
    vi.spyOn(h.registry, 'update').mockImplementation(async () => h.registry.read());
    const error = await rejection(h.service.assign(folderDescriptor(makeFolder('app')), ACCOUNT_A));
    expect(error.code).toBe('AWM-INT-001');
  });
});

describe('unassign / changeAccount', () => {
  it('unassign removes the binding and fires onDidChange', async () => {
    const h = harness();
    const record = await h.service.assign(folderDescriptor(makeFolder('app')), ACCOUNT_A);
    h.changes.count = 0;
    await h.service.unassign(record.id);
    expect((await h.registry.read()).bindings).toEqual([]);
    expect(h.changes.count).toBe(1);
  });

  it('unassign of an unknown binding is a no-op', async () => {
    const h = harness();
    await h.service.unassign('missing');
    expect(h.registry.writes).toBe(0);
    expect(h.changes.count).toBe(0);
  });

  it('changeAccount moves the binding to another account', async () => {
    const h = harness();
    const record = await h.service.assign(folderDescriptor(makeFolder('app')), ACCOUNT_A);
    h.clock.advance(1_000);
    h.changes.count = 0;
    await h.service.changeAccount(record.id, ACCOUNT_B);
    expect((await h.registry.read()).bindings[0]).toMatchObject({
      id: record.id,
      accountId: ACCOUNT_B,
      updatedAt: '2026-12-02T12:00:01.000Z',
    });
    expect(h.changes.count).toBe(1);
  });

  it('changeAccount to the same account changes nothing', async () => {
    const h = harness();
    const record = await h.service.assign(folderDescriptor(makeFolder('app')), ACCOUNT_A);
    const writes = h.registry.writes;
    h.changes.count = 0;
    await h.service.changeAccount(record.id, ACCOUNT_A);
    expect(h.registry.writes).toBe(writes);
    expect(h.changes.count).toBe(0);
  });

  it('changeAccount refuses unknown accounts and unknown bindings', async () => {
    const h = harness();
    const record = await h.service.assign(folderDescriptor(makeFolder('app')), ACCOUNT_A);
    expect((await rejection(h.service.changeAccount(record.id, 'nope'))).code).toBe('AWM-CFG-006');
    const missing = await rejection(h.service.changeAccount('missing', ACCOUNT_B));
    expect(missing.code).toBe('AWM-CFG-009');
    expect(missing.details).toMatchObject({ field: 'bindingId', reason: 'not-found' });
  });
});

describe('relink', () => {
  it('moves the binding to the current workspace, keeping id, account and options', async () => {
    const h = harness();
    const old = makeFolder('old', 'app');
    h.git.facts.set(old, { kind: 'main', commonDir: nodePath.join(old, '.git') });
    const record = await h.service.assign(folderDescriptor(old), ACCOUNT_B, {
      applyToWorktrees: true,
    });
    fs.rmSync(old, { recursive: true });
    const moved = makeFolder('new', 'app-renamed');
    h.clock.advance(10_000);
    h.changes.count = 0;
    const relinked = await h.service.relink(record.id, folderDescriptor(moved));
    expect(relinked).toEqual({
      id: record.id,
      workspaceKey: await keyOf(h, moved),
      kind: 'folder',
      path: moved,
      displayName: 'app-renamed',
      accountId: ACCOUNT_B,
      applyToWorktrees: true,
      createdAt: T0,
      updatedAt: '2026-12-02T12:00:10.000Z',
      lastSeenAt: '2026-12-02T12:00:10.000Z',
    });
    expect(h.changes.count).toBe(1);
    expect(await h.service.resolve(folderDescriptor(moved))).toMatchObject({
      status: 'bound',
      via: 'exact',
    });
  });

  it('refuses when the current workspace already has another binding', async () => {
    const h = harness();
    const a = await h.service.assign(folderDescriptor(makeFolder('a')), ACCOUNT_A);
    const b = makeFolder('b');
    await h.service.assign(folderDescriptor(b), ACCOUNT_B);
    const before = await h.registry.read();
    const error = await rejection(h.service.relink(a.id, folderDescriptor(b)));
    expect(error.code).toBe('AWM-CFG-010');
    expect(error.details).toMatchObject({ field: 'workspace', reason: 'already-bound' });
    expect(await h.registry.read()).toBe(before);
  });

  it('relinking a binding to its own workspace refreshes it', async () => {
    const h = harness();
    const app = makeFolder('app');
    const record = await h.service.assign(folderDescriptor(app), ACCOUNT_A);
    expect((await h.service.relink(record.id, folderDescriptor(app))).id).toBe(record.id);
  });

  it('refuses unknown bindings, untrusted and unbindable windows', async () => {
    const h = harness();
    const app = makeFolder('app');
    expect(
      (await rejection(h.service.relink('missing', folderDescriptor(app)))).details,
    ).toMatchObject({
      reason: 'not-found',
    });
    expect(
      (await rejection(h.service.relink('missing', folderDescriptor(app, { trusted: false }))))
        .code,
    ).toBe('AWM-PERM-002');
    expect(
      (
        await rejection(
          h.service.relink('missing', {
            kind: 'untitled-multi-root',
            folders: [],
            trusted: true,
            hasNonFileFolders: false,
          }),
        )
      ).details,
    ).toMatchObject({ reason: 'untitled-multi-root' });
  });
});

describe('list', () => {
  it('builds views: account label, missing account, path existence, current window, other windows', async () => {
    const h = harness();
    const zulu = makeFolder('zulu');
    const alpha = makeFolder('Alpha');
    const gone = makeFolder('gone');
    const zuluRecord = await h.service.assign(folderDescriptor(zulu), ACCOUNT_A);
    const alphaRecord = await h.service.assign(folderDescriptor(alpha), ACCOUNT_B);
    const goneRecord = await h.service.assign(folderDescriptor(gone), ACCOUNT_A);
    fs.rmSync(gone, { recursive: true });
    h.registry.externalChange((doc) => ({
      ...doc,
      accounts: doc.accounts.filter((a) => a.id !== ACCOUNT_B),
    }));
    await h.presence.publish({
      windowId: 'own',
      pid: 1,
      workspaceKey: zuluRecord.workspaceKey,
      appliedTargets: [],
      updatedAt: T0,
    });
    h.presence.records.set('w2', {
      windowId: 'w2',
      pid: 2,
      workspaceKey: zuluRecord.workspaceKey,
      appliedTargets: [],
      updatedAt: T0,
    });
    h.presence.records.set('w3', {
      windowId: 'w3',
      pid: 3,
      workspaceKey: zuluRecord.workspaceKey,
      appliedTargets: [],
      updatedAt: T0,
    });
    h.presence.records.set('w4', { windowId: 'w4', pid: 4, appliedTargets: [], updatedAt: T0 });

    const views = await h.service.list(folderDescriptor(zulu));
    expect(views.map((v) => v.record.id)).toEqual([alphaRecord.id, goneRecord.id, zuluRecord.id]);
    expect(views[0]).toEqual({
      record: alphaRecord,
      accountMissing: true,
      pathExists: true,
      isCurrent: false,
      otherWindows: 0,
    });
    expect(views[1]).toMatchObject({
      accountLabel: 'Client A',
      accountMissing: false,
      pathExists: false,
      isCurrent: false,
    });
    expect(views[2]).toMatchObject({
      accountLabel: 'Client A',
      pathExists: true,
      isCurrent: true,
      otherWindows: 2,
    });
  });

  it('finds a folder stored in NFC whose on-disk name is NFD (normalization-sensitive volumes)', async () => {
    const h = harness();
    const nfc = nodePath.join(root, 'ok-\u0623\u062d\u0645\u062f');
    await h.registry.update((doc) => ({
      ...doc,
      bindings: [binding({ id: 'arabic', workspaceKey: `folder:${nfc}`, path: nfc })],
    }));
    const exists = vi
      .spyOn(h.nfs, 'exists')
      .mockImplementation(async (path) => path === nfc.normalize('NFD'));
    expect((await h.service.list())[0]?.pathExists).toBe(true);
    expect(exists.mock.calls.map(([path]) => path)).toEqual([nfc, nfc.normalize('NFD')]);
    exists.mockResolvedValue(false);
    expect((await h.service.list())[0]?.pathExists).toBe(false);
  });

  it('bindings with the same name are ordered by key', async () => {
    const h = harness();
    const second = await h.service.assign(folderDescriptor(makeFolder('b', 'site')), ACCOUNT_A);
    const first = await h.service.assign(folderDescriptor(makeFolder('a', 'site')), ACCOUNT_A);
    expect((await h.service.list()).map((v) => v.record.id)).toEqual([first.id, second.id]);
  });

  it('without a bindable current workspace nothing is current', async () => {
    const h = harness();
    await h.service.assign(folderDescriptor(makeFolder('app')), ACCOUNT_A);
    expect((await h.service.list()).every((v) => !v.isCurrent)).toBe(true);
    const empty = await h.service.list({
      kind: 'empty',
      folders: [],
      trusted: true,
      hasNonFileFolders: false,
    });
    expect(empty.every((v) => !v.isCurrent)).toBe(true);
  });

  it('degrades gracefully: unidentifiable current workspace, presence and path-check failures', async () => {
    const h = harness();
    await h.service.assign(folderDescriptor(makeFolder('app')), ACCOUNT_A);
    vi.spyOn(h.presence, 'others').mockRejectedValue(new AwmError('AWM-FS-002'));
    vi.spyOn(h.nfs, 'exists').mockRejectedValue(new AwmError('AWM-PERM-001'));
    const views = await h.service.list(folderDescriptor('relative/path'));
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ isCurrent: false, otherWindows: 0, pathExists: true });
    expect(h.sink.lines.filter((l) => l.level === 'warn')).toHaveLength(2);
  });
});

describe('touch', () => {
  async function bound(h: Harness): Promise<WorkspaceBindingRecord> {
    return h.service.assign(folderDescriptor(makeFolder('app')), ACCOUNT_A);
  }

  async function lastSeen(h: Harness): Promise<string | undefined> {
    return (await h.registry.read()).bindings[0]?.lastSeenAt;
  }

  it('writes lastSeenAt at most once per hour, without touching updatedAt', async () => {
    const h = harness();
    const record = await bound(h);
    const writes = h.registry.writes;
    h.clock.advance(LAST_SEEN_THROTTLE_MS - 1);
    await h.service.touch(record.id);
    expect(h.registry.writes).toBe(writes);
    h.clock.advance(1);
    h.changes.count = 0;
    await h.service.touch(record.id);
    expect(await lastSeen(h)).toBe('2026-12-02T13:00:00.000Z');
    expect((await h.registry.read()).bindings[0]?.updatedAt).toBe(T0);
    expect(h.changes.count).toBe(1);
  });

  it('writes when never seen, unparsable, or in the future (clock moved back)', async () => {
    const h = harness();
    const record = await bound(h);
    for (const value of [undefined, 'not-a-date', '2027-01-01T00:00:00.000Z']) {
      await h.registry.update((doc) => ({
        ...doc,
        bindings: doc.bindings.map((b) => {
          const { lastSeenAt: _drop, ...rest } = b;
          return value === undefined ? rest : { ...rest, lastSeenAt: value };
        }),
      }));
      await h.service.touch(record.id);
      expect(await lastSeen(h)).toBe(T0);
    }
  });

  it('ignores unknown bindings and a concurrent touch from another window', async () => {
    const h = harness();
    const record = await bound(h);
    h.clock.advance(2 * LAST_SEEN_THROTTLE_MS);
    await h.service.touch('missing');
    const now = h.clock.now().toISOString();
    const update = h.registry.update.bind(h.registry);
    vi.spyOn(h.registry, 'update').mockImplementationOnce(async (mutation) => {
      h.registry.externalChange((doc) => ({
        ...doc,
        bindings: doc.bindings.map((b) => ({ ...b, lastSeenAt: now })),
      }));
      return update(mutation);
    });
    const writes = h.registry.writes;
    await h.service.touch(record.id);
    expect(h.registry.writes).toBe(writes);
    h.registry.externalChange((doc) => ({ ...doc, bindings: [] }));
    await h.service.touch(record.id);
    expect(h.registry.writes).toBe(writes);
  });

  it('a binding removed between read and write is left alone', async () => {
    const h = harness();
    const record = await bound(h);
    h.clock.advance(2 * LAST_SEEN_THROTTLE_MS);
    const update = h.registry.update.bind(h.registry);
    vi.spyOn(h.registry, 'update').mockImplementationOnce(async (mutation) => {
      h.registry.externalChange((doc) => ({ ...doc, bindings: [] }));
      return update(mutation);
    });
    await h.service.touch(record.id);
    expect((await h.registry.read()).bindings).toEqual([]);
  });
});

describe('onDidChange', () => {
  it('forwards binding and account-name changes made by other windows, once per state', async () => {
    const h = harness();
    h.registry.externalChange((doc) => ({
      ...doc,
      bindings: [binding({ id: 'x', workspaceKey: 'folder:/x', path: '/x' })],
    }));
    expect(h.changes.count).toBe(1);
    h.registry.externalChange((doc) => ({ ...doc, preferences: { onboardingCompletedAt: T0 } }));
    expect(h.changes.count).toBe(1);
    h.registry.externalChange((doc) => ({
      ...doc,
      accounts: doc.accounts.map((a) => (a.id === ACCOUNT_A ? { ...a, label: 'Renamed' } : a)),
    }));
    expect(h.changes.count).toBe(2);
  });

  it('stops after dispose', async () => {
    const h = harness();
    h.service.dispose();
    h.registry.externalChange((doc) => ({
      ...doc,
      bindings: [binding({ id: 'x', workspaceKey: 'folder:/x', path: '/x' })],
    }));
    await h.service.assign(folderDescriptor(makeFolder('app')), ACCOUNT_A);
    expect(h.changes.count).toBe(0);
  });
});
