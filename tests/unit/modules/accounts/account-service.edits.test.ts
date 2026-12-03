import { describe, expect, it, vi } from 'vitest';

import { AwmError, type ErrorCode } from '../../../../src/core/errors';
import type { AccountRecord, VerificationRecord } from '../../../../src/domain/account';
import type { WorkspaceBindingRecord } from '../../../../src/domain/workspace';
import {
  accountRecord,
  createAccountHarness,
  T0,
  type AccountHarness,
} from './support/account-harness';
import type { MemoryFileSystem } from './support/memory-file-system';

const ID_A = '00000000-0000-4000-8000-0000000000a1';
const ID_B = '00000000-0000-4000-8000-0000000000b2';
const FOLDER_A = '/home/tester/.claude-clients/a';
const EMAIL = 'jane@example.com';

function memfsOf(h: AccountHarness): MemoryFileSystem {
  if (h.memfs === undefined) throw new Error('in-memory file system expected');
  return h.memfs;
}

async function expectCode(promise: Promise<unknown>, code: ErrorCode): Promise<AwmError> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof AwmError)) throw error;
    expect(error.code).toBe(code);
    return error;
  }
  throw new Error(`expected ${code}`);
}

function binding(id: string, accountId: string): WorkspaceBindingRecord {
  return {
    id,
    workspaceKey: `/work/${id}`,
    kind: 'folder',
    path: `/work/${id}`,
    displayName: id,
    accountId,
    applyToWorktrees: false,
    createdAt: T0,
    updatedAt: T0,
  };
}

function harness(
  accounts: AccountRecord[],
  extra: Partial<Parameters<typeof createAccountHarness>[0]> = {},
): AccountHarness {
  const h = createAccountHarness({ ...extra, registry: { accounts, ...extra.registry } });
  memfsOf(h).addDirectory(FOLDER_A);
  return h;
}

const verified: VerificationRecord = {
  at: T0,
  outcome: 'authenticated',
  identity: { email: EMAIL, orgId: 'org-1' },
  authMethod: 'claude.ai',
};

describe('RegistryAccountService views', () => {
  it('derives views from the registry, the folder and the latest verification', async () => {
    const a = accountRecord({
      id: ID_A,
      label: 'A',
      configDir: { kind: 'custom', path: FOLDER_A },
      lastVerification: verified,
    });
    const b = accountRecord({ id: ID_B, label: 'B', configDir: { kind: 'default' } });
    const h = harness([a, b], {
      registry: {
        bindings: [binding('w1', ID_A), binding('w2', ID_A), binding('w3', ID_B)],
        preferences: { defaultAccountId: ID_B },
      },
    });
    const views = await h.service.list();
    expect(views).toEqual([
      {
        record: a,
        health: 'connected',
        authState: 'unknown',
        configDirPath: FOLDER_A,
        directoryExists: true,
        isDefault: false,
        boundWorkspaceCount: 2,
        identity: verified.identity,
        lastVerification: verified,
        verifying: false,
      },
      {
        record: b,
        health: 'unknown',
        authState: 'unknown',
        configDirPath: '/home/tester/.claude',
        directoryExists: false,
        isDefault: true,
        boundWorkspaceCount: 1,
        verifying: false,
      },
    ]);
    expect(await h.service.get(ID_B)).toEqual(views[1]);
  });

  it('reports folder problems of custom accounts before the verification result', async () => {
    const h = harness([
      accountRecord({
        id: ID_A,
        configDir: { kind: 'custom', path: '/home/tester/gone' },
        lastVerification: verified,
      }),
      accountRecord({ id: ID_B, configDir: { kind: 'custom', path: '/home/tester/file' } }),
      accountRecord({
        id: '00000000-0000-4000-8000-0000000000c3',
        configDir: { kind: 'custom', path: '/home/tester/locked' },
      }),
    ]);
    const fs = memfsOf(h);
    fs.addFile('/home/tester/file');
    const stat = fs.stat.bind(fs);
    vi.spyOn(fs, 'stat').mockImplementation(async (path) => {
      if (path === '/home/tester/locked') throw new AwmError('AWM-PERM-001');
      return stat(path);
    });
    const views = await h.service.list();
    expect(views.map((v) => [v.health, v.directoryExists])).toEqual([
      ['missing-directory', false],
      ['invalid-configuration', false],
      ['error', false],
    ]);
  });

  it('throws AWM-CFG-006 for unknown ids without echoing arbitrary input', async () => {
    const h = harness([]);
    const unknownUuid = await expectCode(h.service.get(ID_A), 'AWM-CFG-006');
    expect(unknownUuid.details).toEqual({ accountId: ID_A });
    const garbage = await expectCode(h.service.get('../../etc/passwd'), 'AWM-CFG-006');
    expect(garbage.details).toEqual({ accountId: 'invalid' });
  });
});

