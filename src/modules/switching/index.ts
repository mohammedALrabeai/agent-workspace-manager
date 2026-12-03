/**
 * Account switching (ADR-0006, ADR-0007, ADR-0009, ADR-0010, ADR-0012): the account of this window
 * (state machine, terminal environment, conflicts, presence) and the profile-wide account of the official
 * Claude Code panel (settings transaction with baseline, merge, read-back and rollback).
 */
export type * from './types';
export {
  DefaultWindowAccountService,
  defaultTerminalEnvironmentDescription,
  PRESENCE_HEARTBEAT_MS,
  type HeartbeatScheduler,
  type SelectionSource,
  type WindowAccountServiceDeps,
} from './window-account-service';
export {
  PANEL_OPERATIONS,
  SettingsPanelAccountService,
  type PanelAccountServiceDeps,
} from './panel-account-service';
export {
  cloneJson,
  isJsonValue,
  jsonEqual,
  settingsSnapshotEntry,
  SettingsTransaction,
  type CapturedSetting,
  type SettingsCommitRequest,
  type SettingsCommitResult,
  type SettingsTransactionDeps,
  type SettingWrite,
} from './settings-transaction';
export {
  CREDENTIAL_ENVIRONMENT_VARIABLES,
  detectConflicts,
  TERMINAL_ENV_SETTINGS,
  terminalBlockers,
  type ConflictInput,
} from './conflict-detector';
export {
  derivePanelState,
  isPanelSwitchVersion,
  isSupportedEnvironment,
  matchCustomAccount,
  PANEL_BASELINE_KEY,
  PANEL_MARKER_KEY,
  PANEL_SETTING_KEY,
  PANEL_SWITCH_MINIMUM_VERSION,
  panelMarker,
  parsePanelMarker,
  UNAVAILABLE_PANEL,
  type PanelAccountCandidate,
  type PanelMarker,
  type PanelStateInput,
} from './panel-state';
export {
  configDirEntryValue,
  entriesOf,
  environmentValue,
  isConfigDirName,
  parseEnvironmentEntries,
  replaceConfigDirEntries,
  withConfigDir,
  type EnvironmentEntry,
  type ParsedEnvironmentEntries,
} from './environment-entries';
export { ConfigDirKeys } from './config-dir-keys';
export { PanelSource, type PanelSourceDeps } from './panel-source';
