import { describe, expect, it } from 'vitest';

import type { PlatformId } from '../../../../src/adapters/platforms';
import type { ConfigDirRef } from '../../../../src/domain/account';
import {
  derivePanelState,
  isPanelSwitchVersion,
  isSupportedEnvironment,
  matchCustomAccount,
  panelMarker,
  parsePanelMarker,
  type PanelAccountCandidate,
  type PanelStateInput,
} from '../../../../src/modules/switching';
import { environmentInfo, FakeOfficialExtensionPort } from '../../../support/fakes';
import { ACCOUNT_A, ACCOUNT_B, ACCOUNT_DEFAULT } from './support/switching-harness';

const BACKUP = '00000000-0000-4000-8000-000000000501';
const A_DIR = '/home/tester/.claude-clients/a';
const B_DIR = '/home/tester/.claude-clients/b';

function candidates(...extra: PanelAccountCandidate[]): PanelAccountCandidate[] {
  return [
    { id: ACCOUNT_A, configDir: { kind: 'custom', path: A_DIR } },
    { id: ACCOUNT_B, configDir: { kind: 'custom', path: B_DIR } },
    ...extra,
  ];
}

const DEFAULT_ACCOUNT: PanelAccountCandidate = {
  id: ACCOUNT_DEFAULT,
  configDir: { kind: 'default' } satisfies ConfigDirRef,
};

function input(overrides: Partial<PanelStateInput> = {}): PanelStateInput {
  return {
    official: new FakeOfficialExtensionPort().detect(),
    environment: environmentInfo(),
    settingValue: undefined,
    hostEnv: {},
    platform: 'linux',
    accounts: candidates(),
    keyOf: (path) => path,
    marker: undefined,
    ...overrides,
  };
}

const entries = (value: string, name = 'CLAUDE_CONFIG_DIR') => [
  { name: 'FOO', value: 'bar' },
  { name, value },
];

describe('isSupportedEnvironment', () => {
  it.each([
    [{}, true],
    [{ remoteName: 'ssh-remote' }, false],
    [{ remoteName: '   ' }, true],
    [{ uiKind: 'web' as const }, false],
  ])('%o -> %s', (overrides, expected) => {
    expect(isSupportedEnvironment(environmentInfo(overrides))).toBe(expected);
  });
});

describe('isPanelSwitchVersion (numeric comparison with 2.1.284)', () => {
  it.each([
    ['2.1.284', true],
    ['2.1.334', true],
    [' 2.1.300 ', true],
    ['2.2.0', true],
    ['3.0.0', true],
    ['2.1.283', false],
    ['2.1.99', false],
    ['2.0.999', false],
    ['1.999.999', false],
    ['2.1.284-beta', false],
    ['2.1', false],
    ['v2.1.300', false],
    ['', false],
    [undefined, false],
  ])('%j -> %s', (version, expected) => {
    expect(isPanelSwitchVersion(version)).toBe(expected);
  });
});

describe('parsePanelMarker', () => {
  const at = '2026-12-02T12:00:00.000Z';

  it('accepts a stored marker and leaves out absent values', () => {
    expect(
      parsePanelMarker({
        applied: [{ name: 'CLAUDE_CONFIG_DIR', value: A_DIR }],
        backupId: BACKUP,
        at,
      }),
    ).toEqual({
      applied: [{ name: 'CLAUDE_CONFIG_DIR', value: A_DIR }],
      backupId: BACKUP,
      at,
    });
    expect(parsePanelMarker(panelMarker(undefined, [], BACKUP, at))).toEqual({
      previous: [],
      backupId: BACKUP,
      at,
    });
  });

  it.each([
    ['undefined', undefined],
    ['a string', 'marker'],
    ['an array', []],
    ['a bad backup id', { backupId: '../x', at }],
    ['a missing time', { backupId: BACKUP }],
    ['an invalid time', { backupId: BACKUP, at: 'yesterday' }],
    ['malformed applied', { applied: 'x', backupId: BACKUP, at }],
    ['malformed previous', { previous: [{ name: 1 }], backupId: BACKUP, at }],
  ])('ignores %s', (_label, raw) => {
    expect(parsePanelMarker(raw)).toBeUndefined();
  });
});

