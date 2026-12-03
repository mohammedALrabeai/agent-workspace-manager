import { describe, expect, it } from 'vitest';

import type { PlatformId } from '../../../../src/adapters/platforms';
import type { SettingInspection } from '../../../../src/adapters/vscode/ports';
import type { ConfigDirRef } from '../../../../src/domain/account';
import {
  CREDENTIAL_ENVIRONMENT_VARIABLES,
  detectConflicts,
  TERMINAL_ENV_SETTINGS,
  terminalBlockers,
  type ConflictFinding,
  type ConflictInput,
  type PanelAccountState,
} from '../../../../src/modules/switching';
import { ACCOUNT_A, ACCOUNT_B } from './support/switching-harness';

const CUSTOM: ConfigDirRef = { kind: 'custom', path: '/home/tester/.claude-clients/a' };
const DEFAULT: ConfigDirRef = { kind: 'default' };
const PANEL_A: PanelAccountState = {
  source: 'profile-setting',
  configDir: CUSTOM.kind === 'custom' ? CUSTOM.path : '',
  accountId: ACCOUNT_A,
  appliedByExtension: true,
};

function inspection(
  key: string,
  layers: Partial<SettingInspection<unknown>> = {},
): SettingInspection<unknown> {
  return { key, workspaceFolderValues: [], ...layers };
}

function input(overrides: Partial<ConflictInput> = {}): ConflictInput {
  const platform = overrides.platform ?? 'linux';
  return {
    platform,
    hostEnv: {},
    terminalEnvSetting: inspection(TERMINAL_ENV_SETTINGS[platform]),
    processWrapperSetting: inspection('claudeCode.claudeProcessWrapper'),
    selected: { accountId: ACCOUNT_A, configDir: CUSTOM },
    panel: PANEL_A,
    ...overrides,
  };
}

const kinds = (findings: readonly ConflictFinding[]) => findings.map((finding) => finding.kind);

