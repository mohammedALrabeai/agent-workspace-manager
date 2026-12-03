import { beforeEach, describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { AccountRecord } from '../../../../src/domain/account';
import {
  PANEL_BASELINE_KEY,
  PANEL_MARKER_KEY,
  PANEL_OPERATIONS,
  parsePanelMarker,
  type SettingsPanelAccountService,
} from '../../../../src/modules/switching';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_DEFAULT,
  accountRecord,
  createHarness,
  FaultySettingsPort,
  flush,
  folderOf,
  PANEL_KEY,
  type SwitchingHarness,
} from './support/switching-harness';

const A_DIR = folderOf('linux', 'client-a');
const B_DIR = folderOf('linux', 'client-b');
const FOO = { name: 'FOO', value: 'bar' };
const PROXY = { name: 'HTTPS_PROXY', value: 'http://proxy.local:3128' };
const dirEntry = (value: string) => ({ name: 'CLAUDE_CONFIG_DIR', value });

const ACCOUNTS: readonly AccountRecord[] = [
  accountRecord(ACCOUNT_A, 'Client A', { kind: 'custom', path: A_DIR }),
  accountRecord(ACCOUNT_B, 'Client B', { kind: 'custom', path: B_DIR }),
  accountRecord(ACCOUNT_DEFAULT, 'Personal', { kind: 'default' }),
];

let h: SwitchingHarness;
let port: FaultySettingsPort;
let panel: SettingsPanelAccountService;

beforeEach(() => {
  port = new FaultySettingsPort();
  h = createHarness({ accounts: ACCOUNTS, settingsPort: port });
  panel = h.panelService();
});

async function rejection(promise: Promise<unknown>): Promise<AwmError> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AwmError);
  return error as AwmError;
}

function panelValue(): unknown {
  return port.inspect(PANEL_KEY).globalValue;
}

function marker() {
  return parsePanelMarker(h.profileState.get(PANEL_MARKER_KEY));
}

describe('preflight', () => {
  it('reports a supported setup with the current value and other known windows', async () => {
    h.setPanelSetting([FOO, dirEntry(A_DIR)]);
    await h.presence.publish({ windowId: 'other-1', pid: 1, appliedTargets: [], updatedAt: 'x' });
    await h.presence.publish({ windowId: 'other-2', pid: 2, appliedTargets: [], updatedAt: 'x' });
    h.presence.ownWindowId = 'this-window';
    expect(await panel.preflight()).toEqual({
      officialExtensionInstalled: true,
      officialExtensionVersion: '2.1.334',
      versionSupported: true,
      environmentSupported: true,
      otherWindowsKnown: 2,
      currentValue: A_DIR,
    });
  });

  it('reports an old, missing or unknown official extension and unsupported windows', async () => {
    h.official.change({ version: '2.1.283' });
    expect(await panel.preflight()).toMatchObject({
      versionSupported: false,
      officialExtensionVersion: '2.1.283',
    });
    h.official.change({ version: undefined });
    expect(await panel.preflight()).toMatchObject({ versionSupported: false });
    h.official.change({ installed: false, version: '2.1.334' });
    expect(await panel.preflight()).toMatchObject({
      officialExtensionInstalled: false,
      versionSupported: false,
    });
    h.environment = { ...h.environment, remoteName: 'ssh-remote' };
    expect((await h.panelService().preflight()).environmentSupported).toBe(false);
  });

  it('counts no other windows when presence cannot be listed', async () => {
    h.presence.others = () => Promise.reject(new Error('presence unreadable'));
    expect((await panel.preflight()).otherWindowsKnown).toBe(0);
    expect(h.logText()).toContain('Other windows could not be listed');
  });

  it('has no current value for a malformed setting', async () => {
    h.setPanelSetting('CLAUDE_CONFIG_DIR=/x');
    expect((await panel.preflight()).currentValue).toBeUndefined();
  });
});

