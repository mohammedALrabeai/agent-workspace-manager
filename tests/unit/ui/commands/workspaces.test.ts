import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMANDS } from '../../../../src/shared/ids';
import { fake, window as fakeWindow } from '../../../support/vscode-fake';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  BINDING_1,
  BINDING_2,
  HOME,
  accountRecord,
  accountView,
  bindingRecord,
  bindingView,
  windowState,
} from './support/fake-services';
import { createHarness, pickAccount, value, type Harness } from './support/harness';

const binding1 = { kind: 'binding', bindingId: BINDING_1 };
const binding2 = { kind: 'binding', bindingId: BINDING_2 };
const OTHER = `${HOME}/work/other`;

let h: Harness;

beforeEach(() => {
  h = createHarness();
  h.services.accounts.views = [
    accountView(accountRecord(ACCOUNT_A, { label: 'Account A' })),
    accountView(accountRecord(ACCOUNT_B, { label: 'Account B' })),
  ];
  h.services.bindings.views = [
    bindingView(bindingRecord(BINDING_1, ACCOUNT_A)),
    bindingView(
      bindingRecord(BINDING_2, ACCOUNT_B, {
        path: OTHER,
        displayName: 'other',
        workspaceKey: `folder:${OTHER}`,
      }),
      {
        accountLabel: 'Account B',
        isCurrent: false,
        otherWindows: 1,
      },
    ),
  ];
});

describe('workspaces.assign', () => {
  it('assigns the chosen account and selects it for this window', async () => {
    fake.queueAnswers(pickAccount(ACCOUNT_B));
    await h.run(COMMANDS.workspacesAssign);
    expect(h.quickPicks[0]?.title).toBe('Assign Account to This Workspace');
    expect(h.services.bindings.assign).toHaveBeenCalledWith(
      h.services.workspace.describe(),
      ACCOUNT_B,
    );
    expect(h.services.windowAccount.select).toHaveBeenCalledWith(ACCOUNT_B, 'workspace-binding');
    expect(h.views.refreshWorkspaces).toHaveBeenCalled();
    expect(h.lastMessage()?.message).toBe('This workspace now uses "Account B".');
  });

  it('accepts { accountId } from automation', async () => {
    await h.run(COMMANDS.workspacesAssign, { accountId: ACCOUNT_A });
    expect(h.quickPicks).toHaveLength(0);
    expect(h.services.bindings.assign).toHaveBeenCalledWith(expect.anything(), ACCOUNT_A);
  });

  it('reports a selection whose sign-in is not confirmed', async () => {
    h.services.windowAccount.select.mockResolvedValueOnce(
      windowState({ phase: 'verification-required', selectedAccountId: ACCOUNT_A }),
    );
    await h.run(COMMANDS.workspacesAssign, { accountId: ACCOUNT_A });
    expect(h.lastMessage()).toMatchObject({ level: 'warning', items: ['Verify'] });
  });

  it('explains workspaces that cannot be assigned', async () => {
    h.services.bindings.identify.mockResolvedValueOnce({
      bindable: false,
      reason: 'untitled-multi-root',
    });
    await h.run(COMMANDS.workspacesAssign, { accountId: ACCOUNT_A });
    expect(h.lastMessage()?.message).toContain('Save this multi-root workspace first');
    expect(h.services.bindings.assign).not.toHaveBeenCalled();
  });

  it('does nothing when no account is chosen', async () => {
    await h.run(COMMANDS.workspacesAssign);
    expect(h.services.bindings.assign).not.toHaveBeenCalled();
  });
});

describe('workspaces.unassign', () => {
  it('removes the assignment of this workspace', async () => {
    await h.run(COMMANDS.workspacesUnassign);
    expect(h.services.bindings.unassign).toHaveBeenCalledWith(BINDING_1);
    expect(h.services.windowAccount.refresh).toHaveBeenCalled();
    expect(h.lastMessage()?.message).toBe(
      'The account assignment was removed from this workspace.',
    );
  });

  it('explains when there is nothing to remove', async () => {
    h.services.bindings.views = [];
    await h.run(COMMANDS.workspacesUnassign);
    expect(h.lastMessage()?.message).toBe('This workspace has no assigned account.');
    expect(h.services.bindings.unassign).not.toHaveBeenCalled();
  });
});

