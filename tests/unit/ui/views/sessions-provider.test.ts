import { beforeEach, describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { AwmError } from '../../../../src/core/errors';
import type { AccountView } from '../../../../src/modules/accounts/types';
import { TimeFormatter } from '../../../../src/ui/views/format';
import type {
  MessageNode,
  SessionGroupNode,
  SessionNode,
  TreeNode,
} from '../../../../src/ui/views/nodes';
import { SessionFilterStore } from '../../../../src/ui/views/session-filter';
import {
  ORGANIZATION_SUFFIX_LENGTH,
  SessionsProvider,
  isRestricted,
  organizationSuffix,
  sessionFlags,
  sessionIconId,
  sessionLabel,
} from '../../../../src/ui/views/sessions-provider';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_C,
  HOME,
  SESSION_1,
  SESSION_2,
  SESSION_3,
  accountRecord,
  accountView,
  createUiHarness,
  listResult,
  minutesAgo,
  sessionSummary,
  windowState,
  type UiHarness,
  themeColorId,
  withOwner,
} from './support/ui-services';

type SessionsNode = SessionGroupNode | SessionNode | MessageNode;

/** Organization and owner ids as Claude Code records them (UUIDs). */
const ORG_B = '9f0c1e7a-3b52-4d6e-8a1f-00000000a1b2';
const OWNER = '5e2d7c11-0b4a-4f3e-9c2d-000000000001';

let harness: UiHarness;
let filter: SessionFilterStore;
let provider: SessionsProvider;

function item(node: TreeNode): vscode.TreeItem {
  return provider.getTreeItem(node as SessionsNode);
}

function markdown(entry: vscode.TreeItem): string {
  return (entry.tooltip as vscode.MarkdownString).value;
}

async function roots(): Promise<SessionsNode[]> {
  return provider.getChildren();
}

async function groupItems(
  index = 0,
): Promise<{ group: SessionGroupNode; children: SessionsNode[] }> {
  const group = (await roots())[index] as SessionGroupNode;
  return { group, children: await provider.getChildren(group) };
}

beforeEach(() => {
  harness = createUiHarness();
  harness.accounts.views = [
    accountView(accountRecord(ACCOUNT_A, 'Client A', { color: 'cyan' })),
    accountView(accountRecord(ACCOUNT_B, 'Client B'), {
      identity: { orgId: 'org-b', orgName: 'Org B' },
    }),
  ];
  harness.windowAccount.current = windowState({ phase: 'active', selectedAccountId: ACCOUNT_A });
  filter = new SessionFilterStore(harness.memento);
  provider = new SessionsProvider(
    harness.services,
    filter,
    new TimeFormatter('en', harness.services.clock),
  );
});

