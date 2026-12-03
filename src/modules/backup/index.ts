/**
 * Backup module: pre-operation and manual backups with SHA-256 manifests, verification, quarantine-first
 * restore and retention of automatic backups (manual backups are never removed automatically).
 */
export type * from './types';
export {
  DEFAULT_INCOMPLETE_BACKUP_STALE_MS,
  DEFAULT_MAX_BACKUP_BYTES,
  FileBackupService,
  type FileBackupServiceDeps,
} from './backup-service';
