/**
 * Sessions view (UX_GUIDELINES.md §2, HISTORY_SHARING_SPECIFICATION.md §1): one group per account
 * whose sessions this window may see (the window account first; other accounts only through a history
 * sharing grant), each listing that account's sessions of this workspace, newest first.
 *
 * Listings are cached per refresh (the catalog reads transcript heads/tails; re-rendering for a label
 * change must not re-read them). Session items carry ids only; their contextValue flags (foreign,
 * restricted, unhealthy) drive the package.json menus, and the state is repeated in text.
 */
import * as vscode from 'vscode';

import type { SessionSummary } from '../../domain/session';
import type { WorkspaceDescriptor } from '../../domain/workspace';
import type { AccountView } from '../../modules/accounts/types';
import type { WorkspaceRef } from '../../modules/history/types';
import type { SessionListResult } from '../../modules/sessions/types';
import { CONTEXT_VALUES, contextValue } from '../../shared/ids';
import type { AppServices } from '../app-services';
import * as msg from '../messages/views';
import { TooltipBuilder, accountIcon, plainText, shortId, type TimeFormatter } from './format';
import type { MessageNode, SessionGroupNode, SessionNode } from './nodes';
import type { SessionFilterStore } from './session-filter';
import { TreeProvider } from './tree-provider';

export type SessionsViewServices = Pick<
  AppServices,
  | 'sessions'
  | 'history'
  | 'bindings'
  | 'windowAccount'
  | 'accounts'
  | 'workspace'
  | 'platform'
  | 'settings'
  | 'logger'
>;

type SessionsNode = SessionGroupNode | SessionNode;

type Listing = { readonly ok: true; readonly result: SessionListResult } | { readonly ok: false };

interface SessionsSnapshot {
  /** Canonical workspace folders (matched against the recorded session cwd). */
  readonly folders: readonly string[];
  readonly windowAccountId: string;
  readonly accounts: ReadonlyMap<string, AccountView>;
  readonly text?: string;
  readonly showPreviews: boolean;
  readonly limit: number;
  /** Listing of each shown account (settled before the groups are rendered). */
  readonly listings: ReadonlyMap<string, Listing>;
}

/** Title, else the first prompt (only with previews enabled), else the start of the session id. */
export function sessionLabel(summary: SessionSummary, showPreviews: boolean): string {
  const title = summary.title === undefined ? '' : plainText(summary.title);
  if (title !== '') return title;
  const preview = showPreviews && summary.preview !== undefined ? plainText(summary.preview) : '';
  return preview !== '' ? preview : shortId(summary.sessionId);
}

function ownerOf(summary: SessionSummary): object | undefined {
  if (!('owner' in summary)) return undefined;
  const owner: unknown = summary.owner;
  return typeof owner === 'object' && owner !== null ? owner : undefined;
}

/**
 * Restricted sessions (non-empty `owner.restricted`, e.g. ["ldr"]) are never continued in or copied to
 * another account. Read defensively: summaries without owner facts count as not restricted, while any
 * non-empty marker list counts as restricted whatever its content (fail closed).
 */
export function isRestricted(summary: SessionSummary): boolean {
  const owner = ownerOf(summary);
  if (owner === undefined || !('restricted' in owner)) return false;
  const markers: unknown = owner.restricted;
  return Array.isArray(markers) && markers.length > 0;
}

function ownerOrganizationId(summary: SessionSummary): string | undefined {
  const owner = ownerOf(summary);
  if (owner === undefined || !('organizationUuid' in owner)) return undefined;
  const id: unknown = owner.organizationUuid;
  return typeof id === 'string' && id.trim() !== '' ? id.trim() : undefined;
}

/** contextValue flags matched by the package.json menus (`viewItem =~ /;flag/`). */
export function sessionFlags(
  summary: SessionSummary,
  accountId: string,
  windowAccountId: string,
): string[] {
  return [
    accountId === windowAccountId ? '' : 'foreign',
    isRestricted(summary) ? 'restricted' : '',
    summary.health === 'ok' ? '' : 'unhealthy',
  ];
}

/** DESIGN_SYSTEM iconography; the same facts are always repeated in the description/tooltip. */
export function sessionIconId(unhealthy: boolean, restricted: boolean, foreign: boolean): string {
  if (unhealthy) return 'warning';
  if (restricted) return 'lock';
  return foreign ? 'arrow-swap' : 'comment-discussion';
}

