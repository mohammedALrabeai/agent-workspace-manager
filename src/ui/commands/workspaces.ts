/**
 * Workspace assignment commands (FR-WS-*). Bindings live only in the local registry; commands receive
 * binding ids from tree nodes and re-resolve them through WorkspaceBindingService.list(). Assigning an
 * account to the workspace open in this window also selects it for this window's terminals. Relinking a
 * moved folder offers the assignments the window account service matched to this workspace first
 * (WindowAccountService.possiblyMovedCandidates), then every other assignment whose folder is missing.
 */
import * as vscode from 'vscode';
import { AwmError } from '../../core/errors';
import type { WorkspaceBindingView } from '../../modules/workspaces/types';
import { COMMANDS } from '../../shared/ids';
import type { BindingNode } from '../views/nodes';
import { workspaceMessages as m } from '../messages/commands';
import { WORKBENCH_COMMANDS } from '../notifications/error-presenter';
import { commandAction, notifyInfo, notifyWarning } from '../notifications/notifier';
import { bindingIdArg } from './args';
import { displayPath, type CommandContext, type CommandTable } from './context';
import { plain } from './format';
import { accountFromArgOrPick, pickAccount, pickValue, type ValueItem } from './pickers';
import { notBindableMessage, selectForWindow, showWindowState } from './switching';

function bindingNode(bindingId: string): BindingNode {
  return { kind: 'binding', bindingId };
}

async function listBindings(ctx: CommandContext): Promise<readonly WorkspaceBindingView[]> {
  return ctx.services.bindings.list(ctx.services.workspace.describe());
}

/** The binding with this id as the registry knows it now (AWM-CFG-009 when it is gone). */
async function requireBinding(
  ctx: CommandContext,
  bindingId: string,
): Promise<WorkspaceBindingView> {
  const binding = (await listBindings(ctx)).find((view) => view.record.id === bindingId);
  if (binding === undefined)
    throw new AwmError('AWM-CFG-009', { details: { reason: 'not-found' } });
  return binding;
}

async function currentBinding(ctx: CommandContext): Promise<WorkspaceBindingView | undefined> {
  return (await listBindings(ctx)).find((view) => view.isCurrent);
}

/** The binding of the node, otherwise the binding of this workspace (undefined after telling the user). */
async function bindingFromArgOrCurrent(
  ctx: CommandContext,
  arg: unknown,
): Promise<WorkspaceBindingView | undefined> {
  const id = bindingIdArg(arg);
  if (id !== undefined) return requireBinding(ctx, id);
  const current = await currentBinding(ctx);
  if (current === undefined) await notifyInfo(m.notAssigned());
  return current;
}

function name(binding: WorkspaceBindingView): string {
  return plain(binding.record.displayName);
}

// ------------------------------------------------------------------------------------------------
// This workspace
// ------------------------------------------------------------------------------------------------

async function assignWorkspace(ctx: CommandContext, arg: unknown): Promise<void> {
  const descriptor = ctx.services.workspace.describe();
  const identity = await ctx.services.bindings.identify(descriptor);
  if (!identity.bindable) return notifyInfo(notBindableMessage(identity.reason));
  const view = await accountFromArgOrPick(ctx, arg, {
    title: m.assignTitle(),
    placeholder: m.assignPlaceholder(),
  });
  if (view === undefined) return;
  await ctx.services.bindings.assign(descriptor, view.record.id);
  ctx.views.refreshWorkspaces();
  const state = await selectForWindow(ctx, view, 'workspace-binding');
  if (state.phase === 'active') return notifyInfo(m.assigned(plain(view.record.label)));
  return showWindowState(ctx, view, state);
}

async function unassignWorkspace(ctx: CommandContext): Promise<void> {
  const binding = await currentBinding(ctx);
  if (binding === undefined) return notifyInfo(m.notAssigned());
  await ctx.services.bindings.unassign(binding.record.id);
  ctx.views.refreshWorkspaces();
  await ctx.services.windowAccount.refresh();
  return notifyInfo(m.unassigned());
}

// ------------------------------------------------------------------------------------------------
// All assignments
// ------------------------------------------------------------------------------------------------

function bindingItem(
  ctx: CommandContext,
  binding: WorkspaceBindingView,
  suggested = false,
): ValueItem<string> {
  const facts = [
    plain(displayPath(ctx, binding.record.path)),
    ...(suggested ? [m.looksLikeThisWorkspace()] : []),
    ...(binding.isCurrent ? [m.thisWorkspace()] : []),
    ...(binding.pathExists ? [] : [m.folderMissing()]),
    ...(binding.otherWindows > 0 ? [m.otherWindows(binding.otherWindows)] : []),
  ];
  return {
    label: name(binding),
    description:
      binding.accountMissing || binding.accountLabel === undefined
        ? m.accountMissing()
        : plain(binding.accountLabel),
    detail: facts.join(' · '),
    iconPath: new vscode.ThemeIcon(binding.pathExists ? 'root-folder' : 'warning'),
    value: binding.record.id,
  };
}

type BindingAction = 'open' | 'change' | 'relink' | 'remove';

const ACTION_COMMANDS: Readonly<Record<BindingAction, string>> = {
  open: COMMANDS.workspacesOpenWorkspace,
  change: COMMANDS.workspacesChangeBinding,
  relink: COMMANDS.workspacesRelink,
  remove: COMMANDS.workspacesRemoveBinding,
};

function actionItems(binding: WorkspaceBindingView): Array<ValueItem<BindingAction>> {
  return [
    ...(binding.pathExists && !binding.isCurrent
      ? [{ label: m.actionOpen(), value: 'open' as const }]
      : []),
    { label: m.actionChange(), value: 'change' },
    ...(binding.pathExists ? [] : [{ label: m.actionRelink(), value: 'relink' as const }]),
    { label: m.actionRemove(), value: 'remove' },
  ];
}

