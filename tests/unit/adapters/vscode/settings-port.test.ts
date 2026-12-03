import * as vscode from 'vscode';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configurationTarget,
  folderIdentifier,
  splitSettingKey,
  VscodeSettingsPort,
} from '../../../../src/adapters/vscode/settings-port';
import type { SettingsScope } from '../../../../src/adapters/vscode/ports';
import { ConfigurationTarget, fake, Uri } from '../../../support/vscode-fake';
import { rejectedAwmError, thrownAwmError } from './support';

const ENV_KEY = 'claudeCode.environmentVariables';

beforeEach(() => {
  fake.reset();
});

describe('splitSettingKey', () => {
  it('splits at the last dot', () => {
    expect(splitSettingKey(ENV_KEY)).toEqual({
      section: 'claudeCode',
      key: 'environmentVariables',
    });
    expect(splitSettingKey('agentWorkspaceManager.claude.executablePath')).toEqual({
      section: 'agentWorkspaceManager.claude',
      key: 'executablePath',
    });
  });

  it.each(['', 'noSection', '.key', 'section.', 'a..b', 'a. .b', 42 as unknown as string])(
    'refuses %j',
    (key) => {
      const error = thrownAwmError(() => splitSettingKey(key));
      expect(error.code).toBe('AWM-VAL-001');
      expect(error.details).toEqual({ field: 'settingKey', reason: 'not-a-setting-key' });
    },
  );
});

describe('configurationTarget', () => {
  it('maps every scope to an explicit target', () => {
    expect(configurationTarget('global')).toBe(ConfigurationTarget.Global);
    expect(configurationTarget('workspace')).toBe(ConfigurationTarget.Workspace);
    expect(configurationTarget('workspaceFolder')).toBe(ConfigurationTarget.WorkspaceFolder);
  });

  it('refuses unknown scopes instead of defaulting', () => {
    for (const scope of ['user', 'toString', '__proto__']) {
      const error = thrownAwmError(() => configurationTarget(scope as SettingsScope));
      expect(error.details).toEqual({ field: 'scope', reason: 'unknown-scope' });
    }
  });
});

describe('folderIdentifier', () => {
  it('is the path of local folders and the URI of other folders', () => {
    const local = { uri: Uri.file('/work/app'), name: 'app', index: 0 };
    const remote = {
      uri: Uri.parse('vscode-remote://ssh-remote+box/home/app'),
      name: 'app',
      index: 1,
    };
    expect(folderIdentifier(local as unknown as vscode.WorkspaceFolder)).toBe('/work/app');
    expect(folderIdentifier(remote as unknown as vscode.WorkspaceFolder)).toBe(
      remote.uri.toString(),
    );
    expect(remote.uri.toString()).toMatch(/^vscode-remote:/);
  });
});

describe('VscodeSettingsPort.inspect', () => {
  it('reports every layer and the value of each workspace folder that has one', () => {
    fake.setWorkspaceFolders(['/work/a', '/work/b', '/work/c']);
    fake.setSetting(ENV_KEY, {
      defaultValue: [],
      globalValue: [{ name: 'CLAUDE_CONFIG_DIR', value: '/accounts/work' }],
      workspaceValue: [{ name: 'X', value: '1' }],
    });
    fake.setFolderSetting('/work/a', ENV_KEY, [{ name: 'A', value: 'a' }]);
    fake.setFolderSetting('/work/c', ENV_KEY, [{ name: 'C', value: 'c' }]);

    expect(new VscodeSettingsPort().inspect(ENV_KEY)).toEqual({
      key: ENV_KEY,
      defaultValue: [],
      globalValue: [{ name: 'CLAUDE_CONFIG_DIR', value: '/accounts/work' }],
      workspaceValue: [{ name: 'X', value: '1' }],
      workspaceFolderValues: [
        { folder: '/work/a', value: [{ name: 'A', value: 'a' }] },
        { folder: '/work/c', value: [{ name: 'C', value: 'c' }] },
      ],
    });
  });

  it('reads nested sections and reports nothing for unknown settings', () => {
    fake.setSetting('agentWorkspaceManager.claude.executablePath', { globalValue: '/opt/claude' });
    const port = new VscodeSettingsPort();
    expect(port.inspect<string>('agentWorkspaceManager.claude.executablePath').globalValue).toBe(
      '/opt/claude',
    );
    const unknown = port.inspect('agentWorkspaceManager.unknown');
    expect(unknown.globalValue).toBeUndefined();
    expect(unknown.workspaceFolderValues).toEqual([]);
  });

  it('copes with VS Code returning no inspection', () => {
    fake.setWorkspaceFolders(['/work/a']);
    vi.spyOn(vscode.workspace, 'getConfiguration').mockReturnValue({
      inspect: () => undefined,
    } as unknown as vscode.WorkspaceConfiguration);
    expect(new VscodeSettingsPort().inspect(ENV_KEY)).toEqual({
      key: ENV_KEY,
      workspaceFolderValues: [],
    });
  });

  it('identifies folders that are not on disk by their URI', () => {
    const remote = Uri.parse('vscode-vfs://github/org/repo');
    fake.state.workspaceFolders = [{ uri: remote, name: 'repo', index: 0 }];
    fake.setFolderSetting(remote.fsPath, ENV_KEY, 'value');
    expect(new VscodeSettingsPort().inspect(ENV_KEY).workspaceFolderValues).toEqual([
      { folder: remote.toString(), value: 'value' },
    ]);
  });
});

