import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import * as vscode from 'vscode';

import { AwmError } from '../../../../src/core/errors';
import type { DiagnosticReport } from '../../../../src/modules/diagnostics/types';
import { CONTEXT_KEYS, VIEWS } from '../../../../src/shared/ids';
import { VIEW_REFRESH_MS, registerViews } from '../../../../src/ui/views/index';
import type { ToolNode, TreeNode } from '../../../../src/ui/views/nodes';
import type { ViewsApi } from '../../../../src/ui/views/views-api';
import { createFakeExtensionContext, fake } from '../../../support/vscode-fake';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  NOW,
  accountRecord,
  accountView,
  createUiHarness,
  journal,
  settle,
  windowState,
  type HarnessOptions,
  type UiHarness,
} from './support/ui-services';

interface FakeTreeView {
  badge: vscode.ViewBadge | undefined;
  message: string | undefined;
  description: string | undefined;
  visible: boolean;
  reveal: (element: unknown, options?: unknown) => Promise<void>;
}

interface Provider {
  readonly onDidChangeTreeData: vscode.Event<unknown>;
  getChildren(element?: TreeNode): Promise<TreeNode[]>;
  getTreeItem(element: TreeNode): vscode.TreeItem;
}

let harness: UiHarness;
let context: ReturnType<typeof createFakeExtensionContext>;
let api: ViewsApi;
let createTreeView: MockInstance<typeof vscode.window.createTreeView>;

function start(options: HarnessOptions = {}): void {
  harness = createUiHarness(options);
  api = registerViews(context, harness.services);
}

function view(id: string): FakeTreeView {
  const index = createTreeView.mock.calls.findIndex((call) => call[0] === id);
  return createTreeView.mock.results[index]?.value as FakeTreeView;
}

function provider(id: string): Provider {
  return fake.state.treeProviders.get(id) as Provider;
}

function changeCounter(id: string): () => number {
  let changes = 0;
  provider(id).onDidChangeTreeData(() => changes++);
  return () => changes;
}

function contextValue(key: string): unknown {
  return fake.state.executedCommands
    .filter((entry) => entry.command === 'setContext' && entry.args[0] === key)
    .at(-1)?.args[1];
}

beforeEach(() => {
  fake.reset();
  context = createFakeExtensionContext('/fake/storage');
  createTreeView = vi.spyOn(vscode.window, 'createTreeView');
});

afterEach(() => {
  api.dispose();
  vi.useRealTimers();
});

describe('registerViews', () => {
  it('creates the five views and registers the API for disposal', () => {
    start();
    expect(createTreeView.mock.calls.map((call) => call[0])).toEqual([
      VIEWS.accounts,
      VIEWS.workspaces,
      VIEWS.sessions,
      VIEWS.tools,
      VIEWS.diagnostics,
    ]);
    const options = createTreeView.mock.calls.map(
      (call) => (call[1] as { showCollapseAll?: boolean }).showCollapseAll ?? false,
    );
    expect(options).toEqual([false, true, true, false, true]);
    expect(context.subscriptions).toContain(api);
  });

  it('publishes the context keys owned by the views', async () => {
    start();
    await settle();
    expect(contextValue(CONTEXT_KEYS.sessionsFiltered)).toBe(false);
    expect(contextValue(CONTEXT_KEYS.environmentSupported)).toBe(true);
    expect(contextValue(CONTEXT_KEYS.accountCount)).toBe(0);
  });
});

describe('view notices', () => {
  it('explains Restricted Mode while a view has items and keeps the welcome of an empty view', async () => {
    start({ descriptor: { trusted: false } });
    await provider(VIEWS.accounts).getChildren();
    expect(view(VIEWS.accounts).message).toBeUndefined();
    harness.accounts.views = [accountView(accountRecord(ACCOUNT_A, 'A'))];
    await provider(VIEWS.accounts).getChildren();
    expect(view(VIEWS.accounts).message).toBe(
      'Restricted Mode: you can browse accounts, but signing in, verifying and switching accounts require a trusted workspace.',
    );
    await provider(VIEWS.tools).getChildren();
    expect(view(VIEWS.tools).message).toMatch(/^Restricted Mode: restoring backups/);
  });

  it('clears the notices and re-renders every view when trust is granted', async () => {
    start({ descriptor: { trusted: false } });
    await provider(VIEWS.tools).getChildren();
    const counters = [
      VIEWS.accounts,
      VIEWS.workspaces,
      VIEWS.sessions,
      VIEWS.tools,
      VIEWS.diagnostics,
    ].map(changeCounter);
    harness.workspace.grantTrust();
    expect(counters.map((count) => count())).toEqual([1, 1, 1, 1, 1]);
    await provider(VIEWS.tools).getChildren();
    expect(view(VIEWS.tools).message).toBeUndefined();
  });

  it('names unsupported environments', async () => {
    start({ environment: { remoteName: 'ssh-remote' } });
    await provider(VIEWS.tools).getChildren();
    expect(view(VIEWS.tools).message).toBe(
      'Remote windows (ssh-remote) are not supported in this version. Agent Workspace Manager works in local desktop windows only.',
    );
    await settle();
    expect(contextValue(CONTEXT_KEYS.environmentSupported)).toBe(false);
  });
});

