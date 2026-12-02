/**
 * Claude Code CLI compatibility adapter: version gates, account environments, `auth status`, executable
 * discovery, the cached runtime and terminal launch specifications (contract: ../types.ts).
 */
export {
  capabilitiesFor,
  compareVersions,
  COMPATIBILITY_GATES,
  formatVersion,
  isAtLeast,
  parseClaudeVersion,
  parseVersionNumbers,
  supportStatus,
  TESTED_RANGE,
  type CompatibilityFeature,
  type CompatibilityGate,
  type SupportStatus,
  type VersionNumbers,
} from './version';
export {
  buildAccountEnvironment,
  CONFIG_DIR_VARIABLE,
  configDirProblem,
  CREDENTIAL_OVERRIDE_VARIABLES,
  detectEnvironmentFindings,
  LOGIN_ONLY_REMOVALS,
  NESTED_SESSION_MARKERS,
  PROVIDER_OVERRIDE_VARIABLES,
  SECURE_STORAGE_VARIABLE,
  SKIP_IDE_AUTO_INSTALL_VARIABLE,
  toProcessEnv,
  type AccountEnvironmentOptions,
  type ConfigDirProblem,
  type EnvironmentPurpose,
  type HostEnvironment,
} from './environment';
export { MAX_AUTH_STATUS_OUTPUT_CHARS, parseAuthStatusOutput } from './auth-status-parser';
export {
  AUTH_STATUS_ARGS,
  AUTH_STATUS_MAX_OUTPUT_BYTES,
  authStatusKey,
  CliAuthStatusRunner,
  DEFAULT_AUTH_STATUS_TIMEOUT_MS,
  type CliAuthStatusRunnerDeps,
} from './auth-status-runner';
export {
  discoverClaude,
  installSource,
  VERSION_PROBE_ARGS,
  VERSION_PROBE_MAX_OUTPUT_BYTES,
  VERSION_PROBE_TIMEOUT_MS,
  type DiscoveryDeps,
  type DiscoveryPlatform,
} from './discovery';
export {
  CachedClaudeRuntime,
  PROBE_DIR_MODE,
  PROBE_DIR_NAME,
  type CachedClaudeRuntimeDeps,
} from './runtime';
export {
  DefaultLaunchSpecBuilder,
  FORK_SESSION_FLAG,
  forkArgs,
  loginArgs,
  resumeArgs,
  TERMINAL_COLOR_IDS,
  TERMINAL_ICON_ID,
  TERMINAL_NAME_PREFIX,
  terminalColorId,
  terminalName,
  type LaunchSpecBuilderDeps,
} from './launch-specs';
export { assertBatchLaunchSafe, mapLaunchFailure } from './launch-safety';
