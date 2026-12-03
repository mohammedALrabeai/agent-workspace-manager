/**
 * Share grants (ADR-0011, HISTORY_SHARING_SPECIFICATION.md §1) as pure functions over the registry
 * document: which grant applies to a workspace, and the transformations the policy service runs inside
 * registry mutations. No I/O.
 *
 * Precedence: the per-project grant of the workspace, else the global grant while the advanced setting is
 * on, else isolated. There is at most one per-project grant per workspace key and one global grant: an
 * enable replaces the first matching grant in place (keeping its id and creation time) and drops any other
 * match, and while duplicates exist (written by hand or by an older version) the first one stored applies.
 *
 * Removed accounts: a grant is never rewritten or deleted because an account was removed from the manager.
 * When grants are read, the accounts that are no longer in the registry are left out and the grant applies
 * otherwise unchanged - even when fewer than two accounts remain and it no longer shares anything. A
 * per-project grant therefore keeps its precedence over the global grant, so removing an account never
 * widens what is shared: a workspace the user shared with selected accounts only does not fall back to
 * global sharing behind the user's back. The user changes or stops such a grant explicitly.
 */
import { AwmError } from '../../core/errors';
import type { ShareGrantRecord } from '../../domain/history';
import type { RegistryDocument } from '../../domain/registry';
import { isUuid } from '../../shared/clock';
import type { EffectivePolicy, WorkspaceRef } from './types';

type GrantMatcher = (grant: ShareGrantRecord) => boolean;

/** What an added or replaced grant records. */
export interface GrantChange {
  /** Distinct, validated account ids in the order the user selected them. */
  readonly accountIds: readonly string[];
  /** ISO timestamp of the change. */
  readonly now: string;
  /** Id of a new grant; unused when a grant of the same scope exists (it keeps its id). */
  readonly newId: string;
}

export interface GrantUpsert {
  readonly doc: RegistryDocument;
  readonly grant: ShareGrantRecord;
}

export interface GrantRemoval {
  /** The unchanged input document when nothing was removed. */
  readonly doc: RegistryDocument;
  readonly removed: number;
}

export function isProjectGrantFor(workspaceKey: string): GrantMatcher {
  return (grant) => grant.mode === 'per-project' && grant.workspaceKey === workspaceKey;
}

export function isGlobalGrant(grant: ShareGrantRecord): boolean {
  return grant.mode === 'global';
}

/**
 * The grant as it applies now: repeated ids and accounts missing from `existing` are left out (the stored
 * record is not changed). The very same record when nothing was left out.
 */
export function effectiveGrant(
  grant: ShareGrantRecord,
  existing: ReadonlySet<string>,
): ShareGrantRecord {
  const accountIds = [...new Set(grant.accountIds)].filter((id) => existing.has(id));
  return accountIds.length === grant.accountIds.length ? grant : { ...grant, accountIds };
}

/**
 * Effective policy of a workspace (undefined: no workspace is open, so only the global grant can apply).
 * The grant of the result lists only accounts that still exist.
 */
export function resolvePolicy(
  doc: RegistryDocument,
  workspaceKey: string | undefined,
  globalSharingEnabled: boolean,
): EffectivePolicy {
  const existing = new Set(doc.accounts.map((account) => account.id));
  const project =
    workspaceKey === undefined ? undefined : doc.shareGrants.find(isProjectGrantFor(workspaceKey));
  if (project !== undefined) {
    return { mode: 'per-project', grant: effectiveGrant(project, existing) };
  }
  const global = globalSharingEnabled ? doc.shareGrants.find(isGlobalGrant) : undefined;
  if (global !== undefined) return { mode: 'global', grant: effectiveGrant(global, existing) };
  return { mode: 'isolated' };
}

/** True when the policy has a grant that lists both (different) accounts. */
export function grantIncludesBoth(policy: EffectivePolicy, first: string, second: string): boolean {
  const ids = policy.grant?.accountIds ?? [];
  return first !== second && ids.includes(first) && ids.includes(second);
}

/**
 * Every account of a new grant must be in the registry. AWM-CFG-006 names the first one that is not - by
 * its id when it is a uuid, otherwise as 'invalid' (a malformed value is never echoed).
 */
export function requireExistingAccounts(
  doc: RegistryDocument,
  accountIds: readonly string[],
): void {
  const known = new Set(doc.accounts.map((account) => account.id));
  const missing = accountIds.find((id) => !known.has(id));
  if (missing !== undefined) {
    throw new AwmError('AWM-CFG-006', {
      details: { accountId: isUuid(missing) ? missing : 'invalid', reason: 'account-not-found' },
    });
  }
}

/** Puts `grant` where the first matching grant was (or at the end) and drops every other match. */
function upsertGrant(
  doc: RegistryDocument,
  matches: GrantMatcher,
  build: (existing: ShareGrantRecord | undefined) => ShareGrantRecord,
): GrantUpsert {
  const grant = build(doc.shareGrants.find(matches));
  const shareGrants: ShareGrantRecord[] = [];
  let placed = false;
  for (const candidate of doc.shareGrants) {
    if (!matches(candidate)) shareGrants.push(candidate);
    else if (!placed) {
      shareGrants.push(grant);
      placed = true;
    }
  }
  if (!placed) shareGrants.push(grant);
  return { doc: { ...doc, shareGrants }, grant };
}

function withoutGrants(doc: RegistryDocument, matches: GrantMatcher): GrantRemoval {
  const shareGrants = doc.shareGrants.filter((grant) => !matches(grant));
  const removed = doc.shareGrants.length - shareGrants.length;
  return removed === 0 ? { doc, removed } : { doc: { ...doc, shareGrants }, removed };
}

/** Adds or replaces the per-project grant of the workspace (its accounts must exist). */
export function withProjectGrant(
  doc: RegistryDocument,
  workspace: WorkspaceRef,
  change: GrantChange,
): GrantUpsert {
  requireExistingAccounts(doc, change.accountIds);
  return upsertGrant(doc, isProjectGrantFor(workspace.key), (existing) => ({
    id: existing?.id ?? change.newId,
    mode: 'per-project',
    workspaceKey: workspace.key,
    workspacePath: workspace.path,
    accountIds: [...change.accountIds],
    createdAt: existing?.createdAt ?? change.now,
    updatedAt: change.now,
  }));
}

/** Adds or replaces the global grant (its accounts must exist). */
export function withGlobalGrant(doc: RegistryDocument, change: GrantChange): GrantUpsert {
  requireExistingAccounts(doc, change.accountIds);
  return upsertGrant(doc, isGlobalGrant, (existing) => ({
    id: existing?.id ?? change.newId,
    mode: 'global',
    accountIds: [...change.accountIds],
    createdAt: existing?.createdAt ?? change.now,
    updatedAt: change.now,
  }));
}

export function withoutProjectGrant(doc: RegistryDocument, workspaceKey: string): GrantRemoval {
  return withoutGrants(doc, isProjectGrantFor(workspaceKey));
}

export function withoutGlobalGrant(doc: RegistryDocument): GrantRemoval {
  return withoutGrants(doc, isGlobalGrant);
}

/**
 * Change detector: everything a policy decision reads from the registry - the grants and which of the
 * accounts they name still exist. Accounts no grant names (added, renamed, verified, removed) change no
 * decision and leave the signature as it is.
 */
export function policySignature(doc: RegistryDocument): string {
  const existing = new Set(doc.accounts.map((account) => account.id));
  const named = new Set(doc.shareGrants.flatMap((grant) => grant.accountIds));
  return JSON.stringify([doc.shareGrants, [...named].filter((id) => existing.has(id))]);
}
