/**
 * Read-only information documents, opened as untitled Markdown editors (the user may save them):
 * account details, history policy, retention per account, backup verification and the legal notice.
 * Data from files, settings or the CLI is only ever inserted as a Markdown CODE SPAN (never rendered as
 * links, images or HTML, never linkified) with control characters removed; localized text comes from
 * ../messages/commands.ts.
 */
import * as vscode from 'vscode';
import type { AccountIdentity } from '../../domain/account';
import type { BackupSummary, BackupVerification } from '../../modules/backup/types';
import type { AccountView } from '../../modules/accounts/types';
import type { EffectivePolicy, RetentionInfo } from '../../modules/history/types';
import {
  LEGAL_NOTICE,
  automaticBackupTitle,
  colorName,
  common,
  documentMessages as m,
  healthText,
  policyModeText,
} from '../messages/commands';
import { absoluteTime, relativeTime } from './format';

// eslint-disable-next-line no-control-regex -- removing control characters is the purpose of this pattern
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const MAX_CODE_LENGTH = 500;

/** Inline code span that shows `value` literally (any backtick run inside is out-fenced). */
export function code(value: string): string {
  const characters = Array.from(
    String(value).replace(CONTROL_OR_BIDI, ' ').replace(/\s+/g, ' ').trim(),
  );
  const text =
    characters.length > MAX_CODE_LENGTH
      ? `${characters.slice(0, MAX_CODE_LENGTH - 1).join('')}…`
      : characters.join('');
  if (text === '') return '` `';
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longestRun + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function singleLine(text: string): string {
  return text.replace(/\r?\n/g, ' ');
}

function tableCell(text: string): string {
  return singleLine(text).replace(/\|/g, '\\|');
}

/** Small Markdown writer; every method takes text that is either localized or already a code span. */
export class MarkdownDocument {
  private readonly blocks: string[] = [];

  heading(level: 1 | 2 | 3, text: string): this {
    this.blocks.push(`${'#'.repeat(level)} ${singleLine(text)}`);
    return this;
  }

  paragraph(text: string): this {
    this.blocks.push(singleLine(text));
    return this;
  }

  bullets(items: readonly string[]): this {
    if (items.length > 0) this.blocks.push(items.map((item) => `- ${singleLine(item)}`).join('\n'));
    return this;
  }

  table(header: readonly string[], rows: ReadonlyArray<readonly string[]>): this {
    const line = (cells: readonly string[]): string => `| ${cells.map(tableCell).join(' | ')} |`;
    this.blocks.push([line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n'));
    return this;
  }

  /** Markdown authored in this extension (constants only, never data). */
  trusted(markdown: string): this {
    this.blocks.push(markdown);
    return this;
  }

  toString(): string {
    return `${this.blocks.join('\n\n')}\n`;
  }
}

/** Opens Markdown content in a new untitled editor. */
export async function openMarkdownDocument(content: string): Promise<void> {
  const document = await vscode.workspace.openTextDocument({ language: 'markdown', content });
  await vscode.window.showTextDocument(document, { preview: true });
}

/** Locale, clock and path display used by the document builders. */
export interface DocumentEnvironment {
  readonly language: string;
  readonly now: Date;
  readonly displayPath: (path: string) => string;
}

function when(iso: string | undefined, env: DocumentEnvironment): string {
  const absolute = absoluteTime(iso, env.language);
  const relative = relativeTime(iso, env.now, env.language);
  if (absolute === undefined || relative === undefined) return m.never();
  return m.timeWithRelative(absolute, relative);
}

function identityText(identity: AccountIdentity | undefined): string {
  const parts = [identity?.email, identity?.orgName ?? identity?.orgId].filter(
    (part): part is string => typeof part === 'string' && part.length > 0,
  );
  return parts.length === 0 ? m.unknown() : parts.map(code).join(' · ');
}

function optionalCode(value: string | undefined): string {
  return value === undefined || value === '' ? m.unknown() : code(value);
}

function folderKind(view: AccountView): string {
  if (view.record.configDir.kind === 'default') return m.folderDefault();
  return view.record.managedDirectory ? m.folderManaged() : m.folderImported();
}

function yesNo(value: boolean): string {
  return value ? common.yes() : common.no();
}

export function accountDetailsMarkdown(view: AccountView, env: DocumentEnvironment): string {
  const verification = view.lastVerification;
  const verifiedAgo = relativeTime(verification?.at, env.now, env.language);
  const rows: Array<readonly string[]> = [
    [m.state(), healthText(view.health, verifiedAgo)],
    [m.folder(), code(env.displayPath(view.configDirPath))],
    [m.folderKind(), folderKind(view)],
    [m.folderExists(), yesNo(view.directoryExists)],
    [m.defaultAccount(), yesNo(view.isDefault)],
    [m.color(), view.record.color === undefined ? m.noColor() : colorName(view.record.color)],
    [m.workspaces(), String(view.boundWorkspaceCount)],
    [m.lastVerification(), when(verification?.at, env)],
    [m.identity(), identityText(view.identity ?? verification?.identity)],
    [m.identityRemembered(), yesNo(view.record.rememberIdentity)],
    [m.expectedIdentity(), identityText(view.record.expectedIdentity)],
    [m.authMethod(), optionalCode(verification?.authMethod)],
    [m.provider(), optionalCode(verification?.apiProvider)],
    [m.subscription(), optionalCode(verification?.subscriptionType)],
    [m.cliVersion(), optionalCode(verification?.cliVersion)],
  ];
  return new MarkdownDocument()
    .heading(1, m.accountHeading(code(view.record.label)))
    .table([m.property(), m.value()], rows)
    .paragraph(m.accountNote())
    .toString();
}

export interface PolicyDocumentInput {
  /** Canonical path of the workspace; undefined when no bindable workspace is open. */
  readonly workspacePath?: string;
  readonly policy?: EffectivePolicy;
  readonly labelOf: (accountId: string) => string;
}

export function historyPolicyMarkdown(
  input: PolicyDocumentInput,
  env: DocumentEnvironment,
): string {
  const doc = new MarkdownDocument().heading(1, m.policyHeading());
  if (input.workspacePath === undefined || input.policy === undefined) {
    doc.paragraph(m.policyNoWorkspace());
  } else {
    doc.paragraph(m.policyWorkspace(code(env.displayPath(input.workspacePath))));
    doc.heading(2, m.policyCurrent()).paragraph(policyModeText(input.policy.mode));
    const grant = input.policy.grant;
    if (grant !== undefined) {
      doc.bullets([
        m.policyAccounts(grant.accountIds.map((id) => code(input.labelOf(id))).join(', ')),
        m.policySince(when(grant.createdAt, env)),
      ]);
    }
  }
  return doc
    .heading(2, m.policyAllowsHeading())
    .bullets([m.policyAllowsView(), m.policyAllowsImport()])
    .heading(2, m.policyNeverHeading())
    .paragraph(m.policyNever())
    .heading(2, m.policyChangeHeading())
    .paragraph(m.policyChange())
    .toString();
}

export interface RetentionRow {
  readonly label: string;
  readonly info: RetentionInfo;
}

/** Claude Code's documented default for cleanupPeriodDays. */
export const DEFAULT_RETENTION_DAYS = 30;

function retentionPeriod(info: RetentionInfo): string {
  if (info.cleanupPeriodDays === undefined || info.assumedDefault)
    return m.retentionDefault(DEFAULT_RETENTION_DAYS);
  return m.retentionDays(info.cleanupPeriodDays);
}

function retentionNote(info: RetentionInfo): string {
  switch (info.warning) {
    case 'short':
      return m.retentionShort();
    case 'unreadable':
      return m.retentionUnreadable();
    case undefined:
      return '';
  }
}

export function retentionMarkdown(rows: readonly RetentionRow[]): string {
  const doc = new MarkdownDocument().heading(1, m.retentionHeading()).paragraph(m.retentionIntro());
  if (rows.length === 0) return doc.paragraph(m.retentionNone()).toString();
  return doc
    .table(
      [m.retentionAccount(), m.retentionPeriod(), m.retentionNote()],
      rows.map((row) => [code(row.label), retentionPeriod(row.info), retentionNote(row.info)]),
    )
    .toString();
}

export interface BackupCheckRow {
  readonly summary: BackupSummary;
  readonly result: BackupVerification;
}

function backupResult(result: BackupVerification): string {
  if (!result.manifestValid) return m.verificationInvalidManifest();
  return result.ok ? m.verificationOk() : m.verificationDamaged();
}

export function backupVerificationMarkdown(
  rows: readonly BackupCheckRow[],
  env: DocumentEnvironment,
): string {
  return new MarkdownDocument()
    .heading(1, m.verificationHeading())
    .table(
      [
        m.verificationBackup(),
        m.verificationCreated(),
        m.verificationResult(),
        m.verificationMissing(),
        m.verificationChanged(),
      ],
      rows.map(({ summary, result }) => [
        automaticBackupTitle(summary.operation) ?? code(summary.description),
        when(summary.createdAt, env),
        backupResult(result),
        String(result.missing.length),
        String(result.mismatched.length),
      ]),
    )
    .toString();
}

/** About document: §9.4 snippet and §9.3 full notice, in Arabic when the display language is Arabic. */
export function aboutMarkdown(version: string, language: string): string {
  const arabic = language.toLowerCase().startsWith('ar');
  const notice = arabic ? LEGAL_NOTICE.ar : LEGAL_NOTICE.en;
  const body = new MarkdownDocument()
    .paragraph(notice.snippet.replace('{version}', () => code(version)))
    .heading(2, notice.heading);
  for (const paragraph of notice.paragraphs) body.trusted(paragraph);
  const content = body.toString();
  const heading = `# ${singleLine(m.aboutHeading())}\n\n`;
  return arabic
    ? `${heading}<div dir="rtl" lang="ar">\n\n${content}\n</div>\n`
    : `${heading}${content}`;
}