describe('pending recovery', () => {
  it('shows a badge, the recovery entry state and the context key', async () => {
    harness = createUiHarness();
    harness.transactions.incomplete = [journal('j1'), journal('j2')];
    api = registerViews(context, harness.services);
    await settle();
    expect(view(VIEWS.tools).badge).toEqual({
      value: 2,
      tooltip: 'Interrupted operations that need recovery: 2',
    });
    expect(contextValue(CONTEXT_KEYS.pendingRecovery)).toBe(true);
    const tools = (await provider(VIEWS.tools).getChildren()) as ToolNode[];
    const recovery = tools.find((node) => node.toolId === 'recovery');
    expect(provider(VIEWS.tools).getTreeItem(recovery!).description).toBe('needs attention: 2');
    harness.transactions.incomplete = [];
    api.refreshTools();
    await settle();
    expect(view(VIEWS.tools).badge).toBeUndefined();
    expect(contextValue(CONTEXT_KEYS.pendingRecovery)).toBe(false);
  });

  it('logs a failing check without a badge', async () => {
    harness = createUiHarness();
    harness.transactions.failure = new AwmError('AWM-FS-002');
    api = registerViews(context, harness.services);
    await settle();
    expect(view(VIEWS.tools).badge).toBeUndefined();
    expect(
      harness.logs.lines.some((line) =>
        line.line.includes('Interrupted operations could not be checked'),
      ),
    ).toBe(true);
  });

  it('ignores a check that finishes after the views were disposed', async () => {
    harness = createUiHarness();
    harness.transactions.incomplete = [journal('j1')];
    api = registerViews(context, harness.services);
    api.dispose();
    await settle();
    expect(view(VIEWS.tools).badge).toBeUndefined();
  });
});

describe('session filter', () => {
  it('persists the filter, publishes the context key, describes the view and re-lists', async () => {
    start();
    harness.windowAccount.current = windowState({ phase: 'active', selectedAccountId: ACCOUNT_A });
    await provider(VIEWS.sessions).getChildren();
    const changes = changeCounter(VIEWS.sessions);
    await api.setSessionFilter({ text: '  login  ', accountIds: [ACCOUNT_A, 'bogus'] });
    expect(api.getSessionFilter()).toEqual({ text: 'login', accountIds: [ACCOUNT_A] });
    expect(context.workspaceState.get('awm.sessions.filter')).toEqual({
      text: 'login',
      accountIds: [ACCOUNT_A],
    });
    expect(contextValue(CONTEXT_KEYS.sessionsFiltered)).toBe(true);
    expect(view(VIEWS.sessions).description).toBe('Filter: login · selected accounts');
    expect(changes()).toBe(1);
    await provider(VIEWS.sessions).getChildren();
    expect(harness.sessions.queries.at(-1)?.text).toBe('login');
    await api.setSessionFilter({});
    expect(context.workspaceState.get('awm.sessions.filter')).toBeUndefined();
    expect(contextValue(CONTEXT_KEYS.sessionsFiltered)).toBe(false);
    expect(view(VIEWS.sessions).description).toBeUndefined();
  });

  it('restores the stored filter of the workspace', () => {
    void context.workspaceState.update('awm.sessions.filter', { text: 'saved' });
    start();
    expect(api.getSessionFilter()).toEqual({ text: 'saved' });
    expect(contextValue(CONTEXT_KEYS.sessionsFiltered)).toBe(true);
    expect(view(VIEWS.sessions).description).toBe('Filter: saved');
  });

  it('reports a failing persistence after applying the filter', async () => {
    start();
    vi.spyOn(context.workspaceState, 'update').mockRejectedValueOnce(new Error('disk full'));
    await expect(api.setSessionFilter({ text: 'x' })).rejects.toThrow('disk full');
    expect(api.getSessionFilter()).toEqual({ text: 'x' });
    expect(view(VIEWS.sessions).description).toBe('Filter: x');
  });
});

describe('diagnostics report', () => {
  it('shows the report time and clears it', () => {
    start();
    const report: DiagnosticReport = {
      generatedAt: NOW,
      extensionVersion: '0.1.0',
      vscodeVersion: '1.148.0',
      platform: 'darwin',
      checks: [],
    };
    api.setDiagnosticsReport(report);
    expect(api.getDiagnosticsReport()).toBe(report);
    const expected = new Intl.DateTimeFormat('en', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(NOW));
    expect(view(VIEWS.diagnostics).description).toBe(`Report of ${expected}`);
    api.setDiagnosticsReport({ ...report, generatedAt: 'garbled' });
    expect(view(VIEWS.diagnostics).description).toBe('Report of garbled');
    api.setDiagnosticsReport(undefined);
    expect(api.getDiagnosticsReport()).toBeUndefined();
    expect(view(VIEWS.diagnostics).description).toBeUndefined();
  });
});

