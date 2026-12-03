/**
 * Local conversation (session) model. Session files belong to Claude Code; the extension reads only
 * the minimum metadata needed for listing (bounded head/tail reads) and never rewrites them.
 */

export type SessionHealth = 'ok' | 'corrupted' | 'unsupported-format' | 'missing' | 'empty';

/** Ownership facts Claude Code records in the transcript (identifiers only, never e-mails). */
export interface SessionOwnerInfo {
  readonly accountUuid?: string;
  readonly organizationUuid?: string;
  /** Non-empty (e.g. ["ldr"]) for limited-retention organizations: never imported or shown elsewhere. */
  readonly restricted: readonly string[];
  /** Organizations named by `hybrid-organization` records. */
  readonly hybridOrganizationUuids?: readonly string[];
}

/** Where a session file was found. */
export interface SessionLocation {
  /** Account whose config dir contains the file (undefined for unmanaged dirs). */
  readonly accountId?: string;
  /** Absolute path of the account's config dir ("default" resolves to the CLI default location). */
  readonly configDir: string;
  /** Folder name under <configDir>/projects/ (the CLI's encoded working directory). */
  readonly projectDirName: string;
  /** Absolute path of the .jsonl file. */
  readonly filePath: string;
  /** True when the project folder is a link into a shared store. */
  readonly viaSharedStore: boolean;
}

export interface SessionSummary {
  readonly sessionId: string; // uuid (file name without .jsonl)
  readonly location: SessionLocation;
  /** Working directory recorded in the session (used to resume in the right folder). */
  readonly cwd?: string;
  /** Custom title (/rename) or summary record when available. */
  readonly title?: string;
  /** Truncated first user prompt; only populated when previews are enabled. */
  readonly preview?: string;
  readonly gitBranch?: string;
  readonly cliVersion?: string;
  readonly createdAt?: string;
  readonly modifiedAt: string;
  readonly sizeBytes: number;
  readonly messageCountEstimate?: number;
  readonly health: SessionHealth;
  /** Ownership recorded in the transcript (Claude Code 2.1.33x+); absent for older sessions. */
  readonly owner?: SessionOwnerInfo;
  /** Same sessionId was found in more than one location. */
  readonly duplicateOf?: readonly string[];
}

export interface SessionFilter {
  readonly accountIds?: readonly string[];
  /** Restrict to sessions whose recorded cwd / encoded project matches these workspace folders. */
  readonly workspaceFolders?: readonly string[];
  /** Case-insensitive match on title/preview/branch/sessionId. */
  readonly text?: string;
  readonly includeUnhealthy?: boolean;
}

/** Kinds of "sessions" users may confuse; only local conversations are managed in v1. */
export type SessionKind = 'local' | 'archived' | 'running' | 'background-task' | 'cloud';
