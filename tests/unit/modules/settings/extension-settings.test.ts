import { describe, expect, it } from 'vitest';
import {
  ConfigurationExtensionSettings,
  SETTINGS_DEFAULTS,
} from '../../../../src/modules/settings/extension-settings';
import { FakeSettingsPort } from '../../../support/fakes';

const K = (k: string) => `agentWorkspaceManager.${k}`;

describe('ConfigurationExtensionSettings', () => {
  it('returns defaults when nothing is configured', () => {
    const s = new ConfigurationExtensionSettings(new FakeSettingsPort());
    expect(s.current()).toEqual(SETTINGS_DEFAULTS);
  });

  it('reads only the User/Profile layer (workspace values are ignored)', () => {
    const port = new FakeSettingsPort();
    port.set(K('claude.executablePath'), { workspaceValue: '/evil/claude' });
    port.set(K('history.enableGlobalSharing'), { workspaceValue: true });
    port.set(K('accounts.root'), { globalValue: '  /Users/me/accounts  ' });
    const s = new ConfigurationExtensionSettings(port).current();
    expect(s.claudeExecutablePath).toBeUndefined();
    expect(s.enableGlobalSharing).toBe(false);
    expect(s.accountsRoot).toBe('/Users/me/accounts');
  });

  it('clamps numbers and ignores wrongly typed values', () => {
    const port = new FakeSettingsPort();
    port.set(K('verification.maxAgeMinutes'), { globalValue: 1 });
    port.set(K('sessions.maxPerAccount'), { globalValue: 999_999 });
    port.set(K('backup.maxAgeDays'), { globalValue: 'ten' });
    port.set(K('statusBar.enabled'), { globalValue: 'yes' });
    const s = new ConfigurationExtensionSettings(port).current();
    expect(s.verificationMaxAgeMinutes).toBe(5);
    expect(s.maxSessionsPerAccount).toBe(5000);
    expect(s.backupMaxAgeDays).toBe(SETTINGS_DEFAULTS.backupMaxAgeDays);
    expect(s.statusBarEnabled).toBe(true);
  });

  it('fires onDidChange only for its own section', async () => {
    const port = new FakeSettingsPort();
    const s = new ConfigurationExtensionSettings(port);
    const seen: boolean[] = [];
    s.onDidChange((snap) => seen.push(snap.verifyOnWindowOpen));
    await port.update('claudeCode.environmentVariables', [], 'global');
    expect(seen).toEqual([]);
    await port.update(K('verification.verifyOnWindowOpen'), true, 'global');
    expect(seen).toEqual([true]);
    s.dispose();
    await port.update(K('verification.verifyOnWindowOpen'), false, 'global');
    expect(seen).toEqual([true]);
  });
});
