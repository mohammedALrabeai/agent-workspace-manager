/**
 * Window account, Claude Code terminals and the Claude Code panel (FR-SW-*, ADR-0006, ADR-0010).
 * Switching is always an explicit user action; the panel account is changed only after a modal
 * confirmation that it applies to every window of the VS Code profile. Terminals run the CLI directly
 * with the account environment; a missing account folder is reported instead of launching (the CLI would
 * create it, ACCOUNT_ISOLATION_SPECIFICATION.md R3).
 */
import { AwmError } from '../../core/errors';
import type { TerminalLaunchSpec } from '../../adapters/vscode/ports';
import type { AccountView } from '../../modules/accounts/types';
import type { WindowAccountState } from '../../modules/switching/types';
import { COMMANDS } from '../../shared/ids';
import { common, panelMessages, switchMessages } from '../messages/commands';
import { WORKBENCH_COMMANDS } from '../notifications/error-presenter';
import {
  commandAction,
  notifyInfo,
  notifyWarning,
  type NotificationAction,
} from '../notifications/notifier';
import { knownErrorCode } from './account-auth';
import {
  accountNode,
  windowAccountId,
  withWindowProgress,
  type CommandContext,
  type CommandTable,
} from './context';
import { confirmModal } from './dialogs';
import { plain } from './format';
import { accountFromArgOrPick } from './pickers';

/** Explanation for workspaces that cannot have an assigned account. */
export function notBindableMessage(
  reason: 'empty-window' | 'untitled-multi-root' | 'non-file',
): string {
  switch (reason) {
    case 'empty-window':
      return common.openFolderFirst();
    case 'untitled-multi-root':
      return common.saveWorkspaceFirst();
    case 'non-file':
      return common.localFoldersOnly();
  }
}

// ------------------------------------------------------------------------------------------------
// Window account
// ------------------------------------------------------------------------------------------------

async function verifyWindow(ctx: CommandContext, view: AccountView): Promise<void> {
  ctx.services.trust.assert('verify');
  const state = await withWindowProgress(switchMessages.progress(plain(view.record.label)), () =>
    ctx.services.windowAccount.verify(),
  );
  await showWindowState(ctx, view, state);
}

/** One notification describing where the selection ended up, with the one useful next step. */
export async function showWindowState(
  ctx: CommandContext,
  view: AccountView,
  state: WindowAccountState,
): Promise<void> {
  const label = plain(view.record.label);
  const node = accountNode(view.record.id);
  switch (state.phase) {
    case 'active': {
      const panelDiffers =
        state.panel.source !== 'unavailable' && state.panel.accountId !== view.record.id;
      const actions = panelDiffers
        ? [commandAction(switchMessages.usePanel(), COMMANDS.panelApplyAccount, node)]
        : [];
      return notifyInfo(switchMessages.active(label), ...actions);
    }
    case 'verification-required':
    case 'error':
      return notifyWarning(switchMessages.notConfirmed(label), {
        title: switchMessages.verify(),
        run: () => verifyWindow(ctx, view),
      });
    case 'reload-required':
      return notifyInfo(
        switchMessages.reloadRequired(label),
        commandAction(common.reloadWindow(), WORKBENCH_COMMANDS.reloadWindow),
      );
    case 'conflict':
      return notifyWarning(
        switchMessages.conflict(label),
        commandAction(common.runDiagnostics(), COMMANDS.diagnosticsRun),
      );
    case 'switching':
    case 'no-account':
      ctx.services.logger.debug('Window account selection ended without a final state', {
        phase: state.phase,
      });
      return;
  }
}

/** Selects the account for this window (terminals) and reports the resulting state. */
export async function selectForWindow(
  ctx: CommandContext,
  view: AccountView,
  source: 'manual' | 'workspace-binding' | 'default-account',
): Promise<WindowAccountState> {
  ctx.services.trust.assert('switch-account');
  return withWindowProgress(switchMessages.progress(plain(view.record.label)), () =>
    ctx.services.windowAccount.select(view.record.id, source),
  );
}

async function switchAccount(ctx: CommandContext, arg: unknown): Promise<void> {
  const view = await accountFromArgOrPick(ctx, arg, {
    title: switchMessages.title(),
    placeholder: switchMessages.placeholder(),
    includeActions: true,
  });
  if (view === undefined) return;
  await showWindowState(ctx, view, await selectForWindow(ctx, view, 'manual'));
}

