/**
 * Contract of the Claude Code compatibility adapter. Everything that depends on Claude Code's
 * (undocumented, versioned) behaviour lives behind these interfaces so it can be re-validated per
 * release (docs/research/COMPATIBILITY_LIMITATIONS.md §8, ADR-0012, ADR-0013).
 */
import type { Event } from '../../core/events';
import type { AccountIdentity, ConfigDirRef } from '../../domain/account';
import type { SessionHealth } from '../../domain/session';
import type { TerminalLaunchSpec } from '../vscode/ports';

// ------------------------------------------------------------------------------------------------
// Executable discovery and versions
// ------------------------------------------------------------------------------------------------

export interface ClaudeVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  /** Raw first line of `claude --version`, e.g. "2.1.334 (Claude Code)". */
  readonly raw: string;
}

export type ExecutableSource =
  | 'setting'
  | 'path'
  | 'native-installer'
  | 'homebrew'
  | 'npm-global'
  | 'legacy-local'
  | 'system'
  | 'official-extension';

export interface ClaudeExecutableCandidate {
  /** Validated, canonical absolute path of the executable. */
  readonly path: string;
  readonly source: ExecutableSource;
  readonly version?: ClaudeVersion;
  /** Error code (AwmError code) when validation or the version probe failed. */
  readonly errorCode?: string;
}

export interface ClaudeInstallation {
  readonly selected?: ClaudeExecutableCandidate;
  readonly candidates: readonly ClaudeExecutableCandidate[];
  readonly selectionReason: 'setting' | 'highest-version' | 'none';
}