async function showAllAssignments(ctx: CommandContext): Promise<void> {
  const bindings = await listBindings(ctx);
  if (bindings.length === 0) return notifyInfo(m.noneAssigned());
  const chosen = await pickValue(
    bindings.map((binding) => bindingItem(ctx, binding)),
    {
      title: m.allTitle(),
      placeHolder: m.allPlaceholder(),
      matchOnDescription: true,
      matchOnDetail: true,
    },
  );
  const binding = bindings.find((candidate) => candidate.record.id === chosen?.value);
  if (binding === undefined) return;
  const action = await pickValue(actionItems(binding), { title: name(binding) });
  if (action === undefined) return;
  await vscode.commands.executeCommand(
    ACTION_COMMANDS[action.value],
    bindingNode(binding.record.id),
  );
}

// ------------------------------------------------------------------------------------------------
// One assignment
// ------------------------------------------------------------------------------------------------

async function relinkWorkspace(ctx: CommandContext, arg: unknown): Promise<void> {
  const descriptor = ctx.services.workspace.describe();
  const identity = await ctx.services.bindings.identify(descriptor);
  if (!identity.bindable) return notifyInfo(notBindableMessage(identity.reason));
  const id = bindingIdArg(arg);
  const binding = id === undefined ? await pickMovedBinding(ctx) : await requireBinding(ctx, id);
  if (binding === undefined) return;
  await ctx.services.bindings.relink(binding.record.id, descriptor);
  ctx.views.refreshWorkspaces();
  await ctx.services.windowAccount.refresh();
  return notifyInfo(m.relinked(name(binding)));
}

/**
 * The assignment to relink, chosen among those whose folder is missing (as listed now, so an assignment
 * whose folder came back is never offered). Those the window account service found to look like this
 * workspace (moved or renamed folder) come first and are marked.
 */
async function pickMovedBinding(ctx: CommandContext): Promise<WorkspaceBindingView | undefined> {
  const missing = (await listBindings(ctx)).filter(
    (binding) => !binding.pathExists && !binding.isCurrent,
  );
  if (missing.length === 0) {
    await notifyInfo(m.relinkNone());
    return undefined;
  }
  const suggestedIds = new Set(
    ctx.services.windowAccount.possiblyMovedCandidates().map((candidate) => candidate.id),
  );
  const suggested = missing.filter((binding) => suggestedIds.has(binding.record.id));
  const others = missing.filter((binding) => !suggestedIds.has(binding.record.id));
  const chosen = await pickValue(
    [
      ...suggested.map((binding) => bindingItem(ctx, binding, true)),
      ...others.map((binding) => bindingItem(ctx, binding)),
    ],
    { title: m.relinkTitle(), placeHolder: m.relinkPlaceholder(), matchOnDetail: true },
  );
  return missing.find((binding) => binding.record.id === chosen?.value);
}

async function changeBinding(ctx: CommandContext, arg: unknown): Promise<void> {
  const binding = await bindingFromArgOrCurrent(ctx, arg);
  if (binding === undefined) return;
  const view = await pickAccount(ctx, { title: m.changeTitle(name(binding)) });
  if (view === undefined) return;
  await ctx.services.bindings.changeAccount(binding.record.id, view.record.id);
  ctx.views.refreshWorkspaces();
  if (binding.isCurrent)
    return showWindowState(ctx, view, await selectForWindow(ctx, view, 'workspace-binding'));
  return notifyInfo(m.changed(name(binding), plain(view.record.label)));
}

async function removeBinding(ctx: CommandContext, arg: unknown): Promise<void> {
  const binding = await bindingFromArgOrCurrent(ctx, arg);
  if (binding === undefined) return;
  await ctx.services.bindings.unassign(binding.record.id);
  ctx.views.refreshWorkspaces();
  if (binding.isCurrent) await ctx.services.windowAccount.refresh();
  return notifyInfo(m.removed(name(binding)));
}

/** Opens the bound folder or workspace file in a new window (path taken from the registry, not from args). */
async function openWorkspace(ctx: CommandContext, arg: unknown): Promise<void> {
  const id = bindingIdArg(arg);
  if (id === undefined) return showAllAssignments(ctx);
  const binding = await requireBinding(ctx, id);
  if (!binding.pathExists) {
    return notifyWarning(
      m.openMissing(name(binding)),
      commandAction(m.actionRelink(), COMMANDS.workspacesRelink, bindingNode(binding.record.id)),
    );
  }
  await vscode.commands.executeCommand(
    WORKBENCH_COMMANDS.openFolder,
    vscode.Uri.file(binding.record.path),
    {
      forceNewWindow: true,
    },
  );
}

export function workspaceCommands(ctx: CommandContext) {
  return {
    [COMMANDS.workspacesAssign]: (arg?: unknown) => assignWorkspace(ctx, arg),
    [COMMANDS.workspacesUnassign]: () => unassignWorkspace(ctx),
    [COMMANDS.workspacesShowAll]: () => showAllAssignments(ctx),
    [COMMANDS.workspacesRelink]: (arg?: unknown) => relinkWorkspace(ctx, arg),
    [COMMANDS.workspacesChangeBinding]: (arg?: unknown) => changeBinding(ctx, arg),
    [COMMANDS.workspacesRemoveBinding]: (arg?: unknown) => removeBinding(ctx, arg),
    [COMMANDS.workspacesOpenWorkspace]: (arg?: unknown) => openWorkspace(ctx, arg),
  } satisfies CommandTable;
}
