import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { AwmError } from '../../../../src/core/errors';
import type { AccountView } from '../../../../src/modules/accounts/types';
import { COMMANDS } from '../../../../src/shared/ids';
import {
  STATUS_BAR_ITEM_ID,
  STATUS_BAR_PRIORITY,
  STATUS_REFRESH_MS,
  StatusBarController,
  registerStatusBar,
} from '../../../../src/ui/status-bar/status-bar-controller';
import { fake } from '../../../support/vscode-fake';
import {
  ACCOUNT_A,
  HOME,
  accountRecord,
  accountView,
  createUiHarness,
  minutesAgo,
  settle,
  themeColorId,
  windowState,
  type UiHarness,
} from '../views/support/ui-services';

interface FakeItem {
  text: string;
  tooltip: vscode.MarkdownString | undefined;
  command: unknown;
  backgroundColor: vscode.ThemeColor | undefined;
  visible: boolean;
  disposed?: boolean;
  name?: string;
  accessibilityInformation?: vscode.AccessibilityInformation;
}

let harness: UiHarness;
let controller: StatusBarController | undefined;

function item(): FakeItem {
  return fake.state.statusBarItems[0] as unknown as FakeItem;
}

beforeEach(() => {
  fake.reset();
  harness = createUiHarness();
  harness.accounts.views = [accountView(accountRecord(ACCOUNT_A, 'Client A'))];
});

afterEach(() => {
  controller?.dispose();
  controller = undefined;
  vi.useRealTimers();
});

describe('StatusBarController', () => {
  it('creates one left-aligned item that opens the account switcher', () => {
    const create = vi.spyOn(vscode.window, 'createStatusBarItem');
    controller = new StatusBarController(harness.services);
    expect(create).toHaveBeenCalledWith(
      STATUS_BAR_ITEM_ID,
      vscode.StatusBarAlignment.Left,
      STATUS_BAR_PRIORITY,
    );
    expect(STATUS_BAR_ITEM_ID).toBe('agentWorkspaceManager.account');
    expect(item().name).toBe('Agent Workspace Manager account');
    expect(item().command).toBe(COMMANDS.switchAccount);
  });

  it('renders the window state when registered', async () => {
    harness.windowAccount.current = windowState({
      phase: 'active',
      selectedAccountId: ACCOUNT_A,
      selectedLabel: 'Client A',
      verifiedAt: minutesAgo(5),
    });
    const context = { subscriptions: [] as Array<{ dispose(): unknown }> };
    controller = registerStatusBar(context, harness.services);
    expect(context.subscriptions).toEqual([controller]);
    await settle();
    expect(item().text).toBe('$(account) Client A');
    expect(item().visible).toBe(true);
    expect(item().backgroundColor).toBeUndefined();
    expect(item().accessibilityInformation).toEqual({
      label: 'Claude Code account for this window: Client A, verified 5 minutes ago.',
    });
    expect(item().tooltip?.value).toContain('Verified 5 minutes ago');
  });

  it('shows the panel folder relative to the home folder', async () => {
    harness.windowAccount.current = windowState({
      phase: 'active',
      selectedAccountId: ACCOUNT_A,
      panel: {
        source: 'inherited-environment',
        appliedByExtension: false,
        configDir: `${HOME}/.claude-clients/elsewhere`,
      },
    });
    controller = new StatusBarController(harness.services);
    await controller.render();
    expect(item().tooltip?.value).toContain(
      'Claude Code panel\\: \\~/\\.claude\\-clients/elsewhere',
    );
  });

  it('uses the warning background for conflicts', async () => {
    harness.windowAccount.current = windowState({
      phase: 'conflict',
      selectedAccountId: ACCOUNT_A,
      conflicts: [{ kind: 'secure-storage-redirect' }],
    });
    controller = new StatusBarController(harness.services);
    await controller.render();
    expect(themeColorId(item().backgroundColor)).toBe('statusBarItem.warningBackground');
  });

  it('is hidden while the setting disables it and re-appears when enabled', async () => {
    harness.settings.snapshot = { ...harness.settings.snapshot, statusBarEnabled: false };
    controller = new StatusBarController(harness.services);
    await controller.render();
    expect(item().visible).toBe(false);
    expect(harness.accounts.listCalls).toBe(0);
    harness.settings.change({ statusBarEnabled: true });
    await settle();
    expect(item().visible).toBe(true);
    expect(item().text).toBe('$(account) No account');
  });

  it('re-renders when the window account or the accounts change', async () => {
    controller = new StatusBarController(harness.services);
    await controller.render();
    harness.windowAccount.change({ phase: 'switching', selectedAccountId: ACCOUNT_A });
    await settle();
    expect(item().text).toBe('$(account) Client A $(sync~spin)');
    harness.accounts.views = [
      accountView(accountRecord(ACCOUNT_A, 'Renamed'), { health: 'mismatch' }),
    ];
    harness.windowAccount.current = { ...harness.windowAccount.current, phase: 'active' };
    harness.accounts.fire();
    await settle();
    expect(item().text).toBe('$(account) Renamed $(warning)');
  });

  it('still renders, without claiming an unavailable account, when accounts fail', async () => {
    harness.accounts.failure = new AwmError('AWM-CFG-004');
    harness.windowAccount.current = windowState({
      phase: 'verification-required',
      selectedAccountId: ACCOUNT_A,
      selectedLabel: 'Client A',
    });
    controller = new StatusBarController(harness.services);
    await controller.render();
    expect(item().text).toBe('$(account) Client A · verify');
    expect(harness.logs.lines.some((line) => line.line.includes('AWM-CFG-004'))).toBe(true);
  });

  it('lets the newest render win over an older one that finishes later', async () => {
    let release: (views: readonly AccountView[]) => void = () => undefined;
    const slow = new Promise<readonly AccountView[]>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const fast = harness.accounts.views;
    harness.accounts.list = () => (++calls === 1 ? slow : Promise.resolve(fast));
    harness.windowAccount.current = windowState({
      phase: 'active',
      selectedAccountId: ACCOUNT_A,
      selectedLabel: 'Client A',
    });
    controller = new StatusBarController(harness.services);
    const first = controller.render();
    await controller.render();
    expect(item().text).toBe('$(account) Client A');
    release([]);
    await first;
    expect(item().text).toBe('$(account) Client A');
  });

  it('logs unexpected failures instead of throwing', async () => {
    controller = new StatusBarController(harness.services);
    vi.spyOn(harness.windowAccount, 'state').mockImplementation(() => {
      throw new Error('state unavailable');
    });
    await expect(controller.render()).resolves.toBeUndefined();
    expect(
      harness.logs.lines.some((line) => line.line.includes('The status bar could not be updated')),
    ).toBe(true);
  });

  it('refreshes relative times every minute and stops when disposed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    controller = new StatusBarController(harness.services);
    vi.advanceTimersByTime(STATUS_REFRESH_MS);
    await settle();
    expect(harness.accounts.listCalls).toBe(1);
    controller.dispose();
    expect(item().disposed).toBe(true);
    vi.advanceTimersByTime(STATUS_REFRESH_MS);
    harness.windowAccount.change({ phase: 'switching' });
    await settle();
    expect(harness.accounts.listCalls).toBe(1);
  });

  it('does not touch a disposed item when a pending render finishes', async () => {
    controller = new StatusBarController(harness.services);
    const pending = controller.render();
    controller.dispose();
    await pending;
    expect(item().visible).toBe(false);
  });
});
