import type { Event } from '../../core/events';
import type {
  AccountColor,
  AccountHealth,
  AccountIdentity,
  AccountRecord,
  ConfigDirRef,
  VerificationRecord,
} from '../../domain/account';
import type { AccountAuthState } from '../../domain/state-machines';

/** Display-ready view of one managed account (derived; not persisted). */
export interface AccountView {
  readonly record: AccountRecord;
  readonly health: AccountHealth;
  readonly authState: AccountAuthState;
  /** Absolute folder used for reading (the default account resolves to <home>/.claude). */
  readonly configDirPath: string;
  readonly directoryExists: boolean;
  /** This account is the registry's explicit default account. */
  readonly isDefault: boolean;
  readonly boundWorkspaceCount: number;
  /** Identity from the latest verification (kept in memory even when not persisted). */
  readonly identity?: AccountIdentity;
  readonly lastVerification?: VerificationRecord;
  /** A verification for this account is running right now. */
  readonly verifying: boolean;
}

export type DiscoverySource =
  | 'default-account'
  | 'accounts-root'
  | 'other-tool-profiles'
  | 'claude-panel-setting'
  | 'terminal-setting'
  | 'inherited-environment';

/** A folder that may be a Claude config dir (found by name/stat checks only; the CLI is not run). */
export interface DiscoveredFolder {
  readonly configDir: ConfigDirRef;
  /** Display path (home shown as ~). */
  readonly displayPath: string;
  readonly sources: readonly DiscoverySource[];
  /** Contains known entries (projects/, settings.json, .claude.json) — checked with lstat only. */
  readonly looksLikeClaudeConfig: boolean;
  readonly alreadyManaged: boolean;
}

export interface AddAccountInput {
  readonly label: string;
  readonly color?: AccountColor;
  /** Persist identity (e-mail/organization) for mismatch detection. Asked explicitly in the UI. */
  readonly rememberIdentity: boolean;
}

export interface ImportAccountInput {
  readonly label: string;
  /** Exact value as found/chosen (ADR-0009); `default` imports the default account. */
  readonly configDir: ConfigDirRef;
  readonly color?: AccountColor;
  readonly rememberIdentity: boolean;
}

export type VerifyReason = 'user' | 'switch' | 'login' | 'diagnostics' | 'window-open' | 'import';

export interface VerifyOptions {
  readonly reason: VerifyReason;
}

export interface AccountService {
  list(): Promise<readonly AccountView[]>;
  /** Throws AWM-CFG-006 when the id is unknown. */
  get(id: string): Promise<AccountView>;
  /** Creates a managed folder (0700) under the accounts root; AWM-CFG-005 for duplicates. */
  add(input: AddAccountInput): Promise<AccountRecord>;
  /** Registers an existing folder (exact string) or the default account; never moves anything. */
  import(input: ImportAccountInput): Promise<AccountRecord>;
  /** Name/stat-based discovery of candidate folders; never runs the CLI. */
  discover(): Promise<readonly DiscoveredFolder[]>;
  rename(id: string, label: string): Promise<void>;
  setColor(id: string, color: AccountColor | undefined): Promise<void>;
  /** Explicit default account for new/unbound windows (undefined clears it). */
  setDefault(id: string | undefined): Promise<void>;
  /** Turning remembering off removes persisted identity values immediately. */
  setRememberIdentity(id: string, remember: boolean): Promise<void>;
  /** Records the identity the user confirmed for this account (mismatch detection baseline). */
  confirmIdentity(id: string, identity: AccountIdentity): Promise<void>;
  /** Removes the account from the registry only; returns how many bindings now point to nothing. */
  remove(id: string): Promise<{ readonly orphanedBindings: number }>;
  /** Runs the official CLI's `auth status` (single-flight, never killed) and records the outcome. */
  verify(id: string, options: VerifyOptions): Promise<VerificationRecord>;
  readonly onDidChange: Event<void>;
}
