/**
 * Security properties of the window account (AGENTS.md rules 3 and 7; ADR-0006, ADR-0009, ADR-0012):
 *  - Restricted Mode blocks switching, verification and panel changes: nothing is written, nothing runs;
 *  - secrets in the inherited environment never reach state, logs, presence records or terminals;
 *  - terminals only ever receive CLAUDE_CONFIG_DIR with the exact stored folder string;
 *  - an unavailable account never leaves the window on another account's folder (no silent fallback).
 */
import { afterEach, describe, expect, it } from 'vitest';

import { AwmError } from '../../../src/core/errors';
import type { DefaultWindowAccountService } from '../../../src/modules/switching';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_DEFAULT,
  accountRecord,
  binding,
  createHarness,
  flush,
  folderOf,
  T0,
  verified,
  WINDOW_ID,
  type HarnessOptions,
  type SwitchingHarness,
} from '../../unit/modules/switching/support/switching-harness';

const A_DIR = folderOf('linux', 'client-a');
const B_DIR = folderOf('linux', 'client-b');
const SECRET = 'sk-ant-api03-fake-value-for-tests-only-0123456789'; // secret-scan:allow

let service: DefaultWindowAccountService | undefined;

afterEach(() => {
  service?.dispose();
  service = undefined;
});

function setup(options: HarnessOptions = {}): SwitchingHarness {
  return createHarness({
    accounts: [
      accountRecord(
        ACCOUNT_A,
        'Client A',
        { kind: 'custom', path: A_DIR },
        { lastVerification: verified('2026-12-02T11:30:00.000Z') },
      ),
      accountRecord(ACCOUNT_B, 'Client B', { kind: 'custom', path: B_DIR }),
      accountRecord(ACCOUNT_DEFAULT, 'Personal', { kind: 'default' }),
    ],
    ...options,
  });
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  return error instanceof AwmError ? error.code : undefined;
}

describe('Restricted Mode', () => {
  it('blocks select, verify, panel apply and panel restore without side effects', async () => {
    const h = setup({ trusted: false });
    h.accounts.script(ACCOUNT_A, verified(T0));
    service = h.windowService();
    await service.initialize();
    const panel = h.panelService();
    expect(await codeOf(service.select(ACCOUNT_A, 'manual'))).toBe('AWM-PERM-002');
    expect(await codeOf(service.select(ACCOUNT_DEFAULT, 'default-account'))).toBe('AWM-PERM-002');
    expect(await codeOf(service.verify())).toBe('AWM-PERM-002');
    expect(await codeOf(panel.apply(ACCOUNT_A))).toBe('AWM-PERM-002');
    expect(await codeOf(panel.restorePrevious())).toBe('AWM-PERM-002');
    expect(h.accounts.verifyCalls).toEqual([]);
    expect(h.terminal.windowEnvironment).toBeUndefined();
    expect(h.settingsPort.writes).toEqual([]);
    expect(h.backup.requests).toEqual([]);
    expect(service.state().phase).toBe('no-account');
  });

  it('never runs the CLI on window open, even when verification on open is enabled', async () => {
    const h = setup({ trusted: false });
    h.setExtensionSetting('verification.verifyOnWindowOpen', true);
    h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_B), via: 'exact' };
    service = h.windowService();
    await service.initialize();
    h.workspace.grantTrust();
    await flush();
    expect(h.accounts.verifyCalls).toEqual([]);
  });
});

describe('secrets in the inherited environment', () => {
  it('never appear in state, logs, presence records or terminal environments', async () => {
    const h = setup({
      hostEnv: {
        ANTHROPIC_API_KEY: SECRET,
        ANTHROPIC_AUTH_TOKEN: SECRET,
        CLAUDE_CODE_OAUTH_TOKEN: SECRET,
        CLAUDE_SECURESTORAGE_CONFIG_DIR: `/secret/${SECRET}`,
      },
    });
    h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_A), via: 'exact' };
    service = h.windowService();
    const states: unknown[] = [];
    service.onDidChange((state) => states.push(state));
    await service.initialize();
    h.accounts.script(ACCOUNT_B, verified(T0));
    await service.select(ACCOUNT_B, 'manual');
    await service.settled();
    const everything = JSON.stringify({
      states,
      current: service.state(),
      presence: [...h.presence.records.values()],
      terminal: h.terminal.windowEnvironment,
      logs: h.logText(),
    });
    expect(everything).not.toContain(SECRET);
    expect(service.state().conflicts.map((finding) => finding.subject)).toEqual([
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'CLAUDE_SECURESTORAGE_CONFIG_DIR',
      undefined,
    ]);
  });
});

describe('terminal environment', () => {
  it('contains only CLAUDE_CONFIG_DIR with the exact stored spelling', async () => {
    const spelled = '/home/tester/Accounts/Client A/';
    const h = createHarness({
      accounts: [accountRecord(ACCOUNT_A, 'Client A', { kind: 'custom', path: spelled })],
      aliases: { '/home/tester/Accounts': '/mnt/data/accounts' },
      hostEnv: { CLAUDE_CONFIG_DIR: '/inherited', ANTHROPIC_API_KEY: SECRET },
    });
    h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_A), via: 'exact' };
    service = h.windowService();
    await service.initialize();
    expect(h.terminal.windowEnvironment?.vars).toEqual({ CLAUDE_CONFIG_DIR: spelled });
  });

  it('never points terminals at a home-relative or relative folder', async () => {
    for (const path of ['~/.claude-clients/a', 'relative/a', '', 'C:relative']) {
      const h = createHarness({
        accounts: [accountRecord(ACCOUNT_A, 'Bad', { kind: 'custom', path })],
      });
      h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_A), via: 'exact' };
      service = h.windowService();
      const state = await service.initialize();
      expect(state.phase).toBe('error');
      expect(h.terminal.windowEnvironment).toBeUndefined();
      expect(await codeOf(service.select(ACCOUNT_A, 'manual'))).toBe('AWM-CFG-002');
      service.dispose();
    }
  });

  it('does not keep the previous account when the bound account becomes unavailable', async () => {
    const h = setup({ registry: { preferences: { defaultAccountId: ACCOUNT_B } } });
    h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_A), via: 'exact' };
    service = h.windowService();
    await service.initialize();
    expect(h.terminal.windowEnvironment?.vars).toEqual({ CLAUDE_CONFIG_DIR: A_DIR });
    h.bindings.resolution = { status: 'account-unavailable', binding: binding(ACCOUNT_A) };
    const state = await service.refresh();
    expect(state.phase).toBe('error');
    expect(h.terminal.windowEnvironment).toBeUndefined();
    await service.settled();
    expect(h.presence.records.get(WINDOW_ID)).not.toHaveProperty('selectedAccountId');
  });
});
