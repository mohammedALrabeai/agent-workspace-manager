/**
 * HistoryPolicyService backed by the machine-wide registry (ADR-0003, ADR-0011,
 * HISTORY_SHARING_SPECIFICATION.md §1). No links and no shared folders: a grant only allows a read-only,
 * cross-account VIEW of sessions plus explicit, consented imports (done by the sessions module).
 *
 *  - isolated (default): every account sees only its own conversations.
 *  - per-project: one grant per workspace key names the accounts that may see each other's conversations
 *    of that workspace.
 *  - global (advanced): one grant for all projects. It applies only while the User setting
 *    `agentWorkspaceManager.history.enableGlobalSharing` is on (the settings module ignores workspace
 *    values, so a repository cannot switch it on); while it is off a stored global grant is kept but has
 *    no effect.
 * The per-project grant of a workspace takes precedence over the global grant. Accounts removed from the
 * manager are left out of grants when they are read; grants are never rewritten or deleted silently
 * (./grants).
 *
 * Callers own consent and trust: enable* run only after the consent dialog naming the accounts, and only in
 * a trusted workspace (TrustGuard 'share-history'). Revoking is always possible, even while global sharing
 * is switched off. onDidChange fires once per change of the grants or of the existence of the accounts
 * they name, whether made in this window or in another one (registry events), and when the global-sharing
 * setting is toggled. Until the service has seen a first registry document it cannot tell what changed, so
 * the first registry event it receives always fires (better one event too many than a stale view).
 *
 * Errors (always AwmError): AWM-VAL-001 invalid input, AWM-CFG-006 account not in the manager, AWM-CMP-006
 * global sharing switched off. Registry failures keep the store's code (e.g. AWM-CFG-004 read-only registry,
 * AWM-CONC-002 lock timeout); anything else thrown by a dependency is mapped by toAwmError (errno codes to
 * their AWM codes, everything else to AWM-INT-001).
 */
import type { ClaudeLayout } from '../../adapters/claude/types';
import { AwmError, toAwmError } from '../../core/errors';
import { DisposableStore, Emitter, type Disposable, type Event } from '../../core/events';
import type { Logger } from '../../core/logger';
import type { ShareGrantRecord } from '../../domain/history';
import type { RegistryDocument, RegistryMutation } from '../../domain/registry';
import type { RegistryStore } from '../../infrastructure/storage/types';
import type { Clock, IdGenerator } from '../../shared/clock';
import { PREFIX, SETTINGS } from '../../shared/ids';
import type { AccountService } from '../accounts/types';
import type { ExtensionSettings, ExtensionSettingsSnapshot } from '../settings/types';
import {
  grantIncludesBoth,
  policySignature,
  resolvePolicy,
  withGlobalGrant,
  withProjectGrant,
  withoutGlobalGrant,
  withoutProjectGrant,
  type GrantChange,
  type GrantRemoval,
  type GrantUpsert,
} from './grants';
import {
  requireAccountId,
  requireAccountSelection,
  requireWorkspaceKey,
  requireWorkspaceRef,
} from './inputs';
import { AccountRetentionReader } from './retention';
import type { EffectivePolicy, HistoryPolicyService, RetentionInfo, WorkspaceRef } from './types';

/** Full key of the advanced setting that allows global sharing (named in AWM-CMP-006 details). */
export const GLOBAL_SHARING_SETTING = `${PREFIX}.${SETTINGS.historyEnableGlobalSharing}`;

export interface HistoryPolicyServiceDeps {
  readonly registry: RegistryStore;
  /** Used for retention only: resolves the folder whose settings.json holds an account's retention. */
  readonly accounts: Pick<AccountService, 'get'>;
  /** Used for retention only: the allow-listed `cleanupPeriodDays` reader. */
  readonly layout: Pick<ClaudeLayout, 'readCleanupPeriodDays'>;
  readonly settings: ExtensionSettings;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

type SharedMode = ShareGrantRecord['mode'];

/** Runs a dependency call so that whatever it throws or rejects with leaves this module as an AwmError. */
async function asAwmError<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toAwmError(error);
  }
}

/** Uuids are compared case-insensitively (the registry stores them in lower case). */
function sameId(first: string, second: string): boolean {
  return first.toLowerCase() === second.toLowerCase();
}

