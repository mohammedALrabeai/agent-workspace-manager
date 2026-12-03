import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AwmError } from '../../../../src/core/errors';
import { COMMANDS } from '../../../../src/shared/ids';
import { fake, window as fakeWindow } from '../../../support/vscode-fake';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  PROJECT,
  SESSION_1,
  SESSION_2,
  accountRecord,
  accountView,
  importPlan,
  launchSpec,
  sessionSummary,
  windowState,
} from './support/fake-services';
import {
  createHarness,
  detailOf,
  isModal,
  pickAccount,
  pickItems,
  spyErrors,
  spyWarnings,
  value,
  type Harness,
} from './support/harness';

const nodeA1 = { kind: 'session', accountId: ACCOUNT_A, sessionId: SESSION_1 };
const nodeB2 = { kind: 'session', accountId: ACCOUNT_B, sessionId: SESSION_2 };

let h: Harness;

beforeEach(() => {
  h = createHarness();
  h.services.accounts.views = [
    accountView(accountRecord(ACCOUNT_A, { label: 'Account A' }), {
      identity: { orgName: 'Acme' },
    }),
    accountView(
      accountRecord(ACCOUNT_B, { label: 'Account B', expectedIdentity: { orgName: 'Beta Corp' } }),
    ),
  ];
  h.services.sessions.sessions = [
    sessionSummary(SESSION_1, ACCOUNT_A),
    sessionSummary(SESSION_2, ACCOUNT_B),
  ];
  h.services.windowAccount.current = windowState({ phase: 'active', selectedAccountId: ACCOUNT_A });
  h.services.history.visible = [ACCOUNT_A, ACCOUNT_B];
});

