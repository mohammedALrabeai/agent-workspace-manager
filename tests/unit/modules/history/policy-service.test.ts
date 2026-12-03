/**
 * RegistryHistoryPolicyService against the shared in-memory registry and the real settings reader (over
 * FakeSettingsPort): policy resolution, grant management, cross-account checks, visible accounts,
 * retention, change events and error mapping.
 */
import * as path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { RegistryDocument } from '../../../../src/domain/registry';
import { GLOBAL_SHARING_SETTING } from '../../../../src/modules/history/policy-service';
import type { WorkspaceRef } from '../../../../src/modules/history/types';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_C,
  ACCOUNT_GONE,
  BILLING,
  DEFAULT_CONFIG_DIR,
  NEW_ID_1,
  T0,
  T1,
  WEBSITE,
  WORK_ROOT,
  configDirOf,
  createHistoryHarness,
  globalGrant,
  projectGrant,
  withoutAccount,
  type HarnessOptions,
  type HistoryHarness,
} from './history-test-support';

const G1 = '00000000-0000-4000-8000-0000000000a1';
const G2 = '00000000-0000-4000-8000-0000000000a2';

let harness: HistoryHarness | undefined;

function setup(options: HarnessOptions = {}): HistoryHarness {
  harness = createHistoryHarness(options);
  return harness;
}

afterEach(() => {
  harness?.dispose();
  harness = undefined;
});

/** Awaits a promise that must reject with an AwmError and returns that error. */
async function rejection(promise: Promise<unknown>): Promise<AwmError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AwmError);
    return error as AwmError;
  }
  throw new Error('expected the promise to reject');
}

/** Values arriving through command arguments are untyped. */
function untyped<T>(value: unknown): T {
  return value as T;
}

describe('policyFor', () => {
  it('is isolated by default', async () => {
    const h = setup();
    expect(await h.service.policyFor(BILLING)).toEqual({ mode: 'isolated' });
  });

  it("reports the workspace's per-project grant and nothing for other workspaces", async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [billing] } });
    expect(await h.service.policyFor(BILLING)).toEqual({ mode: 'per-project', grant: billing });
    expect(await h.service.policyFor(WEBSITE)).toEqual({ mode: 'isolated' });
  });

  it('applies a global grant only while the User setting is on', async () => {
    const everywhere = globalGrant(G1, [ACCOUNT_A, ACCOUNT_C]);
    const h = setup({ registry: { shareGrants: [everywhere] } });
    expect(await h.service.policyFor(WEBSITE)).toEqual({ mode: 'isolated' });
    await h.setGlobalSharing(true);
    expect(await h.service.policyFor(WEBSITE)).toEqual({ mode: 'global', grant: everywhere });
    await h.setGlobalSharing(false);
    expect(await h.service.policyFor(WEBSITE)).toEqual({ mode: 'isolated' });
    expect(await h.grants()).toEqual([everywhere]);
  });

  it('ignores the global-sharing setting of the workspace layer (a repository cannot enable it)', async () => {
    const everywhere = globalGrant(G1, [ACCOUNT_A, ACCOUNT_C]);
    const h = setup({ registry: { shareGrants: [everywhere] }, workspaceGlobalSharing: true });
    expect(await h.service.policyFor(WEBSITE)).toEqual({ mode: 'isolated' });
    const error = await rejection(h.service.enableGlobalSharing([ACCOUNT_A, ACCOUNT_B]));
    expect(error.code).toBe('AWM-CMP-006');
  });

  it('prefers the per-project grant of the workspace over the global grant', async () => {
    const everywhere = globalGrant(G1, [ACCOUNT_A, ACCOUNT_C]);
    const billing = projectGrant(G2, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [everywhere, billing] }, globalSharing: true });
    expect(await h.service.policyFor(BILLING)).toEqual({ mode: 'per-project', grant: billing });
    expect(await h.service.policyFor(WEBSITE)).toEqual({ mode: 'global', grant: everywhere });
  });

  it('leaves removed accounts out of a grant without rewriting or deleting the stored grant', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C]);
    const h = setup({ registry: { shareGrants: [billing] } });
    h.registry.externalChange(withoutAccount(ACCOUNT_C));
    expect(await h.service.policyFor(BILLING)).toEqual({
      mode: 'per-project',
      grant: { ...billing, accountIds: [ACCOUNT_A, ACCOUNT_B] },
    });
    expect(await h.grants()).toEqual([billing]);
    expect(h.registry.writes).toBe(0);
  });

  it('never widens sharing when an account is removed', async () => {
    // A, B and C share every project; billing is shared between A and B only.
    const everywhere = globalGrant(G1, [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C]);
    const billing = projectGrant(G2, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [everywhere, billing] }, globalSharing: true });
    h.registry.externalChange(withoutAccount(ACCOUNT_B));
    expect(await h.service.policyFor(BILLING)).toEqual({
      mode: 'per-project',
      grant: { ...billing, accountIds: [ACCOUNT_A] },
    });
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_C, ACCOUNT_A)).toBe(false);
    expect(await h.service.visibleAccounts(BILLING, ACCOUNT_A)).toEqual([ACCOUNT_A]);
    expect(await h.service.visibleAccounts(BILLING, ACCOUNT_C)).toEqual([ACCOUNT_C]);
    expect(await h.service.visibleAccounts(WEBSITE, ACCOUNT_C)).toEqual([ACCOUNT_C, ACCOUNT_A]);
  });

  it('rejects an invalid workspace with AWM-VAL-001 before reading the registry', async () => {
    const h = setup();
    const error = await rejection(h.service.policyFor(untyped<WorkspaceRef>({ key: '' })));
    expect(error.details).toEqual({ field: 'workspace.key', reason: 'empty' });
    expect(h.registry.reads).toBe(0);
  });
});

