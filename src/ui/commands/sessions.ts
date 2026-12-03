/**
 * Session commands (SESSION_MANAGEMENT_SPECIFICATION.md, HISTORY_SHARING_SPECIFICATION.md §3–§6):
 * view filters, resume and continue in the session's own account, and the explicit, consented
 * cross-account continuation (fork) or copy import. A session node carries ids only: it is re-resolved
 * through the history policy (is the account visible here?) and the session catalog before anything
 * runs; paths always come from the catalog.
 */
import * as vscode from 'vscode';
import { AwmError } from '../../core/errors';
import type { SessionSummary } from '../../domain/session';
import type { ImportMethod, ResumePlan, SessionImportPlan } from '../../modules/sessions/types';
import { COMMANDS } from '../../shared/ids';
import type { SessionNode } from '../views/nodes';
import type { SessionFilterState } from '../views/views-api';
import {
  common,
  importBlockerText,
  importMessages,
  resumeWarningText,
  sessionMessages as m,
} from '../messages/commands';
import { WORKBENCH_COMMANDS } from '../notifications/error-presenter';
import {
  commandAction,
  notifyInfo,
  notifyWarning,
  type NotificationAction,
} from '../notifications/notifier';
import { sessionArg } from './args';
import {
  canonicalWorkspaceFolders,
  currentWorkspaceRef,
  revealInOS,
  windowAccountId,
  withNotificationProgress,
  type CommandContext,
  type CommandTable,
} from './context';
import {
  askConsent,
  confirmModal,
  crossAccountConsent,
  partyOf,
  showBlockingProblem,
} from './dialogs';
import { plain, relativeTime } from './format';
import {
  accountFromArgOrPick,
  pickAccount,
  pickValue,
  pickValues,
  type ValueItem,
} from './pickers';

// ------------------------------------------------------------------------------------------------
// Re-resolution
// ------------------------------------------------------------------------------------------------

/**
 * The session named by a node, as the catalog lists it now. The node's account must be visible in this
 * window under the history policy (AWM-SES-006 otherwise); AWM-SES-001 when the session is gone.
 */
async function resolveSession(ctx: CommandContext, node: SessionNode): Promise<SessionSummary> {
  const [ref, folders] = await Promise.all([
    currentWorkspaceRef(ctx),
    canonicalWorkspaceFolders(ctx),
  ]);
  const windowId = windowAccountId(ctx);
  const visible = await ctx.services.history.visibleAccounts(ref, windowId);
  if (!visible.includes(node.accountId)) {
    throw new AwmError('AWM-SES-006', { details: { reason: 'account-not-visible' } });
  }
  const result = await ctx.services.sessions.list({
    workspaceFolders: folders,
    accountIds: [node.accountId],
    ...(windowId === undefined ? {} : { windowAccountId: windowId }),
    includeUnhealthy: true,
  });
  const wanted = node.sessionId.toLowerCase();
  const session = result.sessions.find(
    (candidate) =>
      candidate.sessionId.toLowerCase() === wanted &&
      candidate.location.accountId === node.accountId,
  );
  if (session === undefined)
    throw new AwmError('AWM-SES-001', { details: { reason: 'not-listed' } });
  return session;
}

function sessionItem(ctx: CommandContext, session: SessionSummary): ValueItem<SessionSummary> {
  const when = relativeTime(
    session.modifiedAt,
    ctx.services.clock.now(),
    ctx.services.environment.language,
  );
  const facts = [
    ...(when === undefined ? [] : [when]),
    ...(session.gitBranch === undefined ? [] : [m.branch(plain(session.gitBranch, 60))]),
  ];
  return {
    label: plain(session.title ?? session.preview ?? m.untitled(), 120),
    description: facts.join(' · '),
    detail: session.sessionId,
    value: session,
  };
}

interface OwnSession {
  readonly session: SessionSummary;
  readonly ownerId: string;
}

/** A healthy conversation of the window account in this workspace, chosen by the user. */
async function pickOwnSession(ctx: CommandContext): Promise<OwnSession | undefined> {
  const windowId = windowAccountId(ctx);
  if (windowId === undefined) {
    await notifyInfo(
      common.noWindowAccount(),
      commandAction(common.switchAccount(), COMMANDS.switchAccount),
    );
    return undefined;
  }
  const folders = await canonicalWorkspaceFolders(ctx);
  if (folders.length === 0) {
    await notifyInfo(common.openFolderFirst());
    return undefined;
  }
  const view = await ctx.services.accounts.get(windowId);
  const label = plain(view.record.label);
  const result = await ctx.services.sessions.list({
    workspaceFolders: folders,
    accountIds: [windowId],
    windowAccountId: windowId,
  });
  const sessions = result.sessions.filter((session) => session.health === 'ok');
  if (sessions.length === 0) {
    await notifyInfo(m.resumeNone(label));
    return undefined;
  }
  const chosen = await pickValue(
    sessions.map((session) => sessionItem(ctx, session)),
    {
      title: m.resumeTitle(),
      placeHolder: m.resumePlaceholder(label),
      matchOnDescription: true,
      matchOnDetail: true,
    },
  );
  return chosen === undefined ? undefined : { session: chosen.value, ownerId: windowId };
}

