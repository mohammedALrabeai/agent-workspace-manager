/**
 * Configuration that competes with this window's account (FR-SW-08; ACCOUNT_ISOLATION R4/R5;
 * MULTI_WINDOW_ISOLATION.md §9). Pure. Findings carry variable or setting NAMES only, never values.
 *
 *   terminal-setting-config-dir  terminal.integrated.env.<this platform> defines CLAUDE_CONFIG_DIR (any layer)
 *   default-not-representable    the default account is selected but the VS Code process inherited
 *                                CLAUDE_CONFIG_DIR (even empty): the window collection cannot unset it
 *   credential-environment       a credential/provider variable is inherited (non-empty): it beats the folder login
 *   secure-storage-redirect      CLAUDE_SECURESTORAGE_CONFIG_DIR is inherited (even empty)
 *   panel-mismatch               the panel uses another account than the selection
 *   process-wrapper-set          claudeCode.claudeProcessWrapper is set (any layer)
 *
 * Only the terminal setting of the platform this window runs on is consulted: the other platforms'
 * keys have no effect here.
 */
import {
  CONFIG_DIR_VARIABLE,
  CREDENTIAL_OVERRIDE_VARIABLES,
  PROVIDER_OVERRIDE_VARIABLES,
  SECURE_STORAGE_VARIABLE,
} from '../../adapters/claude/cli/environment';
import type { PlatformId } from '../../adapters/platforms/types';
import type { SettingInspection } from '../../adapters/vscode/ports';
import type { ConfigDirRef } from '../../domain/account';
import { OFFICIAL_SETTINGS } from '../../shared/ids';
import { environmentValue, isConfigDirName } from './environment-entries';
import type { ConflictFinding, PanelAccountState } from './types';

/** `terminal.integrated.env.*` key read by integrated terminals on each platform. */
export const TERMINAL_ENV_SETTINGS: Readonly<Record<PlatformId, string>> = Object.freeze({
  darwin: 'terminal.integrated.env.osx',
  linux: 'terminal.integrated.env.linux',
  win32: 'terminal.integrated.env.windows',
});

/** Inherited variables that make Claude Code ignore the folder's own sign-in. */
export const CREDENTIAL_ENVIRONMENT_VARIABLES: readonly string[] = Object.freeze([
  ...CREDENTIAL_OVERRIDE_VARIABLES,
  'ANTHROPIC_ORGANIZATION_ID',
  ...PROVIDER_OVERRIDE_VARIABLES,
]);

export interface ConflictInput {
  readonly platform: PlatformId;
  /** Environment the VS Code process (extension host) inherited. */
  readonly hostEnv: Readonly<Record<string, string | undefined>>;
  /** Inspection of TERMINAL_ENV_SETTINGS[platform]. */
  readonly terminalEnvSetting: SettingInspection<unknown>;
  /** Inspection of claudeCode.claudeProcessWrapper. */
  readonly processWrapperSetting: SettingInspection<unknown>;
  /** The window's selected account, if any. */
  readonly selected?: { readonly accountId: string; readonly configDir: ConfigDirRef };
  readonly panel: PanelAccountState;
}

function layerValues(inspection: SettingInspection<unknown>): unknown[] {
  return [
    inspection.defaultValue,
    inspection.globalValue,
    inspection.workspaceValue,
    ...inspection.workspaceFolderValues.map((folder) => folder.value),
  ];
}

function definesConfigDir(value: unknown, platform: PlatformId): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  // A null value REMOVES the variable from terminals: that defines nothing.
  return Object.entries(value).some(
    ([name, entry]) => isConfigDirName(name, platform) && typeof entry === 'string',
  );
}

function isSet(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

export function detectConflicts(input: ConflictInput): readonly ConflictFinding[] {
  const { platform, hostEnv } = input;
  const findings: ConflictFinding[] = [];
  if (layerValues(input.terminalEnvSetting).some((value) => definesConfigDir(value, platform))) {
    findings.push({ kind: 'terminal-setting-config-dir', subject: input.terminalEnvSetting.key });
  }
  if (
    input.selected?.configDir.kind === 'default' &&
    environmentValue(hostEnv, CONFIG_DIR_VARIABLE, platform) !== undefined
  ) {
    findings.push({ kind: 'default-not-representable', subject: CONFIG_DIR_VARIABLE });
  }
  for (const name of CREDENTIAL_ENVIRONMENT_VARIABLES) {
    const value = environmentValue(hostEnv, name, platform);
    if (value !== undefined && value !== '') {
      findings.push({ kind: 'credential-environment', subject: name });
    }
  }
  if (environmentValue(hostEnv, SECURE_STORAGE_VARIABLE, platform) !== undefined) {
    findings.push({ kind: 'secure-storage-redirect', subject: SECURE_STORAGE_VARIABLE });
  }
  const selected = input.selected;
  if (
    selected !== undefined &&
    input.panel.source !== 'unavailable' &&
    input.panel.accountId !== selected.accountId
  ) {
    findings.push({ kind: 'panel-mismatch' });
  }
  if (layerValues(input.processWrapperSetting).some(isSet)) {
    findings.push({ kind: 'process-wrapper-set', subject: OFFICIAL_SETTINGS.claudeProcessWrapper });
  }
  return Object.freeze(findings.map((finding) => Object.freeze(finding)));
}

/**
 * Findings that make terminals the user opens in this window use another login than the selected
 * account, which the window collection cannot prevent (it can only replace values, never unset them):
 * an inherited secure-storage redirect, and - for the default account, whose terminals must NOT have
 * CLAUDE_CONFIG_DIR - an inherited value or a terminal setting that defines one. While any of them
 * exists, the terminal target cannot be verified (ADR-0007).
 */
export function terminalBlockers(
  findings: readonly ConflictFinding[],
  selectedKind: ConfigDirRef['kind'],
): readonly ConflictFinding[] {
  return findings.filter(
    (finding) =>
      finding.kind === 'secure-storage-redirect' ||
      (selectedKind === 'default' &&
        (finding.kind === 'default-not-representable' ||
          finding.kind === 'terminal-setting-config-dir')),
  );
}
