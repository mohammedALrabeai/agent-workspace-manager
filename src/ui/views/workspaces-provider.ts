/**
 * Workspaces view (UX_GUIDELINES.md §2): a "This workspace" group with the binding of the window's
 * workspace (or a message explaining why there is none) and an "All assignments" group with every
 * binding. Binding items carry the contextValue flags matched by the package.json menus: current,
 * missing (folder gone → Relink) and accountMissing.
 *
 * An empty window without any assignment renders no items, so the manifest's viewsWelcome ("Open a
 * folder or workspace…") is shown instead.
 */
import * as vscode from 'vscode';

import type { AccountColor } from '../../domain/account';
import type { BindingResolution, WorkspaceDescriptor } from '../../domain/workspace';
import type { WorkspaceBindingView } from '../../modules/workspaces/types';
import { CONTEXT_VALUES, contextValue } from '../../shared/ids';
import type { AppServices } from '../app-services';
import * as msg from '../messages/views';
import { TooltipBuilder, accountIcon, plainText, type TimeFormatter } from './format';
import type { BindingGroupNode, BindingNode, MessageNode } from './nodes';
import { TreeProvider } from './tree-provider';

export type WorkspacesViewServices = Pick<
  AppServices,
  'bindings' | 'accounts' | 'workspace' | 'platform' | 'logger'
>;

type WorkspacesNode = BindingGroupNode | BindingNode;
type Group = BindingGroupNode['group'];

interface AccountFacts {
  readonly labels: ReadonlyMap<string, string>;
  readonly colors: ReadonlyMap<string, AccountColor>;
}

interface WorkspacesSnapshot {
  readonly descriptor: WorkspaceDescriptor;
  readonly views: ReadonlyMap<string, WorkspaceBindingView>;
  readonly resolution: BindingResolution;
  readonly colors: ReadonlyMap<string, AccountColor>;
}

/** contextValue flags matched by the package.json menus (`viewItem =~ /;flag/`). */
export function bindingFlags(view: WorkspaceBindingView): string[] {
  return [
    view.isCurrent ? 'current' : '',
    view.pathExists ? '' : 'missing',
    view.accountMissing ? 'accountMissing' : '',
  ];
}

/**
 * The binding the window's workspace resolves to, when the listing does not contain it (it changed
 * between the two reads): built from the resolution so the "This workspace" group never lies.
 */
function currentBindingView(
  resolution: BindingResolution,
  listed: ReadonlyMap<string, WorkspaceBindingView>,
  labels: ReadonlyMap<string, string>,
): WorkspaceBindingView | undefined {
  if (resolution.status !== 'bound' && resolution.status !== 'account-unavailable')
    return undefined;
  if (listed.has(resolution.binding.id)) return undefined;
  const accountLabel = labels.get(resolution.binding.accountId);
  return {
    record: resolution.binding,
    ...(accountLabel === undefined ? {} : { accountLabel }),
    accountMissing: resolution.status === 'account-unavailable',
    pathExists: true,
    isCurrent: true,
    otherWindows: 0,
  };
}

export class WorkspacesProvider extends TreeProvider<WorkspacesNode> {
  private readonly groups: Readonly<Record<Group, BindingGroupNode>> = {
    current: { kind: 'binding-group', group: 'current' },
    all: { kind: 'binding-group', group: 'all' },
  };
  /** Group of each rendered binding node (the same binding can appear in both groups). */
  private readonly parents = new WeakMap<BindingNode, Group>();
  private snapshot: WorkspacesSnapshot | undefined;

  constructor(
    private readonly services: WorkspacesViewServices,
    private readonly time: TimeFormatter,
  ) {
    super(services.logger);
  }

  getParent(node: WorkspacesNode | MessageNode): BindingGroupNode | undefined {
    if (node.kind !== 'binding') return undefined;
    const group = this.parents.get(node);
    return group === undefined ? undefined : this.groups[group];
  }

  protected async rootNodes(): Promise<WorkspacesNode[]> {
    const isLatest = this.beginRender();
    const descriptor = this.services.workspace.describe();
    const [views, resolution, accounts] = await Promise.all([
      this.services.bindings.list(descriptor),
      this.services.bindings.resolve(descriptor),
      this.accountFacts(),
    ]);
    const byId = new Map(views.map((view) => [view.record.id, view]));
    const current = currentBindingView(resolution, byId, accounts.labels);
    if (current !== undefined) byId.set(current.record.id, current);
    if (isLatest()) {
      this.snapshot = { descriptor, views: byId, resolution, colors: accounts.colors };
    }
    if (descriptor.kind === 'empty' && byId.size === 0) return [];
    return [this.groups.current, this.groups.all];
  }

  protected override childNodes(node: WorkspacesNode): Array<WorkspacesNode | MessageNode> {
    const snapshot = this.snapshot;
    if (node.kind !== 'binding-group' || snapshot === undefined) return [];
    return node.group === 'current' ? this.currentChildren(snapshot) : this.allChildren(snapshot);
  }

  protected nodeId(node: WorkspacesNode): string {
    if (node.kind === 'binding-group') return `group:${node.group}`;
    return `binding:${this.parents.get(node) ?? 'all'}:${node.bindingId}`;
  }

  protected treeItem(node: WorkspacesNode): vscode.TreeItem {
    if (node.kind === 'binding-group') return this.groupItem(node.group);
    const view = this.snapshot?.views.get(node.bindingId);
    if (view === undefined) {
      return new vscode.TreeItem(msg.bindingUnavailable(), vscode.TreeItemCollapsibleState.None);
    }
    return this.bindingItem(view, this.parents.get(node) === 'current');
  }

