/**
 * Sessions module: read-only catalog of local Claude Code conversations matched to the workspace by their
 * recorded working directory, same-account resume / continue, and explicit cross-account import (fork
 * preferred, journaled copy as fallback) under the history-sharing policy (ADR-0011).
 */
export type * from './types';
export {
  DEFAULT_MAX_SESSIONS_PER_ACCOUNT,
  FileSessionCatalog,
  MAX_RESOLVED_PATHS,
  type SessionCatalogDeps,
} from './session-catalog';
export { DefaultResumeService, type ResumeServiceDeps } from './resume-service';
export {
  DEFAULT_RETENTION_DAYS,
  DefaultSessionImportService,
  IMPORT_OPERATION,
  LARGE_TRANSCRIPT_BYTES,
  MAX_MEASURED_ENTRIES,
  type SessionImportServiceDeps,
} from './import-service';
export {
  SESSION_STEP_ACTIONS,
  createSessionImportStepHandlers,
  importRecordOf,
  importRecordParams,
  withImportRecord,
  withImportTransaction,
  withoutImportRecord,
  type SessionImportStepDeps,
} from './import-steps';
export {
  INSPECTION_CHUNK_BYTES,
  inspectSourceTranscript,
  type SourceInspection,
} from './source-inspection';
export { CwdMatcher, isSamePath, isWithinFolder, resolvePath } from './cwd-match';
export { IN_USE_WINDOW_MS, isRecentlyModified } from './session-checks';
