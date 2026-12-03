/**
 * Security properties of the panel-account settings transaction (ADR-0009, ADR-0010; THREAT_MODEL):
 *  - a value this extension does not understand is never overwritten;
 *  - every other environment entry survives exactly (order, spelling, extra fields);
 *  - the default account is never written as a value (no "~/.claude", no "", no home path);
 *  - only the User/Profile value of claudeCode.environmentVariables is ever written (never workspace
 *    settings, never claudeCode.claudeProcessWrapper or any other key).
 */
import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../src/core/errors';
import type { AccountRecord } from '../../../src/domain/account';
import {
  ACCOUNT_A,
  ACCOUNT_DEFAULT,
  accountRecord,
  createHarness,
  folderOf,
  PANEL_KEY,
  type SwitchingHarness,
} from '../../unit/modules/switching/support/switching-harness';

const A_DIR = folderOf('linux', 'client-a');

function setup(): { h: SwitchingHarness; accounts: readonly AccountRecord[] } {
  const accounts = [
    accountRecord(ACCOUNT_A, 'Client A', { kind: 'custom', path: A_DIR }),
    accountRecord(ACCOUNT_DEFAULT, 'Personal', { kind: 'default' }),
  ];
  return { h: createHarness({ accounts }), accounts };
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  return error instanceof AwmError ? error.code : undefined;
}

describe('malformed settings are never overwritten', () => {
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ['null', null],
    ['a JSON object (wrong shape)', { CLAUDE_CONFIG_DIR: '/x' }],
    ['a string', 'CLAUDE_CONFIG_DIR=/x'],
    ['a number', 0],
    ['a boolean', false],
    ['an entry without a value', [{ name: 'CLAUDE_CONFIG_DIR' }]],
    ['an entry with an object value', [{ name: 'X', value: { nested: true } }]],
    ['an entry that is a string', ['FOO=bar']],
    ['an entry with a numeric name', [{ name: 1, value: 'x' }]],
    ['nested arrays', [[{ name: 'X', value: 'y' }]]],
  ];

  it.each(cases)(
    'refuses %s with AWM-CFG-008 in apply and restore, writing nothing',
    async (_label, value) => {
      const { h } = setup();
      const panel = h.panelService();
      await panel.apply(ACCOUNT_A);
      h.settingsPort.writes.length = 0;
      h.backup.requests.length = 0;
      h.setPanelSetting(value);
      expect(await codeOf(panel.apply(ACCOUNT_DEFAULT))).toBe('AWM-CFG-008');
      expect(await codeOf(panel.restorePrevious())).toBe('AWM-CFG-008');
      expect(h.settingsPort.writes).toEqual([]);
      expect(h.backup.requests).toEqual([]);
      expect(h.settingsPort.inspect(PANEL_KEY).globalValue).toEqual(value);
    },
  );

  it('keeps a JSON "__proto__" key as a plain property and never pollutes prototypes', async () => {
    const { h } = setup();
    const raw = '[{"name":"X","value":"y","__proto__":{"polluted":true}}]';
    h.setPanelSetting(JSON.parse(raw) as unknown);
    await h.panelService().apply(ACCOUNT_A);
    const written = h.settingsPort.inspect(PANEL_KEY).globalValue as unknown[];
    expect(JSON.stringify(written[0])).toBe(JSON.stringify((JSON.parse(raw) as unknown[])[0]));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(written[0])).toBe(Object.prototype);
  });
});

