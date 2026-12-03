/**
 * SettingsPort over `workspace.getConfiguration` (VSCODE_API_CAPABILITIES.md §8).
 *
 *  - Keys are full keys ("claudeCode.environmentVariables"): split at the LAST dot into the section
 *    ("claudeCode") and the key ("environmentVariables").
 *  - inspect() reports every layer; folder values come from each workspace folder's own inspection.
 *    Folders are identified by their path (file scheme) or their URI string (other schemes); update()
 *    accepts the same identifiers.
 *  - update() always passes an EXPLICIT ConfigurationTarget. VS Code's default (no target) writes the
 *    Workspace — or the folder — never the user's settings, which would silently put values into files
 *    that can be committed with the project.
 *  - Write failures become AWM-CFG-008 (the cause stays in the error for logs).
 */
import * as vscode from 'vscode';
import { AwmError } from '../../core/errors';
import type { Event } from '../../core/events';
import type { SettingInspection, SettingsPort, SettingsScope } from './ports';

export interface SettingKeyParts {
  readonly section: string;
  readonly key: string;
}

export type SettingsChange = { affects(fullKey: string): boolean };

const TARGETS: Readonly<Record<SettingsScope, vscode.ConfigurationTarget>> = Object.freeze({
  global: vscode.ConfigurationTarget.Global,
  workspace: vscode.ConfigurationTarget.Workspace,
  workspaceFolder: vscode.ConfigurationTarget.WorkspaceFolder,
});

function invalid(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

/** "a.b.c" -> { section: "a.b", key: "c" }; AWM-VAL-001 unless every dot-separated part is non-empty. */
export function splitSettingKey(fullKey: string): SettingKeyParts {
  const parts = typeof fullKey === 'string' ? fullKey.split('.') : [];
  if (parts.length < 2 || parts.some((part) => part.trim() === '')) {
    throw invalid('settingKey', 'not-a-setting-key');
  }
  const dot = fullKey.lastIndexOf('.');
  return { section: fullKey.slice(0, dot), key: fullKey.slice(dot + 1) };
}

/** The ConfigurationTarget of a scope; unknown scopes are refused rather than defaulted. */
export function configurationTarget(scope: SettingsScope): vscode.ConfigurationTarget {
  if (!Object.hasOwn(TARGETS, scope)) throw invalid('scope', 'unknown-scope');
  return TARGETS[scope];
}

/** Identifier of a workspace folder in SettingInspection/update(): its path, or its URI when not a file. */
export function folderIdentifier(folder: vscode.WorkspaceFolder): string {
  return folder.uri.scheme === 'file' ? folder.uri.fsPath : folder.uri.toString();
}

export class VscodeSettingsPort implements SettingsPort {
  readonly onDidChange: Event<SettingsChange> = (listener) =>
    vscode.workspace.onDidChangeConfiguration((event) =>
      listener({ affects: (fullKey) => event.affectsConfiguration(fullKey) }),
    );

  inspect<T>(fullKey: string): SettingInspection<T> {
    const { section, key } = splitSettingKey(fullKey);
    const layers = vscode.workspace.getConfiguration(section).inspect<T>(key);
    return {
      key: fullKey,
      defaultValue: layers?.defaultValue,
      globalValue: layers?.globalValue,
      workspaceValue: layers?.workspaceValue,
      workspaceFolderValues: this.folderValues<T>(section, key),
    };
  }

  async update(
    fullKey: string,
    value: unknown,
    scope: SettingsScope,
    folder?: string,
  ): Promise<void> {
    const { section, key } = splitSettingKey(fullKey);
    const target = configurationTarget(scope);
    const resource = scope === 'workspaceFolder' ? this.folderUri(folder) : undefined;
    try {
      await vscode.workspace.getConfiguration(section, resource).update(key, value, target);
    } catch (error) {
      throw new AwmError('AWM-CFG-008', { cause: error, details: { key: fullKey, scope } });
    }
  }

  private folderValues<T>(
    section: string,
    key: string,
  ): Array<{ readonly folder: string; readonly value: T }> {
    const values: Array<{ readonly folder: string; readonly value: T }> = [];
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const inspected = vscode.workspace.getConfiguration(section, folder.uri).inspect<T>(key);
      const value = inspected?.workspaceFolderValue;
      if (value !== undefined) values.push({ folder: folderIdentifier(folder), value });
    }
    return values;
  }

  /** URI of the open workspace folder named by `folder` (see folderIdentifier). */
  private folderUri(folder: string | undefined): vscode.Uri {
    if (folder === undefined || folder === '') throw invalid('folder', 'missing');
    const match = (vscode.workspace.workspaceFolders ?? []).find(
      (candidate) => folderIdentifier(candidate) === folder,
    );
    if (match === undefined) throw invalid('folder', 'not-a-workspace-folder');
    return match.uri;
  }
}
