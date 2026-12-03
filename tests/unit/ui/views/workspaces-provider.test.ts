import { beforeEach, describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { AwmError } from '../../../../src/core/errors';
import { TimeFormatter } from '../../../../src/ui/views/format';
import type {
  BindingGroupNode,
  BindingNode,
  MessageNode,
  TreeNode,
} from '../../../../src/ui/views/nodes';
import type { WorkspaceBindingView } from '../../../../src/modules/workspaces/types';
import { WorkspacesProvider, bindingFlags } from '../../../../src/ui/views/workspaces-provider';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  BINDING_1,
  BINDING_2,
  accountRecord,
  accountView,
  bindingRecord,
  bindingView,
  createUiHarness,
  type UiHarness,
  themeColorId,
} from './support/ui-services';

type WorkspacesNode = BindingGroupNode | BindingNode | MessageNode;

let harness: UiHarness;
let provider: WorkspacesProvider;

function markdown(item: vscode.TreeItem): string {
  return (item.tooltip as vscode.MarkdownString).value;
}

async function groups(): Promise<{ current: BindingGroupNode; all: BindingGroupNode }> {
  const roots = (await provider.getChildren()) as BindingGroupNode[];
  expect(roots.map((group) => group.group)).toEqual(['current', 'all']);
  return { current: roots[0]!, all: roots[1]! };
}

async function children(group: BindingGroupNode): Promise<WorkspacesNode[]> {
  return provider.getChildren(group);
}

function item(node: TreeNode): vscode.TreeItem {
  return provider.getTreeItem(node as WorkspacesNode);
}

beforeEach(() => {
  harness = createUiHarness();
  harness.accounts.views = [
    accountView(accountRecord(ACCOUNT_A, 'Client A', { color: 'green' })),
    accountView(accountRecord(ACCOUNT_B, 'Client B')),
  ];
  provider = new WorkspacesProvider(
    harness.services,
    new TimeFormatter('en', harness.services.clock),
  );
});

