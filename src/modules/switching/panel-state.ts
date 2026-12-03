/**
 * Where the official Claude Code panel of this window gets its account from (ADR-0009, ADR-0010;
 * MULTI_WINDOW_ISOLATION.md §9, fallback chain step 3). Pure: callers pass every fact.
 *
 *   official extension missing, or a remote/web window          -> 'unavailable'
 *   claudeCode.environmentVariables (User/Profile) has an ABSOLUTE CLAUDE_CONFIG_DIR -> 'profile-setting'
 *   otherwise CLAUDE_CONFIG_DIR inherited by the VS Code process -> 'inherited-environment'
 *   otherwise                                                     -> 'default'
 *
 * The official extension ignores an empty or relative entry (it does not expand "~"), so such a value is
 * flagged as `invalidValue` and the chain continues. An explicit path never matches the default account
 * (an explicit ~/.claude is a different login, ADR-0009): only custom accounts match, by exact string
 * first and then by canonical key. `appliedByExtension` compares the effective CLAUDE_CONFIG_DIR entry
 * with the one recorded in this profile's marker when this extension last wrote the setting.
 */
import { configDirProblem, CONFIG_DIR_VARIABLE } from '../../adapters/claude/cli/environment';
import { isAtLeast, parseVersionNumbers } from '../../adapters/claude/cli/version';
import type { PlatformId } from '../../adapters/platforms/types';
import type { EnvironmentInfo, OfficialExtensionInfo } from '../../adapters/vscode/ports';
import type { ConfigDirRef } from '../../domain/account';
import { isUuid } from '../../shared/clock';
import { OFFICIAL_SETTINGS } from '../../shared/ids';
import {
  configDirEntryValue,
  entriesOf,
  environmentValue,
  parseEnvironmentEntries,
  type EnvironmentEntry,
  type ParsedEnvironmentEntries,
} from './environment-entries';
import type { PanelAccountState } from './types';

/** The setting the panel reads (machine scope: User/Profile settings only). */
export const PANEL_SETTING_KEY = OFFICIAL_SETTINGS.environmentVariables;
/** Profile state (ExtensionContext.globalState) key of the marker written with every panel change. */
export const PANEL_MARKER_KEY = 'awm.panel.applied';
/** Profile state key of the id of the baseline backup taken before the first change in this profile. */
export const PANEL_BASELINE_KEY = 'awm.panel.baselineBackupId';
/** Official extension version from which an absolute CLAUDE_CONFIG_DIR entry is honoured (ADR-0010). */
export const PANEL_SWITCH_MINIMUM_VERSION = '2.1.284';

export const UNAVAILABLE_PANEL: PanelAccountState = Object.freeze({
  source: 'unavailable',
  appliedByExtension: false,
});

/** Record of this extension's last write of the panel setting in this profile. */
export interface PanelMarker {
  /** Setting value written (undefined: the setting was removed). */
  readonly applied?: readonly EnvironmentEntry[];
  /** Setting value before that write (undefined: it was not set). */
  readonly previous?: readonly EnvironmentEntry[];
  /** Backup taken right before the write. */
  readonly backupId: string;
  /** ISO time of the write. */
  readonly at: string;
}

/** A managed account as far as panel matching is concerned. */
export interface PanelAccountCandidate {
  readonly id: string;
  readonly configDir: ConfigDirRef;
}

export interface PanelStateInput {
  readonly official: OfficialExtensionInfo;
  readonly environment: EnvironmentInfo;
  /** User/Profile value of claudeCode.environmentVariables. */
  readonly settingValue: unknown;
  /** Environment the VS Code process (extension host) inherited. */
  readonly hostEnv: Readonly<Record<string, string | undefined>>;
  readonly platform: PlatformId;
  readonly accounts: readonly PanelAccountCandidate[];
  /** Canonical comparison key of an absolute folder path. */
  readonly keyOf: (path: string) => string;
  readonly marker: PanelMarker | undefined;
}

/** Version 1 manages accounts only in local desktop windows (remote and web windows are limited). */
export function isSupportedEnvironment(environment: EnvironmentInfo): boolean {
  const remote = typeof environment.remoteName === 'string' ? environment.remoteName.trim() : '';
  return environment.uiKind === 'desktop' && remote === '';
}

/** True for an "X.Y.Z" version (numerically compared) at or above PANEL_SWITCH_MINIMUM_VERSION. */
export function isPanelSwitchVersion(version: string | undefined): boolean {
  if (typeof version !== 'string') return false;
  const parsed = parseVersionNumbers(version.trim());
  return parsed !== undefined && isAtLeast(parsed, PANEL_SWITCH_MINIMUM_VERSION);
}

