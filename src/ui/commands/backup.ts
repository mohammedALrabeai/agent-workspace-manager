/**
 * Backup and recovery commands (FR-BAK-*). Manual backups hold the registry file and the User value of
 * claudeCode.environmentVariables. Restoring shows what a backup contains, lets the user deselect items,
 * asks for confirmation, restores files (differing current files go to the quarantine first) and applies
 * only allow-listed settings entries, explicitly to the User settings (through the SettingsPort, with the
 * 'global' target). Interrupted operations are rolled back or marked resolved only on request; the views
 * recount them afterwards, whatever the outcome.
 */
import * as vscode from 'vscode';
import { AwmError } from '../../core/errors';
import type {
  BackupManifest,
  SettingsSnapshotEntry,
  TransactionJournal,
} from '../../domain/transactions';
import { REGISTRY_FILE_NAME } from '../../infrastructure/storage/registry-store';
import type { BackupSummary, RestoreReport } from '../../modules/backup/types';
import { isSafeDisplayText } from '../../modules/security/validators';
import { settingsSnapshotEntry } from '../../modules/switching/settings-transaction';
import { COMMANDS, OFFICIAL_SETTINGS } from '../../shared/ids';
import {
  automaticBackupTitle,
  backupMessages as m,
  common,
  operationName,
  panelMessages,
  recoveryMessages as r,
} from '../messages/commands';
import {
  commandAction,
  notifyInfo,
  notifyWarning,
  type NotificationAction,
} from '../notifications/notifier';
import {
  displayPath,
  documentEnvironment,
  platformPath,
  revealInOS,
  withNotificationProgress,
  type CommandContext,
  type CommandTable,
} from './context';
import { askModal, confirmModal } from './dialogs';
import { backupVerificationMarkdown, openMarkdownDocument } from './documents';
import { absoluteTime, formatBytes, plain, relativeTime } from './format';
import { pickValue, pickValues, type ValueItem } from './pickers';
import { restorePanelBaseline } from './switching';

export const MAX_DESCRIPTION_LENGTH = 200;

/** Settings that a restore may write (all machine-scoped, so only the User layer is ever written). */
const RESTORABLE_SETTINGS: ReadonlySet<string> = new Set([OFFICIAL_SETTINGS.environmentVariables]);

function fullKey(entry: SettingsSnapshotEntry): string {
  return `${entry.section}.${entry.key}`;
}

/** `claudeCode.environmentVariables` holds an array of `{ name, value }` strings (or is unset). */
function isEnvironmentVariablesValue(value: unknown): boolean {
  if (value === undefined) return true;
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as { name?: unknown }).name === 'string' &&
        typeof (item as { value?: unknown }).value === 'string',
    )
  );
}

export function isRestorableSetting(entry: SettingsSnapshotEntry): boolean {
  return (
    entry.scope === 'global' &&
    RESTORABLE_SETTINGS.has(fullKey(entry)) &&
    isEnvironmentVariablesValue(entry.value)
  );
}

// ------------------------------------------------------------------------------------------------
// Create
// ------------------------------------------------------------------------------------------------

export function descriptionProblem(value: string): string | undefined {
  if (!isSafeDisplayText(value)) return m.descriptionUnsafe();
  return Array.from(value.trim()).length > MAX_DESCRIPTION_LENGTH
    ? m.descriptionTooLong(MAX_DESCRIPTION_LENGTH)
    : undefined;
}