  /** Labels and colours of the accounts; the view still renders (uncoloured) when they fail. */
  private async accountFacts(): Promise<AccountFacts> {
    const labels = new Map<string, string>();
    const colors = new Map<string, AccountColor>();
    try {
      for (const view of await this.services.accounts.list()) {
        labels.set(view.record.id, view.record.label);
        if (view.record.color !== undefined) colors.set(view.record.id, view.record.color);
      }
    } catch (error) {
      this.logger.error('Accounts are not available for the workspaces view', error);
    }
    return { labels, colors };
  }

  private currentChildren(snapshot: WorkspacesSnapshot): Array<BindingNode | MessageNode> {
    const { resolution } = snapshot;
    switch (resolution.status) {
      case 'bound':
      case 'account-unavailable':
        return [this.bindingNode(resolution.binding.id, 'current')];
      case 'unbound':
        return [this.messages.node('current.unassigned', msg.workspaceUnassigned())];
      case 'possibly-moved':
        return [
          this.messages.node('current.possibly-moved', msg.workspacePossiblyMoved(), 'warning'),
        ];
      case 'not-bindable':
        return [this.notBindableMessage(resolution.reason)];
    }
  }

  private notBindableMessage(
    reason: Extract<BindingResolution, { status: 'not-bindable' }>['reason'],
  ): MessageNode {
    switch (reason) {
      case 'empty-window':
        return this.messages.node('current.empty-window', msg.workspaceEmptyWindow());
      case 'untitled-multi-root':
        return this.messages.node('current.untitled', msg.workspaceUntitled());
      case 'non-file':
        return this.messages.node('current.non-file', msg.workspaceNonFile());
    }
  }

  private allChildren(snapshot: WorkspacesSnapshot): BindingNode[] {
    return [...snapshot.views.values()]
      .sort((a, b) => a.record.displayName.localeCompare(b.record.displayName))
      .map((view) => this.bindingNode(view.record.id, 'all'));
  }

  private bindingNode(bindingId: string, group: Group): BindingNode {
    const node: BindingNode = { kind: 'binding', bindingId };
    this.parents.set(node, group);
    return node;
  }

  private groupItem(group: Group): vscode.TreeItem {
    if (group === 'current') {
      const item = new vscode.TreeItem(
        msg.workspaceGroupCurrent(),
        vscode.TreeItemCollapsibleState.Expanded,
      );
      const name = this.snapshot?.descriptor.name;
      if (name !== undefined) item.description = plainText(name);
      item.iconPath = new vscode.ThemeIcon('window');
      item.contextValue = contextValue(CONTEXT_VALUES.group, ['current']);
      return item;
    }
    const emptyWindow = this.snapshot?.descriptor.kind === 'empty';
    const item = new vscode.TreeItem(
      msg.workspaceGroupAll(),
      emptyWindow
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed,
    );
    item.description = String(this.snapshot?.views.size ?? 0);
    item.iconPath = new vscode.ThemeIcon('list-flat');
    item.contextValue = contextValue(CONTEXT_VALUES.group, ['all']);
    return item;
  }

  private bindingItem(view: WorkspaceBindingView, inCurrentGroup: boolean): vscode.TreeItem {
    const name = plainText(view.record.displayName);
    const accountLabel = view.accountMissing
      ? undefined
      : plainText(view.accountLabel ?? msg.unknownAccount());
    const item = new vscode.TreeItem(name, vscode.TreeItemCollapsibleState.None);
    item.description = msg.bindingDescription(accountLabel, view.pathExists);
    item.iconPath =
      accountLabel === undefined || !view.pathExists
        ? new vscode.ThemeIcon('warning')
        : accountIcon('root-folder', this.snapshot?.colors.get(view.record.accountId));
    item.tooltip = this.tooltip(view, name, accountLabel, inCurrentGroup);
    item.contextValue = contextValue(CONTEXT_VALUES.binding, bindingFlags(view));
    item.accessibilityInformation = {
      label: msg.bindingAccessibility(name, accountLabel, view.pathExists),
    };
    return item;
  }

  private tooltip(
    view: WorkspaceBindingView,
    name: string,
    accountLabel: string | undefined,
    inCurrentGroup: boolean,
  ): vscode.MarkdownString {
    const builder = new TooltipBuilder()
      .title(name)
      .line(msg.folderLine(this.services.platform.paths.toDisplayPath(view.record.path)))
      .line(
        accountLabel === undefined
          ? msg.bindingAccountMissingLine()
          : msg.bindingAccountLine(accountLabel),
      );
    if (!view.pathExists) builder.line(msg.bindingFolderMissingLine());
    if (view.record.applyToWorktrees) builder.line(msg.bindingWorktreesLine());
    if (view.otherWindows > 0) builder.line(msg.bindingOtherWindowsLine(view.otherWindows));
    const lastSeen = this.time.absoluteTime(view.record.lastSeenAt);
    if (lastSeen !== undefined) builder.line(msg.bindingLastSeenLine(lastSeen));
    if (view.isCurrent) builder.line(msg.bindingCurrentLine());
    if (inCurrentGroup && this.inheritedByWorktree()) builder.line(msg.bindingInheritedLine());
    return builder.build();
  }

  private inheritedByWorktree(): boolean {
    const resolution = this.snapshot?.resolution;
    return resolution?.status === 'bound' && resolution.via === 'worktree';
  }
}
