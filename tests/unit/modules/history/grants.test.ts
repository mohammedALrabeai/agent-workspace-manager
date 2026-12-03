/**
 * Pure share-grant logic: which grant applies to a workspace (precedence, setting, removed accounts) and
 * the registry transformations behind enable/disable (one grant per scope, ids kept, nothing else touched).
 */
import { describe, expect, it } from 'vitest';

import type { AwmError } from '../../../../src/core/errors';
import type { ShareGrantRecord } from '../../../../src/domain/history';
import { emptyRegistry, type RegistryDocument } from '../../../../src/domain/registry';
import {
  effectiveGrant,
  grantIncludesBoth,
  isGlobalGrant,
  isProjectGrantFor,
  policySignature,
  requireExistingAccounts,
  resolvePolicy,
  withGlobalGrant,
  withProjectGrant,
  withoutGlobalGrant,
  withoutProjectGrant,
  type GrantChange,
} from '../../../../src/modules/history/grants';
import {
  ACCOUNTS,
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_C,
  ACCOUNT_GONE,
  BILLING,
  T0,
  T1,
  WEBSITE,
  account,
  globalGrant,
  projectGrant,
} from './history-test-support';

const G1 = '00000000-0000-4000-8000-0000000000a1';
const G2 = '00000000-0000-4000-8000-0000000000a2';
const G3 = '00000000-0000-4000-8000-0000000000a3';
const NEW = '00000000-0000-4000-8000-0000000000e1';

function registry(shareGrants: readonly ShareGrantRecord[], accounts = ACCOUNTS): RegistryDocument {
  return { ...emptyRegistry(T0), accounts, shareGrants };
}

function change(accountIds: readonly string[]): GrantChange {
  return { accountIds, now: T1, newId: NEW };
}

const EXISTING = new Set([ACCOUNT_A, ACCOUNT_B, ACCOUNT_C]);

describe('grant matchers', () => {
  it('match per-project grants by exact workspace key and global grants by mode', () => {
    const project = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const global = globalGrant(G2, [ACCOUNT_A, ACCOUNT_B]);
    expect(isProjectGrantFor(BILLING.key)(project)).toBe(true);
    expect(isProjectGrantFor(WEBSITE.key)(project)).toBe(false);
    expect(isProjectGrantFor(BILLING.key.toUpperCase())(project)).toBe(false);
    expect(isProjectGrantFor(BILLING.key)(global)).toBe(false);
    expect(isGlobalGrant(global)).toBe(true);
    expect(isGlobalGrant(project)).toBe(false);
  });
});

describe('effectiveGrant', () => {
  it('returns the stored record itself when every account still exists', () => {
    const grant = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C]);
    expect(effectiveGrant(grant, EXISTING)).toBe(grant);
  });

  it('leaves out accounts that no longer exist without changing the stored record', () => {
    const grant = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_GONE, ACCOUNT_C]);
    expect(effectiveGrant(grant, EXISTING)).toEqual({
      ...grant,
      accountIds: [ACCOUNT_A, ACCOUNT_C],
    });
    expect(grant.accountIds).toEqual([ACCOUNT_A, ACCOUNT_GONE, ACCOUNT_C]);
  });

  it('drops repeated ids', () => {
    const grant = globalGrant(G1, [ACCOUNT_A, ACCOUNT_B, ACCOUNT_A]);
    expect(effectiveGrant(grant, EXISTING).accountIds).toEqual([ACCOUNT_A, ACCOUNT_B]);
  });

  it('may leave fewer than two accounts (the grant then shares nothing)', () => {
    expect(
      effectiveGrant(projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_GONE]), EXISTING).accountIds,
    ).toEqual([ACCOUNT_A]);
    expect(effectiveGrant(globalGrant(G1, [ACCOUNT_A, ACCOUNT_B]), new Set()).accountIds).toEqual(
      [],
    );
  });
});

