/**
 * VS Code adapters: implementations of ./ports.ts over the `vscode` API. Loading this barrel loads
 * `vscode`, so only the composition root (src/extension.ts) and the UI import it; modules depend on
 * ./ports.ts alone.
 */
export type * from './ports';
export { OFFICIAL_EXTENSION_ID } from './ports';
export { createEnvironmentInfo } from './environment-info';
export { ProcessHostEnvironment } from './host-environment';
export { OUTPUT_CHANNEL_NAME, OutputChannelLogSink, type LogChannel } from './log-sink';
export { VscodeMementoPort } from './memento-port';
export {
  bundledBinaryPath,
  VscodeOfficialExtensionPort,
  type OfficialExtensionPortDeps,
} from './official-extension-port';
export {
  configurationTarget,
  folderIdentifier,
  splitSettingKey,
  VscodeSettingsPort,
  type SettingKeyParts,
  type SettingsChange,
} from './settings-port';
export {
  hasVariableSyntax,
  mergeEnvironment,
  strictEnvironmentReason,
  strictTerminalEnvironment,
  terminalBaseEnvironment,
  TERMINAL_COLOR_SUPPORT,
  TERMINAL_PROGRAM,
  type EnvironmentOverlay,
  type HostEnvironment,
  type StrictEnvironmentReason,
  type WindowCollectionEntry,
} from './terminal-environment';
export {
  collectionDescription,
  DEFAULT_TERMINAL_ICON_ID,
  exitReasonOf,
  VscodeTerminalPort,
  WINDOW_ENVIRONMENT_OPTIONS,
  type VscodeTerminalPortOptions,
} from './terminal-port';
export { describeWorkspace, VscodeWorkspacePort } from './workspace-port';
