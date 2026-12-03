/**
 * Common behaviour of the five tree providers: change events, informational message leaves, a report
 * of how many root items were rendered (view notices depend on it) and error containment. A failing
 * service never breaks a view: the failure is logged (redacted) and a message leaf is shown instead.
 */
import * as vscode from 'vscode';

import type { Logger } from '../../core/logger';
import { viewLoadFailed } from '../messages/views';
import type { MessageNode, TreeNode } from './nodes';

export type Awaitable<T> = T | Promise<T>;

/** Tree elements that are not message leaves. */
export type ContentNode = Exclude<TreeNode, MessageNode>;

export function isMessageNode(node: TreeNode): node is MessageNode {
  return node.kind === 'message';
}

export function messageItemId(messageId: string): string {
  return `message:${messageId}`;
}

interface MessageEntry {
  readonly text: string;
  readonly iconId: string;
}

/** Text of the informational leaves of one view, keyed by message id (nodes carry ids only). */
export class MessageCatalog {
  private readonly entries = new Map<string, MessageEntry>();

  node(messageId: string, text: string, iconId = 'info'): MessageNode {
    this.entries.set(messageId, { text, iconId });
    return { kind: 'message', messageId };
  }

  treeItem(node: MessageNode): vscode.TreeItem {
    const entry = this.entries.get(node.messageId);
    const text = entry?.text ?? '';
    const item = new vscode.TreeItem(text, vscode.TreeItemCollapsibleState.None);
    item.id = messageItemId(node.messageId);
    item.iconPath = new vscode.ThemeIcon(entry?.iconId ?? 'info');
    item.tooltip = text;
    return item;
  }
}

export abstract class TreeProvider<N extends ContentNode>
  implements vscode.TreeDataProvider<N | MessageNode>, vscode.Disposable
{
  private readonly changes = new vscode.EventEmitter<N | MessageNode | undefined>();
  private readonly renders = new vscode.EventEmitter<number>();
  readonly onDidChangeTreeData = this.changes.event;
  /** Fires with the number of root items after each root render. */
  readonly onDidRenderRoot = this.renders.event;
  protected readonly messages = new MessageCatalog();
  private rootRenders = 0;

  protected constructor(protected readonly logger: Logger) {}

  /** Re-renders the whole view. */
  refresh(): void {
    this.changes.fire(undefined);
  }

  async getChildren(element?: N | MessageNode): Promise<Array<N | MessageNode>> {
    if (element === undefined) {
      const roots = await this.load('root', () => this.rootNodes());
      this.renders.fire(roots.length);
      return roots;
    }
    if (isMessageNode(element)) return [];
    return this.load(this.nodeId(element), () => this.childNodes(element));
  }

  getTreeItem(node: N | MessageNode): vscode.TreeItem {
    if (isMessageNode(node)) return this.messages.treeItem(node);
    const item = this.treeItem(node);
    item.id = this.nodeId(node);
    return item;
  }

  dispose(): void {
    this.changes.dispose();
    this.renders.dispose();
  }

  /** Stable, view-unique TreeItem id (keeps selection and expansion across refreshes). */
  protected abstract nodeId(node: N): string;
  protected abstract rootNodes(): Awaitable<Array<N | MessageNode>>;
  protected abstract treeItem(node: N): vscode.TreeItem;

  protected childNodes(_node: N): Awaitable<Array<N | MessageNode>> {
    return [];
  }

  /**
   * Marks the start of a root render. The returned check tells whether it is still the newest one, so
   * a slower, older render never replaces the data of a newer one.
   */
  protected beginRender(): () => boolean {
    const render = ++this.rootRenders;
    return () => render === this.rootRenders;
  }

  private async load(
    scope: string,
    read: () => Awaitable<Array<N | MessageNode>>,
  ): Promise<Array<N | MessageNode>> {
    try {
      return await read();
    } catch (error) {
      this.logger.error('A view could not be loaded', error, { scope });
      return [this.messages.node(`load-failed:${scope}`, viewLoadFailed(), 'warning')];
    }
  }
}
