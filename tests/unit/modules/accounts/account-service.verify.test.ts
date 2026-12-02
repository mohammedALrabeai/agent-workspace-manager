import { describe, expect, it, vi } from 'vitest';

import type { AuthStatusResult } from '../../../../src/adapters/claude/types';
import { AwmError } from '../../../../src/core/errors';
import type { AccountRecord } from '../../../../src/domain/account';
import { ALL_CAPABILITIES, FakeClaudeRuntime, installation } from '../../../support/fakes';
import {
  accountRecord,
  createAccountHarness,
  T0,
  type AccountHarness,
} from './support/account-harness';
import type { MemoryFileSystem } from './support/memory-file-system';

const ID = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '/home/tester/.claude-clients/work';
const EMAIL = 'jane@example.com';

function memfsOf(h: AccountHarness): MemoryFileSystem {
  if (h.memfs === undefined) throw new Error('in-memory file system expected');
  return h.memfs;
}

function custom(overrides: Partial<AccountRecord> = {}): AccountRecord {
  return accountRecord({ id: ID, configDir: { kind: 'custom', path: FOLDER }, ...overrides });
}

function harness(record: AccountRecord = custom(), runtime?: FakeClaudeRuntime): AccountHarness {
  const h = createAccountHarness({
    registry: { accounts: [record] },
    ...(runtime ? { runtime } : {}),
  });
  memfsOf(h).addDirectory(FOLDER);
  return h;
}

async function stored(h: AccountHarness): Promise<AccountRecord | undefined> {
  return (await h.registry.read()).accounts.find((account) => account.id === ID);
}

describe('RegistryAccountService.verify: preconditions (the CLI is not run)', () => {
  it('reports a missing Claude CLI as AWM-CMP-001', async () => {
    const h = harness(custom(), new FakeClaudeRuntime({ candidates: [], selectionReason: 'none' }));
    const result = await h.service.verify(ID, { reason: 'user' });
    expect(result).toEqual({ at: T0, outcome: 'error', errorCode: 'AWM-CMP-001' });
    expect(h.authStatus.calls).toEqual([]);
    expect((await stored(h))?.lastVerification).toEqual(result);
    expect(await h.service.get(ID)).toMatchObject({
      health: 'error',
      authState: 'error',
      verifying: false,
    });
  });

  it('never runs auth status on a CLI without safe auth status (below 2.1.317) or without a known version', async () => {
    const old = harness(
      custom(),
      new FakeClaudeRuntime(installation('2.1.221'), {
        ...ALL_CAPABILITIES,
        safeAuthStatus: false,
      }),
    );
    expect(await old.service.verify(ID, { reason: 'user' })).toEqual({
      at: T0,
      outcome: 'error',
      errorCode: 'AWM-CMP-002',
      cliVersion: '2.1.221',
    });
    const ancient = harness(
      custom(),
      new FakeClaudeRuntime(installation('2.1.40'), {
        ...ALL_CAPABILITIES,
        authSubcommands: false,
        safeAuthStatus: false,
      }),
    );
    expect((await ancient.service.verify(ID, { reason: 'user' })).errorCode).toBe('AWM-CMP-002');
    const unversioned = installation();
    const selected = {
      path: '/usr/local/bin/claude',
      source: 'path' as const,
      errorCode: 'AWM-PROC-002',
    };
    const unknown = harness(
      custom(),
      new FakeClaudeRuntime({ ...unversioned, selected, candidates: [selected] }),
    );
    expect(await unknown.service.verify(ID, { reason: 'user' })).toEqual({
      at: T0,
      outcome: 'error',
      errorCode: 'AWM-CMP-002',
    });
    for (const h of [old, ancient, unknown]) expect(h.authStatus.calls).toEqual([]);
  });

  it('never runs auth status for a missing custom folder (the CLI would create it)', async () => {
    const h = createAccountHarness({ registry: { accounts: [custom()] } });
    const result = await h.service.verify(ID, { reason: 'switch' });
    expect(result).toEqual({
      at: T0,
      outcome: 'missing-directory',
      errorCode: 'AWM-CFG-001',
      cliVersion: '2.1.334',
    });
    expect(h.authStatus.calls).toEqual([]);
    expect(await memfsOf(h).exists(FOLDER)).toBe(false);
    expect((await h.service.get(ID)).health).toBe('missing-directory');
  });

  it('reports a file in place of the folder and unreadable folders as errors', async () => {
    const h = createAccountHarness({ registry: { accounts: [custom()] } });
    const fs = memfsOf(h);
    fs.addFile(FOLDER);
    expect((await h.service.verify(ID, { reason: 'user' })).errorCode).toBe('AWM-CFG-002');
    vi.spyOn(fs, 'stat').mockRejectedValueOnce(new AwmError('AWM-PERM-001'));
    expect((await h.service.verify(ID, { reason: 'user' })).errorCode).toBe('AWM-PERM-001');
    expect(h.authStatus.calls).toEqual([]);
  });

  it('rejects unknown accounts with AWM-CFG-006', async () => {
    const h = harness();
    await expect(
      h.service.verify('00000000-0000-4000-8000-0000000000ff', { reason: 'user' }),
    ).rejects.toMatchObject({
      code: 'AWM-CFG-006',
    });
    expect(h.authStatus.calls).toEqual([]);
  });
});