// ------------------------------------------------------------------------------------------------
// Resume
// ------------------------------------------------------------------------------------------------

async function launchSameAccount(
  ctx: CommandContext,
  plan: Extract<ResumePlan, { readonly kind: 'same-account' }>,
): Promise<void> {
  if (
    plan.warnings.length > 0 &&
    !(await confirmModal(
      m.warningsConfirm(),
      plan.warnings.map(resumeWarningText),
      m.resumeAnyway(),
    ))
  ) {
    return;
  }
  ctx.services.terminal.launch(plan.spec, { reveal: true });
}

async function resumeSession(
  ctx: CommandContext,
  session: SessionSummary,
  ownerId: string,
): Promise<void> {
  const plan = await ctx.services.resume.planResume(session, windowAccountId(ctx) ?? ownerId);
  if (plan.kind === 'cross-account') return runImportPlan(ctx, plan.importPlan);
  return launchSameAccount(ctx, plan);
}

async function resumeCommand(ctx: CommandContext, arg: unknown): Promise<void> {
  const node = sessionArg(arg);
  if (node !== undefined)
    return resumeSession(ctx, await resolveSession(ctx, node), node.accountId);
  const own = await pickOwnSession(ctx);
  if (own !== undefined) await resumeSession(ctx, own.session, own.ownerId);
}

async function continueLatest(ctx: CommandContext, arg: unknown): Promise<void> {
  const current = windowAccountId(ctx);
  const view = await accountFromArgOrPick(
    ctx,
    arg ?? (current === undefined ? undefined : { accountId: current }),
    {
      title: m.continueTitle(),
    },
  );
  if (view === undefined) return;
  const [folder] = await canonicalWorkspaceFolders(ctx);
  if (folder === undefined) return notifyInfo(common.openFolderFirst());
  const spec = await ctx.services.resume.continueLatestSpec(view.record.id, folder);
  ctx.services.terminal.launch(spec, { reveal: true });
}

// ------------------------------------------------------------------------------------------------
// Cross-account continuation and copy import (consent is never skipped)
// ------------------------------------------------------------------------------------------------

async function showBlockers(
  ctx: CommandContext,
  plan: SessionImportPlan,
  targetLabel: string,
): Promise<void> {
  const actions: NotificationAction[] = [];
  if (plan.blockers.includes('policy-denies')) {
    actions.push(
      commandAction(importMessages.configureSharing(), COMMANDS.historyConfigureSharing),
    );
  } else if (plan.blockers.includes('untrusted-workspace')) {
    actions.push(commandAction(common.manageTrust(), WORKBENCH_COMMANDS.manageTrust));
  }
  ctx.services.logger.info('A cross-account continuation was blocked', {
    blockers: plan.blockers.join(','),
  });
  await showBlockingProblem(
    importMessages.blocked(targetLabel),
    plan.blockers.map(importBlockerText),
    ...actions,
  );
}

/** Resumes the conversation under the account it belongs to (the consent dialog's alternative). */
async function openInSourceAccount(ctx: CommandContext, plan: SessionImportPlan): Promise<void> {
  ctx.services.trust.assert('resume-session');
  const resume = await ctx.services.resume.planResume(plan.session, plan.sourceAccountId);
  if (resume.kind === 'same-account') return launchSameAccount(ctx, resume);
  ctx.services.logger.warn('Resuming in the source account did not produce a same-account plan');
}

async function runImportPlan(ctx: CommandContext, plan: SessionImportPlan): Promise<void> {
  ctx.services.trust.assert('import-session');
  const [source, target] = await Promise.all([
    ctx.services.accounts.get(plan.sourceAccountId),
    ctx.services.accounts.get(plan.targetAccountId),
  ]);
  const targetParty = partyOf(target);
  if (plan.blockers.length > 0) return showBlockers(ctx, plan, targetParty.label);
  const answer = await askConsent(crossAccountConsent(plan, partyOf(source), targetParty));
  if (answer === 'alternative') return openInSourceAccount(ctx, plan);
  if (answer !== 'confirm') return;
  if (plan.method === 'fork') {
    await ctx.services.imports.execute(plan);
    refreshSessions(ctx);
    return;
  }
  try {
    await withNotificationProgress(importMessages.copyProgress(targetParty.label), () =>
      ctx.services.imports.execute(plan),
    );
  } finally {
    // A copy that failed part-way is rolled back, or left as an interrupted operation to recover.
    refreshSessions(ctx);
    ctx.views.refreshTools();
  }
  const transcript = plan.copies.find((copy) => copy.kind === 'file')?.destination;
  const reveal: NotificationAction[] =
    transcript === undefined
      ? []
      : [{ title: importMessages.revealCopy(), run: () => revealInOS(transcript) }];
  await notifyInfo(importMessages.copied(targetParty.label), ...reveal);
}