export class RegistryHistoryPolicyService implements HistoryPolicyService, Disposable {
  private readonly emitter = new Emitter<void>();
  readonly onDidChange: Event<void> = this.emitter.event;
  private readonly logger: Logger;
  private readonly retentionReader: AccountRetentionReader;
  private readonly subscriptions = new DisposableStore();
  /** Policy signature of the latest registry document seen (undefined until one was seen). */
  private signature: string | undefined;
  /** Latest value of the global-sharing setting seen (change detection only). */
  private globalSharingSetting: boolean;

  constructor(private readonly deps: HistoryPolicyServiceDeps) {
    this.logger = deps.logger.child('history');
    this.retentionReader = new AccountRetentionReader({
      accounts: deps.accounts,
      layout: deps.layout,
      logger: this.logger,
    });
    this.globalSharingSetting = this.globalSharingEnabled();
    // Grants and accounts also change in other windows (shared registry).
    this.subscriptions.add(deps.registry.onDidChange((doc) => this.observe(doc)));
    this.subscriptions.add(deps.settings.onDidChange((snapshot) => this.observeSettings(snapshot)));
  }

  // ----------------------------------------------------------------------------------------------
  // Queries
  // ----------------------------------------------------------------------------------------------

  /**
   * Mode and grant that apply to the workspace. The grant lists only accounts that still exist; after
   * accounts were removed it may list fewer than two and then shares nothing until it is changed or
   * stopped (it still takes precedence over the global grant).
   */
  async policyFor(workspace: WorkspaceRef): Promise<EffectivePolicy> {
    const key = requireWorkspaceKey(workspace);
    return resolvePolicy(await this.document(), key, this.globalSharingEnabled());
  }

  /**
   * True only when the grant that applies to the workspace (its per-project grant, else the global grant
   * while enabled) lists both accounts and both still exist; never for the same account.
   */
  async isCrossAccountAllowed(
    workspace: WorkspaceRef,
    sourceAccountId: string,
    targetAccountId: string,
  ): Promise<boolean> {
    const key = requireWorkspaceKey(workspace);
    const source = requireAccountId(sourceAccountId, 'sourceAccountId');
    const target = requireAccountId(targetAccountId, 'targetAccountId');
    if (source === target) return false;
    const policy = resolvePolicy(await this.document(), key, this.globalSharingEnabled());
    return grantIncludesBoth(policy, source, target);
  }

  /**
   * No window account: nothing. Otherwise the window account first, followed by the other accounts of the
   * applicable grant that still exist - but only when that grant includes the window account. Without a
   * workspace only the global grant can apply.
   */
  async visibleAccounts(
    workspace: WorkspaceRef | undefined,
    windowAccountId: string | undefined,
  ): Promise<readonly string[]> {
    if (windowAccountId === undefined) return [];
    const own = requireAccountId(windowAccountId, 'windowAccountId');
    const key = workspace === undefined ? undefined : requireWorkspaceKey(workspace);
    const { grant } = resolvePolicy(await this.document(), key, this.globalSharingEnabled());
    if (grant === undefined || !grant.accountIds.includes(own)) return [own];
    return [own, ...grant.accountIds.filter((id) => id !== own)];
  }

  /**
   * User-level `cleanupPeriodDays` of each account folder (./retention). Project settings
   * (`.claude/settings.json`, `.claude/settings.local.json`) and managed (organization) settings take
   * precedence over it, so the period Claude Code really applies can differ; callers show the value with
   * that caveat.
   */
  async retention(accountIds: readonly string[]): Promise<readonly RetentionInfo[]> {
    return await this.retentionReader.read(accountIds);
  }

  // ----------------------------------------------------------------------------------------------
  // Grants
  // ----------------------------------------------------------------------------------------------

  /** AWM-VAL-001: invalid workspace or fewer than two distinct accounts; AWM-CFG-006: unknown account. */
  async enableProjectSharing(
    workspace: WorkspaceRef,
    accountIds: readonly string[],
  ): Promise<ShareGrantRecord> {
    const target = requireWorkspaceRef(workspace);
    const change = this.grantChange(requireAccountSelection(accountIds));
    const grant = await this.saveGrant((doc) => withProjectGrant(doc, target, change));
    this.logger.info('Per-project history sharing enabled', {
      grantId: grant.id,
      accounts: grant.accountIds.length,
    });
    return grant;
  }