describe('RegistryAccountService edits', () => {
  it('renames with validation and writes only on change', async () => {
    const h = harness([accountRecord({ id: ID_A, label: 'Old' })]);
    h.clock.advance(60_000);
    await h.service.rename(ID_A, '  New   name ');
    const [renamed] = (await h.registry.read()).accounts;
    expect(renamed).toMatchObject({ label: 'New name', updatedAt: '2026-12-02T12:01:00.000Z' });
    const writes = h.registry.writes;
    await h.service.rename(ID_A, 'New name');
    expect(h.registry.writes).toBe(writes);
    await expectCode(h.service.rename(ID_A, 'bad\u202ename'), 'AWM-VAL-001');
    await expectCode(h.service.rename(ID_B, 'Valid'), 'AWM-CFG-006');
  });

  it('sets, changes and clears colors', async () => {
    const h = harness([accountRecord({ id: ID_A })]);
    await h.service.setColor(ID_A, 'purple');
    expect((await h.registry.read()).accounts[0]?.color).toBe('purple');
    const writes = h.registry.writes;
    await h.service.setColor(ID_A, 'purple');
    expect(h.registry.writes).toBe(writes);
    await h.service.setColor(ID_A, undefined);
    expect((await h.registry.read()).accounts[0]).not.toHaveProperty('color');
    await expectCode(h.service.setColor(ID_A, 'neon' as never), 'AWM-VAL-001');
  });

  it('sets and clears the explicit default account', async () => {
    const h = harness([accountRecord({ id: ID_A }), accountRecord({ id: ID_B })]);
    await h.service.setDefault(ID_A);
    expect((await h.registry.read()).preferences.defaultAccountId).toBe(ID_A);
    const writes = h.registry.writes;
    await h.service.setDefault(ID_A);
    await h.service.setDefault(undefined);
    await h.service.setDefault(undefined);
    expect(h.registry.writes).toBe(writes + 1);
    expect((await h.registry.read()).preferences).toEqual({});
    await expectCode(h.service.setDefault('00000000-0000-4000-8000-0000000000ff'), 'AWM-CFG-006');
  });

  it('removes an account from the registry only and reports orphaned bindings', async () => {
    const a = accountRecord({
      id: ID_A,
      configDir: { kind: 'custom', path: FOLDER_A },
      managedDirectory: true,
    });
    const h = harness([a, accountRecord({ id: ID_B })], {
      registry: {
        bindings: [binding('w1', ID_A), binding('w2', ID_A), binding('w3', ID_B)],
        preferences: { defaultAccountId: ID_A },
      },
    });
    const fs = memfsOf(h);
    fs.addFile(`${FOLDER_A}/.credentials.json`, 'secret');
    h.service.applyAuthEvent(ID_A, { type: 'VERIFY_STARTED' });
    expect(await h.service.remove(ID_A)).toEqual({ orphanedBindings: 2 });
    const doc = await h.registry.read();
    expect(doc.accounts.map((r) => r.id)).toEqual([ID_B]);
    expect(doc.bindings).toHaveLength(3);
    expect(doc.preferences).toEqual({});
    expect(fs.contentOf(`${FOLDER_A}/.credentials.json`)).toBe('secret');
    expect(fs.forbiddenCalls).toEqual([]);
    await expectCode(h.service.remove(ID_A), 'AWM-CFG-006');
  });

  it('keeps another default account when removing a non-default one', async () => {
    const h = harness([accountRecord({ id: ID_A }), accountRecord({ id: ID_B })], {
      registry: { preferences: { defaultAccountId: ID_B } },
    });
    expect(await h.service.remove(ID_A)).toEqual({ orphanedBindings: 0 });
    expect((await h.registry.read()).preferences).toEqual({ defaultAccountId: ID_B });
  });
});

