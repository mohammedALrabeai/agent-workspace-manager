import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AccountRecord } from '../../../../src/domain/account';
import {
  PANEL_MARKER_KEY,
  panelMarker,
  type DefaultWindowAccountService,
} from '../../../../src/modules/switching';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_DEFAULT,
  accountRecord,
  binding,
  createHarness,
  flush,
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
const TERMINAL_KEY = 'terminal.integrated.env.linux';
const BACKUP = '00000000-0000-4000-8000-000000000501';

function records(): AccountRecord[] {
  return [
    accountRecord(
      ACCOUNT_A,
      'Client A',
      { kind: 'custom', path: A_DIR },
      { lastVerification: verified(ONE_HOUR_AGO) },
    ),
    accountRecord(
      ACCOUNT_B,
      'Client B',
      { kind: 'custom', path: B_DIR },
      { lastVerification: verified(ONE_HOUR_AGO) },
    ),
    accountRecord(
      ACCOUNT_DEFAULT,
      'Personal',
      { kind: 'default' },
      { lastVerification: verified(ONE_HOUR_AGO) },
    ),
  ];
}

let h: SwitchingHarness;
let service: DefaultWindowAccountService;

function setup(options: HarnessOptions = {}): void {
  h = createHarness({ accounts: records(), ...options });
  h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_A), via: 'exact' };
  service = h.windowService();
}

beforeEach(() => setup());

afterEach(() => service.dispose());

function setAccount(id: string, change: (record: AccountRecord) => AccountRecord): void {
  h.registry.externalChange((doc) => ({
    ...doc,
    accounts: doc.accounts.map((account) => (account.id === id ? change(account) : account)),
  }));
}

describe('refresh after changes elsewhere', () => {
  it('follows a binding changed in another window (without the CLI)', async () => {
    await service.initialize();
    h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_B), via: 'exact' };
    h.registry.externalChange((doc) => doc);
    await flush();
    expect(service.state()).toMatchObject({
      phase: 'active',
      selectedAccountId: ACCOUNT_B,
      source: 'workspace-binding',
    });
    expect(h.terminal.windowEnvironment?.vars).toEqual({ CLAUDE_CONFIG_DIR: B_DIR });
    expect(h.accounts.verifyCalls).toEqual([]);
  });

  it('clears the account when the binding is removed and there is no default', async () => {
    await service.initialize();
    h.bindings.resolution = { status: 'unbound' };
    expect((await service.refresh()).phase).toBe('no-account');
    expect(h.terminal.windowEnvironment).toBeUndefined();
  });

  it('turns into an error (no fallback) when the bound account is removed', async () => {
    await service.initialize();
    h.bindings.resolution = { status: 'account-unavailable', binding: binding(ACCOUNT_A) };
    const state = await service.refresh();
    expect(state.phase).toBe('error');
    expect(state.targets[0]?.errorCode).toBe('AWM-CFG-007');
    expect(h.terminal.windowEnvironment).toBeUndefined();
    // Stable: refreshing again changes nothing.
    const events: unknown[] = [];
    service.onDidChange((next) => events.push(next));
    await service.refresh();
    expect(events).toEqual([]);
  });

  it('turns a removed manual selection into an error (AWM-CFG-006) instead of falling back', async () => {
    await service.initialize();
    h.accounts.script(ACCOUNT_B, verified(T0));
    await service.select(ACCOUNT_B, 'manual');
    h.registry.externalChange((doc) => ({
      ...doc,
      accounts: doc.accounts.filter((account) => account.id !== ACCOUNT_B),
    }));
    await flush();
    expect(service.state().phase).toBe('error');
    expect(service.state().targets[0]?.errorCode).toBe('AWM-CFG-006');
    expect(h.terminal.windowEnvironment).toBeUndefined();
  });

  it('drops to verification-required once the verification is older than the maximum age', async () => {
    expect((await service.initialize()).phase).toBe('active');
    h.clock.advance(24 * 60 * 60 * 1000);
    const state = await service.refresh();
    expect(state.phase).toBe('verification-required');
    expect(state.verifiedAt).toBeUndefined();
    expect(state.targets[0]).toEqual({
      target: 'terminal',
      verification: 'unverified',
      at: ONE_HOUR_AGO,
    });
  });

  it('shows a newer failed verification made elsewhere, and recovers after a newer success', async () => {
    await service.initialize();
    h.clock.advance(60_000);
    setAccount(ACCOUNT_A, (record) => ({
      ...record,
      lastVerification: signedOut(h.clock.now().toISOString()),
    }));
    await flush();
    expect(service.state().phase).toBe('error');
    expect(service.state().targets[0]).toMatchObject({
      verification: 'failed',
      errorCode: 'AWM-AUTH-001',
    });
    h.clock.advance(60_000);
    setAccount(ACCOUNT_A, (record) => ({
      ...record,
      lastVerification: verified(h.clock.now().toISOString()),
    }));
    await flush();
    expect(service.state().phase).toBe('active');
  });

  it('leaves an error once a newer, but already stale, success appears', async () => {
    await service.initialize();
    h.clock.advance(60_000);
    setAccount(ACCOUNT_A, (record) => ({
      ...record,
      lastVerification: signedOut(h.clock.now().toISOString()),
    }));
    await flush();
    h.setExtensionSetting('verification.maxAgeMinutes', 5);
    h.clock.advance(10 * 60_000);
    setAccount(ACCOUNT_A, (record) => ({
      ...record,
      lastVerification: verified(new Date(h.clock.now().getTime() - 6 * 60_000).toISOString()),
    }));
    await flush();
    expect(service.state().phase).toBe('verification-required');
  });

  it('renames the selection and its terminal description without losing the verification', async () => {
    await service.initialize();
    setAccount(ACCOUNT_A, (record) => ({ ...record, label: 'Client Alpha' }));
    await flush();
    expect(service.state()).toMatchObject({ phase: 'active', selectedLabel: 'Client Alpha' });
    expect(h.terminal.windowEnvironment?.description).toBe(
      "Agent Workspace Manager: account 'Client Alpha' for this window",
    );
  });

  it('keeps waiting for a running verification instead of reusing older evidence', async () => {
    let release!: () => void;
    h.accounts.script(
      ACCOUNT_B,
      () =>
        new Promise((resolve) => {
          release = () => resolve(verified(T0));
        }),
    );
    await service.initialize();
    const selecting = service.select(ACCOUNT_B, 'manual');
    await flush();
    expect((await service.refresh()).phase).toBe('verification-required');
    release();
    expect((await selecting).phase).toBe('active');
  });

  it('coalesces bursts of change notifications into one refresh', async () => {
    await service.initialize();
    const before = h.bindings.resolved.length;
    for (let i = 0; i < 5; i++) h.registry.externalChange((doc) => doc);
    await flush();
    expect(h.bindings.resolved.length - before).toBe(1);
  });

  it('rejects an explicit refresh with an AwmError when a port fails unexpectedly', async () => {
    await service.initialize();
    h.official.detect = () => {
      throw new Error('extension API unavailable');
    };
    const error: unknown = await service.refresh().catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'AwmError', code: 'AWM-INT-001' });
  });

  it('logs an unexpected refresh failure instead of throwing', async () => {
    await service.initialize();
    h.official.detect = () => {
      throw new Error('extension API unavailable');
    };
    h.registry.externalChange((doc) => doc);
    await flush();
    expect(h.logText()).toContain('The window account could not be refreshed');
  });
});