describe('revealAccount', () => {
  it('reveals and selects a listed account only', async () => {
    start();
    harness.accounts.views = [accountView(accountRecord(ACCOUNT_A, 'A'))];
    const reveal = vi.spyOn(view(VIEWS.accounts), 'reveal');
    await api.revealAccount(ACCOUNT_A);
    expect(reveal).toHaveBeenCalledWith(
      { kind: 'account', accountId: ACCOUNT_A },
      { select: true, focus: true },
    );
    await api.revealAccount(ACCOUNT_B);
    await api.revealAccount('not-a-uuid');
    expect(reveal).toHaveBeenCalledTimes(1);
  });
});

describe('refresh triggers', () => {
  it('re-renders the views that show what changed', () => {
    start();
    const accounts = changeCounter(VIEWS.accounts);
    const workspaces = changeCounter(VIEWS.workspaces);
    const sessions = changeCounter(VIEWS.sessions);
    const tools = changeCounter(VIEWS.tools);
    harness.accounts.fire();
    expect([accounts(), workspaces(), sessions(), tools()]).toEqual([1, 1, 1, 0]);
    harness.bindings.fire();
    expect([accounts(), workspaces(), sessions(), tools()]).toEqual([2, 2, 1, 0]);
    harness.history.fire();
    expect([accounts(), workspaces(), sessions(), tools()]).toEqual([2, 2, 2, 1]);
    harness.workspace.change({ folders: ['/work/other'] });
    expect([accounts(), workspaces(), sessions(), tools()]).toEqual([2, 3, 3, 2]);
    api.refreshAccounts();
    api.refreshWorkspaces();
    api.refreshSessions();
    expect([accounts(), workspaces(), sessions(), tools()]).toEqual([3, 4, 4, 2]);
  });

  it('re-lists sessions when the selected account changes, not on every phase', async () => {
    start();
    harness.windowAccount.change({ phase: 'switching', selectedAccountId: ACCOUNT_A });
    await provider(VIEWS.sessions).getChildren();
    const queries = harness.sessions.queries.length;
    harness.windowAccount.change({ phase: 'active' });
    await provider(VIEWS.sessions).getChildren();
    expect(harness.sessions.queries).toHaveLength(queries);
    harness.windowAccount.change({ phase: 'switching', selectedAccountId: ACCOUNT_B });
    await provider(VIEWS.sessions).getChildren();
    expect(harness.sessions.queries).toHaveLength(queries + 1);
  });

  it('re-lists sessions only when list settings change', async () => {
    start();
    harness.windowAccount.current = windowState({ phase: 'active', selectedAccountId: ACCOUNT_A });
    await provider(VIEWS.sessions).getChildren();
    harness.settings.change({ statusBarEnabled: false });
    await provider(VIEWS.sessions).getChildren();
    expect(harness.sessions.queries).toHaveLength(1);
    harness.settings.change({ maxSessionsPerAccount: 40 });
    await provider(VIEWS.sessions).getChildren();
    expect(harness.sessions.queries).toHaveLength(2);
    harness.settings.change({ showPreviews: false });
    await provider(VIEWS.sessions).getChildren();
    expect(harness.sessions.queries).toHaveLength(3);
  });

  it('refreshes relative times of visible views every minute', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    start();
    const accounts = changeCounter(VIEWS.accounts);
    const sessions = changeCounter(VIEWS.sessions);
    view(VIEWS.sessions).visible = false;
    vi.advanceTimersByTime(VIEW_REFRESH_MS);
    expect([accounts(), sessions()]).toEqual([1, 0]);
    view(VIEWS.sessions).visible = true;
    vi.advanceTimersByTime(VIEW_REFRESH_MS);
    expect([accounts(), sessions()]).toEqual([2, 1]);
    view(VIEWS.accounts).visible = false;
    vi.advanceTimersByTime(VIEW_REFRESH_MS);
    expect([accounts(), sessions()]).toEqual([2, 2]);
    api.dispose();
    vi.advanceTimersByTime(VIEW_REFRESH_MS);
    expect([accounts(), sessions()]).toEqual([2, 2]);
  });

  it('stops following the services once disposed (dispose is idempotent)', () => {
    start();
    const accounts = changeCounter(VIEWS.accounts);
    api.dispose();
    api.dispose();
    harness.accounts.fire();
    expect(accounts()).toBe(0);
    expect(fake.state.treeProviders.size).toBe(0);
  });
});