async function createBackup(ctx: CommandContext): Promise<void> {
  const value = await vscode.window.showInputBox({
    title: m.createTitle(),
    prompt: m.createPrompt(),
    validateInput: descriptionProblem,
  });
  if (value === undefined) return;
  const problem = descriptionProblem(value);
  if (problem !== undefined) return notifyWarning(problem);
  const description = value.trim().replace(/\s+/g, ' ') || m.defaultDescription();
  const settingKey = OFFICIAL_SETTINGS.environmentVariables;
  const userValue = ctx.services.settingsPort.inspect<unknown>(settingKey).globalValue;
  const manifest = await withNotificationProgress(m.creating(), () =>
    ctx.services.backup.create({
      kind: 'manual',
      operation: 'manual',
      description,
      paths: [platformPath(ctx).join(ctx.services.dataRoot, REGISTRY_FILE_NAME)],
      settings: [settingsSnapshotEntry({ key: settingKey, value: userValue })],
    }),
  );
  ctx.views.refreshTools();
  return notifyInfo(m.created(manifest.files.length), openBackupsAction(ctx));
}

function openBackupsAction(ctx: CommandContext): NotificationAction {
  return { title: m.openFolder(), run: () => revealInOS(ctx.services.backup.rootPath) };
}

// ------------------------------------------------------------------------------------------------
// Restore
// ------------------------------------------------------------------------------------------------

function backupItem(ctx: CommandContext, summary: BackupSummary): ValueItem<string> {
  const { language } = ctx.services.environment;
  const when =
    relativeTime(summary.createdAt, ctx.services.clock.now(), language) ?? summary.createdAt;
  const kind = summary.kind === 'manual' ? m.kindManual() : m.kindAutomatic();
  return {
    label: automaticBackupTitle(summary.operation) ?? plain(summary.description),
    description: `${when} · ${kind}`,
    detail: m.backupDetail(summary.fileCount, formatBytes(summary.totalBytes, language)),
    value: summary.id,
  };
}

type RestoreItem =
  | { readonly kind: 'path'; readonly path: string }
  | { readonly kind: 'setting'; readonly index: number };

function previewItems(
  ctx: CommandContext,
  manifest: BackupManifest,
): Array<ValueItem<RestoreItem>> {
  const show = (path: string): string => plain(displayPath(ctx, path));
  return [
    ...manifest.files.map((file) => ({
      label: show(file.originalPath),
      description: m.itemFile(),
      picked: true,
      value: { kind: 'path', path: file.originalPath } as const,
    })),
    ...manifest.links.map((link) => ({
      label: show(link.originalPath),
      description: m.itemLink(),
      picked: true,
      value: { kind: 'path', path: link.originalPath } as const,
    })),
    ...manifest.settings.flatMap((entry, index) =>
      isRestorableSetting(entry)
        ? [
            {
              label: fullKey(entry),
              description: m.itemSetting(),
              picked: true,
              value: { kind: 'setting', index } as const,
            },
          ]
        : [],
    ),
  ];
}

interface RestoreSelection {
  readonly paths: readonly string[];
  readonly settingIndexes: ReadonlySet<number>;
  readonly allPaths: boolean;
  readonly count: number;
}

function selectionOf(manifest: BackupManifest, chosen: readonly RestoreItem[]): RestoreSelection {
  const paths = chosen.flatMap((item) => (item.kind === 'path' ? [item.path] : []));
  return {
    paths,
    settingIndexes: new Set(
      chosen.flatMap((item) => (item.kind === 'setting' ? [item.index] : [])),
    ),
    allPaths: paths.length === manifest.files.length + manifest.links.length,
    count: chosen.length,
  };
}

async function applySettings(
  ctx: CommandContext,
  entries: readonly SettingsSnapshotEntry[],
  selected: ReadonlySet<number>,
): Promise<number> {
  let applied = 0;
  for (const [index, entry] of entries.entries()) {
    if (!selected.has(index)) continue;
    if (!isRestorableSetting(entry)) {
      ctx.services.logger.warn('A settings entry of a backup was not restored', {
        scope: entry.scope,
      });
      continue;
    }
    try {
      await ctx.services.settingsPort.update(fullKey(entry), entry.value, 'global');
    } catch (error) {
      throw new AwmError('AWM-CFG-008', { cause: error, details: { setting: fullKey(entry) } });
    }
    applied += 1;
  }
  return applied;
}