describe('enableProjectSharing', () => {
  it('stores one grant for the workspace with a new id, the clock time and the accounts in the order given', async () => {
    const h = setup();
    const grant = await h.service.enableProjectSharing(BILLING, [ACCOUNT_B, ACCOUNT_A]);
    expect(grant).toEqual({
      id: NEW_ID_1,
      mode: 'per-project',
      workspaceKey: BILLING.key,
      workspacePath: BILLING.path,
      accountIds: [ACCOUNT_B, ACCOUNT_A],
      createdAt: T0,
      updatedAt: T0,
    });
    expect(await h.grants()).toEqual([grant]);
    expect(h.events.count).toBe(1);
    expect(await h.service.policyFor(BILLING)).toEqual({ mode: 'per-project', grant });
  });

  it('updates the grant of the workspace in place: same id and creation time, new accounts and update time', async () => {
    const h = setup();
    const first = await h.service.enableProjectSharing(BILLING, [ACCOUNT_A, ACCOUNT_B]);
    h.clock.set(T1);
    const second = await h.service.enableProjectSharing(BILLING, [ACCOUNT_A, ACCOUNT_C]);
    expect(second).toEqual({
      ...first,
      accountIds: [ACCOUNT_A, ACCOUNT_C],
      updatedAt: T1,
    });
    expect(await h.grants()).toEqual([second]);
    expect(h.events.count).toBe(2);
  });

  it('collapses duplicate grants of the workspace into the first one', async () => {
    const first = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const duplicate = projectGrant(G2, BILLING, [ACCOUNT_B, ACCOUNT_C]);
    const h = setup({ registry: { shareGrants: [first, duplicate] } });
    const grant = await h.service.enableProjectSharing(BILLING, [ACCOUNT_C, ACCOUNT_A]);
    expect(grant.id).toBe(G1);
    expect(await h.grants()).toEqual([grant]);
  });

  it('keeps the grants of other workspaces and the global grant', async () => {
    const website = projectGrant(G1, WEBSITE, [ACCOUNT_A, ACCOUNT_C]);
    const everywhere = globalGrant(G2, [ACCOUNT_B, ACCOUNT_C]);
    const h = setup({ registry: { shareGrants: [website, everywhere] } });
    const grant = await h.service.enableProjectSharing(BILLING, [ACCOUNT_A, ACCOUNT_B]);
    expect(await h.grants()).toEqual([website, everywhere, grant]);
  });

  it.each([
    ['no account', []],
    ['one account', [ACCOUNT_A]],
    ['one account twice', [ACCOUNT_A, ACCOUNT_A]],
  ])('refuses %s with AWM-VAL-001 and writes nothing', async (_name, ids) => {
    const h = setup();
    const error = await rejection(h.service.enableProjectSharing(BILLING, ids));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ field: 'accountIds', reason: 'fewer-than-two-accounts' });
    expect(h.registry.writes).toBe(0);
    expect(h.events.count).toBe(0);
  });

  it('refuses accounts that are not in the manager with AWM-CFG-006 and writes nothing', async () => {
    const h = setup();
    const error = await rejection(
      h.service.enableProjectSharing(BILLING, [ACCOUNT_A, ACCOUNT_GONE]),
    );
    expect(error.code).toBe('AWM-CFG-006');
    expect(error.details).toEqual({ accountId: ACCOUNT_GONE, reason: 'account-not-found' });
    expect(await h.grants()).toEqual([]);
    expect(h.registry.writes).toBe(0);
    expect(h.events.count).toBe(0);
  });

  it('refuses a removed account even when the stored grant still names it', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [billing] } });
    h.registry.externalChange(withoutAccount(ACCOUNT_B));
    const error = await rejection(h.service.enableProjectSharing(BILLING, [ACCOUNT_A, ACCOUNT_B]));
    expect(error.code).toBe('AWM-CFG-006');
    expect(await h.grants()).toEqual([billing]);
  });

  it.each([
    [
      'a relative path',
      { key: BILLING.key, path: 'billing' },
      { field: 'path', reason: 'relative' },
    ],
    ['an empty key', { key: '', path: BILLING.path }, { field: 'workspace.key', reason: 'empty' }],
    ['no path', { key: BILLING.key }, { field: 'workspace.path', reason: 'not-a-string' }],
  ])('refuses a workspace with %s (AWM-VAL-001)', async (_name, workspace, details) => {
    const h = setup();
    const error = await rejection(
      h.service.enableProjectSharing(untyped<WorkspaceRef>(workspace), [ACCOUNT_A, ACCOUNT_B]),
    );
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual(details);
    expect(h.registry.writes).toBe(0);
  });

  it('stores the workspace path in NFC', async () => {
    const h = setup();
    const workspace = { key: 'folder:cafe', path: path.join(WORK_ROOT, 'café') };
    const grant = await h.service.enableProjectSharing(workspace, [ACCOUNT_A, ACCOUNT_B]);
    expect(grant.workspacePath).toBe(path.join(WORK_ROOT, 'café'));
  });

  it('logs the grant id and the number of accounts, never paths or labels', async () => {
    const h = setup();
    await h.service.enableProjectSharing(BILLING, [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C]);
    const log = h.logText();
    expect(log).toContain('Per-project history sharing enabled');
    expect(log).toContain(`grantId=${NEW_ID_1}`);
    expect(log).toContain('accounts=3');
    expect(log).not.toContain(BILLING.path);
    expect(log).not.toContain('billing');
    expect(log).not.toContain('client-a');
  });
});

