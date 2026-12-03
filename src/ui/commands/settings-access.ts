/**
 * The two settings operations the backup commands need, over the VS Code configuration API: reading the
 * User (profile) value of a setting and writing it back with an EXPLICIT target. Only User settings are
 * written here: the settings these commands touch (claudeCode.environmentVariables) are machine-scoped,
 * so they can neither live in nor be restored into workspace or folder settings.
 */
import * as vscode from 'vscode';

export interface SettingsAccess {
  /** Value in the User settings of the current profile (undefined when not set there). */
  globalValue(fullKey: string): unknown;
  /** Writes (or removes, for undefined) the User settings value of the current profile. */
  updateGlobal(fullKey: string, value: unknown): Promise<void>;
}

function split(fullKey: string): { readonly section: string; readonly key: string } {
  const dot = fullKey.indexOf('.');
  return dot <= 0
    ? { section: '', key: fullKey }
    : { section: fullKey.slice(0, dot), key: fullKey.slice(dot + 1) };
}

export function createSettingsAccess(): SettingsAccess {
  return {
    globalValue(fullKey) {
      const { section, key } = split(fullKey);
      return vscode.workspace.getConfiguration(section).inspect<unknown>(key)?.globalValue;
    },
    async updateGlobal(fullKey, value) {
      const { section, key } = split(fullKey);
      await vscode.workspace
        .getConfiguration(section)
        .update(key, value, vscode.ConfigurationTarget.Global);
    },
  };
}