export interface DiscoveryOptions {
  /** Machine-scoped user setting; empty/undefined means automatic discovery. */
  readonly configuredPath?: string;
  /** Path of the official extension's bundled binary, when present and allowed by settings. */
  readonly officialExtensionBinary?: string;
  /** Environment used for PATH lookup (defaults to process.env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Feature gates derived from the CLI version (single source of truth: compatibility table). */
export interface ClaudeCapabilities {
  /** `claude auth ...` subcommands exist (2.1.41). Below this, `auth status` would be sent as a PROMPT. */
  readonly authSubcommands: boolean;
  /** `auth status` awaits token-refresh saves (2.1.317); required for any verification. */
  readonly safeAuthStatus: boolean;
  /** `configDirectory` field in `auth status --json` (2.1.268). */
  readonly configDirectoryField: boolean;
  /** `loginExpiresAt` field (2.1.318). */
  readonly loginExpiresAtField: boolean;
  /** `--resume <id>` searches other projects of the same config dir (2.1.223). */
  readonly crossProjectResumeById: boolean;
  /** `--resume <absolute transcript path>` (+ `--fork-session`) — documented; gate assumed 2.1.317. */
  readonly resumeByTranscriptPath: boolean;
  /** `CLAUDE_CODE_PROJECT_DIR_NAME` override (2.1.234). */
  readonly projectDirNameOverride: boolean;
  /** RTL path segments printed correctly on Windows (2.1.334). */
  readonly rtlPathsSafeOnWindows: boolean;
  /** CLI no longer auto-installs the IDE extension from IDE terminals (2.1.318). */
  readonly noIdeAutoInstall: boolean;
}

// ------------------------------------------------------------------------------------------------
// Authentication status
// ------------------------------------------------------------------------------------------------

export type AuthMethod =
  'none' | 'claude.ai' | 'oauth_token' | 'api_key' | 'api_key_helper' | 'third_party' | 'unknown';

export interface AuthStatus {
  readonly loggedIn: boolean;
  readonly authMethod: AuthMethod;
  /** Raw value as reported (for diagnostics; never contains secrets). */
  readonly authMethodRaw: string;
  /** e.g. firstParty, bedrock, vertex, foundry, anthropicAws, anthropicGoogleCloud, mantle, gateway. */
  readonly apiProvider: string;
  /** e.g. "ANTHROPIC_API_KEY", "apiKeyHelper", "/login managed key". */
  readonly apiKeySource?: string;
  /** Present for claude.ai logins. */
  readonly identity: AccountIdentity;
  readonly subscriptionType?: string;
  /** Effective config dir as reported by the CLI (2.1.268+). */
  readonly configDirectory?: string;
  /** ISO timestamp of the latest expected end of a stored claude.ai login (2.1.318+). */
  readonly loginExpiresAt?: string;
}

export type AuthStatusResult =
  | { readonly kind: 'ok'; readonly status: AuthStatus; readonly exitCode: number }
  /** Still running after the timeout: the process was left to finish (never killed). */
  | { readonly kind: 'timeout' }
  /** Output could not be parsed as the expected JSON (AWM-AUTH-005). */
  | { readonly kind: 'unparseable'; readonly exitCode: number | null };

export interface AuthStatusRequest {
  readonly executable: string;
  readonly version: ClaudeVersion;
  readonly account: ConfigDirRef;
  /** Neutral working directory (never an untrusted workspace). */
  readonly cwd: string;
  /** Default 60 000 ms; on timeout the process is abandoned, not killed. */
  readonly timeoutMs?: number;
}

export interface AuthStatusRunner {
  /**
   * Runs `claude auth status --json` for one account. Single-flight: concurrent calls for the same
   * config dir share one process. Throws AWM-CMP-002 when the version lacks safe auth status.
   * PRECONDITION: a custom config folder must exist (the CLI would create it) — callers check first
   * (ACCOUNT_ISOLATION_SPECIFICATION R3).
   */
  run(request: AuthStatusRequest): Promise<AuthStatusResult>;
}

// ------------------------------------------------------------------------------------------------
// Environment and launch specifications
// ------------------------------------------------------------------------------------------------

export interface EnvironmentFinding {
  /** Variable NAME only (values are never read into findings). */
  readonly variable: string;
  readonly kind:
    | 'credential-override' // ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN, ... beat the folder login
    | 'provider-override' // CLAUDE_CODE_USE_BEDROCK/VERTEX/FOUNDRY/...
    | 'secure-storage-redirect' // CLAUDE_SECURESTORAGE_CONFIG_DIR
    | 'inherited-config-dir' // CLAUDE_CONFIG_DIR inherited by the VS Code process
    | 'invalid-config-dir' // empty / relative / "~" value inherited
    | 'project-dir-override' // CLAUDE_CODE_PROJECT_DIR_NAME
    | 'env-scrub' // CLAUDE_CODE_SUBPROCESS_ENV_SCRUB
    | 'nested-session-marker'; // CLAUDECODE, CLAUDE_CODE_CHILD_SESSION, ...
}

export interface AccountEnvironment {
  /** Overlay for processes/terminals: string = set, null = remove. */
  readonly overlay: Readonly<Record<string, string | null>>;
  readonly findings: readonly EnvironmentFinding[];
}

export type LoginMethod = 'claudeai' | 'console' | 'sso';

/**
 * Builds terminal specs; synchronous and version-agnostic. CALLERS must check ClaudeRuntime.capabilities()
 * first: `authSubcommands` before login (older CLIs would treat "auth login" as a prompt) and
 * `resumeByTranscriptPath` before a fork.
 */
export interface LaunchSpecBuilder {
  /** Interactive Claude Code session in `cwd`. */
  interactive(
    executable: string,
    account: ConfigDirRef,
    label: string,
    cwd: string,
  ): TerminalLaunchSpec;
  /** `claude auth login [--console|--sso]` driven by the user in a visible terminal. */
  login(
    executable: string,
    account: ConfigDirRef,
    label: string,
    method: LoginMethod,
    cwd: string,
  ): TerminalLaunchSpec;
  /** `claude --resume <uuid>` for a session stored in the SAME account. */
  resume(
    executable: string,
    account: ConfigDirRef,
    label: string,
    sessionId: string,
    cwd: string,
  ): TerminalLaunchSpec;
  /** `claude --continue` in `cwd`. */
  continueLatest(
    executable: string,
    account: ConfigDirRef,
    label: string,
    cwd: string,
  ): TerminalLaunchSpec;
  /**
   * `claude --resume <absolute transcript path> --fork-session` run AS THE TARGET account.
   * `--fork-session` is always present; the transcript must lie outside the target config dir.
   */
  forkFromTranscript(
    executable: string,
    target: ConfigDirRef,
    label: string,
    transcriptPath: string,
    cwd: string,
  ): TerminalLaunchSpec;
}

// ------------------------------------------------------------------------------------------------
// Config-dir layout and transcripts
// ------------------------------------------------------------------------------------------------

export interface ProjectDirNameCandidates {
  /** Exact encoded folder name (<= 200 chars, or 200 + "-" + hash). */
  readonly exact: string;
  /** For names longer than 200 chars: the 200-char prefix to scan for (verify by recorded cwd). */
  readonly longNamePrefix?: string;
}

export interface SessionArtifacts {
  /** Transcript file (always required). */
  readonly transcript: string;
  /** Optional sidecar directories that exist: <id>/subagents, <id>/tool-results. */
  readonly sidecarDirs: readonly string[];
  /** Optional checkpoint folder file-history/<id> (copied only on explicit request). */
  readonly fileHistoryDir?: string;
}

export interface ClaudeLayout {
  /** Absolute config dir used for READING (default account resolves to <home>/.claude). */
  configDirPath(account: ConfigDirRef): string;
  projectsDir(configDirPath: string): string;
  /** Pure encoder (input must already be realpath'd and NFC): Claude Code's folder naming rule. */
  encodeProjectDirName(canonicalCwd: string): string;
  projectDirNameCandidates(canonicalCwd: string): ProjectDirNameCandidates;
  /** True for "<uuid>.jsonl" (not agent-*, *.superseded-*, *.orphaned-*, *.compact.tmp.*). */
  isTranscriptFileName(name: string): boolean;
  sessionArtifacts(
    configDirPath: string,
    projectDirName: string,
    sessionId: string,
  ): Promise<SessionArtifacts>;
  /** Reads ONLY the allow-listed `cleanupPeriodDays` key from <configDir>/settings.json (bounded). */
  readCleanupPeriodDays(configDirPath: string): Promise<number | undefined>;
}

export interface SessionOwner {
  readonly accountUuid?: string;
  readonly organizationUuid?: string;
  /** Non-empty (e.g. ["ldr"]) for limited-retention organizations: never import/export. */
  readonly restricted: readonly string[];
}

export interface TranscriptMetadata {
  readonly sessionId: string;
  readonly isSidechain: boolean;
  readonly title?: string;
  readonly titleSource?: 'custom' | 'ai';
  readonly lastPrompt?: string;
  readonly summary?: string;
  /** First real user prompt (only when previews are enabled), truncated to 200 chars. */
  readonly firstPrompt?: string;
  /** relocated cwd first, then the first recorded cwd. */
  readonly cwd?: string;
  readonly gitBranch?: string;
  readonly createdAt?: string;
  readonly creatorVersion?: string;
  readonly lastWriterVersion?: string;
  readonly entrypoint?: string;
  readonly tag?: string;
  readonly owner?: SessionOwner;
  /**
   * Organization ids named by `hybrid-organization` records in the head/tail windows. An import into an
   * account of a different organization must warn (and Claude Code may refuse to resume it there).
   */
  readonly hybridOrganizationUuids?: readonly string[];
  /** False for files without real user/assistant messages (hidden from lists). */
  readonly hasConversation: boolean;
  readonly health: SessionHealth;
}

export interface TranscriptReadOptions {
  /** Populate firstPrompt/lastPrompt previews (privacy setting). */
  readonly previews: boolean;
  /** Bytes per window (default 64 KiB) for the head and tail reads. */
  readonly windowBytes?: number;
}

export interface TranscriptReader {
  /** Bounded head/tail read with O_NOFOLLOW; never reads the whole file. */
  read(filePath: string, options: TranscriptReadOptions): Promise<TranscriptMetadata>;
}

// ------------------------------------------------------------------------------------------------
// Runtime (cached discovery shared by all modules)
// ------------------------------------------------------------------------------------------------

export interface ClaudeRuntime {
  /** Cached discovery result (discovers on the first call). */
  current(): Promise<ClaudeInstallation>;
  /** Forces re-discovery (settings changed, official extension updated, user request). */
  refresh(): Promise<ClaudeInstallation>;
  /** Capabilities of the selected executable; undefined when none was found. */
  capabilities(): Promise<ClaudeCapabilities | undefined>;
  readonly onDidChange: Event<ClaudeInstallation>;
}