async function useWorkspaceAccount(ctx: CommandContext): Promise<void> {
  const resolution = await ctx.services.bindings.resolve(ctx.services.workspace.describe());
  switch (resolution.status) {
    case 'bound': {
      const view = await ctx.services.accounts.get(resolution.binding.accountId);
      return showWindowState(ctx, view, await selectForWindow(ctx, view, 'workspace-binding'));
    }
    case 'unbound':
      return notifyInfo(
        switchMessages.workspaceUnbound(),
        commandAction(switchMessages.assignAccount(), COMMANDS.workspacesAssign),
      );
    case 'account-unavailable':
      return notifyWarning(
        switchMessages.workspaceUnavailable(),
        commandAction(switchMessages.chooseAccount(), COMMANDS.workspacesChangeBinding, {
          kind: 'binding',
          bindingId: resolution.binding.id,
        }),
      );
    case 'possibly-moved':
      return notifyInfo(
        switchMessages.workspaceMoved(),
        commandAction(switchMessages.relink(), COMMANDS.workspacesRelink),
      );
    case 'not-bindable':
      return notifyInfo(notBindableMessage(resolution.reason));
  }
}

async function useDefaultAccount(ctx: CommandContext): Promise<void> {
  const fallback = (await ctx.services.accounts.list()).find((view) => view.isDefault);
  if (fallback === undefined) {
    return notifyInfo(
      switchMessages.noDefault(),
      commandAction(switchMessages.setDefault(), COMMANDS.accountsSetDefault),
    );
  }
  await showWindowState(ctx, fallback, await selectForWindow(ctx, fallback, 'default-account'));
}

// ------------------------------------------------------------------------------------------------
// Terminals
// ------------------------------------------------------------------------------------------------

/** Path of a usable Claude Code executable (capability checks before anything is launched). */
async function requireExecutable(ctx: CommandContext): Promise<string> {
  const selected = (await ctx.services.runtime.current()).selected;
  if (selected === undefined) throw new AwmError('AWM-CMP-001');
  if (selected.errorCode !== undefined) {
    throw new AwmError(knownErrorCode(selected.errorCode, 'AWM-CMP-002'), {
      details: { reason: 'selected-candidate' },
    });
  }
  if ((await ctx.services.runtime.capabilities()) === undefined) {
    throw new AwmError('AWM-CMP-002', { details: { reason: 'no-capabilities' } });
  }
  return selected.path;
}

/** A custom account folder must exist before Claude Code is started for it. */
function requireFolder(view: AccountView): void {
  if (view.record.configDir.kind === 'custom' && !view.directoryExists) {
    throw new AwmError('AWM-CFG-001', {
      details: { accountId: view.record.id, reason: 'missing' },
    });
  }
}

/** First folder of this window, or the home folder (a workspace never chooses the executable). */
function terminalCwd(ctx: CommandContext): string {
  return ctx.services.workspace.describe().folders[0] ?? ctx.services.platform.paths.homeDir();
}

/** Interactive Claude Code launch spec for the account (also the source of the shell environment). */
export async function interactiveSpec(
  ctx: CommandContext,
  view: AccountView,
): Promise<TerminalLaunchSpec> {
  const executable = await requireExecutable(ctx);
  requireFolder(view);
  return ctx.services.launchSpecs.interactive(
    executable,
    view.record.configDir,
    view.record.label,
    terminalCwd(ctx),
  );
}

/** Opens the user's shell with the account environment; resolves to the terminal name. */
export async function openAccountShell(ctx: CommandContext, view: AccountView): Promise<string> {
  ctx.services.trust.assert('launch-terminal');
  const spec = await interactiveSpec(ctx, view);
  ctx.services.terminal.launchShell(
    {
      name: spec.name,
      cwd: spec.cwd,
      env: spec.env,
      ...(spec.iconId === undefined ? {} : { iconId: spec.iconId }),
      ...(spec.colorId === undefined ? {} : { colorId: spec.colorId }),
    },
    { reveal: true },
  );
  return spec.name;
}

async function openClaudeTerminal(ctx: CommandContext, arg: unknown): Promise<void> {
  const current = windowAccountId(ctx);
  const view = await accountFromArgOrPick(
    ctx,
    arg ?? (current === undefined ? undefined : accountNode(current)),
    {
      title: switchMessages.terminalTitle(),
    },
  );
  if (view === undefined) return;
  ctx.services.terminal.launch(await interactiveSpec(ctx, view), { reveal: true });
}

async function openShellTerminal(ctx: CommandContext, arg: unknown): Promise<void> {
  const view = await accountFromArgOrPick(ctx, arg, { title: switchMessages.shellTitle() });
  if (view !== undefined) await openAccountShell(ctx, view);
}

