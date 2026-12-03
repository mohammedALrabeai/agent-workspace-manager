import type { ErrorCode, RecoveryAction, SafeParams } from '../../core/errors';

export type CheckSeverity = 'ok' | 'info' | 'warning' | 'error';

export type CheckCategory =
  | 'installation'
  | 'compatibility'
  | 'environment'
  | 'accounts'
  | 'settings'
  | 'workspace'
  | 'history'
  | 'backups'
  | 'recovery';

/**
 * One diagnostic result. `id` is stable (e.g. "cli.version-support") and is mapped to localized text
 * in the UI layer; `params` carries display-safe values (already redacted where needed).
 */
export interface DiagnosticCheck {
  readonly id: string;
  readonly category: CheckCategory;
  readonly severity: CheckSeverity;
  readonly params: SafeParams;
  readonly errorCode?: ErrorCode;
  readonly recovery?: RecoveryAction;
}

export interface DiagnosticReport {
  readonly generatedAt: string;
  readonly extensionVersion: string;
  readonly vscodeVersion: string;
  readonly platform: string;
  readonly checks: readonly DiagnosticCheck[];
}

export interface DiagnosticsService {
  /** Runs all checks. Runs `auth status` only when `includeAccountVerification` is true. */
  run(options: { readonly includeAccountVerification: boolean }): Promise<DiagnosticReport>;
}

export interface ReportExportOptions {
  /** Redact e-mails, user names and home paths (default true; preview shown before saving). */
  readonly redact: boolean;
  /** Localized titles for check ids (provided by the UI layer). */
  readonly describe: (check: DiagnosticCheck) => {
    readonly title: string;
    readonly detail?: string;
  };
  /**
   * Extra literal values to redact (e.g. known account e-mails and organization names), in addition to
   * those the exporter's own provider knows. Ignored when `redact` is false.
   */
  readonly secrets?: readonly string[];
}

export interface ReportExporter {
  toMarkdown(report: DiagnosticReport, options: ReportExportOptions): string;
  toJson(
    report: DiagnosticReport,
    options: Pick<ReportExportOptions, 'redact' | 'secrets'>,
  ): string;
}