describe('disableProjectSharing', () => {
  it('removes the grant of the workspace only and fires onDidChange', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const website = projectGrant(G2, WEBSITE, [ACCOUNT_A, ACCOUNT_B]);
    const everywhere = globalGrant(NEW_ID_1, [ACCOUNT_A, ACCOUNT_C]);
    const h = setup({ registry: { shareGrants: [billing, website, everywhere] } });
    await h.service.disableProjectSharing(BILLING);
    expect(await h.grants()).toEqual([website, everywhere]);
    expect(h.events.count).toBe(1);
    expect(await h.service.policyFor(BILLING)).toEqual({ mode: 'isolated' });
    expect(h.logText()).toContain('History sharing disabled {mode=per-project, removed=1}');
  });

  it('is idempotent: nothing to remove means no write and no event', async () => {
    const website = projectGrant(G2, WEBSITE, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [website] } });
    await h.service.disableProjectSharing(BILLING);
    expect(await h.grants()).toEqual([website]);
    expect(h.registry.writes).toBe(0);
    expect(h.events.count).toBe(0);
    expect(h.logText()).toContain('No history sharing grant to remove {mode=per-project}');
  });

  it('needs only the workspace key', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [billing] } });
    await h.service.disableProjectSharing({ key: BILLING.key, path: 'moved-away' });
    expect(await h.grants()).toEqual([]);
  });

  it('rejects an invalid key with AWM-VAL-001', async () => {
    const h = setup();
    const error = await rejection(
      h.service.disableProjectSharing(untyped<WorkspaceRef>({ key: 7, path: BILLING.path })),
    );
    expect(error.details).toEqual({ field: 'workspace.key', reason: 'not-a-string' });
  });
});

