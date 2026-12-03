/**
 * Report export (FR-DIA-02): Markdown for reading and JSON for tools, both redacted by default.
 *
 * Redaction (`redact: true`) is applied to every string of the report BEFORE rendering, and again to the
 * localized titles produced by `describe()` (which may interpolate params):
 *  - core redaction: token shapes, e-mail addresses and the home folder ("~");
 *  - identity values of the known accounts (e-mails, organization names/ids): those of the `secrets`
 *    provider (ReportExporterDeps) together with those the caller passes (ReportExportOptions.secrets);
 *  - the user name (the home folder's last segment) wherever it appears as a whole word.
 * Reports never contain environment variable values or file contents: checks only produce names,
 * classifications, counts and display paths (./context).
 *
 * Markdown output is inert: titles are escaped and values are rendered as code spans, so labels or paths
 * can never form links, HTML or command URIs.
 */
import { redactText } from '../../core/redaction';
import type {
  CheckCategory,
  CheckSeverity,
  DiagnosticCheck,
  DiagnosticReport,
  ReportExporter,
  ReportExportOptions,
} from './types';

export interface ReportExporterDeps {
  /** Home folder shown as "~" in redacted reports; may throw or return undefined when unknown. */
  readonly homeDir?: () => string | undefined;
  /** Identity values to hide (e.g. DefaultDiagnosticsService.redactionSecrets). */
  readonly secrets?: () => readonly string[];
}

/** JSON `format` marker and schema version of exported reports. */
export const REPORT_FORMAT = 'agent-workspace-manager.diagnostics';
export const REPORT_SCHEMA_VERSION = 1;

const USER_PLACEHOLDER = '<user>';
/** User names shorter than this are not redacted on their own (they would hide ordinary words). */
const MIN_USER_NAME_LENGTH = 3;

const CATEGORY_ORDER: readonly CheckCategory[] = [
  'installation',
  'compatibility',
  'environment',
  'accounts',
  'settings',
  'workspace',
  'history',
  'backups',
  'recovery',
];

const CATEGORY_TITLES: Readonly<Record<CheckCategory, string>> = {
  installation: 'Installation',
  compatibility: 'Compatibility',
  environment: 'Environment',
  accounts: 'Accounts',
  settings: 'Settings',
  workspace: 'Workspace',
  history: 'History',
  backups: 'Backups',
  recovery: 'Recovery',
};

const SEVERITY_LABELS: Readonly<Record<CheckSeverity, string>> = {
  ok: '[OK]',
  info: '[INFO]',
  warning: '[WARN]',
  error: '[ERROR]',
};

type Redactor = (text: string) => string;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Last segment of the home folder (either separator). */
function userNameOf(homeDir: string | undefined): string | undefined {
  const name = homeDir
    ?.split(/[\\/]+/)
    .filter((segment) => segment !== '')
    .pop();
  return name !== undefined && name.length >= MIN_USER_NAME_LENGTH ? name : undefined;
}

/** Replaces `name` where it is not part of a longer word (letters and digits of any script). */
function redactUserName(text: string, name: string | undefined): string {
  if (name === undefined) return text;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, 'giu');
  return text.replace(pattern, USER_PLACEHOLDER);
}

/** Control, line-breaking and bidirectional-override code units (all in the Basic Multilingual Plane). */
function isUnsafeCodeUnit(unit: number): boolean {
  return (
    unit < 0x20 ||
    unit === 0x7f ||
    unit === 0x2028 ||
    unit === 0x2029 ||
    (unit >= 0x202a && unit <= 0x202e) ||
    (unit >= 0x2066 && unit <= 0x2069)
  );
}

/** Unsafe characters become spaces, so every value stays on one line and displays as written. */
function singleLine(value: string): string {
  let out = '';
  for (let index = 0; index < value.length; index++) {
    out += isUnsafeCodeUnit(value.charCodeAt(index)) ? ' ' : value.charAt(index);
  }
  return out;
}

/**
 * Plain Markdown text: characters that could start emphasis, code, links, tables or HTML are escaped.
 * "~" is kept (home paths stay readable; at worst it renders as strikethrough).
 */