describe('resolvePolicy', () => {
  const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
  const everywhere = globalGrant(G2, [ACCOUNT_A, ACCOUNT_C]);

  it('is isolated without grants, whatever the setting', () => {
    expect(resolvePolicy(registry([]), BILLING.key, false)).toEqual({ mode: 'isolated' });
    expect(resolvePolicy(registry([]), BILLING.key, true)).toEqual({ mode: 'isolated' });
    expect(resolvePolicy(registry([]), undefined, true)).toEqual({ mode: 'isolated' });
  });

  it('applies a per-project grant only to its own workspace', () => {
    const doc = registry([billing]);
    expect(resolvePolicy(doc, BILLING.key, false)).toEqual({ mode: 'per-project', grant: billing });
    expect(resolvePolicy(doc, WEBSITE.key, false)).toEqual({ mode: 'isolated' });
    expect(resolvePolicy(doc, undefined, true)).toEqual({ mode: 'isolated' });
  });

  it('applies the global grant only while global sharing is enabled', () => {
    const doc = registry([everywhere]);
    expect(resolvePolicy(doc, WEBSITE.key, false)).toEqual({ mode: 'isolated' });
    expect(resolvePolicy(doc, WEBSITE.key, true)).toEqual({ mode: 'global', grant: everywhere });
    expect(resolvePolicy(doc, undefined, true)).toEqual({ mode: 'global', grant: everywhere });
  });

  it('prefers the per-project grant of the workspace over the global grant', () => {
    const doc = registry([everywhere, billing]);
    expect(resolvePolicy(doc, BILLING.key, true)).toEqual({ mode: 'per-project', grant: billing });
    expect(resolvePolicy(doc, WEBSITE.key, true)).toEqual({ mode: 'global', grant: everywhere });
  });

  it('returns the grant without accounts that were removed (the stored grant stays as it is)', () => {
    const partly = projectGrant(G1, BILLING, [ACCOUNT_GONE, ACCOUNT_A, ACCOUNT_B]);
    const doc = registry([partly]);
    expect(resolvePolicy(doc, BILLING.key, false)).toEqual({
      mode: 'per-project',
      grant: { ...partly, accountIds: [ACCOUNT_A, ACCOUNT_B] },
    });
    expect(doc.shareGrants).toEqual([partly]);
  });

  it('never widens sharing when an account is removed: a per-project grant keeps its precedence', () => {
    // Global: A, B and C share everything; billing is shared between A and B only (C excluded).
    const global = globalGrant(G2, [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C]);
    const billingOnly = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const withoutB = ACCOUNTS.filter((record) => record.id !== ACCOUNT_B);
    const policy = resolvePolicy(registry([global, billingOnly], withoutB), BILLING.key, true);
    expect(policy).toEqual({
      mode: 'per-project',
      grant: { ...billingOnly, accountIds: [ACCOUNT_A] },
    });
    expect(grantIncludesBoth(policy, ACCOUNT_A, ACCOUNT_C)).toBe(false);
  });

  it('keeps a global grant whose accounts were removed in effect (it shares nothing)', () => {
    const accountsWithoutC = ACCOUNTS.filter((record) => record.id !== ACCOUNT_C);
    expect(resolvePolicy(registry([everywhere], accountsWithoutC), WEBSITE.key, true)).toEqual({
      mode: 'global',
      grant: { ...everywhere, accountIds: [ACCOUNT_A] },
    });
  });

  it('uses the first stored grant when a scope holds several', () => {
    const first = projectGrant(G1, BILLING, [ACCOUNT_GONE, ACCOUNT_A]);
    const second = projectGrant(G2, BILLING, [ACCOUNT_B, ACCOUNT_C]);
    expect(resolvePolicy(registry([first, second]), BILLING.key, false)).toEqual({
      mode: 'per-project',
      grant: { ...first, accountIds: [ACCOUNT_A] },
    });
    const global1 = globalGrant(G3, [ACCOUNT_A, ACCOUNT_B]);
    const global2 = globalGrant(NEW, [ACCOUNT_B, ACCOUNT_C]);
    expect(resolvePolicy(registry([global1, global2]), undefined, true).grant).toBe(global1);
  });
});

describe('grantIncludesBoth', () => {
  const policy = {
    mode: 'per-project' as const,
    grant: projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]),
  };

  it('is true only for two different accounts that the grant lists', () => {
    expect(grantIncludesBoth(policy, ACCOUNT_A, ACCOUNT_B)).toBe(true);
    expect(grantIncludesBoth(policy, ACCOUNT_B, ACCOUNT_A)).toBe(true);
    expect(grantIncludesBoth(policy, ACCOUNT_A, ACCOUNT_A)).toBe(false);
    expect(grantIncludesBoth(policy, ACCOUNT_A, ACCOUNT_C)).toBe(false);
    expect(grantIncludesBoth(policy, ACCOUNT_C, ACCOUNT_B)).toBe(false);
  });

  it('is false without a grant', () => {
    expect(grantIncludesBoth({ mode: 'isolated' }, ACCOUNT_A, ACCOUNT_B)).toBe(false);
  });
});