async function restoreBackup(ctx: CommandContext): Promise<void> {
  const backups = await ctx.services.backup.list();
  if (backups.length === 0) return notifyInfo(m.none());
  const chosen = await pickValue(
    backups.map((summary) => backupItem(ctx, summary)),
    { title: m.restoreTitle(), placeHolder: m.restorePlaceholder(), matchOnDescription: true },
  );
  if (chosen === undefined) return;
  const manifest = await ctx.services.backup.get(chosen.value);
  const picked = await pickValues(previewItems(ctx, manifest), {
    title: m.previewTitle(),
    placeHolder: m.previewPlaceholder(),
    ignoreFocusOut: true,
  });
  if (picked === undefined || picked.length === 0) return;
  const selection = selectionOf(manifest, picked);
  const date =
    absoluteTime(manifest.createdAt, ctx.services.environment.language) ?? manifest.createdAt;
  const detail = [
    m.restoreSelected(selection.count),
    m.restoreQuarantineNote(),
    ...(selection.settingIndexes.size > 0 ? [m.restoreSettingsNote()] : []),
  ];
  if (!(await confirmModal(m.restoreConfirm(date), detail, m.restoreButton()))) return;
  let report: RestoreReport;
  let settings: number;
  try {
    report = await withNotificationProgress(m.restoring(), () =>
      ctx.services.backup.restore(manifest.id, {
        ...(selection.allPaths ? {} : { onlyPaths: selection.paths }),
        preserveCurrent: true,
      }),
    );
    settings = await applySettings(ctx, report.settings, selection.settingIndexes);
  } finally {
    // Even a restore that failed part-way may have changed the registry or left a journal behind.
    ctx.views.refreshAccounts();
    ctx.views.refreshWorkspaces();
    ctx.views.refreshTools();
  }
  const restored = report.restoredFiles + report.restoredLinks;
  if (report.skipped.length > 0) {
    return notifyWarning(
      m.restoredWithSkips(restored, report.skipped.length),
      commandAction(common.showLogs(), COMMANDS.showLogs),
    );
  }
  return notifyInfo(m.restored(restored, report.quarantined.length, settings));
}

// ------------------------------------------------------------------------------------------------
// Verify and folder
// ------------------------------------------------------------------------------------------------

async function verifyBackups(ctx: CommandContext): Promise<void> {
  const backups = await ctx.services.backup.list();
  if (backups.length === 0) return notifyInfo(m.none());
  const rows = await withNotificationProgress(m.verifying(), async (report) => {
    const results = [];
    for (const [index, summary] of backups.entries()) {
      report(m.verifyStep(index + 1, backups.length));
      results.push({ summary, result: await ctx.services.backup.verify(summary.id) });
    }
    return results;
  });
  await openMarkdownDocument(backupVerificationMarkdown(rows, documentEnvironment(ctx)));
}

async function openBackupsFolder(ctx: CommandContext): Promise<void> {
  if ((await ctx.services.backup.list()).length === 0) return notifyInfo(m.none());
  await revealInOS(ctx.services.backup.rootPath);
}

// ------------------------------------------------------------------------------------------------
// Recovery
// ------------------------------------------------------------------------------------------------

function journalName(journal: TransactionJournal): string {
  return operationName(journal.operation) ?? plain(journal.operation, 100);
}

function stepsDone(journal: TransactionJournal): number {
  return journal.steps.filter((step) => step.status === 'done').length;
}

function journalItem(ctx: CommandContext, journal: TransactionJournal): ValueItem<string> {
  const when = relativeTime(
    journal.createdAt,
    ctx.services.clock.now(),
    ctx.services.environment.language,
  );
  const facts = [
    ...(journal.status === 'failed' ? [r.failedLabel()] : []),
    ...(when === undefined ? [] : [when]),
  ];
  return {
    label: journalName(journal),
    ...(facts.length === 0 ? {} : { description: facts.join(' · ') }),
    detail: r.steps(stepsDone(journal), journal.steps.length),
    value: journal.id,
  };
}