  /** Idempotent: succeeds when the workspace has no grant (e.g. revoked in another window). */
  async disableProjectSharing(workspace: WorkspaceRef): Promise<void> {
    const key = requireWorkspaceKey(workspace);
    await this.removeGrants('per-project', (doc) => withoutProjectGrant(doc, key));
  }

  /** AWM-CMP-006 { reason: 'global-sharing-disabled' } while the advanced setting is off. */
  async enableGlobalSharing(accountIds: readonly string[]): Promise<ShareGrantRecord> {
    if (!this.globalSharingEnabled()) {
      throw new AwmError('AWM-CMP-006', {
        details: { reason: 'global-sharing-disabled', setting: GLOBAL_SHARING_SETTING },
      });
    }
    const change = this.grantChange(requireAccountSelection(accountIds));
    const grant = await this.saveGrant((doc) => withGlobalGrant(doc, change));
    this.logger.info('Global history sharing enabled', {
      grantId: grant.id,
      accounts: grant.accountIds.length,
    });
    return grant;
  }

  /** Idempotent, and allowed while the advanced setting is off (revoking is always possible). */
  async disableGlobalSharing(): Promise<void> {
    await this.removeGrants('global', withoutGlobalGrant);
  }

  dispose(): void {
    this.subscriptions.dispose();
    this.emitter.dispose();
  }

  // ----------------------------------------------------------------------------------------------
  // Internals
  // ----------------------------------------------------------------------------------------------

  private globalSharingEnabled(): boolean {
    return this.deps.settings.current().enableGlobalSharing === true;
  }

  /** The registry document; the first one seen is the baseline of change detection. */
  private async document(): Promise<RegistryDocument> {
    const doc = await asAwmError(() => this.deps.registry.read());
    this.signature ??= policySignature(doc);
    return doc;
  }

  /** Applies a mutation under the registry lock; onDidChange fires when the policy state changed. */
  private async update(mutation: RegistryMutation): Promise<RegistryDocument> {
    // The baseline must predate the change, or the change itself would be taken as the baseline.
    await this.document();
    const doc = await asAwmError(() => this.deps.registry.update(mutation));
    this.observe(doc);
    return doc;
  }

  private grantChange(accountIds: readonly string[]): GrantChange {
    return {
      accountIds,
      now: this.deps.clock.now().toISOString(),
      newId: this.deps.ids.uuid(),
    };
  }

  /** Adds or replaces a grant and returns it as saved (the store may normalize it). */
  private async saveGrant(
    upsert: (doc: RegistryDocument) => GrantUpsert,
  ): Promise<ShareGrantRecord> {
    let grantId = '';
    // The store may apply the mutation more than once (retries); the last run is the one saved.
    const doc = await this.update((current) => {
      const next = upsert(current);
      grantId = next.grant.id;
      return next.doc;
    });
    const saved = doc.shareGrants.find((grant) => sameId(grant.id, grantId));
    if (saved === undefined) {
      throw new AwmError('AWM-INT-001', { details: { reason: 'grant-not-saved' } });
    }
    return saved;
  }

  private async removeGrants(
    mode: SharedMode,
    remove: (doc: RegistryDocument) => GrantRemoval,
  ): Promise<void> {
    let removed = 0;
    await this.update((current) => {
      const next = remove(current);
      removed = next.removed;
      return next.doc;
    });
    if (removed === 0) {
      this.logger.debug('No history sharing grant to remove', { mode });
      return;
    }
    this.logger.info('History sharing disabled', { mode, removed });
  }

  /** Fires onDidChange once per distinct policy state of the registry (own or other windows' writes). */
  private observe(doc: RegistryDocument): void {
    const signature = policySignature(doc);
    if (signature === this.signature) return;
    this.signature = signature;
    this.emitter.fire();
  }

  private observeSettings(snapshot: ExtensionSettingsSnapshot): void {
    const enabled = snapshot.enableGlobalSharing === true;
    if (enabled === this.globalSharingSetting) return;
    this.globalSharingSetting = enabled;
    this.logger.info('Global history sharing setting changed', { enabled });
    this.emitter.fire();
  }
}
