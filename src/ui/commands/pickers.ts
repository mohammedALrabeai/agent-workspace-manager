/**
 * Quick picks of the command flows. The account picker follows UX_GUIDELINES.md §2 "Quick Picks":
 * separators "This workspace" / "Accounts" / "Actions", colour icon + label, health text as description,
 * the folder (~ path) as detail, Verify/Details item buttons and "Add account…"/"Import…" actions. It never
 * preselects an account other than the one this window uses. Every item carries a `value`/`choice` so
 * results are read from data, not from labels.
 */
import * as vscode from 'vscode';
import type { LoginMethod } from '../../adapters/claude/types';
import { terminalColorId } from '../../adapters/claude/cli/launch-specs';
import { ACCOUNT_COLORS, type AccountColor } from '../../domain/account';
import type { AccountView } from '../../modules/accounts/types';
import { COMMANDS } from '../../shared/ids';
import { colorName, common, healthText, pickerMessages as m } from '../messages/commands';
import { commandAction, notifyInfo } from '../notifications/notifier';
import { accountIdArg } from './args';
import { accountFolder, accountNode, windowAccountId, type CommandContext } from './context';
import { plain, relativeTime } from './format';

export interface ValueItem<T> extends vscode.QuickPickItem {
  readonly value: T;
}

/** Single choice; resolves to the chosen item (read `.value`) or undefined when dismissed. */
export async function pickValue<T>(
  items: readonly ValueItem<T>[],
  options: vscode.QuickPickOptions,
): Promise<ValueItem<T> | undefined> {
  const choice = await vscode.window.showQuickPick<ValueItem<T>>(items, {
    ...options,
    canPickMany: false,
  });
  return choice ?? undefined;
}

/** Multiple choice; resolves to the chosen values or undefined when dismissed. */
export async function pickValues<T>(
  items: readonly ValueItem<T>[],
  options: vscode.QuickPickOptions,
): Promise<readonly T[] | undefined> {
  const chosen = await vscode.window.showQuickPick<ValueItem<T>>(items, {
    ...options,
    canPickMany: true,
  });
  return chosen === undefined ? undefined : chosen.map((item) => item.value);
}

/** Colour dot in the account colour (decorative: the label always names the account). */
export function accountIcon(color: AccountColor | undefined): vscode.ThemeIcon {
  const colorId = terminalColorId(color);
  return colorId === undefined
    ? new vscode.ThemeIcon('account')
    : new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor(colorId));
}

/** Health text of an account, with "verified 2 hours ago" style times. */
export function accountHealthText(ctx: CommandContext, view: AccountView): string {
  const health = view.verifying ? 'verifying' : view.health;
  const verifiedAgo = relativeTime(
    view.lastVerification?.at,
    ctx.services.clock.now(),
    ctx.services.environment.language,
  );
  return healthText(health, verifiedAgo);
}

// ------------------------------------------------------------------------------------------------
// Account picker
// ------------------------------------------------------------------------------------------------

type AccountChoice =
  | { readonly kind: 'account'; readonly accountId: string }
  | { readonly kind: 'action'; readonly action: 'add' | 'import' };

export interface AccountPickItem extends vscode.QuickPickItem {
  readonly choice?: AccountChoice;
}

export interface AccountItemButton extends vscode.QuickInputButton {
  readonly action: 'verify' | 'details';
}

type PickOutcome =
  | { readonly kind: 'choice'; readonly choice: AccountChoice }
  | {
      readonly kind: 'button';
      readonly action: AccountItemButton['action'];
      readonly accountId: string;
    };

export interface AccountPickOptions {
  readonly title: string;
  readonly placeholder?: string;
  /** Adds "Add account…" and "Import…" at the end. */
  readonly includeActions?: boolean;
  /** Accounts that cannot be chosen (e.g. the source account of a conversation). */
  readonly exclude?: readonly string[];
  readonly filter?: (view: AccountView) => boolean;
  /** Shown instead of the picker when no account can be chosen. */
  readonly emptyMessage?: string;
}

function separator(label: string): AccountPickItem {
  return { label, kind: vscode.QuickPickItemKind.Separator };
}