async function moveToAccount(
  ctx: CommandContext,
  arg: unknown,
  method: ImportMethod,
): Promise<void> {
  const node = sessionArg(arg);
  if (node === undefined) return notifyInfo(m.chooseSessionFirst());
  const session = await resolveSession(ctx, node);
  const target = await pickAccount(ctx, {
    title: method === 'fork' ? importMessages.continueTitle() : importMessages.copyTitle(),
    placeholder: importMessages.targetPlaceholder(),
    exclude: [node.accountId],
    emptyMessage: importMessages.noOtherAccount(),
  });
  if (target === undefined) return;
  await runImportPlan(ctx, await ctx.services.imports.plan(session, target.record.id, method));
}

// ------------------------------------------------------------------------------------------------
// View filters and read-only actions
// ------------------------------------------------------------------------------------------------

/** Drops the catalog's cached metadata first, so the view's next listing reads the files again. */
function refreshSessions(ctx: CommandContext): void {
  ctx.services.sessions.invalidate();
  ctx.views.refreshSessions();
}

function withoutText(filter: SessionFilterState): SessionFilterState {
  return filter.accountIds === undefined ? {} : { accountIds: filter.accountIds };
}

async function searchSessions(ctx: CommandContext): Promise<void> {
  const current = ctx.views.getSessionFilter();
  const text = await vscode.window.showInputBox({
    title: m.searchTitle(),
    prompt: m.searchPrompt(),
    placeHolder: m.searchPlaceholder(),
    value: current.text ?? '',
  });
  if (text === undefined) return;
  const trimmed = text.trim();
  await ctx.views.setSessionFilter(
    trimmed === '' ? withoutText(current) : { ...withoutText(current), text: trimmed },
  );
}

async function filterByAccount(ctx: CommandContext): Promise<void> {
  const ref = await currentWorkspaceRef(ctx);
  const visible = await ctx.services.history.visibleAccounts(ref, windowAccountId(ctx));
  const views = (await ctx.services.accounts.list()).filter((view) =>
    visible.includes(view.record.id),
  );
  if (views.length === 0) return notifyInfo(m.filterNone());
  const current = ctx.views.getSessionFilter();
  const selected = await pickValues(
    views.map((view) => ({
      label: plain(view.record.label),
      picked: current.accountIds === undefined || current.accountIds.includes(view.record.id),
      value: view.record.id,
    })),
    { title: m.filterTitle(), placeHolder: m.filterPlaceholder() },
  );
  if (selected === undefined) return;
  if (selected.length === 0) return notifyWarning(m.filterEmpty());
  const { accountIds: _previous, ...rest } = current;
  await ctx.views.setSessionFilter(
    selected.length === views.length ? rest : { ...rest, accountIds: selected },
  );
}

async function revealSessionFile(ctx: CommandContext, arg: unknown): Promise<void> {
  const node = sessionArg(arg);
  if (node === undefined) return notifyInfo(m.chooseSessionFirst());
  await revealInOS((await resolveSession(ctx, node)).location.filePath);
}

async function copySessionId(ctx: CommandContext, arg: unknown): Promise<void> {
  const node = sessionArg(arg);
  if (node === undefined) return notifyInfo(m.chooseSessionFirst());
  const session = await resolveSession(ctx, node);
  await vscode.env.clipboard.writeText(session.sessionId);
  await notifyInfo(m.copied());
}

export function sessionCommands(ctx: CommandContext) {
  return {
    [COMMANDS.sessionsRefresh]: () => {
      refreshSessions(ctx);
      return Promise.resolve();
    },
    [COMMANDS.sessionsSearch]: () => searchSessions(ctx),
    [COMMANDS.sessionsClearFilter]: () => ctx.views.setSessionFilter({}),
    [COMMANDS.sessionsFilterByAccount]: () => filterByAccount(ctx),
    [COMMANDS.sessionsResume]: (arg?: unknown) => resumeCommand(ctx, arg),
    [COMMANDS.sessionsContinueLatest]: (arg?: unknown) => continueLatest(ctx, arg),
    [COMMANDS.sessionsContinueInAccount]: (arg?: unknown) => moveToAccount(ctx, arg, 'fork'),
    [COMMANDS.sessionsImportCopy]: (arg?: unknown) => moveToAccount(ctx, arg, 'copy'),
    [COMMANDS.sessionsRevealFile]: (arg?: unknown) => revealSessionFile(ctx, arg),
    [COMMANDS.sessionsCopyId]: (arg?: unknown) => copySessionId(ctx, arg),
  } satisfies CommandTable;
}