describe('matchCustomAccount', () => {
  it('matches the exact (NFC) string first, then the canonical key, never the default account', () => {
    const nfd = '/home/tester/Cafe\u0301';
    const list = candidates(DEFAULT_ACCOUNT, {
      id: 'nfc',
      configDir: { kind: 'custom', path: nfd.normalize('NFC') },
    });
    expect(matchCustomAccount(A_DIR, list, (p) => p)).toBe(ACCOUNT_A);
    expect(matchCustomAccount(nfd, list, (p) => p)).toBe('nfc');
    const keyOf = (path: string): string => path.toLowerCase().replace(/\/+$/, '');
    expect(matchCustomAccount('/HOME/tester/.claude-clients/B/', list, keyOf)).toBe(ACCOUNT_B);
    expect(matchCustomAccount('/home/tester/.claude', list, keyOf)).toBeUndefined();
  });
});

describe('derivePanelState', () => {
  it('is unavailable without the official extension or outside a local desktop window', () => {
    const missing = new FakeOfficialExtensionPort({ installed: false }).detect();
    expect(derivePanelState(input({ official: missing }))).toEqual({
      source: 'unavailable',
      appliedByExtension: false,
    });
    expect(
      derivePanelState(input({ environment: environmentInfo({ remoteName: 'wsl' }) })).source,
    ).toBe('unavailable');
    expect(
      derivePanelState(input({ environment: environmentInfo({ uiKind: 'web' }) })).source,
    ).toBe('unavailable');
  });

  it('reads an absolute profile-setting value and names the matching account', () => {
    expect(derivePanelState(input({ settingValue: entries(A_DIR) }))).toEqual({
      source: 'profile-setting',
      configDir: A_DIR,
      accountId: ACCOUNT_A,
      appliedByExtension: false,
    });
    expect(derivePanelState(input({ settingValue: entries('/elsewhere') }))).toEqual({
      source: 'profile-setting',
      configDir: '/elsewhere',
      appliedByExtension: false,
    });
  });

  it('matches a re-spelled folder by its canonical key', () => {
    const state = derivePanelState(
      input({
        settingValue: entries('/link/to/a'),
        keyOf: (path) => (path === '/link/to/a' ? A_DIR : path),
      }),
    );
    expect(state).toMatchObject({
      source: 'profile-setting',
      configDir: '/link/to/a',
      accountId: ACCOUNT_A,
    });
  });

  it.each([
    ['win32', 'claude_config_dir', 'C:\\Users\\Tester\\.claude-clients\\a', 'profile-setting'],
    ['linux', 'claude_config_dir', A_DIR, 'default'],
  ] as const)('on %s an entry named %s is %s', (platform: PlatformId, name, value, source) => {
    const accounts: PanelAccountCandidate[] = [
      { id: ACCOUNT_A, configDir: { kind: 'custom', path: value } },
    ];
    expect(
      derivePanelState(input({ platform, accounts, settingValue: entries(value, name) })).source,
    ).toBe(source);
  });

  it.each([
    ['', 'empty'],
    ['relative/folder', 'relative'],
    ['~/.claude-work', 'relative'],
    ['/bad\u0000path', 'relative'],
  ] as const)(
    'flags the ignored value %j as %s and follows the fallback chain',
    (value, invalidValue) => {
      expect(derivePanelState(input({ settingValue: entries(value) }))).toEqual({
        source: 'default',
        appliedByExtension: false,
        invalidValue,
      });
      expect(
        derivePanelState(
          input({ settingValue: entries(value), hostEnv: { CLAUDE_CONFIG_DIR: B_DIR } }),
        ),
      ).toEqual({
        source: 'inherited-environment',
        configDir: B_DIR,
        accountId: ACCOUNT_B,
        appliedByExtension: false,
        invalidValue,
      });
    },
  );

  it('treats a drive-relative Windows value as relative', () => {
    const state = derivePanelState(input({ platform: 'win32', settingValue: entries('C:claude') }));
    expect(state.invalidValue).toBe('relative');
  });

  it('uses the inherited value (case-insensitive name on Windows) when the setting has none', () => {
    expect(derivePanelState(input({ hostEnv: { CLAUDE_CONFIG_DIR: A_DIR } }))).toEqual({
      source: 'inherited-environment',
      configDir: A_DIR,
      accountId: ACCOUNT_A,
      appliedByExtension: false,
    });
    const accounts: PanelAccountCandidate[] = [
      { id: ACCOUNT_B, configDir: { kind: 'custom', path: 'D:\\claude\\b' } },
    ];
    expect(
      derivePanelState(
        input({ platform: 'win32', accounts, hostEnv: { Claude_Config_Dir: 'D:\\claude\\b' } }),
      ),
    ).toMatchObject({ source: 'inherited-environment', accountId: ACCOUNT_B });
  });

  it('reports an inherited empty or relative value without naming an account', () => {
    expect(derivePanelState(input({ hostEnv: { CLAUDE_CONFIG_DIR: '' } }))).toEqual({
      source: 'inherited-environment',
      configDir: '',
      appliedByExtension: false,
    });
    expect(
      derivePanelState(
        input({
          hostEnv: { CLAUDE_CONFIG_DIR: 'a' },
          accounts: [{ id: 'rel', configDir: { kind: 'custom', path: 'a' } }],
        }),
      ),
    ).toEqual({ source: 'inherited-environment', configDir: 'a', appliedByExtension: false });
  });

  it('falls back to the default account (only an account registered as the default folder matches)', () => {
    expect(derivePanelState(input())).toEqual({ source: 'default', appliedByExtension: false });
    expect(derivePanelState(input({ accounts: candidates(DEFAULT_ACCOUNT) }))).toEqual({
      source: 'default',
      accountId: ACCOUNT_DEFAULT,
      appliedByExtension: false,
    });
  });

  it('ignores a malformed setting for the source and never reports it as applied by the extension', () => {
    const marker = parsePanelMarker(
      panelMarker(undefined, undefined, BACKUP, '2026-12-02T12:00:00.000Z'),
    );
    expect(derivePanelState(input({ settingValue: { CLAUDE_CONFIG_DIR: A_DIR }, marker }))).toEqual(
      {
        source: 'default',
        appliedByExtension: false,
      },
    );
  });

  describe('appliedByExtension', () => {
    const at = '2026-12-02T12:00:00.000Z';

    it('is true while the effective CLAUDE_CONFIG_DIR equals the marker, even if other entries changed', () => {
      const marker = panelMarker(
        [{ name: 'CLAUDE_CONFIG_DIR', value: A_DIR }],
        undefined,
        BACKUP,
        at,
      );
      expect(
        derivePanelState(input({ settingValue: entries(A_DIR), marker })).appliedByExtension,
      ).toBe(true);
      expect(
        derivePanelState(input({ settingValue: entries(B_DIR), marker })).appliedByExtension,
      ).toBe(false);
      expect(derivePanelState(input({ settingValue: undefined, marker })).appliedByExtension).toBe(
        false,
      );
      expect(
        derivePanelState(input({ settingValue: entries(A_DIR), marker: undefined }))
          .appliedByExtension,
      ).toBe(false);
    });

    it('is true for a removed entry (default account) while no entry is present', () => {
      const marker = panelMarker(
        undefined,
        [{ name: 'CLAUDE_CONFIG_DIR', value: A_DIR }],
        BACKUP,
        at,
      );
      expect(derivePanelState(input({ settingValue: undefined, marker }))).toEqual({
        source: 'default',
        appliedByExtension: true,
      });
      expect(
        derivePanelState(input({ settingValue: entries(A_DIR), marker })).appliedByExtension,
      ).toBe(false);
    });
  });
});
