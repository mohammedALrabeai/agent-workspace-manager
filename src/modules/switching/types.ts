import type { Disposable, Event } from '../../core/events';
import type { WindowAccountSnapshot } from '../../domain/state-machines';
import type { WorkspaceBindingRecord } from '../../domain/workspace';

/** Where the official Claude Code panel gets its account from in THIS window (ADR-0010). */
export interface PanelAccountState {
  readonly source:
    /** `claudeCode.environmentVariables` (User/Profile settings) defines CLAUDE_CONFIG_DIR. */
    | 'profile-setting'
    /** The VS Code process inherited CLAUDE_CONFIG_DIR (shell/launch environment). */
    | 'inherited-environment'
    /** Neither: the panel uses the default account. */
    | 'default'
    /** The official extension is not installed, or this is a remote/web window. */
    | 'unavailable';
  /** Exact value found in the setting / environment. */
  readonly configDir?: string;
  /** Managed account whose config dir matches, if any. */
  readonly accountId?: string;
  /** The current setting value is the one this extension wrote in this profile. */
  readonly appliedByExtension: boolean;
  /** The setting contains an unusable value (ignored by the official extension). */
  readonly invalidValue?: 'empty' | 'relative';
}

export type ConflictKind =
  /** terminal.integrated.env.<os> defines CLAUDE_CONFIG_DIR (our collection wins, but users get confused). */
  | 'terminal-setting-config-dir'
  /** The VS Code process inherited CLAUDE_CONFIG_DIR: the default account cannot be used in terminals. */
  | 'default-not-representable'
  /** Credential variables in the environment override the folder's login. */
  | 'credential-environment'
  /** CLAUDE_SECURESTORAGE_CONFIG_DIR redirects every account to one credential store. */
  | 'secure-storage-redirect'
  /** The panel uses a different account than this window's terminals. */
  | 'panel-mismatch'
  /** claudeCode.claudeProcessWrapper is set (often left behind by other tools). */
  | 'process-wrapper-set';

export interface ConflictFinding {
  readonly kind: ConflictKind;
  /** Variable or setting NAME (never a secret value). */
  readonly subject?: string;
}

export interface WindowAccountState extends WindowAccountSnapshot {
  readonly panel: PanelAccountState;
  readonly conflicts: readonly ConflictFinding[];
  /** Label of the selected account (for the status bar). */
  readonly selectedLabel?: string;
  /** ISO time of the verification that made the window active. */
  readonly verifiedAt?: string;
}

export interface WindowAccountService extends Disposable {
  state(): WindowAccountState;
  readonly onDidChange: Event<WindowAccountState>;
  /**
   * Start-up: resolves the workspace binding (or explicit default account), applies the terminal
   * environment for this window, detects conflicts and the panel state. Runs the CLI only when
   * `verification.verifyOnWindowOpen` is enabled.
   */
  initialize(): Promise<WindowAccountState>;
  /** Explicit selection for this window: applies terminals and verifies (reason 'switch'). */
  select(
    accountId: string,
    source: 'manual' | 'workspace-binding' | 'default-account',
  ): Promise<WindowAccountState>;
  /** Removes this window's selection and its terminal environment. */
  clear(): Promise<WindowAccountState>;
  /** Re-verifies the selected account. */
  verify(): Promise<WindowAccountState>;
  /** Re-evaluates bindings/settings/conflicts after registry or configuration changes (no CLI). */
  refresh(): Promise<WindowAccountState>;
  /** Bindings whose folder disappeared but look like this workspace (offered for "Relink"). */
  possiblyMovedCandidates(): readonly WorkspaceBindingRecord[];
  /** Resolves when pending presence writes/withdrawal are done (await on deactivate). */
  settled(): Promise<void>;
}

export interface PanelPreflight {
  readonly officialExtensionInstalled: boolean;
  readonly officialExtensionVersion?: string;
  /** Official extension >= 2.1.284 (absolute CLAUDE_CONFIG_DIR entries honoured). */
  readonly versionSupported: boolean;
  readonly environmentSupported: boolean;
  /** Other live windows that use the same profile cannot be detected; this counts other windows known via presence. */
  readonly otherWindowsKnown: number;
  readonly currentValue?: string;
}

export interface PanelAccountService {
  state(): PanelAccountState;
  preflight(): Promise<PanelPreflight>;
  /**
   * Writes CLAUDE_CONFIG_DIR into `claudeCode.environmentVariables` (User/Profile scope) through a
   * settings transaction: baseline backup, merge preserving all other entries, read-back verification,
   * rollback on failure. Removes the entry for the default account. Callers must confirm first.
   */
  apply(
    accountId: string,
  ): Promise<{ readonly backupId: string; readonly reloadRecommended: boolean }>;
  /** Restores the value that existed before this extension's last change in this profile. */
  restorePrevious(): Promise<void>;
}
