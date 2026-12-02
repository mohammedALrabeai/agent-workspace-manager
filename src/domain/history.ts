/**
 * History sharing policy model (ADR-0011: no links or shared folders — a shared, read-only VIEW plus
 * explicit, consented imports).
 *  - isolated     (default): every account sees only its own conversations.
 *  - per-project  (recommended when sharing is needed): for one workspace, explicitly selected accounts may
 *                 see each other's conversations and import (fork/copy) one into their own history.
 *  - global       (advanced, off by default): the same for all projects of the selected accounts.
 * Credentials, settings, hooks, plugins, skills, MCP, prompt history and auto memory are NEVER shared,
 * and sessions marked `restricted` by Claude Code are never imported.
 */

export type HistoryPolicyMode = 'isolated' | 'per-project' | 'global';

/** Authorization for cross-account visibility and explicit import. */
export interface ShareGrantRecord {
  readonly id: string; // uuid
  readonly mode: Exclude<HistoryPolicyMode, 'isolated'>;
  /** Canonical workspace key (per-project grants only). */
  readonly workspaceKey?: string;
  /** Canonical workspace path, for display (per-project grants only). */
  readonly workspacePath?: string;
  /** Accounts explicitly authorized (at least two distinct ids). */
  readonly accountIds: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Provenance of an explicit cross-account import, kept in the registry (never inside transcripts). */
export interface ImportRecord {
  readonly id: string; // uuid
  readonly method: 'fork' | 'copy';
  readonly sessionId: string;
  readonly sourceAccountId: string;
  readonly targetAccountId: string;
  /** SHA-256 of the source transcript at import time (copy method). */
  readonly sourceSha256?: string;
  readonly workspaceKey?: string;
  readonly at: string;
  readonly transactionId?: string;
}

/** The registry keeps at most this many import records (oldest dropped first). */
export const MAX_IMPORT_RECORDS = 500;
