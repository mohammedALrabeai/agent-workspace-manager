/**
 * Security / privacy of workspace bindings:
 *  - credentials (and the URL itself) from git remotes never reach the registry or the logs;
 *  - nothing is ever written into the workspace (no `.vscode/`, no marker files);
 *  - untrusted windows cannot create or move bindings;
 *  - folder names cannot smuggle bidi/control characters into stored display names;
 *  - the module never starts processes (git facts come from files only).
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPlatformAdapter } from '../../../src/adapters/platforms';
import { createLogger, MemoryLogSink } from '../../../src/core/logger';
import type { AccountRecord } from '../../../src/domain/account';
import type { WorkspaceDescriptor } from '../../../src/domain/workspace';
import { NodeFileSystem } from '../../../src/infrastructure/fs';
import {
  FileGitFingerprintReader,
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
import {
  listTree,
  writeLinkedWorktree,
  writeMainCheckout,
} from '../../unit/modules/workspaces/git-layout';

const T0 = '2026-12-02T12:00:00.000Z';
const ACCOUNT = '00000000-0000-4000-8000-0000000000d1';
const OTHER_ACCOUNT = '00000000-0000-4000-8000-0000000000d2';
const SECRET_URL =
  'https://alice.lawyer:ghp_SuperSecretToken1234567890@github.com/acme-client/merger-2027.git?token=xyz';
const SECRET_FRAGMENTS = [
  'alice',
  'lawyer',
  'ghp_',
  'SuperSecretToken',
  'acme-client',
  'merger-2027',
  'github',
  'xyz',
];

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

function folder(path: string, trusted = true): WorkspaceDescriptor {
  return { kind: 'folder', folders: [path], trusted, hasNonFileFolders: false };
}

let tmp: TempDir;
let root: string;
let registry: MemoryRegistryStore;
let sink: MemoryLogSink;
let service: RegistryWorkspaceBindingService;

beforeEach(async () => {
  tmp = await createTempDir('awm-bindings-sec-');
  root = fs.realpathSync.native(tmp.path);
  const nfs = new NodeFileSystem();
  const paths = createPlatformAdapter({ homeDir: root }).paths;
  registry = new MemoryRegistryStore({
    accounts: [account(ACCOUNT, 'Firm'), account(OTHER_ACCOUNT, 'Personal')],
  });
  sink = new MemoryLogSink();
  const logger = createLogger(sink);
  service = new RegistryWorkspaceBindingService({
    registry,
    presence: new MemoryPresenceStore(),
    fs: nfs,
    paths,
    git: new FileGitFingerprintReader({ fs: nfs, paths, logger }),
    clock: fixedClock(T0),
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

function logText(): string {
  return sink.lines.map((entry) => entry.line).join('\n');
}

describe('git remote URLs', () => {
  it('only a SHA-256 of the credential-free URL is stored; the URL, user and token are nowhere', async () => {
    const repo = writeMainCheckout(at('merger'), SECRET_URL);
    const wt = writeLinkedWorktree(repo.gitDir, at('merger-review'), 'merger-review');
    await service.assign(folder(repo.folder), ACCOUNT, { applyToWorktrees: true });
    const own = await service.assign(folder(wt.folder), OTHER_ACCOUNT);
    await service.list(folder(repo.folder));
    await service.resolve(folder(wt.folder));

    const stored = JSON.stringify(await registry.read());
    for (const fragment of SECRET_FRAGMENTS) {
      expect(stored).not.toContain(fragment);
      expect(logText()).not.toContain(fragment);
    }
    const expected = createHash('sha256')
      .update('github.com/acme-client/merger-2027')
      .digest('hex');
    expect(own.git?.remoteHash).toBe(expected);
    expect(logText()).not.toContain(expected);
  });
});

describe('the workspace is never written to', () => {
  it('assign, touch, change, relink and unassign leave every workspace file untouched', async () => {
    const repo = writeMainCheckout(at('client'), SECRET_URL);
    fs.mkdirSync(at('client-moved'));
    const before = listTree(root);
    const record = await service.assign(folder(repo.folder), ACCOUNT, { applyToWorktrees: true });
    await service.touch(record.id);
    await service.changeAccount(record.id, OTHER_ACCOUNT);
    await service.relink(record.id, folder(at('client-moved')));
    await service.unassign(record.id);
    expect(listTree(root)).toEqual(before);
  });
});

describe('untrusted windows', () => {
  it('cannot assign or relink (AWM-PERM-002); the registry is unchanged', async () => {
    fs.mkdirSync(at('downloaded'));
    fs.mkdirSync(at('mine'));
    const mine = await service.assign(folder(at('mine')), ACCOUNT);
    const revision = (await registry.read()).revision;
    await expect(service.assign(folder(at('downloaded'), false), ACCOUNT)).rejects.toMatchObject({
      code: 'AWM-PERM-002',
    });
    await expect(service.relink(mine.id, folder(at('downloaded'), false))).rejects.toMatchObject({
      code: 'AWM-PERM-002',
    });
    expect((await registry.read()).revision).toBe(revision);
  });

  it('can still resolve (read-only) so the window can explain its state', async () => {
    fs.mkdirSync(at('mine'));
    await service.assign(folder(at('mine')), ACCOUNT);
    expect(await service.resolve(folder(at('mine'), false))).toMatchObject({
      status: 'bound',
      via: 'exact',
    });
  });
});

describe('display names', () => {
  it('bidi overrides and control characters in folder names are not stored', async () => {
    const spoofed = 'invoice\u202egpj.exe';
    fs.mkdirSync(at(spoofed));
    const record = await service.assign(folder(at(spoofed)), ACCOUNT);
    expect(record.displayName).toBe('invoicegpj.exe');
    expect(record.path.endsWith(spoofed)).toBe(true);
  });
});

describe('logs', () => {
  it('never contain workspace paths or folder names', async () => {
    const repo = writeMainCheckout(at('Confidential Client Name'), SECRET_URL);
    const record = await service.assign(folder(repo.folder), ACCOUNT);
    await service.resolve(folder(repo.folder));
    await service.list(folder(repo.folder));
    await service.unassign(record.id);
    expect(sink.lines.length).toBeGreaterThan(0);
    expect(logText()).not.toContain('Confidential');
    expect(logText()).not.toContain(nodePath.basename(root));
  });
});

describe('no process execution', () => {
  it('the module imports neither child_process nor the process runner', () => {
    const dir = nodePath.join(__dirname, '..', '..', '..', 'src', 'modules', 'workspaces');
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.ts'))) {
      const source = fs.readFileSync(nodePath.join(dir, file), 'utf8');
      expect(source, file).not.toMatch(
        /child_process|infrastructure\/process|\bspawn\(|\bexecFile\(/,
      );
    }
  });
});
