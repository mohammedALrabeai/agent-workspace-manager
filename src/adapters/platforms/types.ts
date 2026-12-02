/**
 * Platform port: everything that differs between macOS, Windows and Linux lives behind this interface.
 */

export type PlatformId = 'darwin' | 'win32' | 'linux';

export interface PlatformInfo {
  readonly id: PlatformId;
  readonly arch: string;
  /** OS release string (for diagnostics only). */
  readonly release: string;
}

export interface PathService {
  readonly platform: PlatformInfo;
  /** Home directory used by the CLI (respects the test HOME override only through os.homedir()). */
  homeDir(): string;
  /** True when the file system at `path` is case-sensitive (probed once per volume and cached). */
  isCaseSensitive(path: string): Promise<boolean>;
  /** Absolute, normalized, symlink-resolved path; falls back to normalized path when it does not exist. */
  canonicalize(path: string): Promise<string>;
  /** Identity key for comparisons and registry keys (case-folded on case-insensitive volumes). */
  toKey(canonicalPath: string, caseSensitive: boolean): string;
  /** True if `child` is the same as or inside `parent` (both canonical). */
  isInside(child: string, parent: string): boolean;
  /** Expands a leading "~" and validates the result is absolute. */
  expandUserPath(input: string): string;
  /** Replaces the home prefix with "~" for display. */
  toDisplayPath(path: string): string;
}

export interface LinkCapabilities {
  /** Directory symlinks can be created without elevation. */
  readonly symlinks: boolean;
  /** Windows junctions are available. */
  readonly junctions: boolean;
}

export interface PlatformAdapter {
  readonly info: PlatformInfo;
  readonly paths: PathService;
  /** Executable file names to look for (e.g. ["claude"] or ["claude.exe", "claude.cmd"]). */
  claudeExecutableNames(): readonly string[];
  /** Well-known install locations to probe, in priority order (absolute paths). */
  claudeInstallCandidates(): readonly string[];
  /** Default Claude config dir when CLAUDE_CONFIG_DIR is unset (e.g. ~/.claude). */
  defaultClaudeConfigDir(): string;
  /** Location of the CLI global config file when CLAUDE_CONFIG_DIR is unset (e.g. ~/.claude.json). */
  defaultClaudeGlobalConfigFile(): string;
  /** Root directory of the extension's own data (registry, backups, journals, shared stores). */
  dataRoot(): string;
  /** Default parent directory for new account config dirs (e.g. ~/.claude-clients). */
  defaultAccountsRoot(): string;
  linkCapabilities(): Promise<LinkCapabilities>;
  /** Environment variable name holding PATH entries (Path on Windows). */
  pathEnvKey(env: Readonly<Record<string, string | undefined>>): string;
}