describe('SessionsProvider roots', () => {
  it('renders nothing in an empty window (welcome content instead)', async () => {
    harness.workspace.descriptor = { ...harness.workspace.descriptor, kind: 'empty', folders: [] };
    expect(await roots()).toEqual([]);
  });

  it('explains a window without local folders', async () => {
    harness.workspace.descriptor = {
      ...harness.workspace.descriptor,
      folders: [],
      hasNonFileFolders: true,
    };
    const nodes = await roots();
    expect(nodes).toEqual([{ kind: 'message', messageId: 'no-workspace' }]);
    expect(item(nodes[0]!).label).toBe(
      'This window has no local folder, so there are no sessions to show.',
    );
  });

  it('asks for a window account first', async () => {
    harness.windowAccount.current = windowState();
    const nodes = await roots();
    expect(nodes).toEqual([{ kind: 'message', messageId: 'no-window-account' }]);
    expect(item(nodes[0]!).label).toBe('Select an account for this window to see its sessions.');
  });

  it('lists only the window account under the isolated policy', async () => {
    harness.sessions.results.set(ACCOUNT_A, listResult(ACCOUNT_A, [sessionSummary(SESSION_1)]));
    const nodes = await roots();
    expect(nodes).toEqual([{ kind: 'session-group', accountId: ACCOUNT_A }]);
    const group = item(nodes[0]!);
    expect(group.label).toBe('Client A');
    expect(group.id).toBe(`session-group:${ACCOUNT_A}`);
    expect(group.description).toBe('1 session');
    expect(group.collapsibleState).toBe(2);
    expect((group.iconPath as vscode.ThemeIcon).id).toBe('account');
    expect(themeColorId((group.iconPath as vscode.ThemeIcon).color)).toBe('terminal.ansiCyan');
    expect(group.contextValue).toBe('awm.group;sessions;window');
    expect(group.tooltip).toBe(
      'Sessions of Client A, the account of this window, in this workspace.',
    );
    expect(group.accessibilityInformation?.label).toBe(
      'Sessions of Client A, the account of this window: 1 session.',
    );
  });

  it('adds shared accounts after the window account and passes the workspace to the policy', async () => {
    harness.bindings.identity = {
      bindable: true,
      key: 'key:/work/app',
      path: '/work/app',
      kind: 'folder',
      displayName: 'app',
    };
    harness.history.shared = [ACCOUNT_B, ACCOUNT_A];
    harness.sessions.results.set(
      ACCOUNT_B,
      listResult(ACCOUNT_B, [sessionSummary(SESSION_2)], { countsByAccount: { [ACCOUNT_B]: 4 } }),
    );
    const nodes = await roots();
    expect(nodes.map((node) => (node as SessionGroupNode).accountId)).toEqual([
      ACCOUNT_A,
      ACCOUNT_B,
    ]);
    expect(harness.history.visibleCalls).toEqual([
      { workspace: { key: 'key:/work/app', path: '/work/app' }, window: ACCOUNT_A },
    ]);
    const shared = item(nodes[1]!);
    expect(shared.collapsibleState).toBe(1);
    expect(shared.description).toBe('4 sessions');
    expect(shared.contextValue).toBe('awm.group;sessions;shared');
    expect(shared.accessibilityInformation?.label).toBe('Shared sessions of Client B: 4 sessions.');
    const [session] = await provider.getChildren(nodes[1]);
    const entry = item(session!);
    expect(entry.contextValue).toBe('awm.session;foreign');
    expect((entry.iconPath as vscode.ThemeIcon).id).toBe('arrow-swap');
    expect(markdown(entry)).toContain('Stored in Client B\\.');
    expect(entry.accessibilityInformation?.label).toBe(
      `Session ${SESSION_2.slice(0, 8)}, modified 2 hours ago. Shared from the account Client B.`,
    );
  });

  it('passes no workspace to the policy when the window cannot be assigned', async () => {
    harness.bindings.identity = { bindable: false, reason: 'untitled-multi-root' };
    await roots();
    expect(harness.history.visibleCalls[0]?.workspace).toBeUndefined();
  });

  it('shows only the window account when the policy cannot be read', async () => {
    harness.history.shared = [ACCOUNT_B];
    harness.history.failure = new AwmError('AWM-CFG-004');
    const nodes = await roots();
    expect(nodes).toEqual([{ kind: 'session-group', accountId: ACCOUNT_A }]);
    expect(harness.logs.lines.some((line) => line.level === 'error')).toBe(true);
  });

  it('applies the account filter within what the policy allows', async () => {
    harness.history.shared = [ACCOUNT_B];
    await filter.set({ accountIds: [ACCOUNT_B, ACCOUNT_C] });
    expect(await roots()).toEqual([{ kind: 'session-group', accountId: ACCOUNT_B }]);
    await filter.set({ accountIds: [ACCOUNT_C] });
    const nodes = await roots();
    expect(nodes).toEqual([{ kind: 'message', messageId: 'filter-no-accounts' }]);
    expect(item(nodes[0]!).label).toBe(
      'None of the filtered accounts can be shown in this window.',
    );
  });

  it('queries canonical folders, the window account and the filter text', async () => {
    harness.workspace.descriptor = {
      ...harness.workspace.descriptor,
      folders: ['/work/app', '/work/lib'],
    };
    harness.paths.canonical.set('/work/app', '/real/app');
    harness.paths.failing.add('/work/lib');
    await filter.set({ text: 'bug' });
    await roots();
    expect(harness.sessions.queries).toEqual([
      {
        workspaceFolders: ['/real/app', '/work/lib'],
        accountIds: [ACCOUNT_A],
        windowAccountId: ACCOUNT_A,
        includeUnhealthy: true,
        text: 'bug',
      },
    ]);
  });

  it('caches listings until refresh, but not across re-renders with a different query', async () => {
    await roots();
    provider.rerender();
    await roots();
    expect(harness.sessions.queries).toHaveLength(1);
    provider.refresh();
    await roots();
    expect(harness.sessions.queries).toHaveLength(2);
    await filter.set({ text: 'other' });
    await roots();
    expect(harness.sessions.queries).toHaveLength(3);
  });

  it('keeps the data of the newest render when an older one finishes later', async () => {
    let release: (views: readonly AccountView[]) => void = () => undefined;
    const slow = new Promise<readonly AccountView[]>((resolve) => {
      release = resolve;
    });
    const fresh = [accountView(accountRecord(ACCOUNT_A, 'Fresh'))];
    let calls = 0;
    harness.accounts.list = () => (++calls === 1 ? slow : Promise.resolve(fresh));
    const older = roots();
    const [group] = await roots();
    release([accountView(accountRecord(ACCOUNT_A, 'Stale'))]);
    await older;
    expect(item(group!).label).toBe('Fresh');
  });

  it('labels groups of accounts it cannot read', async () => {
    harness.accounts.failure = new AwmError('AWM-CFG-004');
    const nodes = await roots();
    expect(item(nodes[0]!).label).toBe('Unknown account');
    expect((item(nodes[0]!).iconPath as vscode.ThemeIcon).color).toBeUndefined();
  });
});