describe('RegistryAccountService identity consent', () => {
  it('stores a confirmed identity only with consent, otherwise keeps it in memory for mismatch detection', async () => {
    const h = harness([accountRecord({ id: ID_A, configDir: { kind: 'custom', path: FOLDER_A } })]);
    await h.service.confirmIdentity(ID_A, { email: ` ${EMAIL} `, orgName: 'Org' });
    expect(JSON.stringify(await h.registry.read())).not.toContain('example.com');
    h.authStatus.signedIn(FOLDER_A, { email: 'other@example.com' });
    const result = await h.service.verify(ID_A, { reason: 'user' });
    expect(result).toMatchObject({ outcome: 'mismatch', errorCode: 'AWM-AUTH-002' });
    await expectCode(h.service.confirmIdentity(ID_A, { orgName: 'Only a name' }), 'AWM-VAL-001');
  });

  it('persists the confirmed identity when remembering is on, without rewriting an identical one', async () => {
    const h = harness([accountRecord({ id: ID_A, rememberIdentity: true })]);
    await h.service.confirmIdentity(ID_A, { email: EMAIL, orgId: 'org-1' });
    expect((await h.registry.read()).accounts[0]?.expectedIdentity).toEqual({
      email: EMAIL,
      orgId: 'org-1',
    });
    const writes = h.registry.writes;
    await h.service.confirmIdentity(ID_A, { email: EMAIL, orgId: 'org-1' });
    expect(h.registry.writes).toBe(writes);
  });

  it('turning remembering off drops persisted identity values at once but keeps detecting mismatches', async () => {
    const h = harness([
      accountRecord({
        id: ID_A,
        configDir: { kind: 'custom', path: FOLDER_A },
        rememberIdentity: true,
        expectedIdentity: { email: EMAIL },
        lastVerification: verified,
      }),
    ]);
    await h.service.setRememberIdentity(ID_A, false);
    const stored = (await h.registry.read()).accounts[0];
    expect(stored).toMatchObject({
      rememberIdentity: false,
      lastVerification: { at: T0, outcome: 'authenticated' },
    });
    expect(stored).not.toHaveProperty('expectedIdentity');
    expect(JSON.stringify(await h.registry.read())).not.toContain('example.com');
    h.authStatus.signedIn(FOLDER_A, { email: 'intruder@example.com' });
    expect((await h.service.verify(ID_A, { reason: 'user' })).outcome).toBe('mismatch');
    const writes = h.registry.writes;
    await h.service.setRememberIdentity(ID_A, false);
    expect(h.registry.writes).toBe(writes);
  });

  it('turning remembering off clears a confirmed identity that was never verified', async () => {
    const h = harness([
      accountRecord({ id: ID_A, rememberIdentity: true, expectedIdentity: { email: EMAIL } }),
    ]);
    await h.service.setRememberIdentity(ID_A, false);
    expect((await h.registry.read()).accounts[0]).toEqual(
      accountRecord({ id: ID_A, updatedAt: T0 }),
    );
  });

  it('turning remembering on persists what this window holds in memory', async () => {
    const h = harness([accountRecord({ id: ID_A, configDir: { kind: 'custom', path: FOLDER_A } })]);
    await h.service.confirmIdentity(ID_A, { email: EMAIL });
    h.authStatus.signedIn(FOLDER_A, { email: EMAIL, orgId: 'org-1' });
    await h.service.verify(ID_A, { reason: 'user' });
    expect((await h.registry.read()).accounts[0]?.lastVerification?.identity).toBeUndefined();
    await h.service.setRememberIdentity(ID_A, true);
    const stored = (await h.registry.read()).accounts[0];
    expect(stored).toMatchObject({
      rememberIdentity: true,
      expectedIdentity: { email: EMAIL },
      lastVerification: { outcome: 'authenticated', identity: { email: EMAIL, orgId: 'org-1' } },
    });
    const writes = h.registry.writes;
    await h.service.setRememberIdentity(ID_A, true);
    expect(h.registry.writes).toBe(writes);
  });

  it('counts only an explicit true as consent to remember', async () => {
    const h = harness([
      accountRecord({ id: ID_A, rememberIdentity: true, expectedIdentity: { email: EMAIL } }),
    ]);
    await h.service.setRememberIdentity(ID_A, 'yes' as unknown as boolean);
    expect((await h.registry.read()).accounts[0]).toMatchObject({ rememberIdentity: false });
    expect(JSON.stringify(await h.registry.read())).not.toContain(EMAIL);
  });

  it('turning remembering on with nothing in memory only flips the flag', async () => {
    const h = harness([accountRecord({ id: ID_A })]);
    await h.service.setRememberIdentity(ID_A, true);
    expect((await h.registry.read()).accounts[0]).toEqual(
      accountRecord({ id: ID_A, rememberIdentity: true }),
    );
    await expectCode(h.service.setRememberIdentity(ID_B, false), 'AWM-CFG-006');
  });

  it('clears a persisted baseline when a confirmation arrives while remembering is off', async () => {
    const h = harness([
      accountRecord({ id: ID_A, expectedIdentity: { email: 'stale@example.com' } }),
    ]);
    await h.service.confirmIdentity(ID_A, { email: EMAIL });
    expect((await h.registry.read()).accounts[0]).not.toHaveProperty('expectedIdentity');
  });
});

describe('RegistryAccountService change events', () => {
  it('fires for own writes, other windows, memory-only changes and auth-state changes until disposed', async () => {
    const h = harness([accountRecord({ id: ID_A })]);
    let events = 0;
    h.service.onDidChange(() => events++);
    await h.service.rename(ID_A, 'Renamed');
    expect(events).toBe(1);
    h.registry.externalChange((doc) => ({ ...doc, preferences: { defaultAccountId: ID_A } }));
    expect(events).toBe(2);
    await h.service.confirmIdentity(ID_A, { email: EMAIL });
    expect(events).toBeGreaterThanOrEqual(3);
    const before = events;
    expect(h.service.applyAuthEvent(ID_A, { type: 'LOGIN_STARTED' })).toBe('authenticating');
    expect(events).toBe(before + 1);
    expect(h.service.applyAuthEvent(ID_A, { type: 'LOGIN_STARTED' })).toBe('authenticating');
    expect(events).toBe(before + 1);
    h.service.dispose();
    h.registry.externalChange((doc) => ({ ...doc, preferences: {} }));
    expect(events).toBe(before + 1);
  });

  it('ignores events that are not valid in the current state', async () => {
    const h = harness([accountRecord({ id: ID_A })]);
    expect(h.service.applyAuthEvent(ID_A, { type: 'LOGIN_FINISHED' })).toBe('unknown');
    expect((await h.service.get(ID_A)).authState).toBe('unknown');
  });
});
