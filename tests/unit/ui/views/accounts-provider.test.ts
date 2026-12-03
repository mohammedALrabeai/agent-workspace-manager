import { beforeEach, describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { AwmError } from '../../../../src/core/errors';
import type { AccountView } from '../../../../src/modules/accounts/types';
import {
  AccountsProvider,
  accountFlags,
  accountStateIcon,
} from '../../../../src/ui/views/accounts-provider';
import { TimeFormatter } from '../../../../src/ui/views/format';
import type { AccountNode, MessageNode } from '../../../../src/ui/views/nodes';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  HOME,
  accountRecord,
  accountView,
  createUiHarness,
  minutesAgo,
  windowState,
  type UiHarness,
  themeColorId,
} from './support/ui-services';

let harness: UiHarness;
let provider: AccountsProvider;

function markdown(item: vscode.TreeItem): string {
  return (item.tooltip as vscode.MarkdownString).value;
}

function iconOf(item: vscode.TreeItem): vscode.ThemeIcon {
  return item.iconPath as vscode.ThemeIcon;
}

async function render(): Promise<vscode.TreeItem[]> {
  const nodes = await provider.getChildren();
  return nodes.map((node) => provider.getTreeItem(node));
}

beforeEach(() => {
  harness = createUiHarness();
  provider = new AccountsProvider(
    harness.services,
    new TimeFormatter('en', harness.services.clock),
  );
});