describe('other environment entries are preserved exactly', () => {
  it('keeps order, spelling, look-alike names and extra fields byte for byte', async () => {
    const { h } = setup();
    const others = [
      { name: 'CLAUDE_CONFIG_DIR_BACKUP', value: '/not/ours' },
      { name: 'claude_config_dir', value: '/linux-is-case-sensitive' },
      { name: 'HTTPS_PROXY', value: 'http://proxy.local:3128', comment: 'kept' },
      { name: '', value: '' },
      { name: 'UNICODE_ü', value: 'مرحبا' },
      { name: 'SPACES IN NAME', value: '  padded  ' },
    ];
    h.setPanelSetting([
      ...others.slice(0, 2),
      { name: 'CLAUDE_CONFIG_DIR', value: '/old' },
      ...others.slice(2),
    ]);
    const panel = h.panelService();
    await panel.apply(ACCOUNT_A);
    expect(h.settingsPort.inspect(PANEL_KEY).globalValue).toEqual([
      ...others.slice(0, 2),
      { name: 'CLAUDE_CONFIG_DIR', value: A_DIR },
      ...others.slice(2),
    ]);
    await panel.apply(ACCOUNT_DEFAULT);
    expect(h.settingsPort.inspect(PANEL_KEY).globalValue).toEqual(others);
  });

  it('keeps generated lists intact for every insertion position', async () => {
    for (let size = 0; size < 6; size++) {
      for (let position = 0; position <= size; position++) {
        const { h } = setup();
        const others = Array.from({ length: size }, (_, i) => ({
          name: `VAR_${i}`,
          value: `value ${i}`,
        }));
        const current = [...others];
        current.splice(position, 0, { name: 'CLAUDE_CONFIG_DIR', value: '/before' });
        h.setPanelSetting(current);
        await h.panelService().apply(ACCOUNT_A);
        const expected = [...others];
        expected.splice(position, 0, { name: 'CLAUDE_CONFIG_DIR', value: A_DIR });
        expect(h.settingsPort.inspect(PANEL_KEY).globalValue).toEqual(expected);
      }
    }
  });
});

describe('the default account is never written as a value', () => {
  it.each([
    ['an unset setting', undefined],
    ['an empty list', []],
    ['a custom entry', [{ name: 'CLAUDE_CONFIG_DIR', value: A_DIR }]],
    ['an explicit ~/.claude entry', [{ name: 'CLAUDE_CONFIG_DIR', value: '/home/tester/.claude' }]],
    ['an empty entry', [{ name: 'CLAUDE_CONFIG_DIR', value: '' }]],
  ])('removes CLAUDE_CONFIG_DIR starting from %s', async (_label, value) => {
    const { h } = setup();
    h.setPanelSetting(value);
    await h.panelService().apply(ACCOUNT_DEFAULT);
    for (const write of h.settingsPort.writes) {
      const text = JSON.stringify(write.value ?? null);
      expect(text).not.toContain('CLAUDE_CONFIG_DIR');
      expect(text).not.toContain('.claude');
    }
    const result = h.settingsPort.inspect(PANEL_KEY).globalValue;
    expect(result === undefined || (Array.isArray(result) && result.length === 0)).toBe(true);
  });
});

describe('only the panel setting of the User/Profile scope is written', () => {
  it('ignores workspace-level values and never touches other keys', async () => {
    const { h } = setup();
    h.settingsPort.set(PANEL_KEY, {
      workspaceValue: [{ name: 'CLAUDE_CONFIG_DIR', value: '/from/repository' }],
      workspaceFolderValues: [
        { folder: '/work/app', value: [{ name: 'CLAUDE_CONFIG_DIR', value: '/folder' }] },
      ],
    });
    h.settingsPort.set('claudeCode.claudeProcessWrapper', { globalValue: '' });
    const panel = h.panelService();
    await panel.apply(ACCOUNT_A);
    await panel.apply(ACCOUNT_DEFAULT);
    await panel.restorePrevious();
    expect(h.settingsPort.writes.length).toBeGreaterThan(0);
    for (const write of h.settingsPort.writes) {
      expect(write).toMatchObject({ key: PANEL_KEY, scope: 'global' });
      expect(write.folder).toBeUndefined();
    }
    expect(h.settingsPort.inspect(PANEL_KEY).workspaceValue).toEqual([
      { name: 'CLAUDE_CONFIG_DIR', value: '/from/repository' },
    ]);
    expect(h.settingsPort.inspect('claudeCode.claudeProcessWrapper').globalValue).toBe('');
  });

  it('writes the exact stored folder string (no realpath, no trailing-separator removal)', async () => {
    const spelled = '/home/tester/Linked Account/';
    const h = createHarness({
      accounts: [accountRecord(ACCOUNT_A, 'Linked', { kind: 'custom', path: spelled })],
      aliases: { '/home/tester/Linked Account': '/data/real-account' },
    });
    await h.panelService().apply(ACCOUNT_A);
    expect(h.settingsPort.inspect(PANEL_KEY).globalValue).toEqual([
      { name: 'CLAUDE_CONFIG_DIR', value: spelled },
    ]);
  });
});
