import { afterEach, describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { AccountRecord } from '../../../../src/domain/account';
import type { DefaultWindowAccountService } from '../../../../src/modules/switching';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_DEFAULT,
  accountRecord,
  binding,
  createHarness,
  folderOf,
  signedOut,
  T0,
  verified,
  type HarnessOptions,
  type SwitchingHarness,
} from './support/switching-harness';

const A_DIR = folderOf('linux', 'client-a');
const B_DIR = folderOf('linux', 'client-b');
const ONE_HOUR_AGO = '2026-12-02T11:00:00.000Z';
const TWO_DAYS_AGO = '2026-11-30T12:00:00.000Z';
const DESCRIPTION_A = "Agent Workspace Manager: account 'Client A' for this window";

function accounts(lastA?: AccountRecord['lastVerification']): AccountRecord[] {
  return [
    accountRecord(
      ACCOUNT_A,
      'Client A',
      { kind: 'custom', path: A_DIR },
      lastA ? { lastVerification: lastA } : {},
    ),
    accountRecord(ACCOUNT_B, 'Client B', { kind: 'custom', path: B_DIR }),
    accountRecord(ACCOUNT_DEFAULT, 'Personal', { kind: 'default' }),
  ];
}

let service: DefaultWindowAccountService | undefined;

afterEach(() => {
  service?.dispose();
  service = undefined;
});

function setup(options: HarnessOptions = {}): SwitchingHarness {
  const h = createHarness({ accounts: accounts(), ...options });
  // A collection left behind by the previous session (VS Code persists it).
  h.terminal.setWindowTerminalEnvironment({ CLAUDE_CONFIG_DIR: '/stale' }, 'previous session');
  return h;
}

function start(h: SwitchingHarness): Promise<ReturnType<DefaultWindowAccountService['state']>> {
  service = h.windowService();
  return service.initialize();
}

const bound = (accountId: string) =>
  ({ status: 'bound', binding: binding(accountId), via: 'exact' }) as const;