function itemButtons(): readonly AccountItemButton[] {
  return [
    { iconPath: new vscode.ThemeIcon('verified'), tooltip: m.verifyButton(), action: 'verify' },
    { iconPath: new vscode.ThemeIcon('info'), tooltip: m.detailsButton(), action: 'details' },
  ];
}

function accountItem(
  ctx: CommandContext,
  view: AccountView,
  currentId: string | undefined,
): AccountPickItem {
  const health = accountHealthText(ctx, view);
  const folder = accountFolder(ctx, view);
  return {
    label: plain(view.record.label),
    description: view.record.id === currentId ? m.usedInThisWindow(health) : health,
    detail:
      view.record.configDir.kind === 'default' ? m.defaultFolder(plain(folder)) : plain(folder),
    iconPath: accountIcon(view.record.color),
    buttons: itemButtons(),
    choice: { kind: 'account', accountId: view.record.id },
  };
}

function actionItems(): readonly AccountPickItem[] {
  return [
    separator(m.actions()),
    {
      label: m.addAccountItem(),
      detail: m.addAccountDetail(),
      iconPath: new vscode.ThemeIcon('add'),
      choice: { kind: 'action', action: 'add' },
    },
    {
      label: m.importItem(),
      detail: m.importDetail(),
      iconPath: new vscode.ThemeIcon('folder-opened'),
      choice: { kind: 'action', action: 'import' },
    },
  ];
}

/** Account of the binding of this workspace (grouping hint only; failures are logged and ignored). */
async function boundAccountId(ctx: CommandContext): Promise<string | undefined> {
  try {
    const resolution = await ctx.services.bindings.resolve(ctx.services.workspace.describe());
    return resolution.status === 'bound' ? resolution.binding.accountId : undefined;
  } catch (error) {
    ctx.services.logger.warn('Workspace binding could not be resolved for the account picker', {
      code: error instanceof Error ? error.name : 'unknown',
    });
    return undefined;
  }
}

export function accountPickItems(
  ctx: CommandContext,
  views: readonly AccountView[],
  hints: {
    readonly boundId?: string;
    readonly currentId?: string;
    readonly includeActions: boolean;
  },
): readonly AccountPickItem[] {
  const bound = views.find((view) => view.record.id === hints.boundId);
  const others = views.filter((view) => view !== bound);
  return [
    ...(bound === undefined
      ? []
      : [separator(m.thisWorkspace()), accountItem(ctx, bound, hints.currentId)]),
    ...(others.length === 0
      ? []
      : [
          separator(m.accounts()),
          ...others.map((view) => accountItem(ctx, view, hints.currentId)),
        ]),
    ...(hints.includeActions ? actionItems() : []),
  ];
}

function showAccountQuickPick(
  items: readonly AccountPickItem[],
  options: AccountPickOptions,
  currentId: string | undefined,
): Promise<PickOutcome | undefined> {
  return new Promise((resolve) => {
    const quickPick = vscode.window.createQuickPick<AccountPickItem>();
    let settled = false;
    const finish = (outcome: PickOutcome | undefined): void => {
      if (settled) return;
      settled = true;
      resolve(outcome);
      quickPick.hide();
    };
    quickPick.title = options.title;
    quickPick.placeholder = options.placeholder ?? m.chooseAccount();
    quickPick.matchOnDescription = true;
    quickPick.matchOnDetail = true;
    quickPick.items = items;
    const current = items.find(
      (item) => item.choice?.kind === 'account' && item.choice.accountId === currentId,
    );
    if (current !== undefined) quickPick.activeItems = [current];
    quickPick.onDidAccept(() => {
      const choice = quickPick.selectedItems[0]?.choice;
      finish(choice === undefined ? undefined : { kind: 'choice', choice });
    });
    quickPick.onDidTriggerItemButton((event) => {
      const choice = event.item.choice;
      const action = (event.button as Partial<AccountItemButton>).action;
      if (choice?.kind === 'account' && action !== undefined) {
        finish({ kind: 'button', action, accountId: choice.accountId });
      }
    });
    quickPick.onDidHide(() => {
      finish(undefined);
      quickPick.dispose();
    });
    quickPick.show();
  });
}

