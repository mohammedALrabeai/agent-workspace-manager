/**
 * Backups and transaction journals: every sensitive operation is planned, backed up, journaled and
 * reversible. Journals are written before each step so an interrupted operation can be recovered.
 */

export type BackupKind = 'automatic' | 'manual';

export interface BackupFileEntry {
  /** Path relative to the backup's files/ folder. */
  readonly relativePath: string;
  /** Absolute path the file was copied from (restore target). */
  readonly originalPath: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly mode?: number;
}

/** A link that existed before the operation (restored as a link, never followed). */
export interface BackupLinkEntry {
  readonly originalPath: string;
  readonly target: string;
  readonly linkType: 'symlink' | 'junction';
}

/** VS Code setting values captured before a change (per scope). */
export interface SettingsSnapshotEntry {
  readonly section: string; // e.g. "claudeCode"
  readonly key: string; // e.g. "environmentVariables"
  readonly scope: 'global' | 'workspace' | 'workspaceFolder';
  /** JSON-serializable value, or undefined when the setting was not set in that scope. */
  readonly value: unknown;
}

export interface BackupManifest {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly kind: BackupKind;
  readonly operation: string; // e.g. "history.share", "settings.apply", "session.import", "manual"
  readonly createdAt: string;
  readonly description: string;
  readonly files: readonly BackupFileEntry[];
  readonly links: readonly BackupLinkEntry[];
  readonly directories: readonly string[]; // directories that existed (to restore empty dirs)
  readonly settings: readonly SettingsSnapshotEntry[];
  /** Transaction that created the backup (if any). */
  readonly transactionId?: string;
}

export type JournalStatus =
  | 'planned'
  | 'running'
  | 'committed'
  | 'rolling-back'
  | 'rolled-back'
  | 'failed'
  /** The user marked an interrupted journal as handled (e.g. after a manual restore); files untouched. */
  | 'resolved';

export interface JournalStep {
  readonly index: number;
  readonly action: string; // machine-readable step type, e.g. "move-file", "create-link"
  readonly description: string; // English, redacted
  readonly params: Readonly<Record<string, string>>;
  /**
   * 'started' is written BEFORE the step executes: after a crash such a step may have had an effect and
   * is undone with an identity check. 'failed' means the step failed and left nothing behind.
   */
  readonly status: 'pending' | 'started' | 'done' | 'undone' | 'failed' | 'skipped';
}

export interface TransactionJournal {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly operation: string;
  readonly status: JournalStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly backupId?: string;
  /** PID of the extension host that owns the transaction (stale detection). */
  readonly ownerPid: number;
  readonly steps: readonly JournalStep[];
  readonly errorCode?: string;
}
