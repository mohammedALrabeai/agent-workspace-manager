import { describe, expect, it } from 'vitest';

import { TERMINAL_ENV_SETTINGS } from '../../../../../src/modules/diagnostics';
import { SETTINGS_CHECKS } from '../../../../../src/modules/diagnostics/checks/settings';
import { OFFICIAL_SETTINGS } from '../../../../../src/shared/ids';
import { createHarness } from '../support/diagnostics-harness';

const PANEL = OFFICIAL_SETTINGS.environmentVariables;

describe('settings checks', () => {
  it('lists its checks in report order', () => {
    expect(SETTINGS_CHECKS.map((check) => check.id)).toEqual([
      'settings.panel-config-dir-invalid',
      'settings.terminal-env-config-dir',
    ]);
  });

  describe('settings.panel-config-dir-invalid', () => {
    it('is ok when the panel setting is absent or has no CLAUDE_CONFIG_DIR entry', async () => {
      const h = createHarness();
      expect(await h.run('settings.panel-config-dir-invalid')).toEqual([
        { severity: 'ok', params: { setting: PANEL, configured: false } },
      ]);
      h.settingsPort.set(PANEL, {
        globalValue: [
          { name: 'ANTHROPIC_API_KEY', value: 'sk-ant-secret' },
          { name: 42, value: '' },
          { value: 'relative' },
          'junk',
          null,
          ['x'],
        ],
      });
      expect(await h.run('settings.panel-config-dir-invalid')).toEqual([
        { severity: 'ok', params: { setting: PANEL, configured: false } },
      ]);
    });

    it('is ok for an absolute value', async () => {
      const h = createHarness();
      h.settingsPort.set(PANEL, {
        globalValue: [{ name: 'CLAUDE_CONFIG_DIR', value: '/home/tester/.claude-clients/a' }],
      });
      expect(await h.run('settings.panel-config-dir-invalid')).toEqual([
        { severity: 'ok', params: { setting: PANEL, configured: true } },
      ]);
    });

    it('warns (AWM-CFG-002) for each empty or non-absolute entry, without its value', async () => {
      const h = createHarness();
      h.settingsPort.set(PANEL, {
        globalValue: [
          { name: 'CLAUDE_CONFIG_DIR', value: '' },
          { name: 'CLAUDE_CONFIG_DIR', value: 'clients/secret-client' },
          { name: 'CLAUDE_CONFIG_DIR', value: '~/.claude-clients/a' },
          { name: 'CLAUDE_CONFIG_DIR', value: 42 },
          { name: 'CLAUDE_CONFIG_DIR', value: '/fine' },
        ],
      });
      const results = await h.run('settings.panel-config-dir-invalid');
      expect(results.map((result) => result.params.problem)).toEqual([
        'empty',
        'relative',
        'tilde',
        'empty',
      ]);
      for (const result of results) {
        expect(result).toMatchObject({
          severity: 'warning',
          errorCode: 'AWM-CFG-002',
          recovery: 'openSettings',
        });
      }
      expect(JSON.stringify(results)).not.toContain('secret-client');
    });

    it('warns when the setting is not a list', async () => {
      const h = createHarness();
      h.settingsPort.set(PANEL, { globalValue: { CLAUDE_CONFIG_DIR: '/x' } });
      expect(await h.run('settings.panel-config-dir-invalid')).toEqual([
        {
          severity: 'warning',
          params: { setting: PANEL, problem: 'not-a-list' },
          errorCode: 'AWM-CFG-002',
          recovery: 'openSettings',
        },
      ]);
    });

    it('ignores workspace values of the machine-scoped setting', async () => {
      const h = createHarness();
      h.settingsPort.set(PANEL, { workspaceValue: [{ name: 'CLAUDE_CONFIG_DIR', value: '' }] });
      expect((await h.run('settings.panel-config-dir-invalid'))[0]?.severity).toBe('ok');
    });

    it('matches the variable name case-insensitively on Windows only', async () => {
      const windows = createHarness({ platform: 'win32' });
      windows.settingsPort.set(PANEL, { globalValue: [{ name: 'Claude_Config_Dir', value: 'x' }] });
      expect((await windows.run('settings.panel-config-dir-invalid'))[0]?.params.problem).toBe(
        'relative',
      );
      const linux = createHarness();
      linux.settingsPort.set(PANEL, { globalValue: [{ name: 'Claude_Config_Dir', value: 'x' }] });
      expect((await linux.run('settings.panel-config-dir-invalid'))[0]?.severity).toBe('ok');
      windows.settingsPort.set(PANEL, {
        globalValue: [{ name: 'CLAUDE_CONFIG_DIR', value: 'C:\\a' }],
      });
      expect((await windows.run('settings.panel-config-dir-invalid'))[0]?.params).toEqual({
        setting: PANEL,
        configured: true,
      });
    });
  });

  describe('settings.terminal-env-config-dir', () => {
    it.each([
      ['linux', 'terminal.integrated.env.linux'],
      ['darwin', 'terminal.integrated.env.osx'],
      ['win32', 'terminal.integrated.env.windows'],
    ] as const)('reads the %s key %s', async (platform, key) => {
      expect(TERMINAL_ENV_SETTINGS[platform]).toBe(key);
      const h = createHarness({ platform });
      expect(await h.run('settings.terminal-env-config-dir')).toEqual([
        { severity: 'ok', params: { setting: key } },
      ]);
      h.settingsPort.set(key, { globalValue: { CLAUDE_CONFIG_DIR: null } });
      expect(await h.run('settings.terminal-env-config-dir')).toEqual([
        {
          severity: 'warning',
          params: { setting: key, scopes: 'global' },
          errorCode: 'AWM-CFG-003',
          recovery: 'openSettings',
        },
      ]);
    });

    it('reports workspace and folder scopes and ignores unrelated variables', async () => {
      const h = createHarness();
      const key = 'terminal.integrated.env.linux';
      h.settingsPort.set(key, {
        globalValue: { PATH: '/x' },
        workspaceValue: { CLAUDE_CONFIG_DIR: '/secret/path' },
        workspaceFolderValues: [
          { folder: '/w', value: ['CLAUDE_CONFIG_DIR'] },
          { folder: '/v', value: { CLAUDE_CONFIG_DIR: '/y' } },
        ],
      });
      const results = await h.run('settings.terminal-env-config-dir');
      expect(results[0]?.params).toEqual({ setting: key, scopes: 'workspace,workspaceFolder' });
      expect(JSON.stringify(results)).not.toContain('/secret/path');
    });

    it('matches names case-insensitively on Windows', async () => {
      const h = createHarness({ platform: 'win32' });
      h.settingsPort.set('terminal.integrated.env.windows', {
        globalValue: { claude_config_dir: 'C:\\x' },
      });
      expect((await h.run('settings.terminal-env-config-dir'))[0]?.severity).toBe('warning');
    });
  });
});