// ------------------------------------------------------------------------------------------------
// Claude Code panel (profile-wide)
// ------------------------------------------------------------------------------------------------

async function currentPanelText(ctx: CommandContext): Promise<string> {
  const state = ctx.services.panelAccount.state();
  if (state.source === 'unavailable') return panelMessages.currentUnavailable();
  if (state.source === 'default') return panelMessages.currentDefault();
  if (state.accountId === undefined) return panelMessages.currentUnmanaged();
  const view = (await ctx.services.accounts.list()).find(
    (candidate) => candidate.record.id === state.accountId,
  );
  return view === undefined
    ? panelMessages.currentUnmanaged()
    : panelMessages.currentAccount(plain(view.record.label));
}

async function requirePanelSupport(ctx: CommandContext): Promise<number> {
  const preflight = await ctx.services.panelAccount.preflight();
  if (!preflight.environmentSupported)
    throw new AwmError('AWM-CMP-005', { details: { reason: 'panel' } });
  if (!preflight.officialExtensionInstalled) throw new AwmError('AWM-CMP-003');
  if (!preflight.versionSupported) {
    throw new AwmError('AWM-CMP-004', {
      details: { version: preflight.officialExtensionVersion ?? 'unknown' },
    });
  }
  return preflight.otherWindowsKnown;
}

async function applyPanelAccount(ctx: CommandContext, arg: unknown): Promise<void> {
  const view = await accountFromArgOrPick(ctx, arg, { title: panelMessages.title() });
  if (view === undefined) return;
  const label = plain(view.record.label);
  const otherWindows = await requirePanelSupport(ctx);
  const detail = [
    panelMessages.profileWide(),
    panelMessages.current(await currentPanelText(ctx)),
    ...(otherWindows > 0 ? [panelMessages.otherWindows(otherWindows)] : []),
    panelMessages.backupNote(),
    panelMessages.notVerifiedNote(),
  ];
  if (
    !(await confirmModal(panelMessages.confirm(label), detail, panelMessages.confirmButton(label)))
  )
    return;
  const result = await withWindowProgress(panelMessages.applying(label), () =>
    ctx.services.panelAccount.apply(view.record.id),
  );
  ctx.views.refreshTools();
  if (!result.reloadRecommended) return notifyInfo(panelMessages.applied(label));
  return notifyInfo(
    panelMessages.appliedReload(label),
    commandAction(common.reloadWindow(), WORKBENCH_COMMANDS.reloadWindow),
  );
}

export interface BaselineTexts {
  readonly message: string;
  readonly detail: string;
  readonly button: string;
  readonly done: string;
}

/**
 * Restores the panel setting value that existed before this extension changed it in this profile. Refuses
 * when the current value is not this extension's (it would overwrite a later change by the user).
 */
export async function restorePanelBaseline(
  ctx: CommandContext,
  texts: BaselineTexts,
): Promise<void> {
  ctx.services.trust.assert('apply-panel-account');
  if (!ctx.services.panelAccount.state().appliedByExtension)
    return notifyInfo(panelMessages.nothingToReset());
  if (!(await confirmModal(texts.message, [texts.detail], texts.button))) return;
  await ctx.services.panelAccount.restorePrevious();
  ctx.views.refreshTools();
  const reload: NotificationAction = commandAction(
    common.reloadWindow(),
    WORKBENCH_COMMANDS.reloadWindow,
  );
  return notifyInfo(texts.done, reload);
}

export function switchingCommands(ctx: CommandContext) {
  return {
    [COMMANDS.switchAccount]: (arg?: unknown) => switchAccount(ctx, arg),
    [COMMANDS.useWorkspaceAccount]: () => useWorkspaceAccount(ctx),
    [COMMANDS.useDefaultAccount]: () => useDefaultAccount(ctx),
    [COMMANDS.openClaudeTerminal]: (arg?: unknown) => openClaudeTerminal(ctx, arg),
    [COMMANDS.openShellTerminal]: (arg?: unknown) => openShellTerminal(ctx, arg),
    [COMMANDS.panelApplyAccount]: (arg?: unknown) => applyPanelAccount(ctx, arg),
    [COMMANDS.panelReset]: () =>
      restorePanelBaseline(ctx, {
        message: panelMessages.resetConfirm(),
        detail: panelMessages.resetDetail(),
        button: panelMessages.resetButton(),
        done: panelMessages.restored(),
      }),
  } satisfies CommandTable;
}
