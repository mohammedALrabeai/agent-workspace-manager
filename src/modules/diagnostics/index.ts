/**
 * Diagnostics center (spec §23): isolated, read-only checks of the installation, the official extension,
 * the environment, accounts, settings, the workspace, history, backups and recovery, plus redacted
 * Markdown/JSON report export.
 */
export type * from './types';
export {
  DEFAULT_CHECK_TIMEOUT_MS,
  DEFAULT_VERIFICATION_TIMEOUT_MS,
  type CheckContext,
  type CheckDefinition,
  type CheckOutcome,
  type DiagnosticsDeps,
} from './context';
export {
  accountPathRisks,
  ALL_CHECKS,
  BACKUP_INTEGRITY_TIMEOUT_MS,
  collisionRiskKinds,
  DIAGNOSTIC_CHECKS,
  MAX_LINK_SCAN_ENTRIES,
  mentionsConfigDir,
  SHELL_PROFILE_MAX_BYTES,
  shellProfilePaths,
  TERMINAL_ENV_SETTINGS,
  type AccountPathRisk,
  type CollisionRiskKind,
} from './checks';
export { DefaultDiagnosticsService } from './diagnostics-service';
export {
  MarkdownJsonReportExporter,
  REPORT_FORMAT,
  REPORT_SCHEMA_VERSION,
  type ReportExporterDeps,
} from './report-exporter';