describe('enableGlobalSharing', () => {
  it('is refused while the advanced setting is off (AWM-CMP-006) and writes nothing', async () => {
    const h = setup();
    const error = await rejection(h.service.enableGlobalSharing([ACCOUNT_A, ACCOUNT_B]));
    expect(error.code).toBe('AWM-CMP-006');
    expect(error.details).toEqual({
      reason: 'global-sharing-disabled',
      setting: GLOBAL_SHARING_SETTING,
    });
    expect(GLOBAL_SHARING_SETTING).toBe('agentWorkspaceManager.history.enableGlobalSharing');
    expect(h.registry.writes).toBe(0);
  });

  it('stores one global grant without workspace fields while the setting is on', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [billing] }, globalSharing: true });
    const grant = await h.service.enableGlobalSharing([ACCOUNT_A, ACCOUNT_C]);
    expect(grant).toEqual({
      id: NEW_ID_1,
      mode: 'global',
      accountIds: [ACCOUNT_A, ACCOUNT_C],
      createdAt: T0,
      updatedAt: T0,
    });
    expect(await h.grants()).toEqual([billing, grant]);
    expect(await h.service.policyFor(WEBSITE)).toEqual({ mode: 'global', grant });
    expect(h.events.count).toBe(1);
    expect(h.logText()).toContain('Global history sharing enabled');
  });

  it('replaces the global grant, keeping its id and creation time', async () => {
    const everywhere = globalGrant(G1, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [everywhere] }, globalSharing: true });
    h.clock.set(T1);
    const grant = await h.service.enableGlobalSharing([ACCOUNT_B, ACCOUNT_C]);
    expect(grant).toEqual({ ...everywhere, accountIds: [ACCOUNT_B, ACCOUNT_C], updatedAt: T1 });
    expect(await h.grants()).toEqual([grant]);
  });

  it('works as soon as the setting is switched on', async () => {
    const h = setup();
    await h.setGlobalSharing(true);
    const grant = await h.service.enableGlobalSharing([ACCOUNT_A, ACCOUNT_B]);
    expect(await h.grants()).toEqual([grant]);
  });

  it('validates the selected accounts (AWM-VAL-001, AWM-CFG-006)', async () => {
    const h = setup({ globalSharing: true });
    expect((await rejection(h.service.enableGlobalSharing([ACCOUNT_A]))).code).toBe('AWM-VAL-001');
    expect(
      (await rejection(h.service.enableGlobalSharing(untyped<string[]>(ACCOUNT_A)))).details,
    ).toEqual({ field: 'accountIds', reason: 'not-an-array' });
    expect((await rejection(h.service.enableGlobalSharing([ACCOUNT_A, ACCOUNT_GONE]))).code).toBe(
      'AWM-CFG-006',
    );
    expect(h.registry.writes).toBe(0);
  });
});

describe('disableGlobalSharing', () => {
  it('removes the global grant, also while the setting is off', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const everywhere = globalGrant(G2, [ACCOUNT_A, ACCOUNT_C]);
    const h = setup({ registry: { shareGrants: [billing, everywhere] } });
    await h.service.disableGlobalSharing();
    expect(await h.grants()).toEqual([billing]);
    expect(h.events.count).toBe(1);
    expect(h.logText()).toContain('History sharing disabled {mode=global, removed=1}');
  });

  it('is idempotent', async () => {
    const h = setup({ globalSharing: true });
    await h.service.disableGlobalSharing();
    expect(h.registry.writes).toBe(0);
    expect(h.events.count).toBe(0);
  });
});