describe('RegistryAccountService.verify: running auth status', () => {
  it('runs the selected CLI for the exact folder in the neutral directory and records the result', async () => {
    const h = harness();
    h.authStatus.signedIn(
      FOLDER,
      { email: EMAIL, orgId: 'org-1', orgName: 'Org' },
      { subscriptionType: 'max' },
    );
    const result = await h.service.verify(ID, { reason: 'user' });
    expect(h.authStatus.calls).toEqual([
      {
        executable: '/usr/local/bin/claude',
        version: installation().selected?.version,
        account: { kind: 'custom', path: FOLDER },
        cwd: h.neutralCwd,
      },
    ]);
    expect(result).toEqual({
      at: T0,
      outcome: 'authenticated',
      identity: { email: EMAIL, orgId: 'org-1', orgName: 'Org' },
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      subscriptionType: 'max',
      cliVersion: '2.1.334',
    });
    const { identity: _identity, ...withoutIdentity } = result;
    expect((await stored(h))?.lastVerification).toEqual(withoutIdentity);
    expect(JSON.stringify(await h.registry.read())).not.toContain(EMAIL);
    const view = await h.service.get(ID);
    expect(view).toMatchObject({
      health: 'connected',
      authState: 'connected',
      identity: result.identity,
      lastVerification: result,
    });
    expect(h.logText()).not.toContain(EMAIL);
    expect(h.logText()).toContain('reason=user');
  });

  it('persists identity values when the user opted in', async () => {
    const h = harness(custom({ rememberIdentity: true }));
    h.authStatus.signedIn(FOLDER, { email: EMAIL });
    const result = await h.service.verify(ID, { reason: 'user' });
    expect((await stored(h))?.lastVerification).toEqual(result);
  });

  it('verifies the default account against the default config folder', async () => {
    const h = createAccountHarness({ registry: { accounts: [accountRecord({ id: ID })] } });
    h.authStatus.signedIn('default', { email: EMAIL }, { configDirectory: '/home/tester/.claude' });
    expect((await h.service.verify(ID, { reason: 'window-open' })).outcome).toBe('authenticated');
    expect(h.authStatus.calls[0]?.account).toEqual({ kind: 'default' });
    h.authStatus.signedIn(
      'default',
      { email: EMAIL },
      { configDirectory: '/home/tester/.claude/' },
    );
    expect(await h.service.verify(ID, { reason: 'user' })).toMatchObject({
      outcome: 'mismatch',
      errorCode: 'AWM-CFG-003',
    });
    expect((await h.service.get(ID)).authState).toBe('mismatch');
  });

  it('applies the confirmed identity and the expiry of the stored login', async () => {
    const h = harness(
      custom({ rememberIdentity: true, expectedIdentity: { email: EMAIL, orgId: 'org-1' } }),
    );
    h.authStatus.signedIn(FOLDER, { email: EMAIL, orgId: 'org-2' });
    expect(await h.service.verify(ID, { reason: 'user' })).toMatchObject({
      outcome: 'mismatch',
      errorCode: 'AWM-AUTH-008',
    });
    h.authStatus.signedIn(
      FOLDER,
      { email: EMAIL, orgId: 'org-1' },
      { loginExpiresAt: '2026-12-01T00:00:00.000Z' },
    );
    expect(await h.service.verify(ID, { reason: 'user' })).toMatchObject({
      outcome: 'expired',
      errorCode: 'AWM-AUTH-009',
    });
    expect(await h.service.get(ID)).toMatchObject({ health: 'expired', authState: 'expired' });
  });

  it('maps runner failures to error outcomes', async () => {
    const h = harness();
    h.authStatus.script(FOLDER, new AwmError('AWM-CMP-002'));
    expect((await h.service.verify(ID, { reason: 'user' })).errorCode).toBe('AWM-CMP-002');
    h.authStatus.script(FOLDER, new Error('spawn failed'));
    expect((await h.service.verify(ID, { reason: 'user' })).errorCode).toBe('AWM-PROC-001');
    h.authStatus.script(FOLDER, { kind: 'timeout' });
    expect((await h.service.verify(ID, { reason: 'user' })).errorCode).toBe('AWM-PROC-002');
    expect(h.logText()).toContain('The Claude CLI could not report the sign-in status');
  });

  it('turns unexpected internal failures into an error outcome', async () => {
    const h = harness();
    vi.spyOn(h.runtime, 'current').mockRejectedValueOnce(new Error('discovery crashed'));
    const result = await h.service.verify(ID, { reason: 'diagnostics' });
    expect(result).toEqual({ at: T0, outcome: 'error', errorCode: 'AWM-INT-001' });
    expect(h.logText()).toContain('Account verification failed unexpectedly');
  });

  it('records signed-out folders as disconnected', async () => {
    const h = harness();
    expect(await h.service.verify(ID, { reason: 'user' })).toMatchObject({
      outcome: 'unauthenticated',
      errorCode: 'AWM-AUTH-001',
    });
    expect(await h.service.get(ID)).toMatchObject({
      health: 'disconnected',
      authState: 'disconnected',
    });
  });
});