function modifiedTime(summary: SessionSummary): number {
  const time = Date.parse(summary.modifiedAt);
  return Number.isNaN(time) ? 0 : time;
}

/** Newest first; one entry per session id (the same id can sit in two project folders). */
function newestDistinct(sessions: readonly SessionSummary[]): SessionSummary[] {
  const seen = new Set<string>();
  return [...sessions]
    .sort((a, b) => modifiedTime(b) - modifiedTime(a))
    .filter((summary) => {
      if (seen.has(summary.sessionId)) return false;
      seen.add(summary.sessionId);
      return true;
    });
}

function summaryKey(accountId: string, sessionId: string): string {
  return `${accountId}/${sessionId}`;
}

export class SessionsProvider extends TreeProvider<SessionsNode> {
  private snapshot: SessionsSnapshot | undefined;
  private readonly cache = new Map<string, Promise<Listing>>();
  private groups = new Map<string, SessionGroupNode>();
  private readonly summaries = new Map<string, SessionSummary>();

  constructor(
    private readonly services: SessionsViewServices,
    private readonly filter: Pick<SessionFilterStore, 'get'>,
    private readonly time: TimeFormatter,
  ) {
    super(services.logger);
  }

  /** Drops the cached listings and re-renders. */
  override refresh(): void {
    this.cache.clear();
    this.summaries.clear();
    super.refresh();
  }

  /** Re-renders with the cached listings (labels, colours or relative times changed). */
  rerender(): void {
    super.refresh();
  }

  getParent(node: SessionsNode | MessageNode): SessionGroupNode | undefined {
    return node.kind === 'session' ? this.groups.get(node.accountId) : undefined;
  }

  protected async rootNodes(): Promise<Array<SessionsNode | MessageNode>> {
    const isLatest = this.beginRender();
    const descriptor = this.services.workspace.describe();
    if (descriptor.kind === 'empty') return [];
    if (descriptor.folders.length === 0) {
      return [this.messages.node('no-workspace', msg.sessionsNoWorkspace())];
    }
    const windowAccountId = this.services.windowAccount.state().selectedAccountId;
    if (windowAccountId === undefined) {
      return [this.messages.node('no-window-account', msg.sessionsNoWindowAccount())];
    }
    const filter = this.filter.get();
    const [folders, visible, accounts] = await Promise.all([
      this.canonicalFolders(descriptor.folders),
      this.visibleAccounts(descriptor, windowAccountId),
      this.accountViews(),
    ]);
    const accountIds = filter.accountIds
      ? visible.filter((id) => filter.accountIds?.includes(id))
      : visible;
    if (accountIds.length === 0) {
      return [this.messages.node('filter-no-accounts', msg.sessionsNoAccountMatchesFilter())];
    }
    const settings = this.services.settings.current();
    const query = { folders, windowAccountId, text: filter.text };
    const listings = await Promise.all(
      accountIds.map(async (id) => [id, await this.listing(query, id)] as const),
    );
    const groups = new Map<string, SessionGroupNode>(
      accountIds.map((accountId) => [accountId, { kind: 'session-group', accountId }]),
    );
    if (isLatest()) {
      this.snapshot = {
        ...query,
        accounts,
        showPreviews: settings.showPreviews,
        limit: settings.maxSessionsPerAccount,
        listings: new Map(listings),
      };
      this.groups = groups;
    }
    return [...groups.values()];
  }

  protected override childNodes(node: SessionsNode): Array<SessionsNode | MessageNode> {
    const snapshot = this.snapshot;
    if (node.kind !== 'session-group' || snapshot === undefined) return [];
    const listing = snapshot.listings.get(node.accountId);
    if (listing === undefined || !listing.ok) {
      return [
        this.messages.node(`list-failed:${node.accountId}`, msg.sessionsListFailed(), 'warning'),
      ];
    }
    const sessions = newestDistinct(listing.result.sessions).map((summary) =>
      this.sessionNode(node.accountId, summary),
    );
    return [...sessions, ...this.notes(node.accountId, listing.result, sessions.length, snapshot)];
  }

  protected nodeId(node: SessionsNode): string {
    return node.kind === 'session-group'
      ? `session-group:${node.accountId}`
      : `session:${node.accountId}:${node.sessionId}`;
  }

  protected treeItem(node: SessionsNode): vscode.TreeItem {
    return node.kind === 'session-group' ? this.groupItem(node) : this.sessionItem(node);
  }

