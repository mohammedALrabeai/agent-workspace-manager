import type { BackupKind, BackupManifest, SettingsSnapshotEntry } from '../../domain/transactions';

export interface BackupRequest {
  readonly kind: BackupKind;
  /** Machine-readable operation id, e.g. "history.share", "settings.apply", "session.import", "manual". */
  readonly operation: string;
  /** English, display-safe description. */
  readonly description: string;
  /**
   * Absolute files/directories to snapshot. Directories are copied recursively; links are recorded as
   * links (never followed); sensitive files (see shared/sensitive-files) are always excluded.
   */
  readonly paths: readonly string[];
  readonly settings?: readonly SettingsSnapshotEntry[];
  readonly transactionId?: string;
  /** Abort (AWM-BAK-001) instead of snapshotting more than this many bytes (default 2 GiB). */
  readonly maxTotalBytes?: number;
}

export interface BackupSummary {
  readonly id: string;
  readonly kind: BackupKind;
  readonly operation: string;
  readonly description: string;
  readonly createdAt: string;
  readonly fileCount: number;
  readonly totalBytes: number;
}

export interface BackupVerification {
  readonly id: string;
  readonly ok: boolean;
  /** Relative paths missing from the backup folder. */
  readonly missing: readonly string[];
  /** Relative paths whose SHA-256 no longer matches the manifest. */
  readonly mismatched: readonly string[];
  readonly manifestValid: boolean;
}

export interface RestoreOptions {
  /** Restore only entries whose original path is inside one of these paths. Default: everything. */
  readonly onlyPaths?: readonly string[];
  /**
   * When a current file differs from the backup, move the current version into the quarantine
   * folder first (default true). Restore never silently discards data.
   */
  readonly preserveCurrent?: boolean;
}

/**
 * Lets the owner of a file serialize a restore of that file with its own writers. The registry file is
 * the example: it is only ever written under the registry lock, so restoring it must hold that lock too
 * (and must not happen at all while the file belongs to a newer version of the extension).
 */
export interface RestoreGuard {
  /** True when the guard is responsible for this original path of a backup entry. */
  covers(originalPath: string): boolean;
  /** Runs the restore under the owner's protection; may refuse by throwing before `action` runs. */
  run<T>(action: () => Promise<T>): Promise<T>;
}

export interface RestoreReport {
  readonly restoredFiles: number;
  readonly restoredLinks: number;
  readonly quarantined: readonly string[];
  readonly skipped: readonly string[];
  readonly settings: readonly SettingsSnapshotEntry[];
}

export interface RetentionPolicy {
  /** Keep at most this many automatic backups (manual backups are never removed automatically). */
  readonly maxAutomaticBackups: number;
  /** Remove automatic backups older than this many days (0 = no age limit). */
  readonly maxAgeDays: number;
  /**
   * Backups that must never be removed, e.g. those referenced by incomplete transaction journals (they
   * are needed for recovery). Callers pass the backupIds of TransactionManager.findIncomplete().
   */
  readonly protectedBackupIds?: readonly string[];
}

export interface BackupService {
  create(request: BackupRequest): Promise<BackupManifest>;
  list(): Promise<readonly BackupSummary[]>;
  get(id: string): Promise<BackupManifest>;
  verify(id: string): Promise<BackupVerification>;
  /** Restores files/links/directories; settings entries are returned for the caller to apply. */
  restore(id: string, options?: RestoreOptions): Promise<RestoreReport>;
  /** Applies retention to automatic backups only; returns removed backup ids. */
  applyRetention(policy: RetentionPolicy): Promise<readonly string[]>;
  /** Absolute path of the backups root (for "Open backups folder"). */
  readonly rootPath: string;
}
