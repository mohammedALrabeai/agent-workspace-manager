/**
 * Claude Code config-dir layout and transcript metadata (read-only): the project folder naming rule, the
 * session artifact layout, the allow-listed retention setting and the bounded head/tail transcript reader.
 */
export {
  ClaudeLayoutService,
  SETTINGS_MAX_BYTES,
  cleanupPeriodDaysOf,
  type ClaudeLayoutServiceOptions,
} from './layout';
export {
  CUSTOM_TITLE_SIDECAR_NAME,
  FILE_HISTORY_DIR_NAME,
  PROJECTS_DIR_NAME,
  SESSION_SIDECAR_DIR_NAMES,
  SETTINGS_FILE_NAME,
  TRANSCRIPT_EXTENSION,
  isTranscriptFileName,
  sessionIdOfTranscriptFileName,
} from './names';
export {
  PROJECT_DIR_NAME_MAX_PREFIX,
  claudePathHash,
  encodeProjectDirName,
  matchesProjectDirName,
  projectDirNameCandidates,
} from './project-dir-name';
export {
  MAX_HYBRID_ORGANIZATIONS,
  MAX_IDENTIFIER_LENGTH,
  MAX_PATH_LENGTH,
  MAX_RESTRICTION_MARKERS,
  MAX_TEXT_LENGTH,
  UNRECOGNIZED_RESTRICTION_MARKER,
} from './transcript-fields';
export {
  BoundedTranscriptReader,
  CUSTOM_TITLE_SIDECAR_MAX_BYTES,
  DEFAULT_TRANSCRIPT_CACHE_ENTRIES,
  DEFAULT_TRANSCRIPT_WINDOW_BYTES,
  MAX_TRANSCRIPT_WINDOW_BYTES,
  type BoundedTranscriptReaderOptions,
} from './transcript-reader';
export { KNOWN_RECORD_TYPES } from './transcript-scan';
export {
  MAX_SCANNED_LINE_BYTES,
  TranscriptOwnershipScanner,
  type TranscriptOwnership,
} from './ownership-scan';