  // ----------------------------------------------------------------------------------------------
  // Loading
  // ----------------------------------------------------------------------------------------------

  private async canonicalFolders(folders: readonly string[]): Promise<string[]> {
    return Promise.all(
      folders.map(async (folder) => {
        try {
          return await this.services.platform.paths.canonicalize(folder);
        } catch {
          return folder;
        }
      }),
    );
  }

  /** The window account first; others only when the history policy shares them (never on errors). */
  private async visibleAccounts(
    descriptor: WorkspaceDescriptor,
    windowAccountId: string,
  ): Promise<string[]> {
    try {
      const identity = await this.services.bindings.identify(descriptor);
      const workspace: WorkspaceRef | undefined = identity.bindable
        ? { key: identity.key, path: identity.path }
        : undefined;
      const visible = await this.services.history.visibleAccounts(workspace, windowAccountId);
      return [...new Set([windowAccountId, ...visible])];
    } catch (error) {
      this.logger.error('The history policy is not available; only own sessions are shown', error);
      return [windowAccountId];
    }
  }

  private async accountViews(): Promise<ReadonlyMap<string, AccountView>> {
    try {
      const accounts = await this.services.accounts.list();
      return new Map(accounts.map((view) => [view.record.id, view]));
    } catch (error) {
      this.logger.error('Accounts are not available for the sessions view', error);
      return new Map();
    }
  }

  private listing(
    query: Pick<SessionsSnapshot, 'folders' | 'windowAccountId' | 'text'>,
    accountId: string,
  ): Promise<Listing> {
    const key = JSON.stringify([accountId, query.windowAccountId, query.text ?? '', query.folders]);
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const pending = this.services.sessions
      .list({
        workspaceFolders: query.folders,
        accountIds: [accountId],
        windowAccountId: query.windowAccountId,
        includeUnhealthy: true,
        ...(query.text === undefined ? {} : { text: query.text }),
      })
      .then(
        (result): Listing => ({ ok: true, result }),
        (error: unknown): Listing => {
          this.logger.error('Sessions could not be listed', error, { accountId });
          return { ok: false };
        },
      );
    this.cache.set(key, pending);
    return pending;
  }

  private sessionNode(accountId: string, summary: SessionSummary): SessionNode {
    this.summaries.set(summaryKey(accountId, summary.sessionId), summary);
    return { kind: 'session', accountId, sessionId: summary.sessionId };
  }

  private notes(
    accountId: string,
    result: SessionListResult,
    shown: number,
    snapshot: SessionsSnapshot,
  ): MessageNode[] {
    const notes: MessageNode[] = [];
    if (shown === 0) {
      notes.push(
        this.messages.node(
          `empty:${accountId}`,
          snapshot.text === undefined ? msg.sessionsEmpty() : msg.sessionsNoMatch(),
        ),
      );
    }
    if (result.truncated) {
      notes.push(
        this.messages.node(`truncated:${accountId}`, msg.sessionsTruncated(snapshot.limit)),
      );
    }
    if (result.collisions.length > 0) {
      notes.push(
        this.messages.node(`collisions:${accountId}`, msg.sessionsCollisions(), 'warning'),
      );
    }
    if (result.anomalies.length > 0) {
      notes.push(this.messages.node(`anomalies:${accountId}`, msg.sessionsAnomalies(), 'warning'));
    }
    return notes;
  }

  // ----------------------------------------------------------------------------------------------
  // Items
  // ----------------------------------------------------------------------------------------------

  private accountLabel(accountId: string): string {
    return plainText(this.snapshot?.accounts.get(accountId)?.record.label ?? msg.unknownAccount());
  }

  private groupItem(node: SessionGroupNode): vscode.TreeItem {
    const label = this.accountLabel(node.accountId);
    const isWindowAccount = node.accountId === this.snapshot?.windowAccountId;
    const item = new vscode.TreeItem(
      label,
      isWindowAccount
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed,
    );
    const listing = this.snapshot?.listings.get(node.accountId);
    const countText =
      listing?.ok === true
        ? msg.sessionCount(
            listing.result.countsByAccount[node.accountId] ?? listing.result.sessions.length,
          )
        : undefined;
    item.description = countText;
    item.iconPath = accountIcon(
      'account',
      this.snapshot?.accounts.get(node.accountId)?.record.color,
    );
    item.tooltip = msg.sessionGroupTooltip(label, isWindowAccount);
    item.contextValue = contextValue(CONTEXT_VALUES.group, [
      'sessions',
      isWindowAccount ? 'window' : 'shared',
    ]);
    item.accessibilityInformation = {
      label: msg.sessionGroupAccessibility(label, countText, isWindowAccount),
    };
    return item;
  }