describe('apply', () => {
  it('writes the exact folder string, keeps other entries, records baseline, backup and marker', async () => {
    h.setPanelSetting([FOO, PROXY]);
    const result = await panel.apply(ACCOUNT_A);
    expect(result.reloadRecommended).toBe(true);
    expect(panelValue()).toEqual([FOO, PROXY, dirEntry(A_DIR)]);
    expect(port.writes).toEqual([
      { key: PANEL_KEY, value: [FOO, PROXY, dirEntry(A_DIR)], scope: 'global' },
    ]);
    expect(h.backup.requests.map((request) => request.operation)).toEqual([
      PANEL_OPERATIONS.baseline,
      PANEL_OPERATIONS.apply,
    ]);
    for (const request of h.backup.requests) {
      expect(request.settings).toEqual([
        {
          section: 'claudeCode',
          key: 'environmentVariables',
          scope: 'global',
          value: [FOO, PROXY],
        },
      ]);
      expect(request.kind).toBe('automatic');
      expect(request.paths).toEqual([]);
    }
    const baselineId = h.profileState.get(PANEL_BASELINE_KEY);
    expect(h.backup.manifests.get(String(baselineId))?.operation).toBe('settings.baseline');
    expect(marker()).toEqual({
      applied: [FOO, PROXY, dirEntry(A_DIR)],
      previous: [FOO, PROXY],
      backupId: result.backupId,
      at: '2026-12-02T12:00:00.000Z',
    });
    expect(panel.state()).toMatchObject({
      source: 'profile-setting',
      configDir: A_DIR,
      appliedByExtension: true,
    });
  });

  it('takes the baseline only once per profile', async () => {
    await panel.apply(ACCOUNT_A);
    await panel.apply(ACCOUNT_B);
    expect(h.backup.requests.map((request) => request.operation)).toEqual([
      'settings.baseline',
      'settings.apply',
      'settings.apply',
    ]);
    expect(panelValue()).toEqual([dirEntry(B_DIR)]);
    expect(marker()?.previous).toEqual([dirEntry(A_DIR)]);
  });

  it('replaces an existing entry in place (any spelling on Windows)', async () => {
    const win = createHarness({
      platform: 'win32',
      accounts: [
        accountRecord(ACCOUNT_A, 'A', {
          kind: 'custom',
          path: 'C:\\Users\\Tester\\.claude-clients\\a',
        }),
      ],
    });
    win.setPanelSetting([{ name: 'claude_config_dir', value: 'D:\\old' }, FOO]);
    await win.panelService().apply(ACCOUNT_A);
    expect(win.settingsPort.inspect(PANEL_KEY).globalValue).toEqual([
      dirEntry('C:\\Users\\Tester\\.claude-clients\\a'),
      FOO,
    ]);
  });

  it('removes the entry for the default account instead of writing a value', async () => {
    h.setPanelSetting([dirEntry(A_DIR), FOO]);
    await panel.apply(ACCOUNT_DEFAULT);
    expect(panelValue()).toEqual([FOO]);
    h.setPanelSetting([dirEntry(A_DIR)]);
    await panel.apply(ACCOUNT_DEFAULT);
    expect(panelValue()).toBeUndefined();
    expect(panel.state()).toEqual({
      source: 'default',
      accountId: ACCOUNT_DEFAULT,
      appliedByExtension: true,
    });
  });

  it('changes nothing when the setting already selects the account (no reload, marker kept)', async () => {
    await panel.apply(ACCOUNT_A);
    const before = h.profileState.get(PANEL_MARKER_KEY);
    port.writes.length = 0;
    const again = await panel.apply(ACCOUNT_A);
    expect(again.reloadRecommended).toBe(false);
    expect(port.writes).toEqual([]);
    expect(h.profileState.get(PANEL_MARKER_KEY)).toBe(before);
    expect(h.backup.manifests.has(again.backupId)).toBe(true);
  });

  it.each([
    ['null', null],
    ['an object', { CLAUDE_CONFIG_DIR: '/x' }],
    ['a string', 'x'],
    ['a list with a bad entry', [FOO, { name: 'X', value: 1 }]],
  ])('never overwrites a malformed setting (%s): AWM-CFG-008', async (_label, value) => {
    h.setPanelSetting(value);
    const error = await rejection(panel.apply(ACCOUNT_A));
    expect(error).toMatchObject({ code: 'AWM-CFG-008', details: { reason: 'malformed-setting' } });
    expect(port.writes).toEqual([]);
    expect(h.backup.requests).toEqual([]);
    expect(panelValue()).toEqual(value);
  });

  it('runs the preflight checks first (environment, installed, version)', async () => {
    h.official.change({ version: '2.1.200' });
    expect((await rejection(panel.apply(ACCOUNT_A))).code).toBe('AWM-CMP-004');
    h.official.change({ installed: false });
    expect((await rejection(panel.apply(ACCOUNT_A))).code).toBe('AWM-CMP-003');
    h.environment = { ...h.environment, uiKind: 'web' };
    expect((await rejection(h.panelService().apply(ACCOUNT_A))).code).toBe('AWM-CMP-005');
    expect(port.writes).toEqual([]);
    expect(h.backup.requests).toEqual([]);
  });

  it('refuses unknown accounts, unusable and missing folders before anything is written', async () => {
    expect((await rejection(panel.apply('00000000-0000-4000-8000-00000000dead'))).code).toBe(
      'AWM-CFG-006',
    );
    await h.registry.update((doc) => ({
      ...doc,
      accounts: [
        ...doc.accounts,
        accountRecord('00000000-0000-4000-8000-0000000000c3', 'Bad', {
          kind: 'custom',
          path: '~/x',
        }),
      ],
    }));
    expect(await rejection(panel.apply('00000000-0000-4000-8000-0000000000c3'))).toMatchObject({
      code: 'AWM-CFG-002',
      details: { reason: 'tilde' },
    });
    h.accounts.missingFolders.add(ACCOUNT_A);
    expect((await rejection(panel.apply(ACCOUNT_A))).code).toBe('AWM-CFG-001');
    expect(port.writes).toEqual([]);
    expect(h.backup.requests).toEqual([]);
  });

  it('is refused in Restricted Mode', async () => {
    h.trusted = false;
    expect((await rejection(panel.apply(ACCOUNT_A))).code).toBe('AWM-PERM-002');
    expect((await rejection(panel.restorePrevious())).code).toBe('AWM-PERM-002');
    expect(port.writes).toEqual([]);
  });

  it('stops before writing when the baseline backup or its id cannot be stored', async () => {
    h.backup.failNext = new AwmError('AWM-BAK-001');
    expect((await rejection(panel.apply(ACCOUNT_A))).code).toBe('AWM-BAK-001');
    h.profileState.update = () => Promise.reject(new Error('globalState unavailable'));
    expect(await rejection(panel.apply(ACCOUNT_A))).toMatchObject({
      code: 'AWM-CFG-008',
      details: { reason: 'profile-state-unwritable', key: PANEL_BASELINE_KEY },
    });
    expect(port.writes).toEqual([]);
  });

  it('rolls back a failed write: previous value kept, marker restored, AWM-CFG-008', async () => {
    h.setPanelSetting([FOO]);
    await panel.apply(ACCOUNT_A);
    const markerBefore = h.profileState.get(PANEL_MARKER_KEY);
    port.faults.push({ kind: 'throw' });
    const error = await rejection(panel.apply(ACCOUNT_B));
    expect(error).toMatchObject({ code: 'AWM-CFG-008', details: { reason: 'write-failed' } });
    expect(panelValue()).toEqual([FOO, dirEntry(A_DIR)]);
    expect(h.profileState.get(PANEL_MARKER_KEY)).toEqual(markerBefore);
  });

  it('writes the previous value back after a read-back mismatch', async () => {
    h.setPanelSetting([FOO]);
    port.faults.push({ kind: 'store', value: [FOO, dirEntry('/tampered')] });
    const error = await rejection(panel.apply(ACCOUNT_A));
    expect(error.details.reason).toBe('read-back-mismatch');
    expect(panelValue()).toEqual([FOO]);
    expect(h.profileState.get(PANEL_MARKER_KEY)).toBeUndefined();
  });

  it('reports AWM-TX-002 when the rollback fails too', async () => {
    port.faults.push({ kind: 'store', value: ['garbage'] }, { kind: 'throw' });
    expect((await rejection(panel.apply(ACCOUNT_A))).code).toBe('AWM-TX-002');
  });

  it('writes the marker before the setting, so change listeners already see it', async () => {
    const seen: boolean[] = [];
    port.onDidChange(() => seen.push(panel.state().appliedByExtension));
    await panel.apply(ACCOUNT_A);
    expect(seen).toEqual([true]);
  });

  it('runs one panel change at a time', async () => {
    const results = await Promise.all([panel.apply(ACCOUNT_A), panel.apply(ACCOUNT_B)]);
    expect(results.map((result) => result.reloadRecommended)).toEqual([true, true]);
    expect(panelValue()).toEqual([dirEntry(B_DIR)]);
    expect(marker()?.previous).toEqual([dirEntry(A_DIR)]);
  });
});

