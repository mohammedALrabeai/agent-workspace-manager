/**
 * History sharing commands (HISTORY_SHARING_SPECIFICATION.md §1, LEGAL_COMPLIANCE.md §4.3 W-02/W-03):
 * isolated by default; per-project sharing for at least two explicitly selected accounts after a consent
 * dialog naming the project and the accounts; global sharing only when the advanced setting allows it, as
 * a separate explicit choice with a typed confirmation. Stopping a share is always possible.
 */
import * as vscode from 'vscode';
import type { AccountView } from '../../modules/accounts/types';
import type { WorkspaceRef } from '../../modules/history/types';
import { COMMANDS } from '../../shared/ids';
import { common, historyMessages as m } from '../messages/commands';
import { commandAction, notifyInfo, notifyWarning } from '../notifications/notifier';
import {
  currentWorkspaceRef,
  documentEnvironment,
  windowAccountId,
  type CommandContext,
  type CommandTable,
} from './context';
import { askConsent, confirmModal, partyOf, sharingConsent, type SharingScope } from './dialogs';
import { historyPolicyMarkdown, openMarkdownDocument, retentionMarkdown } from './documents';
import { formatList, plain } from './format';
import { pickValue, pickValues, type ValueItem } from './pickers';

/** Word the user types to confirm global sharing (kept in Latin script, like product names). */
export const GLOBAL_CONFIRMATION_WORD = 'GLOBAL';

async function requireWorkspaceRef(ctx: CommandContext): Promise<WorkspaceRef | undefined> {
  const ref = await currentWorkspaceRef(ctx);
  if (ref === undefined) await notifyInfo(common.openFolderFirst());
  return ref;
}

async function pickScope(ctx: CommandContext): Promise<SharingScope | undefined> {
  if (!ctx.services.settings.current().enableGlobalSharing) return 'project';
  const items: Array<ValueItem<SharingScope>> = [
    { label: m.scopeProject(), detail: m.scopeProjectDetail(), value: 'project' },
    { label: m.scopeGlobal(), detail: m.scopeGlobalDetail(), value: 'global' },
  ];
  return (await pickValue(items, { title: m.configureTitle(), placeHolder: m.scopePlaceholder() }))
    ?.value;
}

async function pickSharingAccounts(
  views: readonly AccountView[],
  preselected: ReadonlySet<string>,
): Promise<readonly AccountView[] | undefined> {
  const items = views.map((view) => {
    const party = partyOf(view);
    return {
      label: party.label,
      description: party.organization,
      picked: preselected.has(view.record.id),
      value: view,
    };
  });
  return pickValues(items, {
    title: m.accountsTitle(),
    placeHolder: m.accountsPlaceholder(),
    ignoreFocusOut: true,
  });
}

/** Global sharing needs the typed confirmation word (W-03). */
async function confirmGlobalTyped(): Promise<boolean> {
  const value = await vscode.window.showInputBox({
    title: m.configureTitle(),
    prompt: m.globalTyped(),
    placeHolder: GLOBAL_CONFIRMATION_WORD,
    ignoreFocusOut: true,
    validateInput: (text) =>
      text.trim() === GLOBAL_CONFIRMATION_WORD ? undefined : m.globalTypedInvalid(),
  });
  return value?.trim() === GLOBAL_CONFIRMATION_WORD;
}

function accountsText(ctx: CommandContext, views: readonly AccountView[]): string {
  return formatList(
    views.map((view) => plain(view.record.label)),
    ctx.services.environment.language,
  );
}

async function configureSharing(ctx: CommandContext): Promise<void> {
  const ref = await requireWorkspaceRef(ctx);
  if (ref === undefined) return;
  const views = await ctx.services.accounts.list();
  if (views.length < 2) {
    return notifyInfo(
      m.needTwoAccounts(),
      commandAction(common.addAccount(), COMMANDS.accountsAdd),
    );
  }
  const scope = await pickScope(ctx);
  if (scope === undefined) return;
  const policy = await ctx.services.history.policyFor(ref);
  const windowId = windowAccountId(ctx);
  const preselected = new Set([
    ...(policy.grant?.accountIds ?? []),
    ...(windowId === undefined ? [] : [windowId]),
  ]);
  const selected = await pickSharingAccounts(views, preselected);
  if (selected === undefined) return;
  if (selected.length < 2) return notifyWarning(m.selectTwo());
  if (scope === 'global' && !(await confirmGlobalTyped())) return;
  const consent = sharingConsent(
    scope,
    ctx.services.platform.paths.toDisplayPath(ref.path),
    selected.map(partyOf),
    ctx.services.environment.language,
  );
  if ((await askConsent(consent)) !== 'confirm') return;
  const ids = selected.map((view) => view.record.id);
  if (scope === 'global') await ctx.services.history.enableGlobalSharing(ids);
  else await ctx.services.history.enableProjectSharing(ref, ids);
  refreshAfterPolicyChange(ctx);
  const names = accountsText(ctx, selected);
  return notifyInfo(scope === 'global' ? m.enabledGlobal(names) : m.enabledProject(names));
}

function refreshAfterPolicyChange(ctx: CommandContext): void {
  ctx.services.sessions.invalidate();
  ctx.views.refreshSessions();
  ctx.views.refreshTools();
}

async function stopSharing(ctx: CommandContext): Promise<void> {
  const ref = await requireWorkspaceRef(ctx);
  if (ref === undefined) return;
  const policy = await ctx.services.history.policyFor(ref);
  if (policy.mode === 'isolated') return notifyInfo(m.alreadyIsolated());
  const global = policy.mode === 'global';
  const confirmed = await confirmModal(
    global ? m.stopGlobalConfirm() : m.stopProjectConfirm(),
    [global ? m.stopGlobalDetail() : m.stopProjectDetail()],
    m.stopButton(),
  );
  if (!confirmed) return;
  if (global) await ctx.services.history.disableGlobalSharing();
  else await ctx.services.history.disableProjectSharing(ref);
  refreshAfterPolicyChange(ctx);
  return notifyInfo(m.stopped());
}

async function showPolicy(ctx: CommandContext): Promise<void> {
  const ref = await currentWorkspaceRef(ctx);
  const policy = ref === undefined ? undefined : await ctx.services.history.policyFor(ref);
  const labels = new Map(
    (await ctx.services.accounts.list()).map((view) => [view.record.id, view.record.label]),
  );
  const markdown = historyPolicyMarkdown(
    {
      ...(ref === undefined ? {} : { workspacePath: ref.path }),
      ...(policy === undefined ? {} : { policy }),
      labelOf: (id) => labels.get(id) ?? id,
    },
    documentEnvironment(ctx),
  );
  await openMarkdownDocument(markdown);
}

async function showRetention(ctx: CommandContext): Promise<void> {
  const views = await ctx.services.accounts.list();
  const infos =
    views.length === 0
      ? []
      : await ctx.services.history.retention(views.map((view) => view.record.id));
  const rows = infos.map((info) => ({
    label: views.find((view) => view.record.id === info.accountId)?.record.label ?? info.accountId,
    info,
  }));
  await openMarkdownDocument(retentionMarkdown(rows));
}

export function historyCommands(ctx: CommandContext) {
  return {
    [COMMANDS.historyConfigureSharing]: () => configureSharing(ctx),
    [COMMANDS.historyStopSharing]: () => stopSharing(ctx),
    [COMMANDS.historyShowPolicy]: () => showPolicy(ctx),
    [COMMANDS.historyShowRetention]: () => showRetention(ctx),
  } satisfies CommandTable;
}