describe('detectConflicts', () => {
  it('finds nothing in a clean configuration', () => {
    expect(detectConflicts(input())).toEqual([]);
  });

  it.each([
    ['defaultValue', { defaultValue: { CLAUDE_CONFIG_DIR: '/x' } }],
    ['globalValue', { globalValue: { CLAUDE_CONFIG_DIR: '/x' } }],
    ['workspaceValue', { workspaceValue: { OTHER: '1', CLAUDE_CONFIG_DIR: '' } }],
    [
      'workspaceFolderValues',
      { workspaceFolderValues: [{ folder: '/w', value: { CLAUDE_CONFIG_DIR: 'rel' } }] },
    ],
  ])('reports CLAUDE_CONFIG_DIR in the terminal setting at the %s layer', (_layer, layers) => {
    const key = TERMINAL_ENV_SETTINGS.linux;
    expect(detectConflicts(input({ terminalEnvSetting: inspection(key, layers) }))).toEqual([
      { kind: 'terminal-setting-config-dir', subject: key },
    ]);
  });

  it('ignores null (which removes the variable), other names and non-object values', () => {
    const key = TERMINAL_ENV_SETTINGS.linux;
    const layers = {
      globalValue: { CLAUDE_CONFIG_DIR: null },
      workspaceValue: { claude_config_dir: '/x' },
      workspaceFolderValues: [
        { folder: '/w', value: ['CLAUDE_CONFIG_DIR'] },
        { folder: '/v', value: 'x' },
      ],
    };
    expect(detectConflicts(input({ terminalEnvSetting: inspection(key, layers) }))).toEqual([]);
  });

  it.each([
    ['darwin', 'terminal.integrated.env.osx'],
    ['linux', 'terminal.integrated.env.linux'],
    ['win32', 'terminal.integrated.env.windows'],
  ] as const)(
    'reads the %s terminal setting (%s), case-insensitively on Windows',
    (platform: PlatformId, key) => {
      expect(TERMINAL_ENV_SETTINGS[platform]).toBe(key);
      const name = platform === 'win32' ? 'Claude_Config_Dir' : 'CLAUDE_CONFIG_DIR';
      const findings = detectConflicts(
        input({ platform, terminalEnvSetting: inspection(key, { globalValue: { [name]: 'x' } }) }),
      );
      expect(findings).toEqual([{ kind: 'terminal-setting-config-dir', subject: key }]);
    },
  );

  it('reports an inherited CLAUDE_CONFIG_DIR (even empty) only when the default account is selected', () => {
    const selectedDefault = { accountId: ACCOUNT_A, configDir: DEFAULT };
    const panel: PanelAccountState = {
      source: 'inherited-environment',
      configDir: '',
      accountId: ACCOUNT_A,
      appliedByExtension: false,
    };
    expect(
      detectConflicts(
        input({ hostEnv: { CLAUDE_CONFIG_DIR: '' }, selected: selectedDefault, panel }),
      ),
    ).toEqual([{ kind: 'default-not-representable', subject: 'CLAUDE_CONFIG_DIR' }]);
    expect(detectConflicts(input({ hostEnv: { CLAUDE_CONFIG_DIR: '/x' } }))).toEqual([]);
    expect(
      kinds(
        detectConflicts(
          input({
            platform: 'win32',
            hostEnv: { claude_config_dir: 'C:\\x' },
            selected: selectedDefault,
            panel,
          }),
        ),
      ),
    ).toEqual(['default-not-representable']);
  });

  it('reports every non-empty credential or provider variable by name only', () => {
    const hostEnv: Record<string, string> = {};
    for (const name of CREDENTIAL_ENVIRONMENT_VARIABLES) hostEnv[name] = `value-of-${name}`;
    hostEnv.ANTHROPIC_API_KEY = '';
    const findings = detectConflicts(input({ hostEnv }));
    expect(findings.map((finding) => finding.subject)).toEqual(
      CREDENTIAL_ENVIRONMENT_VARIABLES.filter((name) => name !== 'ANTHROPIC_API_KEY'),
    );
    expect(new Set(kinds(findings))).toEqual(new Set(['credential-environment']));
    expect(JSON.stringify(findings)).not.toContain('value-of-');
  });

  it('covers the documented credential and provider variables', () => {
    expect(CREDENTIAL_ENVIRONMENT_VARIABLES).toEqual(
      expect.arrayContaining([
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
        'CLAUDE_CODE_OAUTH_TOKEN',
        'ANTHROPIC_PROFILE',
        'ANTHROPIC_FEDERATION_RULE_ID',
        'ANTHROPIC_ORGANIZATION_ID',
        'CLAUDE_CODE_USE_BEDROCK',
        'CLAUDE_CODE_USE_VERTEX',
        'CLAUDE_CODE_USE_FOUNDRY',
        'CLAUDE_CODE_USE_ANTHROPIC_AWS',
        'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
        'CLAUDE_CODE_USE_MANTLE',
      ]),
    );
  });

  it('matches credential names case-insensitively on Windows only', () => {
    expect(
      kinds(detectConflicts(input({ platform: 'win32', hostEnv: { anthropic_api_key: 'x' } }))),
    ).toEqual(['credential-environment']);
    expect(detectConflicts(input({ hostEnv: { anthropic_api_key: 'x' } }))).toEqual([]);
  });

  it('reports CLAUDE_SECURESTORAGE_CONFIG_DIR even when empty', () => {
    expect(detectConflicts(input({ hostEnv: { CLAUDE_SECURESTORAGE_CONFIG_DIR: '' } }))).toEqual([
      { kind: 'secure-storage-redirect', subject: 'CLAUDE_SECURESTORAGE_CONFIG_DIR' },
    ]);
  });

  it('reports a panel that uses another (or an unmanaged) account than the selection', () => {
    const panelB: PanelAccountState = {
      source: 'default',
      accountId: ACCOUNT_B,
      appliedByExtension: false,
    };
    const unmanaged: PanelAccountState = {
      source: 'inherited-environment',
      configDir: '/x',
      appliedByExtension: false,
    };
    expect(detectConflicts(input({ panel: panelB }))).toEqual([{ kind: 'panel-mismatch' }]);
    expect(kinds(detectConflicts(input({ panel: unmanaged })))).toEqual(['panel-mismatch']);
    expect(
      detectConflicts(input({ panel: { source: 'unavailable', appliedByExtension: false } })),
    ).toEqual([]);
    const { selected: _selected, ...withoutSelection } = input({ panel: panelB });
    expect(detectConflicts(withoutSelection)).toEqual([]);
  });

  it.each([
    [{ globalValue: '/opt/wrapper.sh' }, true],
    [{ workspaceValue: '/opt/wrapper.sh' }, true],
    [{ workspaceFolderValues: [{ folder: '/w', value: 'wrap' }] }, true],
    [{ defaultValue: '' }, false],
    [{ globalValue: '' }, false],
    [{ globalValue: null }, false],
  ])('reports claudeCode.claudeProcessWrapper set at any layer (%o -> %s)', (layers, expected) => {
    const findings = detectConflicts(
      input({ processWrapperSetting: inspection('claudeCode.claudeProcessWrapper', layers) }),
    );
    expect(findings).toEqual(
      expected ? [{ kind: 'process-wrapper-set', subject: 'claudeCode.claudeProcessWrapper' }] : [],
    );
  });

  it('lists findings in a stable order and freezes them', () => {
    const findings = detectConflicts(
      input({
        hostEnv: {
          CLAUDE_CONFIG_DIR: '/x',
          ANTHROPIC_API_KEY: 'k',
          CLAUDE_SECURESTORAGE_CONFIG_DIR: '/s',
        },
        selected: { accountId: ACCOUNT_A, configDir: DEFAULT },
        panel: { source: 'default', appliedByExtension: false },
        terminalEnvSetting: inspection(TERMINAL_ENV_SETTINGS.linux, {
          globalValue: { CLAUDE_CONFIG_DIR: '/t' },
        }),
        processWrapperSetting: inspection('claudeCode.claudeProcessWrapper', { globalValue: '/w' }),
      }),
    );
    expect(kinds(findings)).toEqual([
      'terminal-setting-config-dir',
      'default-not-representable',
      'credential-environment',
      'secure-storage-redirect',
      'panel-mismatch',
      'process-wrapper-set',
    ]);
    expect(Object.isFrozen(findings)).toBe(true);
    expect(Object.isFrozen(findings[0])).toBe(true);
  });
});

describe('terminalBlockers', () => {
  const all: ConflictFinding[] = [
    { kind: 'terminal-setting-config-dir', subject: 'terminal.integrated.env.linux' },
    { kind: 'default-not-representable', subject: 'CLAUDE_CONFIG_DIR' },
    { kind: 'credential-environment', subject: 'ANTHROPIC_API_KEY' },
    { kind: 'secure-storage-redirect', subject: 'CLAUDE_SECURESTORAGE_CONFIG_DIR' },
    { kind: 'panel-mismatch' },
    { kind: 'process-wrapper-set', subject: 'claudeCode.claudeProcessWrapper' },
  ];

  it('blocks a custom account only for a secure-storage redirect', () => {
    expect(kinds(terminalBlockers(all, 'custom'))).toEqual(['secure-storage-redirect']);
  });

  it('blocks the default account for anything that sets CLAUDE_CONFIG_DIR in its terminals', () => {
    expect(kinds(terminalBlockers(all, 'default'))).toEqual([
      'terminal-setting-config-dir',
      'default-not-representable',
      'secure-storage-redirect',
    ]);
  });
});
