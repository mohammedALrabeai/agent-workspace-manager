/**
 * Environment compatibility: which windows the extension fully supports (local desktop, file-system
 * workspaces), which run in limited mode (web, remote, virtual folders) and which editors are untested
 * forks; plus the version gates of the official Claude Code extension.
 */
export {
  evaluateEnvironment,
  VSCODE_APP_NAME_PREFIX,
  type EnvironmentSupport,
  type EnvironmentSupportReason,
} from './environment-support';
export {
  evaluateOfficialExtension,
  OFFICIAL_EXTENSION_MAX_TESTED,
  OFFICIAL_PANEL_SWITCH_MINIMUM,
  type OfficialExtensionSupport,
  type OfficialExtensionVersionStatus,
} from './official-extension';