describe('SessionsProvider sessions', () => {
  it('lists sessions newest first, once per session id', async () => {
    harness.sessions.results.set(
      ACCOUNT_A,
      listResult(ACCOUNT_A, [
        sessionSummary(SESSION_1, { modifiedAt: minutesAgo(300), title: 'Old' }),
        sessionSummary(SESSION_2, { modifiedAt: minutesAgo(5), title: 'New' }),
        sessionSummary(SESSION_1, { modifiedAt: minutesAgo(400), title: 'Duplicate' }),
        sessionSummary(SESSION_3, { modifiedAt: 'garbage', title: 'Undated' }),
      ]),
    );
    const { group, children } = await groupItems();
    expect(children.map((node) => item(node).label)).toEqual(['New', 'Old', 'Undated']);
    expect(children[0]).toEqual({ kind: 'session', accountId: ACCOUNT_A, sessionId: SESSION_2 });
    expect(item(children[0]!).id).toBe(`session:${ACCOUNT_A}:${SESSION_2}`);
    expect(provider.getParent(children[0]!)).toBe(group);
    expect(provider.getParent(group)).toBeUndefined();
    expect(await provider.getChildren(children[0])).toEqual([]);
  });

  it('renders an own, healthy session', async () => {
    harness.sessions.results.set(
      ACCOUNT_A,
      listResult(ACCOUNT_A, [
        sessionSummary(SESSION_1, {
          title: 'Fix login',
          preview: 'please fix the login',
          gitBranch: 'main',
          cliVersion: '2.1.334',
          createdAt: minutesAgo(600),
          cwd: `${HOME}/work/app`,
        }),
      ]),
    );
    const { children } = await groupItems();
    const entry = item(children[0]!);
    expect(entry.label).toBe('Fix login');
    expect(entry.description).toBe('2 hours ago · main');
    expect((entry.iconPath as vscode.ThemeIcon).id).toBe('comment-discussion');
    expect(entry.contextValue).toBe('awm.session');
    expect(entry.command).toBeUndefined();
    const tooltip = markdown(entry);
    expect(tooltip).toContain('**Fix login**');
    expect(tooltip).toContain('Account\\: Client A');
    expect(tooltip).toContain('Created\\:');
    expect(tooltip).toContain('Last modified\\:');
    expect(tooltip).toContain('Folder\\: \\~/work/app');
    expect(tooltip).toContain('Git branch\\: main');
    expect(tooltip).toContain('Claude Code version\\: 2\\.1\\.334');
    expect(tooltip).toContain('First prompt\\: please fix the login');
    expect(tooltip).toContain(`Session ID\\: ${SESSION_1.replace(/-/g, '\\-')}`);
    expect(tooltip).not.toContain('Organization');
    expect(tooltip).not.toContain('Restricted');
  });

  it('marks restricted sessions with a lock and shows organizations only as short labels', async () => {
    harness.windowAccount.current = windowState({ phase: 'active', selectedAccountId: ACCOUNT_B });
    harness.accounts.views[1] = accountView(accountRecord(ACCOUNT_B, 'Client B'), {
      identity: { orgId: ORG_B, orgName: 'Org B' },
    });
    harness.sessions.results.set(
      ACCOUNT_B,
      listResult(ACCOUNT_B, [
        withOwner(sessionSummary(SESSION_1, { title: 'Secret' }), {
          accountUuid: OWNER,
          restricted: ['ldr'],
          organizationUuid: ORG_B,
        }),
        withOwner(sessionSummary(SESSION_2, { title: 'Other org' }), {
          restricted: [],
          organizationUuid: 'Org-X-77',
          hybridOrganizationUuids: [ORG_B],
        }),
      ]),
    );
    const { children } = await groupItems();
    const [restricted, other] = children.map(item);
    expect((restricted?.iconPath as vscode.ThemeIcon).id).toBe('lock');
    expect(restricted?.contextValue).toBe('awm.session;restricted');
    expect(markdown(restricted!)).toContain('Recorded under organization …a1b2');
    expect(markdown(restricted!)).toContain('Restricted by its organization');
    expect(restricted?.accessibilityInformation?.label).toContain(
      'Restricted by its organization.',
    );
    expect(other?.contextValue).toBe('awm.session');
    expect(markdown(other!)).toContain('Recorded under organization …gx77');
    for (const entry of [restricted!, other!]) {
      const text = markdown(entry);
      // Never the organization name of an account, the full id or the account id of the owner.
      expect(text).not.toContain('Org B');
      expect(text).not.toContain('Org\\-X');
      expect(text).not.toContain('9f0c1e7a');
      expect(text).not.toContain('5e2d');
    }
  });

  it('counts the listed sessions when the history map has no entry and omits unknown facts', async () => {
    harness.sessions.results.set(
      ACCOUNT_A,
      listResult(
        ACCOUNT_A,
        [
          withOwner(sessionSummary(SESSION_1, { cwd: undefined, title: 'No cwd' }), {
            restricted: [],
          }),
          withOwner(sessionSummary(SESSION_2, { title: 'Blank org' }), {
            organizationUuid: '--',
            restricted: [],
          }),
        ],
        { countsByAccount: {} },
      ),
    );
    const { group, children } = await groupItems();
    expect(item(group).description).toBe('2 sessions');
    const [noCwd, blankOrg] = children.map(item);
    expect(markdown(noCwd!)).not.toContain('Folder');
    expect(markdown(noCwd!)).not.toContain('organization');
    expect(markdown(blankOrg!)).not.toContain('organization');
    expect(children.map((node) => item(node).contextValue)).toEqual([
      'awm.session',
      'awm.session',
    ]);
  });

  it('flags unhealthy sessions in text, icon and menus', async () => {
    harness.sessions.results.set(
      ACCOUNT_A,
      listResult(ACCOUNT_A, [sessionSummary(SESSION_1, { health: 'corrupted', gitBranch: 'dev' })]),
    );
    const { children } = await groupItems();
    const entry = item(children[0]!);
    expect(entry.description).toBe('damaged file · 2 hours ago · dev');
    expect((entry.iconPath as vscode.ThemeIcon).id).toBe('warning');
    expect(entry.contextValue).toBe('awm.session;unhealthy');
    expect(markdown(entry)).toContain('File status\\: damaged file');
    expect(entry.accessibilityInformation?.label).toContain('File status: damaged file.');
  });

  it('falls back from title to preview to the short id, honouring the preview setting', async () => {
    harness.sessions.results.set(
      ACCOUNT_A,
      listResult(ACCOUNT_A, [
        sessionSummary(SESSION_1, {
          title: '  ',
          preview: 'first prompt',
          modifiedAt: minutesAgo(1),
        }),
        sessionSummary(SESSION_2, { modifiedAt: minutesAgo(2) }),
      ]),
    );
    let { children } = await groupItems();
    expect(children.map((node) => item(node).label)).toEqual([
      'first prompt',
      SESSION_2.slice(0, 8),
    ]);
    harness.settings.change({ showPreviews: false });
    ({ children } = await groupItems());
    expect(item(children[0]!).label).toBe(SESSION_1.slice(0, 8));
    expect(markdown(item(children[0]!))).not.toContain('First prompt');
  });

  it('escapes titles from transcripts and strips control characters from labels', async () => {
    const rlo = String.fromCharCode(0x202e);
    harness.sessions.results.set(
      ACCOUNT_A,
      listResult(ACCOUNT_A, [
        sessionSummary(SESSION_1, {
          title: `[Run](command:agentWorkspaceManager.accounts.remove)${rlo}txt`,
        }),
      ]),
    );
    const { children } = await groupItems();
    const entry = item(children[0]!);
    expect(entry.label).toBe('[Run](command:agentWorkspaceManager.accounts.remove) txt');
    const tooltip = entry.tooltip as vscode.MarkdownString;
    expect(tooltip.value).toContain(
      '**\\[Run\\]\\(command\\:agentWorkspaceManager\\.accounts\\.remove\\) txt**',
    );
    expect(tooltip.isTrusted).toBe(false);
  });

  it('adds notes for empty, truncated, colliding and anomalous listings', async () => {
    harness.settings.change({ maxSessionsPerAccount: 50 });
    harness.sessions.results.set(
      ACCOUNT_A,
      listResult(ACCOUNT_A, [], {
        truncated: true,
        collisions: ['-work-app'],
        anomalies: ['~/.claude/projects/linked'],
      }),
    );
    const { children } = await groupItems();
    expect(children).toEqual([
      { kind: 'message', messageId: `empty:${ACCOUNT_A}` },
      { kind: 'message', messageId: `truncated:${ACCOUNT_A}` },
      { kind: 'message', messageId: `collisions:${ACCOUNT_A}` },
      { kind: 'message', messageId: `anomalies:${ACCOUNT_A}` },
    ]);
    expect(children.map((node) => item(node).label)).toEqual([
      'No sessions in this workspace yet.',
      'Only the newest 50 sessions are shown.',
      'Some sessions belong to other folders with a similar name.',
      'Some session folders are links or could not be read. They were skipped.',
    ]);
  });

  it('says that nothing matches when a text filter is active', async () => {
    await filter.set({ text: 'nothing' });
    const { group, children } = await groupItems();
    expect(item(group).description).toBe('no sessions');
    expect(item(children[0]!).label).toBe('No sessions match the filter.');
  });

  it('shows a message for an account whose sessions cannot be listed', async () => {
    harness.sessions.results.set(ACCOUNT_A, new AwmError('AWM-FS-002'));
    const { group, children } = await groupItems();
    expect(item(group).description).toBeUndefined();
    expect(item(group).accessibilityInformation?.label).toBe(
      'Sessions of Client A, the account of this window.',
    );
    expect(children).toEqual([{ kind: 'message', messageId: `list-failed:${ACCOUNT_A}` }]);
    expect(item(children[0]!).label).toBe(
      'The sessions of this account could not be listed. Show the logs for details.',
    );
    expect(harness.logs.lines.some((line) => line.line.includes('AWM-FS-002'))).toBe(true);
  });

  it('renders a session it no longer has data for by its short id', () => {
    const stray: SessionNode = { kind: 'session', accountId: ACCOUNT_A, sessionId: SESSION_3 };
    expect(item(stray).label).toBe(SESSION_3.slice(0, 8));
    expect(provider.getParent(stray)).toBeUndefined();
  });

  it('returns no children for a group before the first render', async () => {
    expect(await provider.getChildren({ kind: 'session-group', accountId: ACCOUNT_A })).toEqual([]);
  });
});