describe('isCrossAccountAllowed', () => {
  it('is never allowed for the same account (no registry read needed)', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [billing] } });
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_A, ACCOUNT_A)).toBe(false);
    expect(h.registry.reads).toBe(0);
  });

  it('needs a grant that applies to the workspace and lists both accounts', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [billing] } });
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_A, ACCOUNT_B)).toBe(true);
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_B, ACCOUNT_A)).toBe(true);
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_A, ACCOUNT_C)).toBe(false);
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_C, ACCOUNT_B)).toBe(false);
    expect(await h.service.isCrossAccountAllowed(WEBSITE, ACCOUNT_A, ACCOUNT_B)).toBe(false);
  });

  it('is never allowed without a grant (isolated)', async () => {
    const h = setup({ globalSharing: true });
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_A, ACCOUNT_B)).toBe(false);
  });

  it('uses the global grant only while global sharing is enabled', async () => {
    const everywhere = globalGrant(G1, [ACCOUNT_A, ACCOUNT_C]);
    const h = setup({ registry: { shareGrants: [everywhere] } });
    expect(await h.service.isCrossAccountAllowed(WEBSITE, ACCOUNT_A, ACCOUNT_C)).toBe(false);
    await h.setGlobalSharing(true);
    expect(await h.service.isCrossAccountAllowed(WEBSITE, ACCOUNT_A, ACCOUNT_C)).toBe(true);
    expect(await h.service.isCrossAccountAllowed(WEBSITE, ACCOUNT_A, ACCOUNT_B)).toBe(false);
  });

  it('follows the per-project grant where one exists, even when the global grant lists both', async () => {
    const everywhere = globalGrant(G1, [ACCOUNT_A, ACCOUNT_C]);
    const billing = projectGrant(G2, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [everywhere, billing] }, globalSharing: true });
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_A, ACCOUNT_C)).toBe(false);
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_A, ACCOUNT_B)).toBe(true);
    expect(await h.service.isCrossAccountAllowed(WEBSITE, ACCOUNT_A, ACCOUNT_C)).toBe(true);
  });

  it('is never allowed for accounts that were removed or never existed', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C]);
    const h = setup({ registry: { shareGrants: [billing] } });
    h.registry.externalChange(withoutAccount(ACCOUNT_C));
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_A, ACCOUNT_C)).toBe(false);
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_GONE, ACCOUNT_A)).toBe(false);
    expect(await h.service.isCrossAccountAllowed(BILLING, ACCOUNT_A, ACCOUNT_B)).toBe(true);
  });

  it('rejects invalid input with AWM-VAL-001 naming the field', async () => {
    const h = setup();
    expect(
      (await rejection(h.service.isCrossAccountAllowed(BILLING, '', ACCOUNT_B))).details,
    ).toEqual({ field: 'sourceAccountId', reason: 'empty' });
    expect(
      (await rejection(h.service.isCrossAccountAllowed(BILLING, ACCOUNT_A, untyped<string>(5))))
        .details,
    ).toEqual({ field: 'targetAccountId', reason: 'not-a-string' });
    expect(
      (
        await rejection(
          h.service.isCrossAccountAllowed(untyped<WorkspaceRef>(null), ACCOUNT_A, ACCOUNT_B),
        )
      ).details,
    ).toEqual({ field: 'workspace.key', reason: 'not-a-string' });
  });
});

