import { describe, expect, it } from 'vitest';

import { COMPATIBILITY_CHECKS } from '../../../../../src/modules/diagnostics/checks/compatibility';
import { OFFICIAL_SETTINGS } from '../../../../../src/shared/ids';
import { createHarness } from '../support/diagnostics-harness';

describe('compatibility checks', () => {
  it('lists its checks in report order', () => {
    expect(COMPATIBILITY_CHECKS.map((check) => check.id)).toEqual([
      'official.installed',
      'official.panel-switch-supported',
      'official.process-wrapper-set',
    ]);
  });

  describe('official.installed', () => {
    it('is information (AWM-CMP-003) when the official extension is not installed', async () => {
      const h = createHarness();
      h.official.change({ installed: false });
      expect(await h.run('official.installed')).toEqual([
        { severity: 'info', params: { installed: false }, errorCode: 'AWM-CMP-003' },
      ]);
    });

    it.each([
      ['2.1.334', 'ok', 'supported'],
      ['2.1.200', 'ok', 'too-old'],
    ] as const)('version %s is %s', async (version, severity, versionStatus) => {
      const h = createHarness();
      h.official.change({ version });
      expect(await h.run('official.installed')).toEqual([
        {
          severity,
          params: { installed: true, version, versionStatus, maxTested: '2.1.334' },
        },
      ]);
    });

    it.each([
      ['2.1.400', 'untested-newer', '2.1.400'],
      ['nightly', 'unknown', undefined],
    ] as const)('flags version %s as %s (AWM-CMP-004)', async (version, versionStatus, shown) => {
      const h = createHarness();
      h.official.change({ version });
      expect(await h.run('official.installed')).toEqual([
        {
          severity: 'info',
          params: {
            installed: true,
            ...(shown === undefined ? {} : { version: shown }),
            versionStatus,
            maxTested: '2.1.334',
          },
          errorCode: 'AWM-CMP-004',
        },
      ]);
    });
  });

  describe('official.panel-switch-supported', () => {
    it('does not apply without the official extension', async () => {
      const h = createHarness();
      h.official.change({ installed: false });
      expect(await h.run('official.panel-switch-supported')).toEqual([]);
    });

    it('is ok from 2.1.284', async () => {
      const h = createHarness();
      h.official.change({ version: '2.1.284' });
      expect(await h.run('official.panel-switch-supported')).toEqual([
        { severity: 'ok', params: { version: '2.1.284', minimum: '2.1.284' } },
      ]);
    });

    it('warns (AWM-CMP-006) for older versions and (AWM-CMP-004) for unknown ones', async () => {
      const h = createHarness();
      h.official.change({ version: '2.1.283' });
      expect(await h.run('official.panel-switch-supported')).toEqual([
        {
          severity: 'warning',
          params: { version: '2.1.283', minimum: '2.1.284' },
          errorCode: 'AWM-CMP-006',
        },
      ]);
      h.official.change({ version: undefined });
      expect(await h.run('official.panel-switch-supported')).toEqual([
        { severity: 'warning', params: { minimum: '2.1.284' }, errorCode: 'AWM-CMP-004' },
      ]);
    });
  });

  describe('official.process-wrapper-set', () => {
    const key = OFFICIAL_SETTINGS.claudeProcessWrapper;

    it('is ok when no layer sets a wrapper (blank and null values do not count)', async () => {
      const h = createHarness();
      expect(await h.run('official.process-wrapper-set')).toEqual([
        { severity: 'ok', params: { setting: key } },
      ]);
      h.settingsPort.set(key, {
        globalValue: '   ',
        workspaceValue: null,
        workspaceFolderValues: [{ folder: '/w', value: '' }],
      });
      expect((await h.run('official.process-wrapper-set'))[0]?.severity).toBe('ok');
    });

    it('warns when the User/Profile setting is in effect, without the configured command', async () => {
      const h = createHarness();
      h.settingsPort.set(key, { globalValue: '/Users/tester/bin/wrapper --secret-flag' });
      const results = await h.run('official.process-wrapper-set');
      expect(results).toEqual([
        {
          severity: 'warning',
          params: { setting: key, scopes: 'global' },
          recovery: 'openSettings',
        },
      ]);
      expect(JSON.stringify(results)).not.toContain('wrapper --secret-flag');
    });

    it('only informs about values in workspace or folder settings (not applied by VS Code)', async () => {
      const h = createHarness();
      h.settingsPort.set(key, {
        workspaceValue: { command: 'x' },
        workspaceFolderValues: [{ folder: '/w', value: '/w/wrapper' }],
      });
      expect(await h.run('official.process-wrapper-set')).toEqual([
        {
          severity: 'info',
          params: { setting: key, scopes: 'workspace,workspaceFolder' },
          recovery: 'openSettings',
        },
      ]);
    });
  });
});
