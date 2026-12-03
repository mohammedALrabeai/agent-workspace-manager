import type { Disposable, Event } from '../../core/events';
import type { HistoryPolicyMode, ShareGrantRecord } from '../../domain/history';

export interface WorkspaceRef {
  readonly key: string;
  readonly path: string;
}

export interface EffectivePolicy {
  readonly mode: HistoryPolicyMode;
  readonly grant?: ShareGrantRecord;
}

export interface RetentionInfo {
  readonly accountId: string;
  /** Effective user-level cleanupPeriodDays when readable (allow-listed key only); undefined = default/unknown. */
  readonly cleanupPeriodDays?: number;
  readonly assumedDefault: boolean;
  readonly warning?: 'short' | 'unreadable';
}

/** Disposable: implementations subscribe to registry and settings events. */
export interface HistoryPolicyService extends Disposable {
  policyFor(workspace: WorkspaceRef): Promise<EffectivePolicy>;
  /** Per-project grant for explicitly selected accounts (callers obtained consent). */
  enableProjectSharing(
    workspace: WorkspaceRef,
    accountIds: readonly string[],
  ): Promise<ShareGrantRecord>;
  disableProjectSharing(workspace: WorkspaceRef): Promise<void>;
  /** Global grant (requires the advanced setting). */
  enableGlobalSharing(accountIds: readonly string[]): Promise<ShareGrantRecord>;
  disableGlobalSharing(): Promise<void>;
  /** May a session of `source` be shown to / imported into `target` for this workspace? */
  isCrossAccountAllowed(
    workspace: WorkspaceRef,
    sourceAccountId: string,
    targetAccountId: string,
  ): Promise<boolean>;
  /** Accounts whose sessions the Sessions view may list for this window. */
  visibleAccounts(
    workspace: WorkspaceRef | undefined,
    windowAccountId: string | undefined,
  ): Promise<readonly string[]>;
  retention(accountIds: readonly string[]): Promise<readonly RetentionInfo[]>;
  readonly onDidChange: Event<void>;
}