describe('change notifications', () => {
  it.each([
    ['the registry', () => h.registry.externalChange((doc) => doc)],
    ['the official extension', () => h.official.change({ version: '2.1.335' })],
    ['the workspace folders', () => h.workspace.change({ folders: ['/work/other'] })],
    ['workspace trust', () => h.workspace.grantTrust()],
    ["this extension's settings", () => h.setExtensionSetting('terminal.skipIdeAutoInstall', true)],
    [
      'claudeCode settings',
      () => void h.settingsPort.update('claudeCode.environmentVariables', [], 'global'),
    ],
    ['terminal environment settings', () => void h.settingsPort.update(TERMINAL_KEY, {}, 'global')],
  ])('re-evaluates after a change of %s', async (_label, change) => {
    await service.initialize();
    const before = h.bindings.resolved.length;
    change();
    await flush();
    expect(h.bindings.resolved.length).toBeGreaterThan(before);
  });

  it('ignores unrelated settings', async () => {
    await service.initialize();
    const before = h.bindings.resolved.length;
    await h.settingsPort.update('editor.fontSize', 14, 'global');
    await flush();
    expect(h.bindings.resolved.length).toBe(before);
  });

  it('stops listening after dispose()', async () => {
    await service.initialize();
    const before = h.bindings.resolved.length;
    service.dispose();
    h.registry.externalChange((doc) => doc);
    await flush();
    expect(h.bindings.resolved.length).toBe(before);
  });
});

