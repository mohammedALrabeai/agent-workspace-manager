/**
 * Settings writes always name their target (VSCODE_API_CAPABILITIES.md §8): VS Code's default target
 * writes the workspace (or a folder) — files that can be committed — and never the user settings.
 */
import * as vscode from 'vscode';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsScope } from '../../../src/adapters/vscode/ports';
import { VscodeSettingsPort } from '../../../src/adapters/vscode/settings-port';
import { ConfigurationTarget, fake } from '../../support/vscode-fake';
import { rejectedAwmError } from '../../unit/adapters/vscode/support';

const KEY = 'claudeCode.environmentVariables';

interface RecordedUpdate {
  readonly section: string | undefined;
  readonly scope: unknown;
  readonly args: readonly unknown[];
}

/** Records the raw arguments of every WorkspaceConfiguration.update call. */
function recordUpdates(): RecordedUpdate[] {
  const recorded: RecordedUpdate[] = [];
  const original = vscode.workspace.getConfiguration.bind(vscode.workspace);
  vi.spyOn(vscode.workspace, 'getConfiguration').mockImplementation((section, scope) => {
    const configuration = original(section, scope);
    return {
      ...configuration,
      update: (...args: unknown[]) => {
        recorded.push({ section, scope, args });
        return (configuration.update as (...a: unknown[]) => Thenable<void>)(...args);
      },
    };
  });
  return recorded;
}

beforeEach(() => {
  fake.reset();
  fake.setWorkspaceFolders(['/work/app']);
});

describe('settings writes', () => {
  it.each([
    ['global', ConfigurationTarget.Global],
    ['workspace', ConfigurationTarget.Workspace],
    ['workspaceFolder', ConfigurationTarget.WorkspaceFolder],
  ] as const)('pass an explicit target for the %s scope', async (scope, target) => {
    const recorded = recordUpdates();
    await new VscodeSettingsPort().update(KEY, [{ name: 'A', value: '1' }], scope, '/work/app');
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.args).toHaveLength(3);
    expect(recorded[0]?.args[2]).toBe(target);
    expect(typeof recorded[0]?.args[2]).toBe('number');
  });

  it('scope folder writes to the folder they name', async () => {
    const recorded = recordUpdates();
    await new VscodeSettingsPort().update(KEY, ['x'], 'workspaceFolder', '/work/app');
    expect((recorded[0]?.scope as vscode.Uri).fsPath).toBe('/work/app');
    expect(fake.state.settingWrites).toEqual([
      { key: KEY, value: ['x'], target: ConfigurationTarget.WorkspaceFolder, folder: '/work/app' },
    ]);
  });

  it('never fall back to a default target for unknown scopes', async () => {
    const recorded = recordUpdates();
    for (const scope of [undefined, 'user', 'default', true]) {
      await rejectedAwmError(
        new VscodeSettingsPort().update(KEY, 1, scope as unknown as SettingsScope),
      );
    }
    expect(recorded).toEqual([]);
    expect(fake.state.settingWrites).toEqual([]);
  });
});