async function resolveOutcome(
  ctx: CommandContext,
  outcome: PickOutcome | undefined,
  views: readonly AccountView[],
): Promise<AccountView | undefined> {
  if (outcome === undefined) return undefined;
  if (outcome.kind === 'button') {
    const command =
      outcome.action === 'verify' ? COMMANDS.accountsVerify : COMMANDS.accountsShowDetails;
    await vscode.commands.executeCommand(command, accountNode(outcome.accountId));
    return undefined;
  }
  const choice = outcome.choice;
  if (choice.kind === 'action') {
    await vscode.commands.executeCommand(
      choice.action === 'add' ? COMMANDS.accountsAdd : COMMANDS.accountsImport,
    );
    return undefined;
  }
  return (
    views.find((view) => view.record.id === choice.accountId) ??
    ctx.services.accounts.get(choice.accountId)
  );
}

/** Lets the user choose an account; undefined when dismissed or when an action/button ran instead. */
export async function pickAccount(
  ctx: CommandContext,
  options: AccountPickOptions,
): Promise<AccountView | undefined> {
  const views = (await ctx.services.accounts.list()).filter(
    (view) => !(options.exclude ?? []).includes(view.record.id) && (options.filter?.(view) ?? true),
  );
  if (views.length === 0 && options.includeActions !== true) {
    if (options.emptyMessage !== undefined) await notifyInfo(options.emptyMessage);
    else
      await notifyInfo(
        common.noAccounts(),
        commandAction(common.addAccount(), COMMANDS.accountsAdd),
        commandAction(common.importAccount(), COMMANDS.accountsImport),
      );
    return undefined;
  }
  const currentId = windowAccountId(ctx);
  const items = accountPickItems(ctx, views, {
    boundId: await boundAccountId(ctx),
    currentId,
    includeActions: options.includeActions === true,
  });
  return resolveOutcome(ctx, await showAccountQuickPick(items, options, currentId), views);
}

/**
 * The account named by the argument (an account node or `{ accountId }`, re-resolved through the registry;
 * AWM-CFG-006 when it no longer exists), otherwise the user's choice.
 */
export async function accountFromArgOrPick(
  ctx: CommandContext,
  arg: unknown,
  options: AccountPickOptions,
): Promise<AccountView | undefined> {
  const id = accountIdArg(arg);
  return id === undefined ? pickAccount(ctx, options) : ctx.services.accounts.get(id);
}

// ------------------------------------------------------------------------------------------------
// Small choices
// ------------------------------------------------------------------------------------------------

/** Colour or "No color"; undefined when dismissed. */
export async function pickColor(
  label: string,
  current: AccountColor | undefined,
): Promise<{ readonly color: AccountColor | undefined } | undefined> {
  const marker = m.currentColor();
  const items: Array<ValueItem<{ readonly color: AccountColor | undefined }>> = [
    ...ACCOUNT_COLORS.map((color) => ({
      label: colorName(color),
      iconPath: accountIcon(color),
      ...(color === current ? { description: marker } : {}),
      value: { color },
    })),
    {
      label: m.noColor(),
      iconPath: new vscode.ThemeIcon('circle-large-outline'),
      ...(current === undefined ? { description: marker } : {}),
      value: { color: undefined },
    },
  ];
  const choice = await pickValue(items, {
    title: m.colorTitle(plain(label)),
    placeHolder: m.colorPlaceholder(),
  });
  return choice?.value;
}

/** Sign-in method of `claude auth login`; undefined when dismissed. */
export async function pickLoginMethod(label: string): Promise<LoginMethod | undefined> {
  const items: Array<ValueItem<LoginMethod>> = [
    { label: m.methodClaudeAi(), detail: m.methodClaudeAiDetail(), value: 'claudeai' },
    { label: m.methodConsole(), detail: m.methodConsoleDetail(), value: 'console' },
    { label: m.methodSso(), detail: m.methodSsoDetail(), value: 'sso' },
  ];
  const choice = await pickValue(items, {
    title: m.methodTitle(plain(label)),
    placeHolder: m.methodPlaceholder(),
  });
  return choice?.value;
}