describe('workspaces.showAll', () => {
  it('lists every assignment with its account and state', async () => {
    h.services.bindings.views.push(
      bindingView(
        bindingRecord('00000000-0000-4000-9000-000000000003', ACCOUNT_B, {
          path: '/gone',
          displayName: 'gone',
        }),
        {
          accountMissing: true,
          accountLabel: undefined,
          pathExists: false,
          isCurrent: false,
        },
      ),
    );
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    await h.run(COMMANDS.workspacesShowAll);
    const items = quickPick.mock.calls[0]?.[0] as Array<{
      label: string;
      description: string;
      detail: string;
    }>;
    expect(items.map((item) => [item.label, item.description, item.detail])).toEqual([
      ['project', 'Account A', '~/work/project · this workspace'],
      ['other', 'Account B', '~/work/other · open in other windows: 1'],
      ['gone', 'account missing', '/gone · folder missing'],
    ]);
  });

  it('runs the chosen action for the chosen assignment', async () => {
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    fake.queueAnswers(value(BINDING_2), value('open'));
    await h.run(COMMANDS.workspacesShowAll);
    const actions = quickPick.mock.calls[1]?.[0] as Array<{ value: string }>;
    expect(actions.map((item) => item.value)).toEqual(['open', 'change', 'remove']);
    expect(h.executed(COMMANDS.workspacesOpenWorkspace)[0]?.args).toEqual([binding2]);
  });

  it('offers relinking for missing folders and no opening for the current workspace', async () => {
    h.services.bindings.views[0] = { ...h.services.bindings.views[0]!, pathExists: false };
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    fake.queueAnswers(value(BINDING_1));
    await h.run(COMMANDS.workspacesShowAll);
    const actions = quickPick.mock.calls[1]?.[0] as Array<{ value: string }>;
    expect(actions.map((item) => item.value)).toEqual(['change', 'relink', 'remove']);
  });

  it('explains when nothing is assigned', async () => {
    h.services.bindings.views = [];
    await h.run(COMMANDS.workspacesShowAll);
    expect(h.lastMessage()?.message).toBe('No workspace has an assigned account yet.');
  });
});

describe('one assignment', () => {
  it('changes the account of the current workspace and selects it for this window', async () => {
    fake.queueAnswers(pickAccount(ACCOUNT_B));
    await h.run(COMMANDS.workspacesChangeBinding, binding1);
    expect(h.services.bindings.changeAccount).toHaveBeenCalledWith(BINDING_1, ACCOUNT_B);
    expect(h.services.windowAccount.select).toHaveBeenCalledWith(ACCOUNT_B, 'workspace-binding');
  });

  it('changes the account of another workspace without touching this window', async () => {
    fake.queueAnswers(pickAccount(ACCOUNT_A));
    await h.run(COMMANDS.workspacesChangeBinding, binding2);
    expect(h.services.bindings.changeAccount).toHaveBeenCalledWith(BINDING_2, ACCOUNT_A);
    expect(h.services.windowAccount.select).not.toHaveBeenCalled();
    expect(h.lastMessage()?.message).toBe('"other" now uses "Account A".');
  });

  it('uses the current assignment without a node and rejects stale ids', async () => {
    fake.queueAnswers(pickAccount(ACCOUNT_B));
    await h.run(COMMANDS.workspacesChangeBinding);
    expect(h.services.bindings.changeAccount).toHaveBeenCalledWith(BINDING_1, ACCOUNT_B);
    await h.run(COMMANDS.workspacesChangeBinding, {
      kind: 'binding',
      bindingId: '00000000-0000-4000-9000-0000000000ff',
    });
    expect(h.lastMessage()?.message).toContain('(AWM-CFG-009)');
    h.services.bindings.views = [];
    await h.run(COMMANDS.workspacesChangeBinding);
    expect(h.lastMessage()?.message).toBe('This workspace has no assigned account.');
  });

  it('does nothing when no account is chosen', async () => {
    await h.run(COMMANDS.workspacesChangeBinding, binding1);
    expect(h.services.bindings.changeAccount).not.toHaveBeenCalled();
  });

  it('removes an assignment', async () => {
    await h.run(COMMANDS.workspacesRemoveBinding, binding2);
    expect(h.services.bindings.unassign).toHaveBeenCalledWith(BINDING_2);
    expect(h.services.windowAccount.refresh).not.toHaveBeenCalled();
    expect(h.lastMessage()?.message).toBe('The assignment of "other" was removed.');
    await h.run(COMMANDS.workspacesRemoveBinding, binding1);
    expect(h.services.windowAccount.refresh).toHaveBeenCalled();
    h.services.bindings.views = [];
    await h.run(COMMANDS.workspacesRemoveBinding);
    expect(h.services.bindings.unassign).toHaveBeenCalledTimes(2);
  });

  it('opens the registered folder in a new window, never a path from the arguments', async () => {
    await h.run(COMMANDS.workspacesOpenWorkspace, { ...binding2, path: '/tmp/evil' });
    const [opened] = h.executed('vscode.openFolder');
    expect((opened?.args[0] as { fsPath: string }).fsPath).toBe(OTHER);
    expect(opened?.args[1]).toEqual({ forceNewWindow: true });
  });

  it('offers relinking instead of opening a missing folder', async () => {
    h.services.bindings.views[1] = { ...h.services.bindings.views[1]!, pathExists: false };
    await h.run(COMMANDS.workspacesOpenWorkspace, binding2);
    expect(h.lastMessage()).toMatchObject({
      level: 'warning',
      items: ['Relink to This Workspace…'],
    });
    expect(h.executed('vscode.openFolder')).toHaveLength(0);
  });

  it('shows all assignments when opened without a node', async () => {
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    await h.run(COMMANDS.workspacesOpenWorkspace);
    expect(quickPick).toHaveBeenCalledTimes(1);
  });
});