describe('requireExistingAccounts', () => {
  it('accepts registered accounts', () => {
    expect(() => requireExistingAccounts(registry([]), [ACCOUNT_A, ACCOUNT_C])).not.toThrow();
  });

  it('names the first unknown account (uuid only) with AWM-CFG-006', () => {
    const run = (ids: readonly string[]): AwmError => {
      try {
        requireExistingAccounts(registry([]), ids);
      } catch (error) {
        return error as AwmError;
      }
      throw new Error('expected AWM-CFG-006');
    };
    expect(run([ACCOUNT_A, ACCOUNT_GONE])).toMatchObject({
      code: 'AWM-CFG-006',
      details: { accountId: ACCOUNT_GONE, reason: 'account-not-found' },
    });
    expect(run(['jane@example.com', ACCOUNT_A]).details).toEqual({
      accountId: 'invalid',
      reason: 'account-not-found',
    });
  });
});

describe('withProjectGrant', () => {
  it('appends a new grant with the new id, the workspace and the selected accounts', () => {
    const other = globalGrant(G2, [ACCOUNT_A, ACCOUNT_B]);
    const { doc, grant } = withProjectGrant(
      registry([other]),
      BILLING,
      change([ACCOUNT_B, ACCOUNT_A]),
    );
    expect(grant).toEqual({
      id: NEW,
      mode: 'per-project',
      workspaceKey: BILLING.key,
      workspacePath: BILLING.path,
      accountIds: [ACCOUNT_B, ACCOUNT_A],
      createdAt: T1,
      updatedAt: T1,
    });
    expect(doc.shareGrants).toEqual([other, grant]);
  });

  it('replaces the grant of the same workspace in place, keeping its id and creation time', () => {
    const website = projectGrant(G1, WEBSITE, [ACCOUNT_A, ACCOUNT_B]);
    const billing = projectGrant(G2, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const global = globalGrant(G3, [ACCOUNT_B, ACCOUNT_C]);
    const renamed = { key: BILLING.key, path: `${BILLING.path}-renamed` };
    const { doc, grant } = withProjectGrant(
      registry([website, billing, global]),
      renamed,
      change([ACCOUNT_A, ACCOUNT_B, ACCOUNT_C]),
    );
    expect(grant).toEqual({
      ...billing,
      workspacePath: renamed.path,
      accountIds: [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C],
      updatedAt: T1,
    });
    expect(doc.shareGrants).toEqual([website, grant, global]);
  });

  it('collapses several grants of the same workspace into one', () => {
    const first = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const website = projectGrant(G2, WEBSITE, [ACCOUNT_A, ACCOUNT_C]);
    const duplicate = projectGrant(G3, BILLING, [ACCOUNT_B, ACCOUNT_C]);
    const { doc } = withProjectGrant(
      registry([first, website, duplicate]),
      BILLING,
      change([ACCOUNT_A, ACCOUNT_C]),
    );
    expect(doc.shareGrants.map((grant) => grant.id)).toEqual([G1, G2]);
    expect(doc.shareGrants[0]?.accountIds).toEqual([ACCOUNT_A, ACCOUNT_C]);
  });

  it('refuses unknown accounts with AWM-CFG-006', () => {
    expect(() =>
      withProjectGrant(registry([]), BILLING, change([ACCOUNT_A, ACCOUNT_GONE])),
    ).toThrow(expect.objectContaining({ code: 'AWM-CFG-006' }));
  });

  it('does not modify the input document', () => {
    const input = registry([]);
    withProjectGrant(input, BILLING, change([ACCOUNT_A, ACCOUNT_B]));
    expect(input.shareGrants).toEqual([]);
  });
});

describe('withGlobalGrant', () => {
  it('appends a global grant without workspace fields', () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const { doc, grant } = withGlobalGrant(registry([billing]), change([ACCOUNT_C, ACCOUNT_A]));
    expect(grant).toEqual({
      id: NEW,
      mode: 'global',
      accountIds: [ACCOUNT_C, ACCOUNT_A],
      createdAt: T1,
      updatedAt: T1,
    });
    expect(grant).not.toHaveProperty('workspaceKey');
    expect(grant).not.toHaveProperty('workspacePath');
    expect(doc.shareGrants).toEqual([billing, grant]);
  });

  it('keeps one global grant: the first keeps its id, the others are dropped', () => {
    const first = globalGrant(G1, [ACCOUNT_A, ACCOUNT_B]);
    const billing = projectGrant(G2, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const second = globalGrant(G3, [ACCOUNT_B, ACCOUNT_C]);
    const { doc, grant } = withGlobalGrant(
      registry([first, billing, second]),
      change([ACCOUNT_A, ACCOUNT_C]),
    );
    expect(grant).toEqual({ ...first, accountIds: [ACCOUNT_A, ACCOUNT_C], updatedAt: T1 });
    expect(doc.shareGrants).toEqual([grant, billing]);
  });

  it('refuses unknown accounts with AWM-CFG-006', () => {
    expect(() => withGlobalGrant(registry([]), change([ACCOUNT_GONE, ACCOUNT_A]))).toThrow(
      expect.objectContaining({ code: 'AWM-CFG-006' }),
    );
  });
});

describe('removing grants', () => {
  const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
  const website = projectGrant(G2, WEBSITE, [ACCOUNT_A, ACCOUNT_B]);
  const global = globalGrant(G3, [ACCOUNT_A, ACCOUNT_B]);

  it('removes only the per-project grant(s) of the workspace', () => {
    const duplicate = projectGrant(NEW, BILLING, [ACCOUNT_B, ACCOUNT_C]);
    const result = withoutProjectGrant(
      registry([billing, website, global, duplicate]),
      BILLING.key,
    );
    expect(result.removed).toBe(2);
    expect(result.doc.shareGrants).toEqual([website, global]);
  });

  it('removes the global grant(s) only', () => {
    const result = withoutGlobalGrant(registry([billing, global, website]));
    expect(result.removed).toBe(1);
    expect(result.doc.shareGrants).toEqual([billing, website]);
  });

  it('returns the very same document when there is nothing to remove', () => {
    const doc = registry([website]);
    expect(withoutProjectGrant(doc, BILLING.key)).toEqual({ doc, removed: 0 });
    expect(withoutProjectGrant(doc, BILLING.key).doc).toBe(doc);
    expect(withoutGlobalGrant(doc).doc).toBe(doc);
  });
});

describe('policySignature', () => {
  const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B, ACCOUNT_GONE]);
  const base = registry([billing]);
  const without = (id: string): RegistryDocument => ({
    ...base,
    accounts: base.accounts.filter((record) => record.id !== id),
  });

  it('changes with the grants', () => {
    const signature = policySignature(base);
    expect(policySignature({ ...base, shareGrants: [] })).not.toBe(signature);
    expect(policySignature({ ...base, shareGrants: [{ ...billing, updatedAt: T1 }] })).not.toBe(
      signature,
    );
  });

  it('changes when an account a grant names is removed or comes back', () => {
    const signature = policySignature(base);
    expect(policySignature(without(ACCOUNT_B))).not.toBe(signature);
    const restored = registry([billing], [...ACCOUNTS, account(ACCOUNT_GONE, 'restored')]);
    expect(policySignature(restored)).not.toBe(signature);
  });

  it('ignores accounts no grant names and what policies do not depend on', () => {
    const signature = policySignature(base);
    const relabelled = base.accounts.map((record) => ({
      ...record,
      label: `${record.label} (renamed)`,
    }));
    expect(
      policySignature({
        ...base,
        revision: 9,
        updatedAt: T1,
        accounts: relabelled,
        preferences: { defaultAccountId: ACCOUNT_A },
      }),
    ).toBe(signature);
    expect(policySignature(without(ACCOUNT_C))).toBe(signature);
    expect(
      policySignature({
        ...base,
        accounts: [...base.accounts, account('00000000-0000-4000-8000-0000000000d1', 'new')],
      }),
    ).toBe(signature);
  });
});