describe('view filters', () => {
  it('drops the catalog cache before the view lists the sessions again', async () => {
    await h.run(COMMANDS.sessionsRefresh);
    expect(h.services.sessions.invalidate).toHaveBeenCalledTimes(1);
    expect(h.views.refreshSessions).toHaveBeenCalledTimes(1);
    expect(h.services.sessions.invalidate.mock.invocationCallOrder[0]).toBeLessThan(
      h.views.refreshSessions.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('searches with the current text and keeps the account filter', async () => {
    h.views.filter = { text: 'old', accountIds: [ACCOUNT_A] };
    const inputBox = vi.spyOn(fakeWindow, 'showInputBox');
    fake.queueAnswers('  build  ');
    await h.run(COMMANDS.sessionsSearch);
    expect((inputBox.mock.calls[0]?.[0] as { value: string }).value).toBe('old');
    expect(h.views.filter).toEqual({ accountIds: [ACCOUNT_A], text: 'build' });
    fake.queueAnswers('');
    await h.run(COMMANDS.sessionsSearch);
    expect(h.views.filter).toEqual({ accountIds: [ACCOUNT_A] });
    await h.run(COMMANDS.sessionsSearch);
    expect(h.views.setSessionFilter).toHaveBeenCalledTimes(2);
  });

  it('clears all filters', async () => {
    h.views.filter = { text: 'x', accountIds: [ACCOUNT_A] };
    await h.run(COMMANDS.sessionsClearFilter);
    expect(h.views.filter).toEqual({});
  });

  it('filters by the accounts allowed by the history policy', async () => {
    h.services.accounts.views.push(
      accountView(accountRecord('00000000-0000-4000-8000-00000000000c', { label: 'Hidden' })),
    );
    h.views.filter = { text: 'x', accountIds: [ACCOUNT_B] };
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    fake.queueAnswers([value(ACCOUNT_A)]);
    await h.run(COMMANDS.sessionsFilterByAccount);
    const items = quickPick.mock.calls[0]?.[0] as Array<{ label: string; picked: boolean }>;
    expect(items.map((item) => [item.label, item.picked])).toEqual([
      ['Account A', false],
      ['Account B', true],
    ]);
    expect(h.views.filter).toEqual({ text: 'x', accountIds: [ACCOUNT_A] });
    fake.queueAnswers([value(ACCOUNT_A), value(ACCOUNT_B)]);
    await h.run(COMMANDS.sessionsFilterByAccount);
    expect(h.views.filter).toEqual({ text: 'x' });
  });

  it('refuses an empty selection and handles dismissal and no visible accounts', async () => {
    fake.queueAnswers([]);
    await h.run(COMMANDS.sessionsFilterByAccount);
    expect(h.lastMessage()).toMatchObject({
      level: 'warning',
      message: 'Select at least one account.',
    });
    await h.run(COMMANDS.sessionsFilterByAccount);
    expect(h.views.setSessionFilter).not.toHaveBeenCalled();
    h.services.history.visible = [];
    await h.run(COMMANDS.sessionsFilterByAccount);
    expect(h.lastMessage()?.message).toBe('No accounts can be shown for this workspace yet.');
  });
});

describe('sessions.resume', () => {
  it('re-resolves the node through the policy and the catalog, then resumes in a terminal', async () => {
    await h.run(COMMANDS.sessionsResume, { ...nodeA1, filePath: '/tmp/evil.jsonl' });
    expect(h.services.history.visibleAccounts).toHaveBeenCalledWith(
      { key: `folder:${PROJECT}`, path: PROJECT },
      ACCOUNT_A,
    );
    expect(h.services.sessions.list).toHaveBeenCalledWith({
      workspaceFolders: [PROJECT],
      accountIds: [ACCOUNT_A],
      windowAccountId: ACCOUNT_A,
      includeUnhealthy: true,
    });
    const [session, target] = h.services.resume.planResume.mock.calls[0] ?? [];
    expect((session as { location: { filePath: string } }).location.filePath).not.toContain('evil');
    expect(target).toBe(ACCOUNT_A);
    expect(h.services.terminal.launched).toHaveLength(1);
  });

  it('refuses sessions of accounts that the policy does not show here', async () => {
    h.services.history.visible = [ACCOUNT_A];
    await h.run(COMMANDS.sessionsResume, nodeB2);
    expect(h.lastMessage()?.message).toContain('(AWM-SES-006)');
    expect(h.services.sessions.list).not.toHaveBeenCalled();
    expect(h.services.terminal.launched).toHaveLength(0);
  });

  it('refuses sessions that the catalog no longer lists', async () => {
    await h.run(COMMANDS.sessionsResume, {
      kind: 'session',
      accountId: ACCOUNT_A,
      sessionId: SESSION_2,
    });
    expect(h.lastMessage()?.message).toContain('(AWM-SES-001)');
  });

  it('asks before resuming when there are warnings', async () => {
    h.services.resume.planResume.mockResolvedValue({
      kind: 'same-account',
      accountId: ACCOUNT_A,
      spec: launchSpec('Account A'),
      warnings: ['possibly-in-use', 'cwd-missing'],
    });
    const warnings = spyWarnings();
    await h.run(COMMANDS.sessionsResume, nodeA1);
    expect(isModal(warnings)).toBe(true);
    expect(detailOf(warnings)).toContain('may be open somewhere else');
    expect(detailOf(warnings)).toContain('no longer exists');
    expect(h.services.terminal.launched).toHaveLength(0);
    fake.queueAnswers('Resume Anyway');
    await h.run(COMMANDS.sessionsResume, nodeA1);
    expect(h.services.terminal.launched).toHaveLength(1);
  });

  it('routes sessions of another account to the consent flow', async () => {
    const session = sessionSummary(SESSION_2, ACCOUNT_B);
    h.services.resume.planResume.mockResolvedValueOnce({
      kind: 'cross-account',
      importPlan: importPlan(session, ACCOUNT_A),
    });
    const warnings = spyWarnings();
    fake.queueAnswers('Continue under "Account A"');
    await h.run(COMMANDS.sessionsResume, nodeB2);
    expect(warnings.mock.calls[0]?.[0]).toBe('Continue this conversation under "Account A"?');
    expect(h.services.imports.execute).toHaveBeenCalledTimes(1);
  });

  it('lets the user pick a conversation of the window account from the palette', async () => {
    h.services.sessions.sessions.push(
      sessionSummary('33333333-3333-4333-8333-333333333333', ACCOUNT_A, { health: 'corrupted' }),
    );
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    fake.queueAnswers(value(h.services.sessions.sessions[0]));
    await h.run(COMMANDS.sessionsResume);
    const items = quickPick.mock.calls[0]?.[0] as Array<{
      label: string;
      description: string;
      detail: string;
    }>;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      label: 'Fix the build',
      description: '5 minutes ago · branch main',
      detail: SESSION_1,
    });
    expect(h.services.resume.planResume).toHaveBeenCalledWith(
      h.services.sessions.sessions[0],
      ACCOUNT_A,
    );
    expect(h.services.terminal.launched).toHaveLength(1);
  });

  it('explains what is missing before a palette resume', async () => {
    h.services.sessions.sessions = [];
    await h.run(COMMANDS.sessionsResume);
    expect(h.lastMessage()?.message).toBe(
      'There are no conversations of "Account A" for this workspace.',
    );
    h.services.workspace.change({ kind: 'empty', folders: [] });
    await h.run(COMMANDS.sessionsResume);
    expect(h.lastMessage()?.message).toBe('Open a folder or a saved workspace first.');
    h.services.windowAccount.current = windowState();
    await h.run(COMMANDS.sessionsResume);
    expect(h.lastMessage()).toMatchObject({ items: ['Switch Account…'] });
  });

  it('labels untitled conversations', async () => {
    h.services.sessions.sessions = [
      sessionSummary(SESSION_1, ACCOUNT_A, { title: undefined, gitBranch: undefined }),
    ];
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    await h.run(COMMANDS.sessionsResume);
    expect((quickPick.mock.calls[0]?.[0] as Array<{ label: string }>)[0]?.label).toBe(
      'Untitled conversation',
    );
    expect(h.services.terminal.launched).toHaveLength(0);
  });
});

describe('sessions.continueLatest', () => {
  it('continues the latest conversation of the window account in the workspace folder', async () => {
    await h.run(COMMANDS.sessionsContinueLatest);
    expect(h.services.resume.continueLatestSpec).toHaveBeenCalledWith(ACCOUNT_A, PROJECT);
    expect(h.services.terminal.launched).toHaveLength(1);
  });

  it('asks for the account when the window has none, and needs an open folder', async () => {
    h.services.windowAccount.current = windowState();
    fake.queueAnswers(pickAccount(ACCOUNT_B));
    await h.run(COMMANDS.sessionsContinueLatest);
    expect(h.services.resume.continueLatestSpec).toHaveBeenCalledWith(ACCOUNT_B, PROJECT);
    h.services.workspace.change({ kind: 'empty', folders: [] });
    await h.run(COMMANDS.sessionsContinueLatest, { accountId: ACCOUNT_A });
    expect(h.lastMessage()?.message).toBe('Open a folder or a saved workspace first.');
    await h.run(COMMANDS.sessionsContinueLatest, { kind: 'x' });
    expect(h.services.resume.continueLatestSpec).toHaveBeenCalledTimes(1);
  });
});

describe('sessions.continueInAccount', () => {
  it('needs a conversation node', async () => {
    await h.run(COMMANDS.sessionsContinueInAccount);
    expect(h.lastMessage()?.message).toBe('Choose a conversation in the Sessions view first.');
  });

  it('asks for consent naming both accounts and organizations before forking', async () => {
    const warnings = spyWarnings();
    fake.queueAnswers(pickAccount(ACCOUNT_B), 'Continue under "Account B"');
    await h.run(COMMANDS.sessionsContinueInAccount, nodeA1);
    const choices = pickItems(h).flatMap((item) =>
      item.choice?.accountId ? [item.choice.accountId] : [],
    );
    expect(choices).toEqual([ACCOUNT_B]);
    expect(h.services.imports.plan).toHaveBeenCalledWith(
      h.services.sessions.sessions[0],
      ACCOUNT_B,
      'fork',
    );
    expect(isModal(warnings)).toBe(true);
    expect(warnings.mock.calls[0]?.[0]).toBe('Continue this conversation under "Account B"?');
    const detail = detailOf(warnings);
    expect(detail).toContain('created under "Account A" (Acme)');
    expect(detail).toContain('under "Account B" (Beta Corp) sends the whole conversation');
    expect(detail).toContain('to Anthropic under "Account B"');
    expect(detail).toContain('becomes data of "Account B"');
    expect(detail).toContain('new session (a fork)');
    expect(detail).toContain('secrets from tool output');
    expect(warnings.mock.calls[0]?.slice(2)).toEqual([
      'Continue under "Account B"',
      'Open under "Account A" Instead',
    ]);
    expect(h.services.imports.execute).toHaveBeenCalledTimes(1);
    expect(h.services.sessions.invalidate).toHaveBeenCalled();
  });

  it('never executes without consent, whatever the arguments say', async () => {
    fake.queueAnswers(pickAccount(ACCOUNT_B));
    await h.run(COMMANDS.sessionsContinueInAccount, {
      ...nodeA1,
      consent: true,
      skipConsent: true,
    });
    expect(h.services.imports.execute).not.toHaveBeenCalled();
    expect(h.lastMessage()?.modal).toBe(true);
  });

  it('resumes under the source account when the user prefers that', async () => {
    fake.queueAnswers(pickAccount(ACCOUNT_B), 'Open under "Account A" Instead');
    await h.run(COMMANDS.sessionsContinueInAccount, nodeA1);
    expect(h.services.imports.execute).not.toHaveBeenCalled();
    expect(h.services.resume.planResume).toHaveBeenCalledWith(
      h.services.sessions.sessions[0],
      ACCOUNT_A,
    );
    expect(h.services.terminal.launched).toHaveLength(1);
  });

  it('does not launch when resuming under the source account yields another cross-account plan', async () => {
    h.services.resume.planResume.mockResolvedValueOnce({
      kind: 'cross-account',
      importPlan: importPlan(sessionSummary(SESSION_1, ACCOUNT_A), ACCOUNT_B),
    });
    fake.queueAnswers(pickAccount(ACCOUNT_B), 'Open under "Account A" Instead');
    await h.run(COMMANDS.sessionsContinueInAccount, nodeA1);
    expect(h.services.terminal.launched).toHaveLength(0);
  });

  it('lists the warnings of the plan in the consent dialog', async () => {
    h.services.imports.plan.mockImplementationOnce(async (session, target, method) =>
      importPlan(session, target, {
        method,
        warnings: ['organization-mismatch', 'possibly-in-use', 'target-signed-out'],
      }),
    );
    const warnings = spyWarnings();
    fake.queueAnswers(pickAccount(ACCOUNT_B));
    await h.run(COMMANDS.sessionsContinueInAccount, nodeA1);
    const detail = detailOf(warnings);
    expect(detail).toContain('belong to different organizations');
    expect(detail).toContain('Please note:');
    expect(detail).toContain('- The conversation changed in the last minute');
    expect(detail).toContain('- The target account is signed out');
  });

  it('shows the blockers as an error with reasons and the one useful action', async () => {
    h.services.imports.plan.mockImplementationOnce(async (session, target, method) =>
      importPlan(session, target, { method, blockers: ['policy-denies', 'restricted-session'] }),
    );
    const errors = spyErrors();
    const warnings = spyWarnings();
    fake.queueAnswers(pickAccount(ACCOUNT_B), 'Configure History Sharing…');
    await h.run(COMMANDS.sessionsContinueInAccount, nodeA1);
    expect(errors.mock.calls[0]?.[0]).toBe('This conversation cannot be moved to "Account B".');
    expect(isModal(errors)).toBe(true);
    expect(detailOf(errors)).toContain('does not include both accounts');
    expect(detailOf(errors)).toContain('restricted');
    expect(warnings).not.toHaveBeenCalled();
    expect(h.services.imports.execute).not.toHaveBeenCalled();
    expect(h.executed(COMMANDS.historyConfigureSharing)).toHaveLength(1);
  });

  it('offers trust management for an untrusted-workspace blocker', async () => {
    h.services.imports.plan.mockImplementationOnce(async (session, target, method) =>
      importPlan(session, target, { method, blockers: ['untrusted-workspace'] }),
    );
    fake.queueAnswers(pickAccount(ACCOUNT_B), 'Manage Workspace Trust');
    await h.run(COMMANDS.sessionsContinueInAccount, nodeA1);
    expect(h.executed('workbench.trust.manage')).toHaveLength(1);
  });

  it('explains when there is no other account', async () => {
    h.services.accounts.views = [h.services.accounts.views[0]!];
    await h.run(COMMANDS.sessionsContinueInAccount, nodeA1);
    expect(h.lastMessage()?.message).toBe('Add another account first.');
    expect(h.services.imports.plan).not.toHaveBeenCalled();
  });
});

describe('sessions.importCopy', () => {
  it('imports a copy after consent and offers to reveal it', async () => {
    const destination = '/home/tester/.claude-clients/client-b/projects/p/x.jsonl';
    h.services.imports.plan.mockImplementationOnce(async (session, target, method) =>
      importPlan(session, target, {
        method,
        copies: [
          {
            source: '/s/x',
            destination: '/home/tester/.claude-clients/client-b/projects/p/x',
            kind: 'dir',
          },
          { source: '/s/x.jsonl', destination, kind: 'file' },
        ],
      }),
    );
    const warnings = spyWarnings();
    fake.queueAnswers(pickAccount(ACCOUNT_B), 'Import a Copy into "Account B"', 'Reveal Copy');
    await h.run(COMMANDS.sessionsImportCopy, nodeA1);
    expect(h.services.imports.plan).toHaveBeenCalledWith(expect.anything(), ACCOUNT_B, 'copy');
    expect(warnings.mock.calls[0]?.[0]).toBe(
      'Import a copy of this conversation into "Account B"?',
    );
    expect(detailOf(warnings)).toContain(
      'To undo the import later, move the copied file out of the folder of "Account B".',
    );
    expect(warnings.mock.calls[0]?.slice(2)).toEqual(['Import a Copy into "Account B"']);
    expect(h.services.imports.execute).toHaveBeenCalledTimes(1);
    expect(h.lastMessage()?.message).toContain(
      'A copy of the conversation was imported into "Account B".',
    );
    expect((h.executed('revealFileInOS')[0]?.args[0] as { fsPath: string }).fsPath).toBe(
      destination,
    );
  });

  it('refreshes the sessions and the recovery count even when the copy fails', async () => {
    h.services.imports.plan.mockImplementationOnce(async (session, target, method) =>
      importPlan(session, target, { method }),
    );
    h.services.imports.execute.mockRejectedValueOnce(new AwmError('AWM-TX-002'));
    fake.queueAnswers(pickAccount(ACCOUNT_B), 'Import a Copy into "Account B"');
    await h.run(COMMANDS.sessionsImportCopy, nodeA1);
    expect(h.lastMessage()?.level).toBe('error');
    expect(h.services.sessions.invalidate).toHaveBeenCalledTimes(1);
    expect(h.views.refreshSessions).toHaveBeenCalledTimes(1);
    expect(h.views.refreshTools).toHaveBeenCalledTimes(1);
  });

  it('reports the copy without a reveal action when no file was copied', async () => {
    h.services.imports.plan.mockImplementationOnce(async (session, target, method) =>
      importPlan(session, target, { method }),
    );
    fake.queueAnswers(pickAccount(ACCOUNT_B), 'Import a Copy into "Account B"');
    await h.run(COMMANDS.sessionsImportCopy, nodeA1);
    expect(h.lastMessage()?.items).toEqual([]);
  });

  it('does not import when consent is refused', async () => {
    fake.queueAnswers(pickAccount(ACCOUNT_B));
    await h.run(COMMANDS.sessionsImportCopy, nodeA1);
    expect(h.services.imports.execute).not.toHaveBeenCalled();
  });
});

describe('read-only session actions', () => {
  it('reveals the transcript path from the catalog', async () => {
    await h.run(COMMANDS.sessionsRevealFile, { ...nodeB2, filePath: '/etc/passwd' });
    expect((h.executed('revealFileInOS')[0]?.args[0] as { fsPath: string }).fsPath).toBe(
      h.services.sessions.sessions[1]?.location.filePath,
    );
    await h.run(COMMANDS.sessionsRevealFile);
    expect(h.lastMessage()?.message).toBe('Choose a conversation in the Sessions view first.');
  });

  it('copies the session id after re-resolving it', async () => {
    await h.run(COMMANDS.sessionsCopyId, nodeA1);
    expect(fake.state.clipboard).toBe(SESSION_1);
    expect(h.lastMessage()?.message).toBe('The session ID was copied to the clipboard.');
    await h.run(COMMANDS.sessionsCopyId, {
      kind: 'session',
      accountId: ACCOUNT_A,
      sessionId: 'nope',
    });
    expect(h.lastMessage()?.message).toBe('Choose a conversation in the Sessions view first.');
  });
});
