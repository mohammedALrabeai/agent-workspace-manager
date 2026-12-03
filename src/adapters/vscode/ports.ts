/**
 * Ports through which modules interact with VS Code. This file must NOT import `vscode`; the
 * implementations live next to it (src/adapters/vscode/*.ts) and tests use simple fakes.
 */
import type { Event } from '../../core/events';
import type { WorkspaceDescriptor } from '../../domain/workspace';

// ------------------------------------------------------------------------------------------------
// Settings
// ------------------------------------------------------------------------------------------------

export type SettingsScope = 'global' | 'workspace' | 'workspaceFolder';

export interface SettingInspection<T> {
  /** Full key, e.g. "claudeCode.environmentVariables". */
  readonly key: string;
  readonly defaultValue?: T;
  /** User settings of the CURRENT profile. */
  readonly globalValue?: T;
  readonly workspaceValue?: T;
  readonly workspaceFolderValues: ReadonlyArray<{ readonly folder: string; readonly value: T }>;
}

export interface SettingsPort {
  inspect<T>(fullKey: string): SettingInspection<T>;
  /** Writes a value (undefined removes it) in the given scope. */
  update(fullKey: string, value: unknown, scope: SettingsScope, folder?: string): Promise<void>;
  readonly onDidChange: Event<{ affects(fullKey: string): boolean }>;
}

// ------------------------------------------------------------------------------------------------
// Terminals
// ------------------------------------------------------------------------------------------------

export interface TerminalLaunchSpec {
  readonly name: string;
  /** Validated absolute path of the Claude executable: the terminal runs it directly (no shell). */
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** Variables to set (string) or remove (null) for this terminal process only. */
  readonly env: Readonly<Record<string, string | null>>;
  /** Codicon id for the terminal tab. */
  readonly iconId?: string;
  /** Theme color id for the terminal tab (e.g. "terminal.ansiBlue"). */
  readonly colorId?: string;
}

export type TerminalExitReason = 'process' | 'user' | 'shutdown' | 'extension' | 'unknown';

export interface LaunchedTerminal {
  readonly id: string;
  /** Resolves when the terminal closes, with the process exit code when VS Code reports one. */
  readonly exited: Promise<{
    readonly exitCode: number | undefined;
    readonly reason: TerminalExitReason;
  }>;
  show(preserveFocus?: boolean): void;
  dispose(): void;
}

/** A normal interactive shell (the user's default shell) bound to an account's environment. */
export interface ShellLaunchSpec {
  readonly name: string;
  readonly cwd: string;
  /** Variables to set (string) or remove (null) for this terminal process only. */
  readonly env: Readonly<Record<string, string | null>>;
  readonly iconId?: string;
  readonly colorId?: string;
}

export interface TerminalPort {
  /**
   * Starts the given executable directly as the terminal process (no shell). When the spec's
   * CLAUDE_CONFIG_DIR differs from this window's terminal environment, the implementation uses a strict
   * environment so the window collection cannot override it (ADR-0006, ADR-0010).
   */
  launch(spec: TerminalLaunchSpec, options?: { readonly reveal?: boolean }): LaunchedTerminal;
  /** Starts the user's default shell with the account environment (same strict-environment rule). */
  launchShell(spec: ShellLaunchSpec, options?: { readonly reveal?: boolean }): LaunchedTerminal;
  /**
   * Window-scoped environment for terminals the user opens manually (environmentVariableCollection).
   * Values are replacements; the collection cannot unset variables (see ADR-0006 limitations).
   */
  setWindowTerminalEnvironment(vars: Readonly<Record<string, string>>, description: string): void;
  clearWindowTerminalEnvironment(): void;
}

// ------------------------------------------------------------------------------------------------
// Official Claude Code extension (read-only detection; never modified)
// ------------------------------------------------------------------------------------------------

export const OFFICIAL_EXTENSION_ID = 'anthropic.claude-code';

export interface OfficialExtensionInfo {
  readonly installed: boolean;
  readonly id: string;
  readonly version?: string;
  readonly active: boolean;
  /** Absolute path of the binary bundled with the official extension, if present. */
  readonly bundledBinaryPath?: string;
}

export interface OfficialExtensionPort {
  /** Cached snapshot (cheap); call refresh() once before the first CLI discovery. */
  detect(): OfficialExtensionInfo;
  /** Re-reads the extension state and the bundled binary presence. */
  refresh(): Promise<OfficialExtensionInfo>;
  readonly onDidChange: Event<OfficialExtensionInfo>;
}

// ------------------------------------------------------------------------------------------------
// Extension-host environment (READ-ONLY: mutating it was rejected in ADR-0010)
// ------------------------------------------------------------------------------------------------

export interface ExtensionHostEnvironmentPort {
  get(name: string): string | undefined;
  /** Snapshot of the environment this window's extension host inherited (for diagnostics/conflicts). */
  snapshot(): Readonly<Record<string, string | undefined>>;
}

// ------------------------------------------------------------------------------------------------
// Extension state (VS Code Memento)
// ------------------------------------------------------------------------------------------------

/**
 * Key/value state. Two instances exist: `profile` (ExtensionContext.globalState — per VS Code profile,
 * never registered for Settings Sync) and `workspace` (ExtensionContext.workspaceState). Used for
 * per-profile facts such as the panel-account baseline and per-window choices; the account registry
 * itself lives in the machine-wide registry file (ADR-0003).
 */
export interface MementoPort {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Promise<void>;
}

// ------------------------------------------------------------------------------------------------
// Workspace and environment
// ------------------------------------------------------------------------------------------------

export interface WorkspacePort {
  describe(): WorkspaceDescriptor;
  readonly onDidChange: Event<WorkspaceDescriptor>;
  readonly onDidGrantTrust: Event<void>;
}

export interface EnvironmentInfo {
  /** e.g. "Visual Studio Code", "Visual Studio Code - Insiders", "Cursor". */
  readonly appName: string;
  /** e.g. "desktop", "web", "codespaces". */
  readonly appHost: string;
  readonly uiKind: 'desktop' | 'web';
  /** e.g. "ssh-remote", "wsl", "dev-container", "codespaces"; undefined for local windows. */
  readonly remoteName?: string;
  readonly vscodeVersion: string;
  /** VS Code display language, e.g. "en", "ar". */
  readonly language: string;
}