describe('visibleAccounts', () => {
  it('lists nothing without a window account', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [billing] } });
    expect(await h.service.visibleAccounts(BILLING, undefined)).toEqual([]);
    expect(await h.service.visibleAccounts(undefined, undefined)).toEqual([]);
  });

  it('lists only the window account when the workspace is isolated', async () => {
    const h = setup();
    expect(await h.service.visibleAccounts(BILLING, ACCOUNT_A)).toEqual([ACCOUNT_A]);
  });

  it('lists the window account first, then the other accounts of the grant in grant order', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_B, ACCOUNT_A, ACCOUNT_C]);
    const h = setup({ registry: { shareGrants: [billing] } });
    expect(await h.service.visibleAccounts(BILLING, ACCOUNT_A)).toEqual([
      ACCOUNT_A,
      ACCOUNT_B,
      ACCOUNT_C,
    ]);
    expect(await h.service.visibleAccounts(BILLING, ACCOUNT_C)).toEqual([
      ACCOUNT_C,
      ACCOUNT_B,
      ACCOUNT_A,
    ]);
  });

  it('lists only the window account when the grant does not include it', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup({ registry: { shareGrants: [billing] } });
    expect(await h.service.visibleAccounts(BILLING, ACCOUNT_C)).toEqual([ACCOUNT_C]);
  });

  it('leaves out accounts that were removed', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C]);
    const h = setup({ registry: { shareGrants: [billing] } });
    h.registry.externalChange(withoutAccount(ACCOUNT_B));
    expect(await h.service.visibleAccounts(BILLING, ACCOUNT_A)).toEqual([ACCOUNT_A, ACCOUNT_C]);
    h.registry.externalChange(withoutAccount(ACCOUNT_A));
    expect(await h.service.visibleAccounts(BILLING, ACCOUNT_A)).toEqual([ACCOUNT_A]);
    expect(await h.service.visibleAccounts(BILLING, ACCOUNT_C)).toEqual([ACCOUNT_C]);
  });

  it('applies only the global grant (while enabled) when no workspace is open', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const everywhere = globalGrant(G2, [ACCOUNT_C, ACCOUNT_A]);
    const h = setup({ registry: { shareGrants: [billing, everywhere] } });
    expect(await h.service.visibleAccounts(undefined, ACCOUNT_A)).toEqual([ACCOUNT_A]);
    await h.setGlobalSharing(true);
    expect(await h.service.visibleAccounts(undefined, ACCOUNT_A)).toEqual([ACCOUNT_A, ACCOUNT_C]);
    expect(await h.service.visibleAccounts(undefined, ACCOUNT_B)).toEqual([ACCOUNT_B]);
  });

  it('rejects an invalid window account or workspace with AWM-VAL-001', async () => {
    const h = setup();
    expect((await rejection(h.service.visibleAccounts(BILLING, ''))).details).toEqual({
      field: 'windowAccountId',
      reason: 'empty',
    });
    expect(
      (await rejection(h.service.visibleAccounts(untyped<WorkspaceRef>({}), ACCOUNT_A))).details,
    ).toEqual({ field: 'workspace.key', reason: 'not-a-string' });
  });
});