describe('terminal environment and conflicts', () => {
  it('injects nothing when applyToNewTerminals is off, and applies again when it is turned on', async () => {
    h.setExtensionSetting('terminal.applyToNewTerminals', false);
    const state = await service.initialize();
    expect(state.phase).toBe('active');
    expect(h.terminal.windowEnvironment).toBeUndefined();
    h.setExtensionSetting('terminal.applyToNewTerminals', true);
    await flush();
    expect(h.terminal.windowEnvironment?.vars).toEqual({ CLAUDE_CONFIG_DIR: A_DIR });
    expect(service.state().phase).toBe('active');
  });

  it('blocks the default account while a terminal setting defines CLAUDE_CONFIG_DIR, until it is removed', async () => {
    h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_DEFAULT), via: 'exact' };
    h.settingsPort.set(TERMINAL_KEY, { globalValue: { CLAUDE_CONFIG_DIR: '/from/settings' } });
    const blocked = await service.initialize();
    expect(blocked.phase).toBe('conflict');
    expect(blocked.conflicts).toContainEqual({
      kind: 'terminal-setting-config-dir',
      subject: TERMINAL_KEY,
    });
    await h.settingsPort.update(TERMINAL_KEY, {}, 'global');
    await flush();
    expect(service.state().phase).toBe('active');
    expect(service.state().conflicts).toEqual([]);
  });

  it('only reports a terminal setting for a custom account (the collection wins)', async () => {
    h.settingsPort.set(TERMINAL_KEY, { globalValue: { CLAUDE_CONFIG_DIR: '/from/settings' } });
    const state = await service.initialize();
    expect(state.phase).toBe('active');
    expect(state.conflicts).toContainEqual({
      kind: 'terminal-setting-config-dir',
      subject: TERMINAL_KEY,
    });
  });

  it('reports but does not block an inherited value for the default account when terminals are not managed', async () => {
    setup({ hostEnv: { CLAUDE_CONFIG_DIR: '/inherited' } });
    h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_DEFAULT), via: 'exact' };
    h.setExtensionSetting('terminal.applyToNewTerminals', false);
    const state = await service.initialize();
    expect(state.phase).toBe('active');
    expect(state.conflicts).toContainEqual({
      kind: 'default-not-representable',
      subject: 'CLAUDE_CONFIG_DIR',
    });
  });

  it('reports credential variables by name; verification decides about them', async () => {
    setup({ hostEnv: { ANTHROPIC_API_KEY: 'secret-value-123', CLAUDE_CODE_USE_BEDROCK: '1' } });
    const state = await service.initialize();
    expect(state.conflicts).toEqual([
      { kind: 'credential-environment', subject: 'ANTHROPIC_API_KEY' },
      { kind: 'credential-environment', subject: 'CLAUDE_CODE_USE_BEDROCK' },
      { kind: 'panel-mismatch' },
    ]);
    expect(state.phase).toBe('active');
    expect(JSON.stringify(state)).not.toContain('secret-value-123');
  });

  it('reports a process wrapper', async () => {
    h.settingsPort.set('claudeCode.claudeProcessWrapper', { globalValue: '/opt/wrap.sh' });
    expect((await service.initialize()).conflicts).toContainEqual({
      kind: 'process-wrapper-set',
      subject: 'claudeCode.claudeProcessWrapper',
    });
  });
});

describe('panel', () => {
  it('marks the gui-profile target applied (unverifiable) when the panel uses the selected account', async () => {
    h.setPanelSetting([{ name: 'CLAUDE_CONFIG_DIR', value: A_DIR }]);
    await h.profileState.update(
      PANEL_MARKER_KEY,
      panelMarker([{ name: 'CLAUDE_CONFIG_DIR', value: A_DIR }], undefined, BACKUP, T0),
    );
    const state = await service.initialize();
    expect(state.panel).toEqual({
      source: 'profile-setting',
      configDir: A_DIR,
      accountId: ACCOUNT_A,
      appliedByExtension: true,
    });
    expect(state.targets[1]).toEqual({ target: 'gui-profile', verification: 'unverifiable' });
    expect(state.conflicts).toEqual([]);
  });

  it('reports a mismatch when the panel follows another account, and updates on panel changes', async () => {
    h.setPanelSetting([{ name: 'CLAUDE_CONFIG_DIR', value: B_DIR }]);
    const state = await service.initialize();
    expect(state.targets[1]?.verification).toBe('not-applied');
    expect(state.conflicts).toEqual([{ kind: 'panel-mismatch' }]);
    await h.settingsPort.update(
      'claudeCode.environmentVariables',
      [{ name: 'CLAUDE_CONFIG_DIR', value: A_DIR }],
      'global',
    );
    await flush();
    expect(service.state().conflicts).toEqual([]);
    expect(service.state().targets[1]?.verification).toBe('unverifiable');
  });

  it('shows the panel as unavailable when the official extension is uninstalled', async () => {
    await service.initialize();
    h.official.change({ installed: false });
    await flush();
    expect(service.state().panel).toEqual({ source: 'unavailable', appliedByExtension: false });
    expect(service.state().conflicts).toEqual([]);
  });
});