describe('workspaces.relink', () => {
  beforeEach(() => {
    h.services.bindings.views = [
      bindingView(
        bindingRecord(BINDING_2, ACCOUNT_B, { path: '/old/place', displayName: 'moved' }),
        {
          isCurrent: false,
          pathExists: false,
        },
      ),
    ];
  });

  it('moves the chosen missing assignment to this workspace', async () => {
    fake.queueAnswers(value(BINDING_2));
    await h.run(COMMANDS.workspacesRelink);
    expect(h.services.bindings.relink).toHaveBeenCalledWith(
      BINDING_2,
      h.services.workspace.describe(),
    );
    expect(h.services.windowAccount.refresh).toHaveBeenCalled();
    expect(h.lastMessage()?.message).toBe(
      'The assignment of "moved" now points to this workspace.',
    );
  });

  it('uses the node when given', async () => {
    await h.run(COMMANDS.workspacesRelink, binding2);
    expect(h.services.bindings.relink).toHaveBeenCalledWith(BINDING_2, expect.anything());
    expect(h.services.windowAccount.possiblyMovedCandidates).not.toHaveBeenCalled();
  });

  it('offers the assignments that look like this workspace first, then other missing folders', async () => {
    const other = bindingRecord(BINDING_1, ACCOUNT_A, { path: '/gone', displayName: 'gone' });
    const candidate = bindingRecord(BINDING_2, ACCOUNT_B, { path: '/old/place' });
    const vanished = bindingRecord('00000000-0000-4000-9000-000000000003', ACCOUNT_A);
    h.services.bindings.views = [
      bindingView(other, { isCurrent: false, pathExists: false }),
      bindingView(candidate, { isCurrent: false, pathExists: false, accountLabel: 'Account B' }),
    ];
    // A candidate the registry no longer lists is never offered.
    h.services.windowAccount.candidates = [candidate, vanished];
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    fake.queueAnswers(value(BINDING_2));
    await h.run(COMMANDS.workspacesRelink);
    const items = quickPick.mock.calls[0]?.[0] as Array<{ value: string; detail: string }>;
    expect(items.map((item) => item.value)).toEqual([BINDING_2, BINDING_1]);
    expect(items[0]?.detail).toBe('/old/place · looks like this workspace · folder missing');
    expect(items[1]?.detail).toBe('/gone · folder missing');
    expect(h.services.windowAccount.possiblyMovedCandidates).toHaveBeenCalledTimes(1);
    expect(h.services.bindings.relink).toHaveBeenCalledWith(BINDING_2, expect.anything());
  });

  it('never offers a candidate whose folder exists again', async () => {
    const candidate = bindingRecord(BINDING_2, ACCOUNT_B, { path: '/old/place' });
    h.services.bindings.views = [bindingView(candidate, { isCurrent: false, pathExists: true })];
    h.services.windowAccount.candidates = [candidate];
    await h.run(COMMANDS.workspacesRelink);
    expect(h.lastMessage()?.message).toBe('There is no assignment whose folder is missing.');
    expect(h.services.bindings.relink).not.toHaveBeenCalled();
  });

  it('explains when there is nothing to relink, or when the workspace cannot be bound', async () => {
    h.services.bindings.views = [];
    await h.run(COMMANDS.workspacesRelink);
    expect(h.lastMessage()?.message).toBe('There is no assignment whose folder is missing.');
    h.services.bindings.identify.mockResolvedValueOnce({
      bindable: false,
      reason: 'empty-window',
    });
    await h.run(COMMANDS.workspacesRelink);
    expect(h.lastMessage()?.message).toBe('Open a folder or a saved workspace first.');
    expect(h.services.bindings.relink).not.toHaveBeenCalled();
  });

  it('does nothing when the pick is dismissed', async () => {
    await h.run(COMMANDS.workspacesRelink);
    expect(h.services.bindings.relink).not.toHaveBeenCalled();
  });
});
