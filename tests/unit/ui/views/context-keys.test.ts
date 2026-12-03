/** src/ui/context-keys.ts (kept with the views tests: the views own and drive the context keys). */
import { beforeEach, describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { AccountView } from '../../../../src/modules/accounts/types';
import { CONTEXT_KEYS } from '../../../../src/shared/ids';
import {
  ContextKeys,
  ContextKeysController,
  type ContextKeyValue,
} from '../../../../src/ui/context-keys';
import { fake } from '../../../support/vscode-fake';
import {
  ACCOUNT_A,
  BINDING_1,
  accountRecord,
  accountView,
  bindingRecord,
  createUiHarness,
  settle,
  type UiHarness,
} from './support/ui-services';

interface Published {
  readonly key: string;
  readonly value: ContextKeyValue;
}

let harness: UiHarness;
let published: Published[];
let controller: ContextKeysController;

function recorder(command: string, ...args: unknown[]): Promise<unknown> {
  expect(command).toBe('setContext');
  published.push({ key: String(args[0]), value: args[1] as ContextKeyValue });
  return Promise.resolve(undefined);
}

function latest(key: string): ContextKeyValue | undefined {
  return published.filter((entry) => entry.key === key).at(-1)?.value;
}

beforeEach(() => {
  fake.reset();
  published = [];
  harness = createUiHarness();
  controller = new ContextKeysController(
    harness.services,
    new ContextKeys(harness.services.logger, recorder),
  );
});

describe('ContextKeys', () => {
  it('publishes a value only when it changes', () => {
    const keys = new ContextKeys(harness.services.logger, recorder);
    keys.set(CONTEXT_KEYS.accountCount, 1);
    keys.set(CONTEXT_KEYS.accountCount, 1);
    keys.set(CONTEXT_KEYS.accountCount, 2);
    expect(published).toEqual([
      { key: 'agentWorkspaceManager.accountCount', value: 1 },
      { key: 'agentWorkspaceManager.accountCount', value: 2 },
    ]);
    expect(keys.get(CONTEXT_KEYS.accountCount)).toBe(2);
  });

  it('uses the setContext command of VS Code by default', async () => {
    new ContextKeys(harness.services.logger).set(CONTEXT_KEYS.windowPhase, 'active');
    await settle();
    expect(fake.state.executedCommands).toEqual([
      { command: 'setContext', args: ['agentWorkspaceManager.windowPhase', 'active'] },
    ]);
  });

  it('logs a failing setContext instead of throwing', async () => {
    const keys = new ContextKeys(harness.services.logger, () => Promise.reject(new Error('boom')));
    keys.set(CONTEXT_KEYS.sessionsFiltered, true);
    await settle();
    expect(
      harness.logs.lines.some((line) => line.line.includes('A context key could not be set')),
    ).toBe(true);
  });
});

describe('ContextKeysController', () => {
  it('publishes the initial values of every service-backed key', async () => {
    harness.accounts.views = [accountView(accountRecord(ACCOUNT_A, 'A'))];
    harness.bindings.resolution = {
      status: 'bound',
      binding: bindingRecord(BINDING_1, 'app', ACCOUNT_A),
      via: 'exact',
    };
    harness.windowAccount.current = {
      ...harness.windowAccount.current,
      phase: 'verification-required',
    };
    controller.start();
    await settle();
    expect(latest(CONTEXT_KEYS.environmentSupported)).toBe(true);
    expect(latest(CONTEXT_KEYS.windowPhase)).toBe('verification-required');
    expect(latest(CONTEXT_KEYS.officialExtensionInstalled)).toBe(true);
    expect(latest(CONTEXT_KEYS.panelSwitchAvailable)).toBe(true);
    expect(latest(CONTEXT_KEYS.accountCount)).toBe(1);
    expect(latest(CONTEXT_KEYS.workspaceBound)).toBe(true);
    controller.setSessionsFiltered(true);
    controller.setPendingRecovery(3);
    expect(latest(CONTEXT_KEYS.sessionsFiltered)).toBe(true);
    expect(latest(CONTEXT_KEYS.pendingRecovery)).toBe(true);
    controller.setPendingRecovery(0);
    expect(latest(CONTEXT_KEYS.pendingRecovery)).toBe(false);
    controller.dispose();
  });

  it('reports unsupported environments and unavailable panel switching', async () => {
    harness = createUiHarness({ environment: { remoteName: 'ssh-remote' } });
    harness.panelAccount.preflightResult = {
      ...harness.panelAccount.preflightResult,
      versionSupported: false,
    };
    controller = new ContextKeysController(
      harness.services,
      new ContextKeys(harness.services.logger, recorder),
    );
    controller.start();
    await settle();
    expect(latest(CONTEXT_KEYS.environmentSupported)).toBe(false);
    expect(latest(CONTEXT_KEYS.panelSwitchAvailable)).toBe(false);
  });

  it.each([
    [{ status: 'unbound' } as const, false],
    [{ status: 'not-bindable', reason: 'empty-window' } as const, false],
    [{ status: 'possibly-moved', candidates: [] } as const, false],
    [
      {
        status: 'account-unavailable',
        binding: bindingRecord(BINDING_1, 'app', ACCOUNT_A),
      } as const,
      true,
    ],
  ])('derives workspaceBound from %o', async (resolution, bound) => {
    harness.bindings.resolution = resolution;
    controller.start();
    await settle();
    expect(latest(CONTEXT_KEYS.workspaceBound)).toBe(bound);
  });

  it('follows the change events of the services', async () => {
    controller.start();
    await settle();
    harness.windowAccount.change({ phase: 'switching', selectedAccountId: ACCOUNT_A });
    expect(latest(CONTEXT_KEYS.windowPhase)).toBe('switching');
    harness.panelAccount.preflightResult = {
      ...harness.panelAccount.preflightResult,
      officialExtensionInstalled: false,
    };
    harness.official.change({ installed: false });
    await settle();
    expect(latest(CONTEXT_KEYS.officialExtensionInstalled)).toBe(false);
    expect(latest(CONTEXT_KEYS.panelSwitchAvailable)).toBe(false);
    harness.accounts.views = [accountView(accountRecord(ACCOUNT_A, 'A'))];
    harness.accounts.fire();
    harness.bindings.resolution = {
      status: 'bound',
      binding: bindingRecord(BINDING_1, 'app', ACCOUNT_A),
      via: 'exact',
    };
    harness.bindings.fire();
    await settle();
    expect(latest(CONTEXT_KEYS.accountCount)).toBe(1);
    expect(latest(CONTEXT_KEYS.workspaceBound)).toBe(true);
    harness.bindings.resolution = { status: 'unbound' };
    harness.workspace.change({ folders: ['/work/other'] });
    await settle();
    expect(latest(CONTEXT_KEYS.workspaceBound)).toBe(false);
    controller.dispose();
    harness.windowAccount.change({ phase: 'active' });
    expect(latest(CONTEXT_KEYS.windowPhase)).toBe('switching');
  });

  it('lets the newest computation win over an older one that finishes later', async () => {
    let releaseFirst: (views: readonly AccountView[]) => void = () => undefined;
    const first = new Promise<readonly AccountView[]>((resolve) => {
      releaseFirst = resolve;
    });
    const second = [accountView(accountRecord(ACCOUNT_A, 'A'))];
    let calls = 0;
    harness.accounts.list = () => (++calls === 1 ? first : Promise.resolve(second));
    controller.updateAccountCount();
    controller.updateAccountCount();
    await settle();
    releaseFirst([]);
    await settle();
    expect(published.filter((entry) => entry.key === CONTEXT_KEYS.accountCount)).toEqual([
      { key: CONTEXT_KEYS.accountCount, value: 1 },
    ]);
  });

  it('keeps the previous value and logs when a service fails', async () => {
    harness.accounts.failure = new AwmError('AWM-CFG-004');
    harness.panelAccount.failure = new Error('preflight failed');
    controller.start();
    await settle();
    expect(latest(CONTEXT_KEYS.accountCount)).toBeUndefined();
    expect(latest(CONTEXT_KEYS.panelSwitchAvailable)).toBeUndefined();
    expect(
      harness.logs.lines.filter((line) =>
        line.line.includes('A context key could not be computed'),
      ),
    ).toHaveLength(2);
  });
});
