/**
 * Diagnostics commands (FR-DIA-*): running the checks (account verification only as an explicit second
 * step, because it runs `auth status` for every account), exporting a report that is redacted by default
 * and previewed in an untitled editor (the user decides whether to save or share it), and restoring a
 * safe configuration on request. Exported reports describe every check with the same localized title and
 * detail as the Diagnostics view (describeCheck).
 */
import * as vscode from 'vscode';
import { toAwmError } from '../../core/errors';
import type { AccountView } from '../../modules/accounts/types';
import type { DiagnosticReport } from '../../modules/diagnostics/types';
import { COMMANDS, VIEWS } from '../../shared/ids';
import { common, diagnosticsMessages as m } from '../messages/commands';
import { describeCheck } from '../messages/views';
import { WORKBENCH_COMMANDS } from '../notifications/error-presenter';
import { commandAction, notifyInfo, notifyWarning } from '../notifications/notifier';
import { withNotificationProgress, type CommandContext, type CommandTable } from './context';
import { confirmModal } from './dialogs';
import { openMarkdownDocument } from './documents';

function counts(report: DiagnosticReport): { readonly errors: number; readonly warnings: number } {
  return {
    errors: report.checks.filter((check) => check.severity === 'error').length,
    warnings: report.checks.filter((check) => check.severity === 'warning').length,
  };
}

async function runChecks(
  ctx: CommandContext,
  includeAccountVerification: boolean,
): Promise<DiagnosticReport> {
  const title = includeAccountVerification ? m.runningWithVerification() : m.running();
  const report = await withNotificationProgress(title, () =>
    ctx.services.diagnostics.run({ includeAccountVerification }),
  );
  ctx.views.setDiagnosticsReport(report);
  await vscode.commands.executeCommand(`${VIEWS.diagnostics}.focus`);
  return report;
}

async function runDiagnostics(ctx: CommandContext): Promise<void> {
  const { errors, warnings } = counts(await runChecks(ctx, false));
  await notifyInfo(m.finished(errors, warnings), {
    title: m.includeVerification(),
    run: () => runWithVerification(ctx),
  });
}

/** Explicit second action: also runs `auth status` for the accounts (needs a trusted workspace). */
async function runWithVerification(ctx: CommandContext): Promise<void> {
  ctx.services.trust.assert('verify');
  const { errors, warnings } = counts(await runChecks(ctx, true));
  ctx.views.refreshAccounts();
  await notifyInfo(m.finished(errors, warnings));
}

/**
 * E-mail addresses, organization names and organization ids known for the managed accounts (memory,
 * last verification, confirmed identity). A redacted report hides them wherever they might appear. When
 * the accounts cannot be read the export goes on without them: checks never put identity values into
 * their results, so this list is a second line of defence, not the first.
 */
async function knownIdentityValues(ctx: CommandContext): Promise<readonly string[]> {
  let views: readonly AccountView[];
  try {
    views = await ctx.services.accounts.list();
  } catch (error) {
    ctx.services.logger.warn('Account identities are not available to redact the report', {
      code: toAwmError(error).code,
    });
    return [];
  }
  const values = new Set<string>();
  for (const view of views) {
    for (const identity of [
      view.identity,
      view.lastVerification?.identity,
      view.record.lastVerification?.identity,
      view.record.expectedIdentity,
    ]) {
      for (const value of [identity?.email, identity?.orgName, identity?.orgId]) {
        const trimmed = value?.trim() ?? '';
        if (trimmed !== '') values.add(trimmed);
      }
    }
  }
  return [...values];
}

async function exportReport(ctx: CommandContext): Promise<void> {
  const report = ctx.views.getDiagnosticsReport() ?? (await runChecks(ctx, false));
  const redact = ctx.services.settings.current().redactReports;
  const markdown = ctx.services.reportExporter.toMarkdown(report, {
    redact,
    describe: describeCheck,
    ...(redact ? { secrets: await knownIdentityValues(ctx) } : {}),
  });
  await openMarkdownDocument(markdown);
}

type StepResult = 'done' | 'skipped' | 'failed';

/** Runs one step; a failure is logged and reported in the summary instead of aborting the others. */
async function safeStep(
  ctx: CommandContext,
  step: string,
  work: () => Promise<StepResult>,
): Promise<StepResult> {
  try {
    return await work();
  } catch (error) {
    ctx.services.logger.error('A step of "Restore Safe Configuration" failed', error, { step });
    return 'failed';
  }
}

async function restoreSafeConfiguration(ctx: CommandContext): Promise<void> {
  const detail = [
    m.safeIntro(),
    m.safeStepTerminals(),
    m.safeStepPanel(),
    m.safeStepRecovery(),
    m.safeNothingDeleted(),
  ];
  if (!(await confirmModal(m.safeConfirm(), detail, m.safeButton()))) return;
  const terminals = await safeStep(ctx, 'terminals', async () => {
    await ctx.services.windowAccount.clear();
    return 'done';
  });
  const panel = await safeStep(ctx, 'panel', async () => {
    if (!ctx.services.panelAccount.state().appliedByExtension) return 'skipped';
    ctx.services.trust.assert('apply-panel-account');
    await ctx.services.panelAccount.restorePrevious();
    return 'done';
  });
  const pending = (await ctx.services.transactions.findIncomplete()).length > 0;
  ctx.views.refreshAccounts();
  ctx.views.refreshTools();
  if (terminals === 'failed' || panel === 'failed') {
    return notifyWarning(m.safePartial(), commandAction(common.showLogs(), COMMANDS.showLogs));
  }
  if (pending)
    return notifyInfo(m.safeDoneRecovery(), commandAction(m.recover(), COMMANDS.recoveryRecover));
  if (panel === 'done') {
    return notifyInfo(
      m.safeDoneReload(),
      commandAction(common.reloadWindow(), WORKBENCH_COMMANDS.reloadWindow),
    );
  }
  return notifyInfo(m.safeDone());
}

export function diagnosticsCommands(ctx: CommandContext) {
  return {
    [COMMANDS.diagnosticsRun]: () => runDiagnostics(ctx),
    [COMMANDS.diagnosticsExport]: () => exportReport(ctx),
    [COMMANDS.diagnosticsRestoreSafeConfiguration]: () => restoreSafeConfiguration(ctx),
  } satisfies CommandTable;
}