describe('retention', () => {
  it("reports each account's configured period in the order asked, read from its folder", async () => {
    const h = setup();
    h.layout.results.set(configDirOf('client-a'), 120);
    h.layout.results.set(configDirOf('client-b'), 365);
    expect(await h.service.retention([ACCOUNT_B, ACCOUNT_A])).toEqual([
      { accountId: ACCOUNT_B, cleanupPeriodDays: 365, assumedDefault: false },
      { accountId: ACCOUNT_A, cleanupPeriodDays: 120, assumedDefault: false },
    ]);
    expect(h.layout.calls).toEqual([configDirOf('client-b'), configDirOf('client-a')]);
  });

  it.each([
    [1, 'short'],
    [89, 'short'],
    [90, undefined],
    [100_000, undefined],
  ])('flags %i days as %s', async (days, warning) => {
    const h = setup();
    h.layout.results.set(configDirOf('client-a'), days);
    const [info] = await h.service.retention([ACCOUNT_A]);
    expect(info).toEqual({
      accountId: ACCOUNT_A,
      cleanupPeriodDays: days,
      assumedDefault: false,
      ...(warning === undefined ? {} : { warning }),
    });
  });

  it("assumes Claude Code's 30-day default when the value is not set (a short period)", async () => {
    const h = setup();
    const [info] = await h.service.retention([ACCOUNT_A]);
    expect(info).toEqual({ accountId: ACCOUNT_A, assumedDefault: true, warning: 'short' });
    expect(info).not.toHaveProperty('cleanupPeriodDays');
  });

  it('reads the default account from the default config dir', async () => {
    const h = setup();
    h.layout.results.set(DEFAULT_CONFIG_DIR, 180);
    expect(await h.service.retention([ACCOUNT_C])).toEqual([
      { accountId: ACCOUNT_C, cleanupPeriodDays: 180, assumedDefault: false },
    ]);
    expect(h.layout.calls).toEqual([DEFAULT_CONFIG_DIR]);
  });

  it('reports failures per account as unreadable and logs codes only', async () => {
    const h = setup();
    h.layout.results.set(configDirOf('client-a'), new AwmError('AWM-VAL-001'));
    h.layout.results.set(configDirOf('client-b'), 200);
    h.accounts.failures.set(ACCOUNT_C, new Error(`EACCES ${DEFAULT_CONFIG_DIR}`));
    expect(await h.service.retention([ACCOUNT_A, ACCOUNT_B, ACCOUNT_GONE, ACCOUNT_C])).toEqual([
      { accountId: ACCOUNT_A, assumedDefault: true, warning: 'unreadable' },
      { accountId: ACCOUNT_B, cleanupPeriodDays: 200, assumedDefault: false },
      { accountId: ACCOUNT_GONE, assumedDefault: true, warning: 'unreadable' },
      { accountId: ACCOUNT_C, assumedDefault: true, warning: 'unreadable' },
    ]);
    const log = h.logText();
    expect(log).toContain(`accountId=${ACCOUNT_A}, code=AWM-VAL-001`);
    expect(log).toContain(`accountId=${ACCOUNT_GONE}, code=AWM-CFG-006`);
    expect(log).toContain(`accountId=${ACCOUNT_C}, code=AWM-INT-001`);
    expect(log).not.toContain('.claude');
    expect(log).not.toContain('EACCES');
  });

  it.each([
    ['zero', 0],
    ['a negative number', -5],
    ['a fraction', 1.5],
    ['NaN', Number.NaN],
    ['infinity', Number.POSITIVE_INFINITY],
    ['a string', '30'],
    ['null', null],
  ])('treats %s from the layout as unreadable', async (_name, value) => {
    const h = setup();
    h.layout.results.set(configDirOf('client-a'), value);
    expect(await h.service.retention([ACCOUNT_A])).toEqual([
      { accountId: ACCOUNT_A, assumedDefault: true, warning: 'unreadable' },
    ]);
    expect(h.logText()).toContain('The retention setting of an account has an unusable value');
  });

  it('returns one entry per distinct account and nothing for an empty list', async () => {
    const h = setup();
    expect(await h.service.retention([])).toEqual([]);
    const infos = await h.service.retention([ACCOUNT_A, ACCOUNT_B, ACCOUNT_A]);
    expect(infos.map((info) => info.accountId)).toEqual([ACCOUNT_A, ACCOUNT_B]);
  });

  it('rejects a list that is not an array of account ids (AWM-VAL-001)', async () => {
    const h = setup();
    expect((await rejection(h.service.retention(untyped<string[]>('x')))).details).toEqual({
      field: 'accountIds',
      reason: 'not-an-array',
    });
    expect((await rejection(h.service.retention([ACCOUNT_A, '']))).details).toEqual({
      field: 'accountIds',
      reason: 'empty',
    });
    expect(h.layout.calls).toEqual([]);
  });
});