describe('AccountsProvider', () => {
  it('renders no items without accounts (the manifest welcome explains the empty state)', async () => {
    expect(await provider.getChildren()).toEqual([]);
  });

  it('renders one item per account with label, health description, icon and flags', async () => {
    harness.accounts.views = [
      accountView(accountRecord(ACCOUNT_A, 'Client A', { color: 'blue' }), {
        health: 'connected',
        lastVerification: { at: minutesAgo(120), outcome: 'authenticated' },
        isDefault: true,
        boundWorkspaceCount: 2,
      }),
      accountView(accountRecord(ACCOUNT_B, 'Client B', { managedDirectory: false }), {
        health: 'disconnected',
      }),
    ];
    const [a, b] = await render();
    expect(a?.label).toBe('Client A');
    expect(a?.id).toBe(`account:${ACCOUNT_A}`);
    expect(a?.description).toBe('verified · 2 hours ago · default');
    expect(iconOf(a!).id).toBe('pass');
    expect(themeColorId(iconOf(a!).color)).toBe('terminal.ansiBlue');
    expect(a?.contextValue).toBe('awm.account;default;managed;verified');
    expect(a?.accessibilityInformation?.label).toBe(
      'Account Client A, verified · 2 hours ago. Default account for new windows.',
    );
    expect(b?.description).toBe('signed out');
    expect(iconOf(b!).id).toBe('sign-in');
    expect(iconOf(b!).color).toBeUndefined();
    expect(b?.contextValue).toBe('awm.account;signedOut');
  });

  it.each([
    ['unknown', 'verification required', 'circle-large-outline', ''],
    ['verifying', 'checking…', 'sync~spin', ''],
    ['expired', 'sign-in expired', 'history', ';signedOut'],
    ['mismatch', 'different account signed in', 'warning', ';mismatch'],
    ['env-override', 'credentials from environment', 'key', ''],
    ['unsupported-auth', 'unsupported sign-in method', 'circle-slash', ''],
    ['missing-directory', 'folder missing', 'folder-library', ''],
    ['invalid-configuration', 'folder not usable', 'error', ''],
    ['error', 'error (see details)', 'error', ''],
  ] as const)('shows health %s as "%s" with icon %s', async (health, text, icon, flags) => {
    harness.accounts.views = [
      accountView(accountRecord(ACCOUNT_A, 'A', { managedDirectory: false }), { health }),
    ];
    const [item] = await render();
    expect(item?.description).toBe(text);
    expect(iconOf(item!).id).toBe(icon);
    expect(item?.contextValue).toBe(`awm.account${flags}`);
  });

  it('shows a running verification or sign-in before the stored health', async () => {
    harness.accounts.views = [
      accountView(accountRecord(ACCOUNT_A, 'A'), { health: 'connected', verifying: true }),
      accountView(accountRecord(ACCOUNT_B, 'B'), {
        health: 'disconnected',
        authState: 'authenticating',
      }),
    ];
    const [a, b] = await render();
    expect(a?.description).toBe('checking…');
    expect(b?.description).toBe('signing in…');
    expect(iconOf(b!).id).toBe('sync~spin');
    expect(accountStateIcon('signing-in')).toBe('sync~spin');
  });

  it('says "verified" without a time when the verification time is unknown', async () => {
    harness.accounts.views = [accountView(accountRecord(ACCOUNT_A, 'A'), { health: 'connected' })];
    const [item] = await render();
    expect(item?.description).toBe('verified');
    expect(markdown(item!)).toContain('Not verified yet\\.');
  });

  it('builds an escaped tooltip with folder, verification, workspaces and markers', async () => {
    harness.windowAccount.current = windowState({ phase: 'active', selectedAccountId: ACCOUNT_A });
    harness.accounts.views = [
      accountView(accountRecord(ACCOUNT_A, 'Client [A](command:x)'), {
        health: 'connected',
        lastVerification: { at: minutesAgo(5), outcome: 'authenticated' },
        isDefault: true,
        boundWorkspaceCount: 1,
      }),
    ];
    const [item] = await render();
    const tooltip = markdown(item!);
    expect(tooltip).toContain('**Client \\[A\\]\\(command\\:x\\)**');
    expect(tooltip).toContain('Folder\\: \\~/\\.claude\\-clients/client \\[a\\]\\(command\\:x\\)');
    expect(tooltip).toContain('Last verified\\:');
    expect(tooltip).toContain('\\(5 minutes ago\\)');
    expect(tooltip).toContain('One workspace is assigned to this account\\.');
    expect(tooltip).toContain('Default account for new and unassigned windows\\.');
    expect(tooltip).toContain('This window uses this account\\.');
    expect(tooltip).toContain('Folder created by Agent Workspace Manager\\.');
    expect(tooltip).not.toMatch(/(^|[^\\])\[A\]/);
    expect((item!.tooltip as vscode.MarkdownString).isTrusted).toBe(false);
  });

  it('labels the default Claude Code folder', async () => {
    harness.accounts.views = [
      accountView(accountRecord(ACCOUNT_A, 'Personal', { configDir: { kind: 'default' } }), {
        configDirPath: `${HOME}/.claude`,
      }),
    ];
    const [item] = await render();
    expect(markdown(item!)).toContain('Folder\\: \\~/\\.claude \\(Claude Code default folder\\)');
  });

  it('shows the identity only when the user chose to remember it', async () => {
    const identity = { email: 'jane@example.com', orgName: 'Acme' };
    harness.accounts.views = [
      accountView(accountRecord(ACCOUNT_A, 'A', { rememberIdentity: false }), { identity }),
      accountView(accountRecord(ACCOUNT_B, 'B', { rememberIdentity: true }), { identity }),
    ];
    const [hidden, shown] = await render();
    expect(markdown(hidden!)).not.toContain('jane');
    expect(markdown(shown!)).toContain('Last known sign\\-in\\: jane@example\\.com \\(Acme\\)');
  });

  it('falls back to the remembered expected identity and hides absent identities', async () => {
    harness.accounts.views = [
      accountView(
        accountRecord(ACCOUNT_A, 'A', {
          rememberIdentity: true,
          expectedIdentity: { orgName: 'Acme' },
        }),
      ),
      accountView(accountRecord(ACCOUNT_B, 'B', { rememberIdentity: true })),
    ];
    const [expected, absent] = await render();
    expect(markdown(expected!)).toContain('Last known organization\\: Acme');
    expect(markdown(absent!)).not.toContain('Last known');
  });

  it('strips control and bidirectional characters from labels', async () => {
    const rlo = String.fromCharCode(0x202e);
    harness.accounts.views = [accountView(accountRecord(ACCOUNT_A, `Client${rlo}A`))];
    const [item] = await render();
    expect(item?.label).toBe('Client A');
  });

  it('shows a message instead of failing when the accounts cannot be listed', async () => {
    harness.accounts.failure = new AwmError('AWM-CFG-004');
    const nodes = await provider.getChildren();
    expect(nodes).toEqual([{ kind: 'message', messageId: 'load-failed:root' }]);
    const item = provider.getTreeItem(nodes[0] as MessageNode);
    expect(item.label).toBe('This list could not be loaded. Show the logs for details.');
    expect(item.id).toBe('message:load-failed:root');
    expect((item.iconPath as vscode.ThemeIcon).id).toBe('warning');
    expect(harness.logs.lines.some((line) => line.line.includes('AWM-CFG-004'))).toBe(true);
    expect(await provider.getChildren(nodes[0])).toEqual([]);
  });

  it('renders a message node it never created as an empty info leaf', () => {
    const entry = provider.getTreeItem({ kind: 'message', messageId: 'unknown' });
    expect(entry.label).toBe('');
    expect(entry.id).toBe('message:unknown');
    expect((entry.iconPath as vscode.ThemeIcon).id).toBe('info');
  });

  it('reuses node objects for reveal and knows which accounts are listed', async () => {
    harness.accounts.views = [accountView(accountRecord(ACCOUNT_A, 'A'))];
    const [node] = (await provider.getChildren()) as AccountNode[];
    expect(provider.nodeFor(ACCOUNT_A)).toBe(node);
    expect(await provider.contains(ACCOUNT_A)).toBe(true);
    expect(await provider.contains(ACCOUNT_B)).toBe(false);
    expect(provider.getParent()).toBeUndefined();
    expect(await provider.getChildren(node)).toEqual([]);
    const unknown = provider.getTreeItem(provider.nodeFor(ACCOUNT_B));
    expect(unknown.label).toBe('Unknown account');
    expect(unknown.id).toBe(`account:${ACCOUNT_B}`);
  });

  it('keeps the data of the newest render when an older one finishes later', async () => {
    let release: (views: readonly AccountView[]) => void = () => undefined;
    const slow = new Promise<readonly AccountView[]>((resolve) => {
      release = resolve;
    });
    const fresh = [accountView(accountRecord(ACCOUNT_A, 'Fresh'))];
    let calls = 0;
    harness.accounts.list = () => (++calls === 1 ? slow : Promise.resolve(fresh));
    const older = provider.getChildren();
    await provider.getChildren();
    release([accountView(accountRecord(ACCOUNT_A, 'Stale'))]);
    await older;
    expect(provider.getTreeItem(provider.nodeFor(ACCOUNT_A)).label).toBe('Fresh');
  });

  it('notifies VS Code and the notices on refresh and render', async () => {
    let changes = 0;
    let rendered: number | undefined;
    provider.onDidChangeTreeData(() => changes++);
    provider.onDidRenderRoot((count) => (rendered = count));
    harness.accounts.views = [accountView(accountRecord(ACCOUNT_A, 'A'))];
    provider.refresh();
    await provider.getChildren();
    expect(changes).toBe(1);
    expect(rendered).toBe(1);
    provider.dispose();
  });
});

describe('accountFlags', () => {
  it('derives the menu flags from the account view', () => {
    const view: AccountView = accountView(accountRecord(ACCOUNT_A, 'A'), {
      health: 'mismatch',
      isDefault: true,
    });
    expect(accountFlags(view).filter(Boolean)).toEqual(['default', 'managed', 'mismatch']);
  });
});