function markdownText(value: string): string {
  return singleLine(value).replace(/[\\`*_[\]<>|]/g, '\\$&');
}

/** A code span whose fence is longer than any backtick run inside the value (CommonMark). */
function markdownCode(value: string): string {
  const content = singleLine(value);
  if (content === '') return '` `';
  const longestRun = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longestRun + 1);
  return longestRun > 0 ? `${fence} ${content} ${fence}` : `${fence}${content}${fence}`;
}

function summaryOf(checks: readonly DiagnosticCheck[]): Record<CheckSeverity, number> & {
  total: number;
} {
  const summary = { total: checks.length, ok: 0, info: 0, warning: 0, error: 0 };
  for (const check of checks) {
    if (Object.hasOwn(SEVERITY_LABELS, check.severity)) summary[check.severity]++;
  }
  return summary;
}

function redactCheck(check: DiagnosticCheck, redact: Redactor): DiagnosticCheck {
  const params: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(check.params)) {
    if (value !== undefined) params[key] = typeof value === 'string' ? redact(value) : value;
  }
  return { ...check, params };
}

function redactReport(report: DiagnosticReport, redact: Redactor): DiagnosticReport {
  return {
    generatedAt: redact(report.generatedAt),
    extensionVersion: redact(report.extensionVersion),
    vscodeVersion: redact(report.vscodeVersion),
    platform: redact(report.platform),
    checks: report.checks.map((check) => redactCheck(check, redact)),
  };
}

/** Known categories first (report order), then any other category so that no check is ever dropped. */
function categoriesOf(checks: readonly DiagnosticCheck[]): string[] {
  const present = new Set<string>(checks.map((check) => check.category));
  const known = CATEGORY_ORDER.filter((category) => present.has(category));
  const other = [...present].filter(
    (category) => !(CATEGORY_ORDER as readonly string[]).includes(category),
  );
  return [...known, ...other];
}

/** The entries of a secrets list; anything that is not an array contributes nothing. */
function listOf(values: readonly string[] | undefined): readonly unknown[] {
  return Array.isArray(values) ? values : [];
}

function categoryTitle(category: string): string {
  return Object.hasOwn(CATEGORY_TITLES, category)
    ? CATEGORY_TITLES[category as CheckCategory]
    : markdownText(category);
}

export class MarkdownJsonReportExporter implements ReportExporter {
  constructor(private readonly deps: ReportExporterDeps = {}) {}

  toMarkdown(report: DiagnosticReport, options: ReportExportOptions): string {
    const redact = options.redact !== false;
    const redactor = this.redactor(redact, options.secrets);
    const prepared = redact ? redactReport(report, redactor) : report;
    const summary = summaryOf(prepared.checks);
    const lines = [
      '# Agent Workspace Manager diagnostics report',
      '',
      `- Generated: ${markdownCode(prepared.generatedAt)}`,
      `- Extension version: ${markdownCode(prepared.extensionVersion)}`,
      `- VS Code version: ${markdownCode(prepared.vscodeVersion)}`,
      `- Platform: ${markdownCode(prepared.platform)}`,
      `- Redacted: ${redact ? 'yes' : 'no'}`,
      `- Summary: ${summary.total} checks, ${summary.ok} ok, ${summary.info} info, ` +
        `${summary.warning} warnings, ${summary.error} errors`,
    ];
    for (const category of categoriesOf(prepared.checks)) {
      lines.push('', `## ${categoryTitle(category)}`, '');
      for (const check of prepared.checks.filter((entry) => entry.category === category)) {
        lines.push(...this.checkLines(check, options.describe, redactor));
      }
    }
    lines.push('');
    return lines.join('\n');
  }

  toJson(
    report: DiagnosticReport,
    options: Pick<ReportExportOptions, 'redact' | 'secrets'>,
  ): string {
    const redact = options.redact !== false;
    const prepared = redact ? redactReport(report, this.redactor(true, options.secrets)) : report;
    const document = {
      format: REPORT_FORMAT,
      schemaVersion: REPORT_SCHEMA_VERSION,
      generatedAt: prepared.generatedAt,
      extensionVersion: prepared.extensionVersion,
      vscodeVersion: prepared.vscodeVersion,
      platform: prepared.platform,
      redacted: redact,
      summary: summaryOf(prepared.checks),
      checks: prepared.checks.map((check) => ({
        id: check.id,
        category: check.category,
        severity: check.severity,
        ...(check.errorCode === undefined ? {} : { errorCode: check.errorCode }),
        ...(check.recovery === undefined ? {} : { recovery: check.recovery }),
        params: check.params,
      })),
    };
    return `${JSON.stringify(document, null, 2)}\n`;
  }

  private checkLines(
    check: DiagnosticCheck,
    describe: ReportExportOptions['describe'],
    redactor: Redactor,
  ): string[] {
    const { title, detail } = this.describe(check, describe);
    const label = Object.hasOwn(SEVERITY_LABELS, check.severity)
      ? SEVERITY_LABELS[check.severity]
      : `[${markdownText(String(check.severity))}]`;
    const lines = [`- ${label} ${markdownText(redactor(title))}`];
    if (detail !== undefined && detail !== '') lines.push(`  - ${markdownText(redactor(detail))}`);
    const facts = [`id: ${markdownCode(check.id)}`];
    if (check.errorCode !== undefined) facts.push(`code: ${markdownCode(check.errorCode)}`);
    if (check.recovery !== undefined) facts.push(`recovery: ${markdownCode(check.recovery)}`);
    lines.push(`  - ${facts.join(', ')}`);
    for (const [key, value] of Object.entries(check.params)) {
      if (value !== undefined)
        lines.push(`  - ${markdownText(key)}: ${markdownCode(String(value))}`);
    }
    return lines;
  }

  /** Localized title from the UI; the check id when describe() is missing, throws or returns no text. */
  private describe(
    check: DiagnosticCheck,
    describe: ReportExportOptions['describe'],
  ): { readonly title: string; readonly detail?: string } {
    try {
      const described: unknown = typeof describe === 'function' ? describe(check) : undefined;
      if (typeof described === 'object' && described !== null && 'title' in described) {
        const { title } = described;
        const detail = 'detail' in described ? described.detail : undefined;
        if (typeof title === 'string' && title.trim() !== '') {
          return typeof detail === 'string' ? { title, detail } : { title };
        }
      }
    } catch {
      // A faulty title provider must never prevent the export.
    }
    return { title: check.id };
  }

  /**
   * Identity for unredacted exports; otherwise core redaction, the known identities (provider and caller)
   * and the user name.
   */
  private redactor(redact: boolean, extraSecrets: readonly string[] | undefined): Redactor {
    if (!redact) return (text) => text;
    const homeDir = this.safely(() => this.deps.homeDir?.());
    const provided = this.safely(() => this.deps.secrets?.());
    const secrets = [...new Set([...listOf(provided), ...listOf(extraSecrets)])].filter(
      (secret): secret is string => typeof secret === 'string',
    );
    const userName = userNameOf(homeDir);
    const context = { ...(homeDir === undefined ? {} : { homeDir }), secrets };
    return (text) => redactUserName(redactText(text, context), userName);
  }

  private safely<T>(read: () => T | undefined): T | undefined {
    try {
      return read();
    } catch {
      return undefined;
    }
  }
}