describe('onDidChange', () => {
  it('fires once for each change made in this window, never for a change that changes nothing', async () => {
    const h = setup();
    await h.service.disableProjectSharing(BILLING);
    expect(h.events.count).toBe(0);
    await h.service.enableProjectSharing(BILLING, [ACCOUNT_A, ACCOUNT_B]);
    expect(h.events.count).toBe(1);
    await h.service.disableProjectSharing(BILLING);
    expect(h.events.count).toBe(2);
  });

  it('fires when another window changes the grants or removes an account they name, not for other changes', async () => {
    const h = setup();
    await h.service.policyFor(BILLING);
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    h.registry.externalChange((doc) => ({ ...doc, shareGrants: [billing] }));
    expect(h.events.count).toBe(1);
    h.registry.externalChange((doc) => ({
      ...doc,
      accounts: doc.accounts.map((record) => ({ ...record, label: `${record.label} 2` })),
      preferences: { defaultAccountId: ACCOUNT_A },
    }));
    h.registry.externalChange(withoutAccount(ACCOUNT_C));
    expect(h.events.count).toBe(1);
    h.registry.externalChange(withoutAccount(ACCOUNT_B));
    expect(h.events.count).toBe(2);
  });

  it('fires for the first registry event when nothing was read before (no baseline to compare with)', async () => {
    const h = setup();
    h.registry.externalChange(withoutAccount(ACCOUNT_C));
    expect(h.events.count).toBe(1);
    h.registry.externalChange(withoutAccount(ACCOUNT_B));
    expect(h.events.count).toBe(1);
  });

  it('fires when global sharing is switched on or off, not for other settings', async () => {
    const h = setup();
    await h.setGlobalSharing(true);
    expect(h.events.count).toBe(1);
    await h.setGlobalSharing(true);
    await h.settingsPort.update('agentWorkspaceManager.sessions.showPreviews', false, 'global');
    expect(h.events.count).toBe(1);
    await h.setGlobalSharing(false);
    expect(h.events.count).toBe(2);
    expect(h.logText()).toContain('Global history sharing setting changed {enabled=false}');
  });

  it('stops firing after dispose (queries keep working)', async () => {
    const billing = projectGrant(G1, BILLING, [ACCOUNT_A, ACCOUNT_B]);
    const h = setup();
    h.service.dispose();
    h.registry.externalChange((doc) => ({ ...doc, shareGrants: [billing] }));
    await h.setGlobalSharing(true);
    expect(h.events.count).toBe(0);
    expect(await h.service.policyFor(BILLING)).toEqual({ mode: 'per-project', grant: billing });
  });
});

describe('error mapping', () => {
  it("keeps the registry store's own AwmError (e.g. a read-only registry) and fires nothing", async () => {
    const h = setup();
    h.registry.failNextUpdate = new AwmError('AWM-CFG-004', {
      details: { reason: 'newer-schema' },
    });
    const error = await rejection(h.service.enableProjectSharing(BILLING, [ACCOUNT_A, ACCOUNT_B]));
    expect(error).toMatchObject({ code: 'AWM-CFG-004', details: { reason: 'newer-schema' } });
    expect(h.events.count).toBe(0);
  });

  it('maps any other failure of the registry to an AwmError', async () => {
    const h = setup();
    const failure = new Error('unexpected store failure');
    h.registry.failNextUpdate = failure;
    const updateError = await rejection(h.service.disableGlobalSharing());
    expect(updateError.code).toBe('AWM-INT-001');
    expect(updateError.cause).toBe(failure);
    h.registry.failNextRead = Object.assign(new Error('denied'), { code: 'EACCES' });
    expect((await rejection(h.service.policyFor(BILLING))).code).toBe('AWM-PERM-001');
  });

  it('reports a grant the store did not keep as AWM-INT-001', async () => {
    const h = setup();
    h.registry.rewriteSaved = (doc: RegistryDocument) => ({ ...doc, shareGrants: [] });
    const error = await rejection(h.service.enableProjectSharing(BILLING, [ACCOUNT_A, ACCOUNT_B]));
    expect(error).toMatchObject({ code: 'AWM-INT-001', details: { reason: 'grant-not-saved' } });
  });

  it('returns the grant as the store saved it (uuids compared without regard to case)', async () => {
    const upper = '00000000-0000-4000-8000-0000000000AB';
    const h = setup({ ids: { uuid: () => upper } });
    h.registry.rewriteSaved = (doc: RegistryDocument) => ({
      ...doc,
      shareGrants: doc.shareGrants.map((grant) => ({ ...grant, id: grant.id.toLowerCase() })),
    });
    const grant = await h.service.enableProjectSharing(BILLING, [ACCOUNT_A, ACCOUNT_B]);
    expect(grant.id).toBe(upper.toLowerCase());
  });
});