describe('initialize: workspace binding', () => {
  it('reuses a recent successful verification: active without running the CLI', async () => {
    const h = setup({ accounts: accounts(verified(ONE_HOUR_AGO)) });
    h.bindings.resolution = bound(ACCOUNT_A);
    const state = await start(h);
    expect(state).toEqual({
      phase: 'active',
      selectedAccountId: ACCOUNT_A,
      source: 'workspace-binding',
      selectedLabel: 'Client A',
      targets: [
        { target: 'terminal', verification: 'verified', at: ONE_HOUR_AGO },
        { target: 'gui-profile', verification: 'not-applied' },
      ],
      panel: { source: 'default', accountId: ACCOUNT_DEFAULT, appliedByExtension: false },
      conflicts: [{ kind: 'panel-mismatch' }],
      verifiedAt: ONE_HOUR_AGO,
    });
    expect(h.terminal.windowEnvironment).toEqual({
      vars: { CLAUDE_CONFIG_DIR: A_DIR },
      description: DESCRIPTION_A,
    });
    expect(h.accounts.verifyCalls).toEqual([]);
    expect(service?.state()).toBe(state);
  });

  it('requires verification when the last success is older than the maximum age', async () => {
    const h = setup({ accounts: accounts(verified(TWO_DAYS_AGO)) });
    h.bindings.resolution = bound(ACCOUNT_A);
    const state = await start(h);
    expect(state.phase).toBe('verification-required');
    expect(state.targets[0]).toEqual({
      target: 'terminal',
      verification: 'unverified',
      at: TWO_DAYS_AGO,
    });
    expect(state.verifiedAt).toBeUndefined();
  });

  it('honours the configured maximum age', async () => {
    const h = setup({ accounts: accounts(verified(ONE_HOUR_AGO)) });
    h.setExtensionSetting('verification.maxAgeMinutes', 30);
    h.bindings.resolution = bound(ACCOUNT_A);
    expect((await start(h)).phase).toBe('verification-required');
  });

  it('does not reuse a verification dated in the future', async () => {
    const h = setup({ accounts: accounts(verified('2026-12-02T13:00:00.000Z')) });
    h.bindings.resolution = bound(ACCOUNT_A);
    expect((await start(h)).phase).toBe('verification-required');
  });

  it('treats a failure from before the window opened as history (verification required)', async () => {
    const h = setup({ accounts: accounts(signedOut(ONE_HOUR_AGO)) });
    h.bindings.resolution = bound(ACCOUNT_A);
    const state = await start(h);
    expect(state.phase).toBe('verification-required');
    expect(state.targets[0]).toEqual({
      target: 'terminal',
      verification: 'unverified',
      at: ONE_HOUR_AGO,
    });
  });

  it('does not reuse a verification while the custom folder is missing', async () => {
    const h = setup({ accounts: accounts(verified(ONE_HOUR_AGO)) });
    h.accounts.missingFolders.add(ACCOUNT_A);
    h.bindings.resolution = bound(ACCOUNT_A);
    const state = await start(h);
    expect(state.phase).toBe('verification-required');
    expect(state.targets[0]).toEqual({ target: 'terminal', verification: 'unverified' });
  });

  it('verifies on window open when enabled (reason window-open)', async () => {
    const h = setup();
    h.setExtensionSetting('verification.verifyOnWindowOpen', true);
    h.accounts.script(ACCOUNT_A, verified(T0));
    h.bindings.resolution = bound(ACCOUNT_A);
    const state = await start(h);
    expect(h.accounts.verifyCalls).toEqual([{ id: ACCOUNT_A, reason: 'window-open' }]);
    expect(state.phase).toBe('active');
    expect(state.verifiedAt).toBe(T0);
  });

  it('shows the failure of the verification on window open', async () => {
    const h = setup({ accounts: accounts(verified(ONE_HOUR_AGO)) });
    h.setExtensionSetting('verification.verifyOnWindowOpen', true);
    h.accounts.script(ACCOUNT_A, signedOut(T0));
    h.bindings.resolution = bound(ACCOUNT_A);
    const state = await start(h);
    expect(state.phase).toBe('error');
    expect(state.targets[0]).toEqual({
      target: 'terminal',
      verification: 'failed',
      at: T0,
      errorCode: 'AWM-AUTH-001',
    });
  });

  it('never runs the CLI on window open in Restricted Mode', async () => {
    const h = setup({ trusted: false });
    h.setExtensionSetting('verification.verifyOnWindowOpen', true);
    h.bindings.resolution = bound(ACCOUNT_A);
    const state = await start(h);
    expect(h.accounts.verifyCalls).toEqual([]);
    expect(state.phase).toBe('verification-required');
    expect(h.terminal.windowEnvironment?.vars).toEqual({ CLAUDE_CONFIG_DIR: A_DIR });
    expect(h.logText()).toContain('skipped in Restricted Mode');
  });

  it('is an error without fallback when the bound account is not available (AWM-CFG-007)', async () => {
    const h = setup({ registry: { preferences: { defaultAccountId: ACCOUNT_B } } });
    h.bindings.resolution = {
      status: 'account-unavailable',
      binding: binding('00000000-0000-4000-8000-00000000dead'),
    };
    const state = await start(h);
    expect(state).toEqual({
      phase: 'error',
      targets: [
        { target: 'terminal', verification: 'not-applied', errorCode: 'AWM-CFG-007' },
        { target: 'gui-profile', verification: 'not-applied' },
      ],
      panel: { source: 'default', accountId: ACCOUNT_DEFAULT, appliedByExtension: false },
      conflicts: [],
    });
    expect(h.terminal.windowEnvironment).toBeUndefined();
    expect(h.logText()).toContain('AWM-CFG-007');
  });

  it('maps a bound account that vanished meanwhile to AWM-CFG-007', async () => {
    const h = setup();
    h.bindings.resolution = bound('00000000-0000-4000-8000-00000000dead');
    const state = await start(h);
    expect(state.phase).toBe('error');
    expect(state.targets[0]?.errorCode).toBe('AWM-CFG-007');
  });

  it('is an error (never a fallback) when the binding cannot be resolved', async () => {
    const h = setup({ registry: { preferences: { defaultAccountId: ACCOUNT_B } } });
    h.bindings.resolution = new AwmError('AWM-CFG-004');
    const state = await start(h);
    expect(state.phase).toBe('error');
    expect(state.targets[0]?.errorCode).toBe('AWM-CFG-004');
    expect(state.selectedAccountId).toBeUndefined();
    expect(h.terminal.windowEnvironment).toBeUndefined();
  });

  it('is an error when the stored folder string is unusable (AWM-CFG-002)', async () => {
    const h = setup({
      accounts: [accountRecord(ACCOUNT_A, 'Broken', { kind: 'custom', path: 'relative/folder' })],
    });
    h.bindings.resolution = bound(ACCOUNT_A);
    const state = await start(h);
    expect(state.phase).toBe('error');
    expect(state.targets[0]?.errorCode).toBe('AWM-CFG-002');
    expect(h.terminal.windowEnvironment).toBeUndefined();
  });
});