describe('restorePrevious', () => {
  it('restores the previous value verbatim while the setting is unchanged, then clears the marker', async () => {
    const original = [
      { name: 'claude_config_dir', value: '/linux-lower-case' },
      dirEntry('/x'),
      FOO,
    ];
    h.setPanelSetting(original);
    await panel.apply(ACCOUNT_A);
    await panel.restorePrevious();
    expect(panelValue()).toEqual(original);
    expect(h.profileState.get(PANEL_MARKER_KEY)).toBeUndefined();
    expect(h.backup.requests.at(-1)).toMatchObject({
      operation: PANEL_OPERATIONS.restore,
      settings: [
        {
          value: [{ name: 'claude_config_dir', value: '/linux-lower-case' }, dirEntry(A_DIR), FOO],
        },
      ],
    });
  });

  it('restores only CLAUDE_CONFIG_DIR when other entries were edited since', async () => {
    h.setPanelSetting([dirEntry('/original')]);
    await panel.apply(ACCOUNT_A);
    h.setPanelSetting([FOO, dirEntry(A_DIR), PROXY]);
    await panel.restorePrevious();
    expect(panelValue()).toEqual([FOO, dirEntry('/original'), PROXY]);
  });

  it('removes the setting again when it was not set before', async () => {
    await panel.apply(ACCOUNT_A);
    await panel.restorePrevious();
    expect(panelValue()).toBeUndefined();
  });

  it('uses the baseline once the marker is gone (one step back, then the original)', async () => {
    h.setPanelSetting([FOO]);
    await panel.apply(ACCOUNT_A);
    await panel.apply(ACCOUNT_B);
    await panel.restorePrevious();
    expect(panelValue()).toEqual([FOO, dirEntry(A_DIR)]);
    await panel.restorePrevious();
    expect(panelValue()).toEqual([FOO]);
    await panel.restorePrevious();
    expect(panelValue()).toEqual([FOO]);
    expect(h.profileState.get(PANEL_BASELINE_KEY)).toBeDefined();
  });

  it('restores an unset baseline by removing only CLAUDE_CONFIG_DIR', async () => {
    await panel.apply(ACCOUNT_A);
    await panel.restorePrevious();
    h.setPanelSetting([FOO, dirEntry(B_DIR)]);
    await panel.restorePrevious();
    expect(panelValue()).toEqual([FOO]);
  });

  it('clears the marker even when nothing had to change', async () => {
    await panel.apply(ACCOUNT_A);
    h.setPanelSetting(undefined);
    await panel.restorePrevious();
    expect(h.profileState.get(PANEL_MARKER_KEY)).toBeUndefined();
    expect(panelValue()).toBeUndefined();
  });

  it('fails with AWM-BAK-003 when there is nothing to restore', async () => {
    expect(await rejection(panel.restorePrevious())).toMatchObject({
      code: 'AWM-BAK-003',
      details: { reason: 'no-previous-panel-value' },
    });
    await h.profileState.update(PANEL_BASELINE_KEY, '00000000-0000-4000-8000-00000000dead');
    expect((await rejection(panel.restorePrevious())).code).toBe('AWM-BAK-003');
  });

  it('validates the baseline backup before using it (AWM-BAK-002)', async () => {
    const empty = await h.backup.create({
      kind: 'automatic',
      operation: 'settings.baseline',
      description: 'x',
      paths: [],
    });
    await h.profileState.update(PANEL_BASELINE_KEY, empty.id);
    expect(await rejection(panel.restorePrevious())).toMatchObject({
      code: 'AWM-BAK-002',
      details: { reason: 'settings-entry-missing' },
    });
    const tampered = await h.backup.create({
      kind: 'automatic',
      operation: 'settings.baseline',
      description: 'x',
      paths: [],
      settings: [
        {
          section: 'claudeCode',
          key: 'environmentVariables',
          scope: 'global',
          value: 'not-a-list',
        },
      ],
    });
    await h.profileState.update(PANEL_BASELINE_KEY, tampered.id);
    expect(await rejection(panel.restorePrevious())).toMatchObject({
      code: 'AWM-BAK-002',
      details: { reason: 'settings-entry-invalid' },
    });
    expect(port.writes).toEqual([]);
  });

  it('never overwrites a malformed current value', async () => {
    await panel.apply(ACCOUNT_A);
    h.setPanelSetting({ CLAUDE_CONFIG_DIR: 'hand-edited' });
    port.writes.length = 0;
    expect((await rejection(panel.restorePrevious())).code).toBe('AWM-CFG-008');
    expect(port.writes).toEqual([]);
    expect(marker()).toBeDefined();
  });

  it('keeps the marker when the restore is rolled back', async () => {
    await panel.apply(ACCOUNT_A);
    const before = h.profileState.get(PANEL_MARKER_KEY);
    port.faults.push({ kind: 'throw' });
    expect((await rejection(panel.restorePrevious())).code).toBe('AWM-CFG-008');
    expect(h.profileState.get(PANEL_MARKER_KEY)).toEqual(before);
    expect(panelValue()).toEqual([dirEntry(A_DIR)]);
  });

  it('is refused in remote or web windows', async () => {
    await panel.apply(ACCOUNT_A);
    h.environment = { ...h.environment, remoteName: 'wsl' };
    expect((await rejection(h.panelService().restorePrevious())).code).toBe('AWM-CMP-005');
  });
});

