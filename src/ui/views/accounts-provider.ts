/**
 * Accounts view (UX_GUIDELINES.md §2): one item per managed account. The description is the health text
 * of the DESIGN_SYSTEM state vocabulary ("verified · 2 hours ago", "signed out", …), the icon is the
 * state codicon tinted with the account colour (state is never conveyed by colour alone), and the
 * contextValue carries the flags the package.json menus match (default, signedOut, managed, verified,
 * mismatch). An empty list renders no items, so the manifest's viewsWelcome shows the empty state.
 */
import * as vscode from 'vscode';

import type { AccountHealth } from '../../domain/account';
import type { AccountView } from '../../modules/accounts/types';
import { CONTEXT_VALUES, contextValue } from '../../shared/ids';
import type { AppServices } from '../app-services';
import * as msg from '../messages/views';
import { TooltipBuilder, accountIcon, plainText, type TimeFormatter } from './format';
import type { AccountNode } from './nodes';
import { TreeProvider } from './tree-provider';

export type AccountsViewServices = Pick<
  AppServices,
  'accounts' | 'windowAccount' | 'platform' | 'logger'
>;

const HEALTH_STATES: Readonly<Record<AccountHealth, msg.AccountStateKind>> = {
  unknown: 'verification-required',
  verifying: 'checking',
  connected: 'verified',
  disconnected: 'signed-out',
  mismatch: 'mismatch',
  expired: 'expired',
  'missing-directory': 'folder-missing',
  'invalid-configuration': 'invalid-folder',
  'unsupported-auth': 'unsupported-auth',
  'env-override': 'env-override',
  error: 'error',
};

const STATE_ICONS: Readonly<Record<msg.AccountStateKind, string>> = {
  verified: 'pass',
  'verification-required': 'circle-large-outline',
  checking: 'sync~spin',
  'signing-in': 'sync~spin',
  'signed-out': 'sign-in',
  expired: 'history',
  mismatch: 'warning',
  'env-override': 'key',
  'unsupported-auth': 'circle-slash',
  'folder-missing': 'folder-library',
  'invalid-folder': 'error',
  error: 'error',
};

/** States in which signing in is the next step (inline "Sign in" action). */
const SIGNED_OUT_HEALTH: ReadonlySet<AccountHealth> = new Set<AccountHealth>([
  'disconnected',
  'expired',
]);

export function accountStateKind(view: AccountView): msg.AccountStateKind {
  if (view.verifying) return 'checking';
  if (view.authState === 'authenticating') return 'signing-in';
  return HEALTH_STATES[view.health];
}

export function accountStateIcon(kind: msg.AccountStateKind): string {
  return STATE_ICONS[kind];
}

/** contextValue flags matched by the package.json menus (`viewItem =~ /;flag/`). */
export function accountFlags(view: AccountView): string[] {
  return [
    view.isDefault ? 'default' : '',
    SIGNED_OUT_HEALTH.has(view.health) ? 'signedOut' : '',
    view.record.managedDirectory ? 'managed' : '',
    view.health === 'connected' ? 'verified' : '',
    view.health === 'mismatch' ? 'mismatch' : '',
  ];
}

export class AccountsProvider extends TreeProvider<AccountNode> {
  private views: ReadonlyMap<string, AccountView> = new Map();
  private nodes = new Map<string, AccountNode>();

  constructor(
    private readonly services: AccountsViewServices,
    private readonly time: TimeFormatter,
  ) {
    super(services.logger);
  }

  /** Loads the accounts now (e.g. before revealing one) and tells whether the id is listed. */
  async contains(accountId: string): Promise<boolean> {
    await this.rootNodes();
    return this.views.has(accountId);
  }

  /** The node object last rendered for the account (so TreeView.reveal finds the same element). */
  nodeFor(accountId: string): AccountNode {
    const existing = this.nodes.get(accountId);
    if (existing !== undefined) return existing;
    const node: AccountNode = { kind: 'account', accountId };
    this.nodes.set(accountId, node);
    return node;
  }

  getParent(): undefined {
    return undefined;
  }

  protected async rootNodes(): Promise<AccountNode[]> {
    const isLatest = this.beginRender();
    const accounts = await this.services.accounts.list();
    const nodes = accounts.map((view) => this.nodeFor(view.record.id));
    if (isLatest()) {
      this.views = new Map(accounts.map((view) => [view.record.id, view]));
      this.nodes = new Map(nodes.map((node) => [node.accountId, node]));
    }
    return nodes;
  }

  protected nodeId(node: AccountNode): string {
    return `account:${node.accountId}`;
  }

  protected treeItem(node: AccountNode): vscode.TreeItem {
    const view = this.views.get(node.accountId);
    if (view === undefined) {
      return new vscode.TreeItem(msg.unknownAccount(), vscode.TreeItemCollapsibleState.None);
    }
    return this.accountItem(view);
  }

  private accountItem(view: AccountView): vscode.TreeItem {
    const label = plainText(view.record.label);
    const kind = accountStateKind(view);
    const stateText = msg.accountStateText(kind, this.verifiedAgo(view, kind));
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    item.description = msg.accountDescription(stateText, view.isDefault);
    item.iconPath = accountIcon(accountStateIcon(kind), view.record.color);
    item.tooltip = this.tooltip(view, label, stateText);
    item.contextValue = contextValue(CONTEXT_VALUES.account, accountFlags(view));
    item.accessibilityInformation = {
      label: msg.accountAccessibility(label, stateText, view.isDefault),
    };
    return item;
  }

  private verifiedAgo(view: AccountView, kind: msg.AccountStateKind): string | undefined {
    return kind === 'verified' ? this.time.relativeTime(view.lastVerification?.at) : undefined;
  }

  private tooltip(view: AccountView, label: string, stateText: string): vscode.MarkdownString {
    const folder = this.services.platform.paths.toDisplayPath(view.configDirPath);
    const builder = new TooltipBuilder()
      .title(label)
      .line(stateText)
      .line(
        view.record.configDir.kind === 'default'
          ? msg.accountDefaultFolderLine(folder)
          : msg.folderLine(folder),
      )
      .line(this.verificationLine(view))
      .line(this.identityLine(view))
      .line(msg.accountWorkspacesLine(view.boundWorkspaceCount));
    if (view.isDefault) builder.line(msg.accountDefaultLine());
    if (this.services.windowAccount.state().selectedAccountId === view.record.id) {
      builder.line(msg.accountWindowLine());
    }
    if (view.record.managedDirectory) builder.line(msg.accountManagedLine());
    return builder.build();
  }

  private verificationLine(view: AccountView): string {
    const at = view.lastVerification?.at;
    const absolute = this.time.absoluteTime(at);
    const relative = this.time.relativeTime(at);
    return absolute === undefined || relative === undefined
      ? msg.accountNeverVerifiedLine()
      : msg.accountLastVerifiedLine(absolute, relative);
  }

  /** Identity is shown only when the user chose to remember it, and never when it is absent. */
  private identityLine(view: AccountView): string | undefined {
    if (!view.record.rememberIdentity) return undefined;
    const identity = view.identity ?? view.record.expectedIdentity;
    return identity === undefined ? undefined : msg.accountIdentityLine(identity);
  }
}