describe('initialize: failures while applying', () => {
  it('shows APPLY_FAILED and clears the unknown previous environment when the collection fails', async () => {
    const h = setup({ accounts: accounts(verified(ONE_HOUR_AGO)) });
    h.bindings.resolution = bound(ACCOUNT_A);
    const original = h.terminal.setWindowTerminalEnvironment.bind(h.terminal);
    h.terminal.setWindowTerminalEnvironment = () => {
      throw new Error('collection unavailable');
    };
    const state = await start(h);
    expect(state.phase).toBe('error');
    expect(state.selectedAccountId).toBeUndefined();
    expect(state.targets[0]).toEqual({
      target: 'terminal',
      verification: 'not-applied',
      errorCode: 'AWM-INT-001',
    });
    expect(h.terminal.windowEnvironment).toBeUndefined();
    expect(h.logText()).toContain('The window account could not be applied');
    // Retried on the next refresh once the collection works again.
    h.terminal.setWindowTerminalEnvironment = original;
    expect(await service!.refresh()).toMatchObject({
      phase: 'active',
      selectedAccountId: ACCOUNT_A,
    });
  });

  it('logs a terminal environment that cannot be cleared and still reports the error state', async () => {
    const h = setup();
    h.bindings.resolution = { status: 'account-unavailable', binding: binding(ACCOUNT_A) };
    h.terminal.clearWindowTerminalEnvironment = () => {
      throw new Error('collection unavailable');
    };
    const state = await start(h);
    expect(state.phase).toBe('error');
    expect(h.logText()).toContain('The terminal environment could not be cleared');
  });

  it('does not verify on window open while a conflict blocks the terminal target', async () => {
    const h = setup({ hostEnv: { CLAUDE_CONFIG_DIR: '/inherited' } });
    h.setExtensionSetting('verification.verifyOnWindowOpen', true);
    h.bindings.resolution = bound(ACCOUNT_DEFAULT);
    const state = await start(h);
    expect(state.phase).toBe('conflict');
    expect(h.accounts.verifyCalls).toEqual([]);
  });

  it('verifies on window open even when an older failure was recorded at the same instant', async () => {
    const h = setup({ accounts: accounts(signedOut(T0)) });
    h.setExtensionSetting('verification.verifyOnWindowOpen', true);
    h.accounts.script(ACCOUNT_A, verified(T0));
    h.bindings.resolution = bound(ACCOUNT_A);
    expect((await start(h)).phase).toBe('active');
  });
});