describe('WorkspacesProvider', () => {
  it('renders nothing in an empty window without assignments (welcome content instead)', async () => {
    harness.workspace.descriptor = { ...harness.workspace.descriptor, kind: 'empty', folders: [] };
    expect(await provider.getChildren()).toEqual([]);
  });

  it('shows both groups in an empty window that has assignments, with All expanded', async () => {
    harness.workspace.descriptor = { ...harness.workspace.descriptor, kind: 'empty', folders: [] };
    harness.bindings.resolution = { status: 'not-bindable', reason: 'empty-window' };
    harness.bindings.views = [bindingView(bindingRecord(BINDING_1, 'web', ACCOUNT_A))];
    const { current, all } = await groups();
    expect(item(all).collapsibleState).toBe(2);
    const [message] = await children(current);
    expect(item(message!).label).toBe('Open a folder or workspace to assign an account to it.');
  });

  it('renders the group items', async () => {
    harness.bindings.views = [
      bindingView(bindingRecord(BINDING_1, 'web', ACCOUNT_A)),
      bindingView(bindingRecord(BINDING_2, 'api', ACCOUNT_B)),
    ];
    const { current, all } = await groups();
    const currentItem = item(current);
    expect(currentItem.label).toBe('This workspace');
    expect(currentItem.description).toBe('app');
    expect(currentItem.id).toBe('group:current');
    expect(currentItem.collapsibleState).toBe(2);
    expect(currentItem.contextValue).toBe('awm.group;current');
    const allItem = item(all);
    expect(allItem.label).toBe('All assignments');
    expect(allItem.description).toBe('2');
    expect(allItem.collapsibleState).toBe(1);
    expect(allItem.contextValue).toBe('awm.group;all');
  });

  it('omits the workspace name when VS Code reports none', async () => {
    harness.workspace.descriptor = {
      kind: 'folder',
      folders: ['/x'],
      trusted: true,
      hasNonFileFolders: false,
    };
    const { current } = await groups();
    expect(item(current).description).toBeUndefined();
  });

  it.each([
    [
      { status: 'unbound' } as const,
      'current.unassigned',
      'This workspace has no assigned account.',
    ],
    [
      { status: 'possibly-moved', candidates: [] } as const,
      'current.possibly-moved',
      'This folder may have been moved. Relink its previous assignment from All assignments.',
    ],
    [
      { status: 'not-bindable', reason: 'untitled-multi-root' } as const,
      'current.untitled',
      'Save this workspace to a file to assign an account to it.',
    ],
    [
      { status: 'not-bindable', reason: 'non-file' } as const,
      'current.non-file',
      'Folders that are not on this computer cannot be assigned to an account.',
    ],
  ])('explains a workspace without binding (%o)', async (resolution, messageId, text) => {
    harness.bindings.resolution = resolution;
    const { current } = await groups();
    const nodes = await children(current);
    expect(nodes).toEqual([{ kind: 'message', messageId }]);
    expect(item(nodes[0]!).label).toBe(text);
  });

  it('shows the bound workspace in both groups with distinct ids and the current flag', async () => {
    const record = bindingRecord(BINDING_1, 'app', ACCOUNT_A, {
      applyToWorktrees: true,
      lastSeenAt: '2026-12-01T08:00:00.000Z',
    });
    harness.bindings.views = [bindingView(record, { isCurrent: true, otherWindows: 2 })];
    harness.bindings.resolution = { status: 'bound', binding: record, via: 'exact' };
    const { current, all } = await groups();
    const [inCurrent] = await children(current);
    const [inAll] = await children(all);
    const a = item(inCurrent!);
    const b = item(inAll!);
    expect(a.id).toBe(`binding:current:${BINDING_1}`);
    expect(b.id).toBe(`binding:all:${BINDING_1}`);
    expect(a.label).toBe('app');
    expect(a.description).toBe('Client A');
    expect(a.contextValue).toBe('awm.binding;current');
    expect((a.iconPath as vscode.ThemeIcon).id).toBe('root-folder');
    expect(themeColorId((a.iconPath as vscode.ThemeIcon).color)).toBe('terminal.ansiGreen');
    expect(a.accessibilityInformation?.label).toBe('Workspace app, assigned to Client A.');
    const tooltip = markdown(a);
    expect(tooltip).toContain('Folder\\: /work/app');
    expect(tooltip).toContain('Account\\: Client A');
    expect(tooltip).toContain('Linked git worktrees of this repository use the same account\\.');
    expect(tooltip).toContain('Also open in other windows\\: 2');
    expect(tooltip).toContain('Last opened\\:');
    expect(tooltip).toContain('This workspace is open in this window\\.');
    expect(tooltip).not.toContain('inherits');
    expect(provider.getParent(inCurrent!)).toBe(current);
    expect(provider.getParent(inAll!)).toBe(all);
    expect(provider.getParent(current)).toBeUndefined();
  });

  it('marks an assignment inherited from the main worktree', async () => {
    const record = bindingRecord(BINDING_1, 'repo', ACCOUNT_A, { applyToWorktrees: true });
    harness.bindings.views = [bindingView(record)];
    harness.bindings.resolution = { status: 'bound', binding: record, via: 'worktree' };
    const { current, all } = await groups();
    const [inCurrent] = await children(current);
    const [inAll] = await children(all);
    expect(markdown(item(inCurrent!))).toContain(
      'This window inherits the assignment of the main worktree\\.',
    );
    expect(markdown(item(inAll!))).not.toContain('inherits');
  });

  it('flags missing folders and missing accounts', async () => {
    harness.bindings.views = [
      bindingView(bindingRecord(BINDING_1, 'gone', ACCOUNT_A), { pathExists: false }),
      bindingView(bindingRecord(BINDING_2, 'orphan', ACCOUNT_B), {
        accountMissing: true,
        accountLabel: undefined,
        pathExists: false,
      }),
    ];
    const { all } = await groups();
    const [gone, orphan] = (await children(all)).map(item);
    expect(gone?.description).toBe('Client A · folder missing');
    expect(gone?.contextValue).toBe('awm.binding;missing');
    expect((gone?.iconPath as vscode.ThemeIcon).id).toBe('warning');
    expect(markdown(gone!)).toContain('The folder no longer exists');
    expect(orphan?.description).toBe('account missing · folder missing');
    expect(orphan?.contextValue).toBe('awm.binding;missing;accountMissing');
    expect(orphan?.accessibilityInformation?.label).toBe(
      'Workspace orphan. Its assigned account and its folder are missing.',
    );
    expect(markdown(orphan!)).toContain('The assigned account is no longer managed');
  });

  it('sorts all assignments by name and escapes names in tooltips', async () => {
    harness.bindings.views = [
      bindingView(bindingRecord(BINDING_1, 'zeta', ACCOUNT_A)),
      bindingView(bindingRecord(BINDING_2, '[alpha](command:x)', ACCOUNT_A)),
    ];
    const { all } = await groups();
    const items = (await children(all)).map(item);
    expect(items.map((entry) => entry.label)).toEqual(['[alpha](command:x)', 'zeta']);
    expect(markdown(items[0]!)).toContain('**\\[alpha\\]\\(command\\:x\\)**');
  });

  it('uses the resolution when the listing does not contain the current binding yet', async () => {
    const record = bindingRecord(BINDING_1, 'fresh', ACCOUNT_B);
    harness.bindings.resolution = { status: 'bound', binding: record, via: 'exact' };
    const { current } = await groups();
    const [node] = await children(current);
    const entry = item(node!);
    expect(entry.description).toBe('Client B');
    expect(entry.contextValue).toBe('awm.binding;current');
  });

  it('shows an unavailable account of the current workspace as missing', async () => {
    const record = bindingRecord(BINDING_1, 'app', 'ffffffff-0000-4000-8000-000000000000');
    harness.bindings.resolution = { status: 'account-unavailable', binding: record };
    const { current } = await groups();
    const [node] = await children(current);
    expect(item(node!).description).toBe('account missing');
    expect(item(node!).contextValue).toBe('awm.binding;current;accountMissing');
  });

  it('uses "Unknown account" when a bound account has no label', async () => {
    harness.bindings.views = [
      bindingView(bindingRecord(BINDING_1, 'app', ACCOUNT_A), { accountLabel: undefined }),
    ];
    const { all } = await groups();
    const [node] = await children(all);
    expect(item(node!).description).toBe('Unknown account');
  });

  it('renders uncoloured items when the accounts cannot be read', async () => {
    harness.accounts.failure = new AwmError('AWM-CFG-004');
    harness.bindings.views = [bindingView(bindingRecord(BINDING_1, 'app', ACCOUNT_A))];
    const { all } = await groups();
    const [node] = await children(all);
    expect((item(node!).iconPath as vscode.ThemeIcon).color).toBeUndefined();
    expect(harness.logs.lines.some((line) => line.level === 'error')).toBe(true);
  });

  it('shows a message when the bindings cannot be read', async () => {
    harness.bindings.failure = new AwmError('AWM-CFG-004');
    const nodes = await provider.getChildren();
    expect(nodes).toEqual([{ kind: 'message', messageId: 'load-failed:root' }]);
  });

  it('renders group items even before the first load', () => {
    const all = item({ kind: 'binding-group', group: 'all' });
    expect(all.description).toBe('0');
    expect(all.collapsibleState).toBe(1);
    expect(item({ kind: 'binding-group', group: 'current' }).description).toBeUndefined();
  });

  it('keeps the data of the newest render when an older one finishes later', async () => {
    let release: (views: readonly WorkspaceBindingView[]) => void = () => undefined;
    const slow = new Promise<readonly WorkspaceBindingView[]>((resolve) => {
      release = resolve;
    });
    const fresh = [bindingView(bindingRecord(BINDING_1, 'fresh', ACCOUNT_A))];
    let calls = 0;
    harness.bindings.list = () => (++calls === 1 ? slow : Promise.resolve(fresh));
    const older = provider.getChildren();
    const [, all] = (await provider.getChildren()) as BindingGroupNode[];
    release([bindingView(bindingRecord(BINDING_2, 'stale', ACCOUNT_A))]);
    await older;
    expect((await children(all!)).map((node) => item(node).label)).toEqual(['fresh']);
  });

  it('handles nodes it does not know', async () => {
    harness.bindings.views = [bindingView(bindingRecord(BINDING_1, 'app', ACCOUNT_A))];
    const { all } = await groups();
    const [node] = (await children(all)) as BindingNode[];
    expect(await provider.getChildren(node)).toEqual([]);
    const stray: BindingNode = { kind: 'binding', bindingId: BINDING_2 };
    expect(provider.getParent(stray)).toBeUndefined();
    expect(item(stray).id).toBe(`binding:all:${BINDING_2}`);
    expect(item(stray).label).toBe('This assignment is no longer available.');
  });
});

describe('bindingFlags', () => {
  it('derives the menu flags from the binding view', () => {
    const view = bindingView(bindingRecord(BINDING_1, 'a', ACCOUNT_A), {
      isCurrent: true,
      pathExists: false,
      accountMissing: true,
    });
    expect(bindingFlags(view)).toEqual(['current', 'missing', 'accountMissing']);
  });
});