  private sessionItem(node: SessionNode): vscode.TreeItem {
    const summary = this.summaries.get(summaryKey(node.accountId, node.sessionId));
    const snapshot = this.snapshot;
    if (summary === undefined || snapshot === undefined) {
      return new vscode.TreeItem(shortId(node.sessionId), vscode.TreeItemCollapsibleState.None);
    }
    const label = sessionLabel(summary, snapshot.showPreviews);
    const foreign = node.accountId !== snapshot.windowAccountId;
    const restricted = isRestricted(summary);
    const healthText = summary.health === 'ok' ? undefined : msg.sessionHealthText(summary.health);
    const modifiedAgo = this.time.relativeTime(summary.modifiedAt);
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    item.description = msg.joinFacts([
      healthText ?? '',
      modifiedAgo ?? '',
      summary.gitBranch === undefined ? '' : plainText(summary.gitBranch),
    ]);
    item.iconPath = new vscode.ThemeIcon(
      sessionIconId(healthText !== undefined, restricted, foreign),
    );
    item.tooltip = this.sessionTooltip(summary, node.accountId, label, snapshot);
    item.contextValue = contextValue(
      CONTEXT_VALUES.session,
      sessionFlags(summary, node.accountId, snapshot.windowAccountId),
    );
    const accountLabel = this.accountLabel(node.accountId);
    item.accessibilityInformation = {
      label: msg.joinSentences([
        msg.sessionAccessibility(label, modifiedAgo),
        foreign ? msg.sessionSharedSentence(accountLabel) : '',
        restricted ? msg.sessionRestrictedSentence() : '',
        healthText === undefined ? '' : msg.sessionUnhealthySentence(healthText),
      ]),
    };
    return item;
  }

  private sessionTooltip(
    summary: SessionSummary,
    accountId: string,
    label: string,
    snapshot: SessionsSnapshot,
  ): vscode.MarkdownString {
    const accountLabel = this.accountLabel(accountId);
    const builder = new TooltipBuilder()
      .title(label)
      .line(
        accountId === snapshot.windowAccountId
          ? msg.sessionAccountLine(accountLabel)
          : msg.sessionSharedLine(accountLabel),
      );
    const created = this.time.absoluteTime(summary.createdAt);
    if (created !== undefined) builder.line(msg.sessionCreatedLine(created));
    const modified = this.time.absoluteTime(summary.modifiedAt);
    const modifiedAgo = this.time.relativeTime(summary.modifiedAt);
    if (modified !== undefined && modifiedAgo !== undefined) {
      builder.line(msg.sessionModifiedLine(modified, modifiedAgo));
    }
    if (summary.cwd !== undefined) {
      builder.line(msg.folderLine(this.services.platform.paths.toDisplayPath(summary.cwd)));
    }
    if (summary.gitBranch !== undefined) builder.line(msg.sessionBranchLine(summary.gitBranch));
    if (summary.cliVersion !== undefined) {
      builder.line(msg.sessionCliVersionLine(summary.cliVersion));
    }
    const organization = this.organizationName(summary, snapshot);
    if (organization !== undefined) builder.line(msg.sessionOrganizationLine(organization));
    if (isRestricted(summary)) builder.line(msg.sessionRestrictedLine());
    if (summary.health !== 'ok') {
      builder.line(msg.sessionHealthLine(msg.sessionHealthText(summary.health)));
    }
    if (snapshot.showPreviews && summary.preview !== undefined && summary.title !== undefined) {
      builder.line(msg.sessionPreviewLine(summary.preview));
    }
    return builder.line(msg.sessionIdLine(summary.sessionId)).build();
  }

  /** The organization name known from an account's identity, else the organization id. */
  private organizationName(
    summary: SessionSummary,
    snapshot: SessionsSnapshot,
  ): string | undefined {
    const organizationId = ownerOrganizationId(summary);
    if (organizationId === undefined) return undefined;
    for (const view of snapshot.accounts.values()) {
      const identity = view.identity ?? view.record.expectedIdentity;
      if (identity?.orgId === organizationId && identity.orgName !== undefined) {
        return identity.orgName;
      }
    }
    return organizationId;
  }
}