describe('initialize: no binding', () => {
  it('uses the explicit default account of the registry (source default-account)', async () => {
    const h = setup({ registry: { preferences: { defaultAccountId: ACCOUNT_B } } });
    const state = await start(h);
    expect(state).toMatchObject({
      phase: 'verification-required',
      selectedAccountId: ACCOUNT_B,
      source: 'default-account',
      selectedLabel: 'Client B',
    });
    expect(h.terminal.windowEnvironment?.vars).toEqual({ CLAUDE_CONFIG_DIR: B_DIR });
  });

  it('uses the default account for windows that cannot be bound', async () => {
    const h = setup({ registry: { preferences: { defaultAccountId: ACCOUNT_B } } });
    h.bindings.resolution = { status: 'not-bindable', reason: 'empty-window' };
    h.bindings.identity = { bindable: false, reason: 'empty-window' };
    expect((await start(h)).selectedAccountId).toBe(ACCOUNT_B);
  });

  it('selects nothing and clears the terminal environment without a default account', async () => {
    const h = setup();
    const state = await start(h);
    expect(state).toEqual({
      phase: 'no-account',
      targets: [
        { target: 'terminal', verification: 'not-applied' },
        { target: 'gui-profile', verification: 'not-applied' },
      ],
      panel: { source: 'default', accountId: ACCOUNT_DEFAULT, appliedByExtension: false },
      conflicts: [],
    });
    expect(h.terminal.windowEnvironment).toBeUndefined();
  });

  it('is an error when the default account no longer exists (AWM-CFG-006)', async () => {
    const h = setup({
      registry: { preferences: { defaultAccountId: '00000000-0000-4000-8000-00000000dead' } },
    });
    const state = await start(h);
    expect(state.phase).toBe('error');
    expect(state.targets[0]?.errorCode).toBe('AWM-CFG-006');
  });

  it('is an error when the registry cannot be read for the default account', async () => {
    const h = setup();
    h.registry.read = () => Promise.reject(new AwmError('AWM-CFG-004'));
    const state = await start(h);
    expect(state.phase).toBe('error');
    expect(state.targets[0]?.errorCode).toBe('AWM-CFG-004');
  });

  it('keeps possibly-moved bindings for the UI and selects nothing (no default fallback)', async () => {
    const h = setup({ registry: { preferences: { defaultAccountId: ACCOUNT_B } } });
    const moved = binding(ACCOUNT_A, '/old/place/app');
    h.bindings.resolution = { status: 'possibly-moved', candidates: [moved] };
    service = h.windowService();
    const state = await service.initialize();
    expect(state.phase).toBe('no-account');
    expect(service.possiblyMovedCandidates()).toEqual([moved]);
    expect(h.terminal.windowEnvironment).toBeUndefined();
  });
});

describe('initialize: environment and lifecycle', () => {
  it.each([
    ['a remote window', { remoteName: 'ssh-remote' }],
    ['VS Code for the Web', { uiKind: 'web' as const }],
  ])('selects nothing and injects nothing in %s', async (_label, environment) => {
    const h = setup({ environment, registry: { preferences: { defaultAccountId: ACCOUNT_B } } });
    h.bindings.resolution = bound(ACCOUNT_A);
    const state = await start(h);
    expect(state).toEqual({
      phase: 'no-account',
      targets: [
        { target: 'terminal', verification: 'not-applied' },
        { target: 'gui-profile', verification: 'not-applied' },
      ],
      panel: { source: 'unavailable', appliedByExtension: false },
      conflicts: [],
    });
    expect(h.terminal.windowEnvironment).toBeUndefined();
    expect(h.bindings.resolved).toEqual([]);
  });

  it('starts in no-account before initialize()', () => {
    const h = setup();
    service = h.windowService();
    expect(service.state().phase).toBe('no-account');
    expect(service.state().targets[0]?.verification).toBe('not-applied');
  });

  it('a second initialize() only refreshes', async () => {
    const h = setup({ accounts: accounts(verified(ONE_HOUR_AGO)) });
    h.bindings.resolution = bound(ACCOUNT_A);
    await start(h);
    h.setExtensionSetting('verification.verifyOnWindowOpen', true);
    const again = await service!.initialize();
    expect(again.phase).toBe('active');
    expect(h.accounts.verifyCalls).toEqual([]);
    expect(h.scheduler.timers).toHaveLength(1);
  });

  it('does nothing after dispose()', async () => {
    const h = setup();
    service = h.windowService();
    service.dispose();
    const state = await service.initialize();
    expect(state.phase).toBe('no-account');
    expect(h.bindings.resolved).toEqual([]);
    expect(await service.refresh()).toBe(state);
  });

  it('uses a custom description for the terminal environment (e.g. localized)', async () => {
    const h = setup({ registry: { preferences: { defaultAccountId: ACCOUNT_A } } });
    service = h.windowService({ describeTerminalEnvironment: (label) => `حساب ${label}` });
    await service.initialize();
    expect(h.terminal.windowEnvironment?.description).toBe('حساب Client A');
  });
});