describe('RegistryAccountService.verify: single flight and persistence', () => {
  it('shares one run between concurrent callers and shows the account as verifying meanwhile', async () => {
    const h = harness();
    let release!: (value: AuthStatusResult) => void;
    const pending = new Promise<AuthStatusResult>((resolve) => {
      release = resolve;
    });
    const run = vi.spyOn(h.authStatus, 'run').mockReturnValue(pending);
    let events = 0;
    h.service.onDidChange(() => events++);
    const first = h.service.verify(ID, { reason: 'user' });
    const second = h.service.verify(ID, { reason: 'switch' });
    expect(second).toBe(first);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(await h.service.get(ID)).toMatchObject({
      verifying: true,
      health: 'verifying',
      authState: 'verifying',
    });
    release({
      kind: 'ok',
      exitCode: 0,
      status: {
        loggedIn: true,
        authMethod: 'claude.ai',
        authMethodRaw: 'claude.ai',
        apiProvider: 'firstParty',
        identity: {},
        configDirectory: FOLDER,
      },
    });
    expect((await first).outcome).toBe('authenticated');
    expect(await h.service.get(ID)).toMatchObject({ verifying: false, health: 'connected' });
    expect(events).toBeGreaterThanOrEqual(3);
    await h.service.verify(ID, { reason: 'user' });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('keeps the result in this window when the registry cannot be written', async () => {
    const h = harness();
    h.authStatus.signedIn(FOLDER, { email: EMAIL });
    h.registry.failNextUpdate = new Error('disk full');
    const result = await h.service.verify(ID, { reason: 'user' });
    expect(result.outcome).toBe('authenticated');
    expect((await stored(h))?.lastVerification).toBeUndefined();
    expect((await h.service.get(ID)).lastVerification).toEqual(result);
    expect(h.logText()).toContain('The verification result could not be saved');
  });

  it('does not resurrect an account removed while its verification was running', async () => {
    const h = harness();
    let release!: (value: AuthStatusResult) => void;
    vi.spyOn(h.authStatus, 'run').mockReturnValue(
      new Promise<AuthStatusResult>((resolve) => {
        release = resolve;
      }),
    );
    const flight = h.service.verify(ID, { reason: 'user' });
    await vi.waitFor(() => expect(h.authStatus.run).toHaveBeenCalled());
    await h.service.remove(ID);
    release({ kind: 'timeout' });
    expect((await flight).errorCode).toBe('AWM-PROC-002');
    expect((await h.registry.read()).accounts).toEqual([]);
  });

  it('prefers a newer verification written by another window', async () => {
    const h = harness();
    await h.service.verify(ID, { reason: 'user' });
    const newer = {
      at: '2026-12-02T13:00:00.000Z',
      outcome: 'authenticated' as const,
      cliVersion: '2.1.334',
    };
    h.registry.externalChange((doc) => ({
      ...doc,
      accounts: doc.accounts.map((a) => (a.id === ID ? { ...a, lastVerification: newer } : a)),
    }));
    expect((await h.service.get(ID)).lastVerification).toEqual(newer);
  });
});