async function markResolved(ctx: CommandContext, journalId: string): Promise<void> {
  try {
    await ctx.services.transactions.markResolved(journalId);
  } finally {
    ctx.views.refreshTools();
  }
  return notifyInfo(r.resolved());
}

/**
 * A journal whose rollback failed: another automatic rollback cannot take away what the first one had to
 * leave in place, so the user restores a backup or checks the folders, then marks it as resolved.
 */
async function recoverFailedOperation(
  ctx: CommandContext,
  journal: TransactionJournal,
  started: string,
): Promise<void> {
  const choice = await askModal(
    r.confirmFailed(journalName(journal)),
    [
      r.failedExplanation(),
      r.resolveExplanation(),
      r.started(started, stepsDone(journal), journal.steps.length),
    ],
    r.restoreBackup(),
    r.markResolved(),
  );
  if (choice === r.restoreBackup()) return restoreBackup(ctx);
  if (choice === r.markResolved()) return markResolved(ctx, journal.id);
}

async function recoverOperations(ctx: CommandContext): Promise<void> {
  const journals = await ctx.services.transactions.findIncomplete();
  if (journals.length === 0) return notifyInfo(r.none());
  const chosen = await pickValue(
    journals.map((journal) => journalItem(ctx, journal)),
    { title: r.title(), placeHolder: r.placeholder() },
  );
  const journal = journals.find((candidate) => candidate.id === chosen?.value);
  if (journal === undefined) return;
  const started =
    absoluteTime(journal.createdAt, ctx.services.environment.language) ?? journal.createdAt;
  if (journal.status === 'failed') return recoverFailedOperation(ctx, journal, started);
  const choice = await askModal(
    r.confirm(journalName(journal)),
    [
      r.rollbackExplanation(),
      r.resolveExplanation(),
      r.started(started, stepsDone(journal), journal.steps.length),
    ],
    r.rollBack(),
    r.markResolved(),
  );
  if (choice === r.rollBack()) return rollBack(ctx, journal.id);
  if (choice === r.markResolved()) return markResolved(ctx, journal.id);
}

async function rollBack(ctx: CommandContext, journalId: string): Promise<void> {
  let result: TransactionJournal;
  try {
    result = await ctx.services.transactions.rollback(journalId);
  } finally {
    // Whatever the outcome (a failed rollback leaves the journal 'failed'), the views recount the
    // interrupted operations (badge, Settings & Tools entry, pendingRecovery key) and re-read what the
    // undone steps may have changed.
    ctx.views.refreshTools();
    ctx.views.refreshAccounts();
    ctx.views.refreshSessions();
  }
  if (result.status === 'rolled-back') return notifyInfo(r.rolledBack());
  ctx.services.logger.warn('A rollback ended without rolling back every step', {
    status: result.status,
  });
  return notifyWarning(
    r.rollbackIncomplete(),
    commandAction(r.restoreBackup(), COMMANDS.backupRestore),
  );
}

export function backupCommands(ctx: CommandContext) {
  return {
    [COMMANDS.backupCreate]: () => createBackup(ctx),
    [COMMANDS.backupRestore]: () => restoreBackup(ctx),
    [COMMANDS.backupVerify]: () => verifyBackups(ctx),
    [COMMANDS.backupOpenFolder]: () => openBackupsFolder(ctx),
    [COMMANDS.backupRestoreOriginalSettings]: () =>
      restorePanelBaseline(ctx, {
        message: panelMessages.originalConfirm(),
        detail: panelMessages.originalDetail(),
        button: panelMessages.originalButton(),
        done: panelMessages.originalRestored(),
      }),
    [COMMANDS.recoveryRecover]: () => recoverOperations(ctx),
  } satisfies CommandTable;
}
