/**
 * VS Code settings that decide which account Claude Code uses outside this extension's own terminals
 * (ADR-0010; COMPATIBILITY_LIMITATIONS.md §10.3):
 *  - `claudeCode.environmentVariables` (User/Profile, machine scope): a CLAUDE_CONFIG_DIR entry that is
 *    empty or not absolute is ignored by the official extension, so its panel silently uses the default
 *    account;
 *  - `terminal.integrated.env.<platform>`: a CLAUDE_CONFIG_DIR there competes with the window's terminal
 *    environment and confuses which account a terminal uses.
 * Only problem classifications and setting scopes are reported, never the configured values.
 */
import { CONFIG_DIR_VARIABLE, configDirProblem } from '../../../adapters/claude/cli';
import type { PlatformId } from '../../../adapters/platforms/types';
import type { SettingInspection } from '../../../adapters/vscode/ports';
import { OFFICIAL_SETTINGS } from '../../../shared/ids';
import { outcome, type CheckDefinition } from '../context';

/** `terminal.integrated.env.*` key per platform. */
export const TERMINAL_ENV_SETTINGS: Readonly<Record<PlatformId, string>> = {
  darwin: 'terminal.integrated.env.osx',
  linux: 'terminal.integrated.env.linux',
  win32: 'terminal.integrated.env.windows',
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Environment variable names are case-insensitive on Windows. */
function isConfigDirName(name: unknown, platform: PlatformId): boolean {
  if (typeof name !== 'string') return false;
  return platform === 'win32'
    ? name.toUpperCase() === CONFIG_DIR_VARIABLE
    : name === CONFIG_DIR_VARIABLE;
}

/** CLAUDE_CONFIG_DIR entries of the panel setting ([{ name, value }], User/Profile layer only). */
const panelConfigDirInvalid: CheckDefinition = {
  id: 'settings.panel-config-dir-invalid',
  category: 'settings',
  run(context) {
    const setting = OFFICIAL_SETTINGS.environmentVariables;
    const value = context.deps.settingsPort.inspect<unknown>(setting).globalValue;
    if (value === undefined || value === null) {
      return [outcome('ok', { setting, configured: false })];
    }
    if (!Array.isArray(value)) {
      return [
        outcome(
          'warning',
          { setting, problem: 'not-a-list' },
          {
            errorCode: 'AWM-CFG-002',
            recovery: 'openSettings',
          },
        ),
      ];
    }
    const entries = (value as readonly unknown[])
      .filter(isRecord)
      .filter((entry) => isConfigDirName(entry.name, context.platformId));
    const problems = entries.flatMap(
      (entry) => configDirProblem(entry.value, context.platformId) ?? [],
    );
    if (problems.length === 0) {
      return [outcome('ok', { setting, configured: entries.length > 0 })];
    }
    return problems.map((problem) =>
      outcome(
        'warning',
        { setting, problem },
        { errorCode: 'AWM-CFG-002', recovery: 'openSettings' },
      ),
    );
  },
};

function definesConfigDir(value: unknown, platform: PlatformId): boolean {
  return isRecord(value) && Object.keys(value).some((name) => isConfigDirName(name, platform));
}

function scopesDefiningConfigDir(
  inspection: SettingInspection<unknown>,
  platform: PlatformId,
): string[] {
  const scopes: string[] = [];
  if (definesConfigDir(inspection.globalValue, platform)) scopes.push('global');
  if (definesConfigDir(inspection.workspaceValue, platform)) scopes.push('workspace');
  if (inspection.workspaceFolderValues.some((entry) => definesConfigDir(entry.value, platform))) {
    scopes.push('workspaceFolder');
  }
  return scopes;
}

/** CLAUDE_CONFIG_DIR (set or removed with null) in this platform's terminal environment setting. */
const terminalEnvConfigDir: CheckDefinition = {
  id: 'settings.terminal-env-config-dir',
  category: 'settings',
  run(context) {
    const setting = TERMINAL_ENV_SETTINGS[context.platformId];
    const scopes = scopesDefiningConfigDir(
      context.deps.settingsPort.inspect<unknown>(setting),
      context.platformId,
    );
    if (scopes.length === 0) return [outcome('ok', { setting })];
    return [
      outcome(
        'warning',
        { setting, scopes: scopes.join(',') },
        {
          errorCode: 'AWM-CFG-003',
          recovery: 'openSettings',
        },
      ),
    ];
  },
};

export const SETTINGS_CHECKS: readonly CheckDefinition[] = [
  panelConfigDirInvalid,
  terminalEnvConfigDir,
];