describe('VscodeSettingsPort.update', () => {
  it('writes the user, workspace or folder settings with an explicit target', async () => {
    fake.setWorkspaceFolders(['/work/a', '/work/b']);
    const port = new VscodeSettingsPort();
    await port.update(ENV_KEY, ['g'], 'global');
    await port.update(ENV_KEY, ['w'], 'workspace');
    await port.update(ENV_KEY, ['f'], 'workspaceFolder', '/work/b');
    expect(fake.state.settingWrites).toEqual([
      { key: ENV_KEY, value: ['g'], target: ConfigurationTarget.Global },
      { key: ENV_KEY, value: ['w'], target: ConfigurationTarget.Workspace },
      {
        key: ENV_KEY,
        value: ['f'],
        target: ConfigurationTarget.WorkspaceFolder,
        folder: '/work/b',
      },
    ]);
    expect(port.inspect(ENV_KEY).workspaceFolderValues).toEqual([
      { folder: '/work/b', value: ['f'] },
    ]);
  });

  it('removes a value with undefined', async () => {
    fake.setSetting(ENV_KEY, { globalValue: ['old'] });
    const port = new VscodeSettingsPort();
    await port.update(ENV_KEY, undefined, 'global');
    expect(port.inspect(ENV_KEY).globalValue).toBeUndefined();
  });

  it('ignores the folder argument outside the folder scope', async () => {
    await new VscodeSettingsPort().update(ENV_KEY, 1, 'global', '/not/open');
    expect(fake.state.settingWrites).toEqual([
      { key: ENV_KEY, value: 1, target: ConfigurationTarget.Global },
    ]);
  });

  it('writes the folder of a non-file workspace folder by its URI', async () => {
    const remote = Uri.parse('vscode-vfs://github/org/repo');
    fake.state.workspaceFolders = [{ uri: remote, name: 'repo', index: 0 }];
    await new VscodeSettingsPort().update(ENV_KEY, 'v', 'workspaceFolder', remote.toString());
    expect(fake.state.settingWrites[0]).toMatchObject({ folder: remote.fsPath });
  });

  it.each([
    [undefined, 'missing'],
    ['', 'missing'],
    ['/work/not-open', 'not-a-workspace-folder'],
  ])('refuses folder %j for the folder scope (%s)', async (folder, reason) => {
    fake.setWorkspaceFolders(['/work/a']);
    const error = await rejectedAwmError(
      new VscodeSettingsPort().update(ENV_KEY, 1, 'workspaceFolder', folder),
    );
    expect(error.details).toEqual({ field: 'folder', reason });
    expect(fake.state.settingWrites).toEqual([]);
  });

  it('refuses the folder scope when no folder is open', async () => {
    const error = await rejectedAwmError(
      new VscodeSettingsPort().update(ENV_KEY, 1, 'workspaceFolder', '/work/a'),
    );
    expect(error.details).toEqual({ field: 'folder', reason: 'not-a-workspace-folder' });
  });

  it('refuses invalid keys and scopes before writing', async () => {
    const port = new VscodeSettingsPort();
    expect((await rejectedAwmError(port.update('nodot', 1, 'global'))).code).toBe('AWM-VAL-001');
    expect(
      (await rejectedAwmError(port.update(ENV_KEY, 1, 'machine' as SettingsScope))).details,
    ).toEqual({ field: 'scope', reason: 'unknown-scope' });
    expect(fake.state.settingWrites).toEqual([]);
  });

  it('reports a failed write as AWM-CFG-008 and keeps the cause for logs', async () => {
    fake.state.failSettingWrites = true;
    const error = await rejectedAwmError(new VscodeSettingsPort().update(ENV_KEY, [], 'global'));
    expect(error.code).toBe('AWM-CFG-008');
    expect(error.details).toEqual({ key: ENV_KEY, scope: 'global' });
    expect(error.params).toEqual({});
    expect(error.cause).toBeInstanceOf(Error);
  });
});

describe('VscodeSettingsPort.onDidChange', () => {
  it('forwards configuration changes with an affects() check until disposed', () => {
    const port = new VscodeSettingsPort();
    const seen: Array<{ env: boolean; section: boolean; other: boolean }> = [];
    const subscription = port.onDidChange((change) => {
      seen.push({
        env: change.affects(ENV_KEY),
        section: change.affects('claudeCode'),
        other: change.affects('agentWorkspaceManager'),
      });
    });
    fake.fireConfigurationChange([ENV_KEY]);
    subscription.dispose();
    fake.fireConfigurationChange([ENV_KEY]);
    expect(seen).toEqual([{ env: true, section: true, other: false }]);
  });
});