describe('session helpers', () => {
  it('treats a session as restricted only with restriction markers in its owner facts', () => {
    const summary = sessionSummary(SESSION_1);
    expect(isRestricted(summary)).toBe(false);
    expect(isRestricted(withOwner(summary, { restricted: [] }))).toBe(false);
    expect(
      isRestricted(withOwner(summary, { restricted: [], hybridOrganizationUuids: [ORG_B] })),
    ).toBe(false);
    expect(isRestricted(withOwner(summary, { restricted: ['ldr'] }))).toBe(true);
    expect(isRestricted(withOwner(summary, { restricted: ['unrecognized'] }))).toBe(true);
  });

  it('shortens the recorded organization id to its last letters and digits', () => {
    const summary = sessionSummary(SESSION_1);
    expect(organizationSuffix(summary)).toBeUndefined();
    expect(organizationSuffix(withOwner(summary, { restricted: [] }))).toBeUndefined();
    expect(
      organizationSuffix(withOwner(summary, { restricted: [], organizationUuid: ORG_B })),
    ).toBe('a1b2');
    expect(
      organizationSuffix(withOwner(summary, { restricted: [], organizationUuid: 'AB-C-D9' })),
    ).toBe('bcd9');
    expect(
      organizationSuffix(withOwner(summary, { restricted: [], organizationUuid: 'x1' })),
    ).toBe('x1');
    expect(
      organizationSuffix(withOwner(summary, { restricted: [], organizationUuid: '-.-' })),
    ).toBeUndefined();
    expect(ORGANIZATION_SUFFIX_LENGTH).toBe(4);
  });

  it('derives flags, icons and labels', () => {
    const summary = sessionSummary(SESSION_1, { health: 'missing' });
    expect(sessionFlags(summary, ACCOUNT_B, ACCOUNT_A)).toEqual(['foreign', '', 'unhealthy']);
    expect(sessionIconId(false, true, true)).toBe('lock');
    expect(sessionIconId(true, true, true)).toBe('warning');
    expect(sessionIconId(false, false, true)).toBe('arrow-swap');
    expect(sessionLabel(sessionSummary(SESSION_1, { preview: 'p' }), false)).toBe(
      SESSION_1.slice(0, 8),
    );
  });
});
