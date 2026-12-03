import type { TerminalLaunchSpec } from '../../adapters/vscode/ports';
import type { SessionSummary } from '../../domain/session';

export interface SessionQuery {
  /** Canonical workspace folder paths to match against the recorded session cwd. */
  readonly workspaceFolders: readonly string[];
  /** Accounts whose sessions may be listed (already filtered by the history policy). */
  readonly accountIds: readonly string[];
  /**
   * Account of this window. Sessions whose location.accountId differs are "foreign" — the UI derives that
   * flag by comparing the two ids (SessionSummary has no separate field).
   */
  readonly windowAccountId?: string;
  readonly text?: string;
  readonly includeUnhealthy?: boolean;
}

export interface SessionListResult {
  readonly sessions: readonly SessionSummary[];
  /** Session counts per account for the queried workspace (the "history map"). */
  readonly countsByAccount: Readonly<Record<string, number>>;
  /** True when the per-account cap was reached. */
  readonly truncated: boolean;
  /** Links/junctions or unreadable entries found (display-safe paths). */
  readonly anomalies: readonly string[];
  /** Project folder names shared with other paths (non-ASCII/punctuation collisions). */
  readonly collisions: readonly string[];
}

export interface SessionCatalog {
  list(query: SessionQuery): Promise<SessionListResult>;
  /** Drops cached metadata (e.g. after an import or a manual refresh). */
  invalidate(): void;
}

/**
 * 'unsupported-cli' = CLI version unknown or older than the supported range (a MISSING executable is
 * AWM-CMP-001, because no launch spec can be built).
 */
export type ResumeWarning =
  'possibly-in-use' | 'cwd-missing' | 'unsupported-cli' | 'old-cli-same-project-only';

export type ResumePlan =
  | {
      readonly kind: 'same-account';
      readonly accountId: string;
      readonly spec: TerminalLaunchSpec;
      readonly warnings: readonly ResumeWarning[];
    }
  | { readonly kind: 'cross-account'; readonly importPlan: SessionImportPlan };

export type ImportMethod = 'fork' | 'copy';

export type ImportBlocker =
  | 'restricted-session'
  | 'duplicate-session-id'
  | 'cwd-mismatch'
  | 'cwd-missing'
  | 'policy-denies'
  | 'same-account'
  | 'unsupported-cli'
  | 'session-unhealthy'
  | 'untrusted-workspace'
  /**
   * Copy only: the target account's folder is on another volume than the extension's data folder, so a
   * failed or interrupted copy could not be moved to the quarantine (moves never cross volumes).
   */
  | 'target-on-other-volume';

export type ImportWarning =
  | 'organization-mismatch'
  | 'possibly-in-use'
  | 'target-retention-shorter'
  | 'large-transcript'
  | 'checkpoints-not-copied'
  | 'target-signed-out';

/**
 * Content identity of the source transcript at planning time. The SHA-256 is the authority; size and
 * modification time are informational. Consent is bound to it: execute() refuses (AWM-SES-008) when the
 * transcript no longer has this content.
 */
export interface SourceIdentity {
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  /** Lower-case hex SHA-256 of the whole transcript. */
  readonly sha256: string;
}

export interface SessionImportPlan {
  readonly method: ImportMethod;
  readonly session: SessionSummary;
  readonly sourceAccountId: string;
  readonly targetAccountId: string;
  readonly cwd: string;
  readonly blockers: readonly ImportBlocker[];
  readonly warnings: readonly ImportWarning[];
  /** Copy method: exact source → destination pairs (transcript + allowed sidecars). */
  readonly copies: ReadonlyArray<{
    readonly source: string;
    readonly destination: string;
    readonly kind: 'file' | 'dir';
  }>;
  readonly bytes: number;
  /** What the user is asked to confirm; absent only when the transcript could not be read (blocked). */
  readonly sourceIdentity?: SourceIdentity;
  /** Fork method: the terminal that will run `--resume <path> --fork-session` as the target. */
  readonly forkSpec?: TerminalLaunchSpec;
}

export interface ImportResult {
  readonly method: ImportMethod;
  /** Copy: the journaled transaction id. */
  readonly transactionId?: string;
  readonly backupId?: string;
  /** Provenance record id stored in the extension's registry. */
  readonly provenanceId: string;
}

export interface ResumeService {
  /** Same-account resume, or a cross-account import plan when the session belongs to another account. */
  planResume(session: SessionSummary, targetAccountId: string): Promise<ResumePlan>;
  /** `claude --continue` for the account in `cwd`. */
  continueLatestSpec(accountId: string, cwd: string): Promise<TerminalLaunchSpec>;
}

export interface SessionImportService {
  plan(
    session: SessionSummary,
    targetAccountId: string,
    method: ImportMethod,
  ): Promise<SessionImportPlan>;
  /** Refuses plans with blockers. Fork: launches the terminal. Copy: backup + journal + rollback. */
  execute(plan: SessionImportPlan): Promise<ImportResult>;
}