describe('state, refresh and retention', () => {
  it('follows registry changes to name the panel account', async () => {
    h.setPanelSetting([dirEntry('/home/tester/.claude-clients/new')]);
    expect(await panel.refresh()).toMatchObject({ source: 'profile-setting' });
    expect(panel.state().accountId).toBeUndefined();
    await h.registry.update((doc) => ({
      ...doc,
      accounts: [
        ...doc.accounts,
        accountRecord('00000000-0000-4000-8000-0000000000e5', 'New', {
          kind: 'custom',
          path: '/home/tester/.claude-clients/new',
        }),
      ],
    }));
    await flush();
    expect(panel.state().accountId).toBe('00000000-0000-4000-8000-0000000000e5');
    panel.dispose();
  });

  it('lists the backups it still needs for retention', async () => {
    expect(panel.protectedBackupIds()).toEqual([]);
    const result = await panel.apply(ACCOUNT_A);
    const baseline = String(h.profileState.get(PANEL_BASELINE_KEY));
    expect(panel.protectedBackupIds()).toEqual([baseline, result.backupId]);
    await panel.restorePrevious();
    expect(panel.protectedBackupIds()).toEqual([baseline]);
  });

  it('ignores an invalid stored baseline id (a new baseline is recorded)', async () => {
    await h.profileState.update(PANEL_BASELINE_KEY, '../../etc');
    await panel.apply(ACCOUNT_A);
    expect(h.backup.requests[0]?.operation).toBe('settings.baseline');
    expect(h.profileState.get(PANEL_BASELINE_KEY)).not.toBe('../../etc');
  });
});