function optionalEntries(value: unknown): readonly EnvironmentEntry[] | undefined | 'invalid' {
  const parsed = parseEnvironmentEntries(value);
  if (parsed.kind === 'malformed') return 'invalid';
  return parsed.kind === 'unset' ? undefined : parsed.entries;
}

/** The marker as stored in profile state; anything that does not look like one is ignored. */
export function parsePanelMarker(raw: unknown): PanelMarker | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const candidate = raw as Readonly<Record<string, unknown>>;
  const { backupId, at } = candidate;
  if (typeof backupId !== 'string' || !isUuid(backupId)) return undefined;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return undefined;
  const applied = optionalEntries(candidate.applied);
  const previous = optionalEntries(candidate.previous);
  if (applied === 'invalid' || previous === 'invalid') return undefined;
  return {
    ...(applied === undefined ? {} : { applied }),
    ...(previous === undefined ? {} : { previous }),
    backupId,
    at,
  };
}

/** Marker to store for a write of `applied` over `previous` (undefined fields are left out). */
export function panelMarker(
  applied: readonly EnvironmentEntry[] | undefined,
  previous: readonly EnvironmentEntry[] | undefined,
  backupId: string,
  at: string,
): PanelMarker {
  return {
    ...(applied === undefined ? {} : { applied }),
    ...(previous === undefined ? {} : { previous }),
    backupId,
    at,
  };
}

/** Managed custom account whose folder is `value`: exact (NFC) string first, then canonical key. */
export function matchCustomAccount(
  value: string,
  accounts: readonly PanelAccountCandidate[],
  keyOf: (path: string) => string,
): string | undefined {
  const custom = accounts.flatMap((account) =>
    account.configDir.kind === 'custom' ? [{ id: account.id, path: account.configDir.path }] : [],
  );
  const spelling = value.normalize('NFC');
  const exact = custom.find((account) => account.path.normalize('NFC') === spelling);
  if (exact !== undefined) return exact.id;
  const key = keyOf(value);
  return custom.find((account) => keyOf(account.path) === key)?.id;
}

function defaultAccountId(accounts: readonly PanelAccountCandidate[]): string | undefined {
  return accounts.find((account) => account.configDir.kind === 'default')?.id;
}

function isAppliedByExtension(
  parsed: ParsedEnvironmentEntries,
  marker: PanelMarker | undefined,
  platform: PlatformId,
): boolean {
  if (marker === undefined || parsed.kind === 'malformed') return false;
  const current = configDirEntryValue(entriesOf(parsed), platform);
  return current === configDirEntryValue(marker.applied ?? [], platform);
}

export function derivePanelState(input: PanelStateInput): PanelAccountState {
  if (!input.official.installed || !isSupportedEnvironment(input.environment)) {
    return UNAVAILABLE_PANEL;
  }
  const { platform } = input;
  const parsed = parseEnvironmentEntries(input.settingValue);
  const appliedByExtension = isAppliedByExtension(parsed, input.marker, platform);
  const entry = configDirEntryValue(entriesOf(parsed), platform);
  let invalid: { readonly invalidValue: 'empty' | 'relative' } | undefined;
  if (entry !== undefined) {
    const problem = configDirProblem(entry, platform);
    if (problem === undefined) {
      const accountId = matchCustomAccount(entry, input.accounts, input.keyOf);
      return {
        source: 'profile-setting',
        configDir: entry,
        ...(accountId === undefined ? {} : { accountId }),
        appliedByExtension,
      };
    }
    // Ignored by the official extension: the panel falls back to the inherited value or the default.
    invalid = { invalidValue: problem === 'empty' ? 'empty' : 'relative' };
  }
  const inherited = environmentValue(input.hostEnv, CONFIG_DIR_VARIABLE, platform);
  if (inherited !== undefined) {
    const accountId =
      configDirProblem(inherited, platform) === undefined
        ? matchCustomAccount(inherited, input.accounts, input.keyOf)
        : undefined;
    return {
      source: 'inherited-environment',
      configDir: inherited,
      ...(accountId === undefined ? {} : { accountId }),
      appliedByExtension,
      ...invalid,
    };
  }
  const accountId = defaultAccountId(input.accounts);
  return {
    source: 'default',
    ...(accountId === undefined ? {} : { accountId }),
    appliedByExtension,
    ...invalid,
  };
}
