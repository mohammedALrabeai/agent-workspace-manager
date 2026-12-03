import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AwmError } from '../../../../src/core/errors';
import { COMMANDS } from '../../../../src/shared/ids';
import { labelProblem } from '../../../../src/ui/commands/accounts';
import { Uri, fake, window as fakeWindow } from '../../../support/vscode-fake';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_GONE,
  DATA_ROOT,
  HOME,
  QUARANTINE_ROOT,
  accountRecord,
  accountView,
  verification,
} from './support/fake-services';
import {
  createHarness,
  detailOf,
  isModal,
  pickAccount,
  pickItems,
  spyDocuments,
  spyWarnings,
  value,
  type Harness,
} from './support/harness';

const nodeA = { kind: 'account', accountId: ACCOUNT_A };

let h: Harness;

beforeEach(() => {
  h = createHarness();
  h.services.accounts.views = [
    accountView(accountRecord(ACCOUNT_A, { label: 'Account A', color: 'blue' })),
    accountView(accountRecord(ACCOUNT_B, { label: 'Account B' }), { health: 'disconnected' }),
  ];
});

describe('labelProblem', () => {
  it('explains why a name cannot be used', () => {
    const taken = new Set(['account a']);
    expect(labelProblem('', taken)).toBe('Enter a name.');
    expect(labelProblem('x'.repeat(49), taken)).toBe('Use at most 48 characters.');
    expect(labelProblem('Client\u202eA', taken)).toContain('text-direction');
    expect(labelProblem('ACCOUNT  A', taken)).toContain('already uses this name');
    expect(labelProblem('Client C', taken)).toBeUndefined();
  });
});

describe('accounts.add', () => {
  it('asks name, colour and identity consent, adds the account and offers the sign-in', async () => {
    const identity = { email: 'client@example.com', orgName: 'Acme' };
    h.services.login.login.mockResolvedValueOnce({
      kind: 'signed-in',
      verification: verification('authenticated', { identity }),
    });
    fake.queueAnswers(
      'Client C',
      value({ color: 'green' }),
      value(true),
      'Sign In Now',
      value('claudeai'),
      'Confirm This Identity',
    );
    await h.run(COMMANDS.accountsAdd);
    expect(h.services.accounts.add).toHaveBeenCalledWith({
      label: 'Client C',
      rememberIdentity: true,
      color: 'green',
    });
    const added = h.services.accounts.add.mock.results[0]?.value as Promise<{ id: string }>;
    const { id } = await added;
    expect(h.views.revealAccount).toHaveBeenCalledWith(id);
    expect(h.services.login.login).toHaveBeenCalledWith({
      accountId: id,
      method: 'claudeai',
      reason: 'add',
    });
    expect(h.services.accounts.confirmIdentity).toHaveBeenCalledWith(id, identity);
    expect(h.messages().map((m) => m.message)).toEqual([
      'Account "Client C" was added. Sign in now?',
      '"Client C" is signed in as c***@e***.com · Acme.',
    ]);
    expect(h.messages()[1]?.message).not.toContain('client@example.com');
  });

  it('stops without changes when a step is cancelled', async () => {
    await h.run(COMMANDS.accountsAdd);
    fake.queueAnswers('Client C');
    await h.run(COMMANDS.accountsAdd);
    fake.queueAnswers('Client C', value({ color: undefined }));
    await h.run(COMMANDS.accountsAdd);
    expect(h.services.accounts.add).not.toHaveBeenCalled();
  });

  it('refuses a name that is already used (case-insensitive) with one warning', async () => {
    fake.queueAnswers('account a');
    await h.run(COMMANDS.accountsAdd);
    expect(h.services.accounts.add).not.toHaveBeenCalled();
    expect(h.lastMessage()).toMatchObject({ level: 'warning' });
    expect(h.lastMessage()?.message).toContain('already uses this name');
  });

  it('validates the input box with the label rules', async () => {
    const inputBox = vi.spyOn(fakeWindow, 'showInputBox');
    await h.run(COMMANDS.accountsAdd);
    const options = inputBox.mock.calls[0]?.[0] as {
      validateInput: (v: string) => string | undefined;
    };
    expect(options.validateInput('')).toBe('Enter a name.');
    expect(options.validateInput('Account B')).toContain('already uses this name');
    expect(options.validateInput('New one')).toBeUndefined();
  });

  it('uses automation arguments without prompts when nothing needs consent', async () => {
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    await h.run(COMMANDS.accountsAdd, {
      label: 'Automated',
      color: 'cyan',
      rememberIdentity: false,
      signIn: false,
    });
    expect(quickPick).not.toHaveBeenCalled();
    expect(h.services.accounts.add).toHaveBeenCalledWith({
      label: 'Automated',
      rememberIdentity: false,
      color: 'cyan',
    });
    expect(h.lastMessage()?.message).toBe('Account "Automated" was added.');
    expect(h.services.login.login).not.toHaveBeenCalled();
  });

  it('still asks for identity consent when automation asks to remember it', async () => {
    fake.queueAnswers(value(false), undefined);
    await h.run(COMMANDS.accountsAdd, { label: 'Automated', rememberIdentity: true });
    expect(h.services.accounts.add).toHaveBeenCalledWith({
      label: 'Automated',
      rememberIdentity: false,
    });
  });

  it('starts the sign-in directly when automation asks for it', async () => {
    await h.run(COMMANDS.accountsAdd, {
      label: 'Automated',
      rememberIdentity: false,
      signIn: true,
      method: 'sso',
    });
    expect(h.services.login.login).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'sso', reason: 'add' }),
    );
  });

  it('asks for another name when the automation label is taken', async () => {
    const inputBox = vi.spyOn(fakeWindow, 'showInputBox');
    await h.run(COMMANDS.accountsAdd, { label: 'Account A', rememberIdentity: false });
    expect((inputBox.mock.calls[0]?.[0] as { value?: string }).value).toBe('Account A');
    expect(h.services.accounts.add).not.toHaveBeenCalled();
  });

  it('ignores malformed automation arguments and runs the interactive flow', async () => {
    const inputBox = vi.spyOn(fakeWindow, 'showInputBox');
    await h.run(COMMANDS.accountsAdd, { label: 'X', configDir: '/tmp/evil' });
    expect(inputBox).toHaveBeenCalledTimes(1);
    expect(h.services.accounts.add).not.toHaveBeenCalled();
  });

  it('keeps going when the new account cannot be revealed', async () => {
    h.views.revealAccount.mockRejectedValueOnce(new AwmError('AWM-INT-001'));
    await h.run(COMMANDS.accountsAdd, {
      label: 'Automated',
      rememberIdentity: false,
      signIn: false,
    });
    expect(h.lastMessage()?.message).toBe('Account "Automated" was added.');
  });
});

describe('sign-in', () => {
  it('signs in an existing account with reason "reconnect"', async () => {
    fake.queueAnswers(value('console'));
    await h.run(COMMANDS.accountsSignIn, nodeA);
    expect(h.services.login.login).toHaveBeenCalledWith({
      accountId: ACCOUNT_A,
      method: 'console',
      reason: 'reconnect',
    });
    expect(h.lastMessage()?.message).toBe('"Account A" is signed in.');
  });

  it('uses the method of { accountId, method } and the picker without arguments', async () => {
    await h.run(COMMANDS.accountsSignIn, { accountId: ACCOUNT_B, method: 'sso' });
    expect(h.services.login.login).toHaveBeenLastCalledWith({
      accountId: ACCOUNT_B,
      method: 'sso',
      reason: 'reconnect',
    });
    fake.queueAnswers(pickAccount(ACCOUNT_B), value('claudeai'));
    await h.run(COMMANDS.accountsSignIn);
    expect(h.services.login.login).toHaveBeenLastCalledWith({
      accountId: ACCOUNT_B,
      method: 'claudeai',
      reason: 'reconnect',
    });
  });

  it('does not start a second sign-in for the same account', async () => {
    h.services.login.isInProgress.mockReturnValue(true);
    await h.run(COMMANDS.accountsSignIn, nodeA);
    expect(h.services.login.login).not.toHaveBeenCalled();
    expect(h.lastMessage()?.message).toContain('already running in a terminal');
  });

  it('does nothing when no method is chosen', async () => {
    await h.run(COMMANDS.accountsSignIn, nodeA);
    expect(h.services.login.login).not.toHaveBeenCalled();
  });

  it('reports a mismatch with a details follow-up', async () => {
    h.services.login.login.mockResolvedValueOnce({
      kind: 'mismatch',
      verification: verification('mismatch'),
    });
    fake.queueAnswers(value('claudeai'), 'Show Details');
    await h.run(COMMANDS.accountsSignIn, nodeA);
    expect(h.messages()[0]).toMatchObject({ level: 'warning', items: ['Show Details'] });
    expect(h.executed(COMMANDS.accountsShowDetails)[0]?.args).toEqual([nodeA]);
  });

  it('offers to sign in again when the account is still signed out', async () => {
    h.services.login.login.mockResolvedValueOnce({
      kind: 'still-signed-out',
      verification: verification('unauthenticated'),
    });
    fake.queueAnswers(value('claudeai'));
    await h.run(COMMANDS.accountsSignIn, nodeA);
    expect(h.lastMessage()).toMatchObject({ level: 'warning', items: ['Sign In Again'] });
  });

  it('is silent when the user closed the sign-in terminal', async () => {
    h.services.login.login.mockResolvedValueOnce({ kind: 'cancelled' });
    fake.queueAnswers(value('claudeai'));
    await h.run(COMMANDS.accountsSignIn, nodeA);
    expect(h.messages()).toHaveLength(0);
  });

  it('presents failures with their code (unknown codes fall back to AWM-AUTH-004)', async () => {
    h.services.login.login.mockResolvedValueOnce({
      kind: 'failed',
      errorCode: 'AWM-AUTH-007',
      exitCode: 1,
    });
    fake.queueAnswers(value('claudeai'));
    await h.run(COMMANDS.accountsSignIn, nodeA);
    expect(h.lastMessage()?.message).toContain('(AWM-AUTH-007)');
    h.services.login.login.mockResolvedValueOnce({ kind: 'failed', errorCode: 'NOT-A-CODE' });
    fake.queueAnswers(value('claudeai'));
    await h.run(COMMANDS.accountsSignIn, nodeA);
    expect(h.lastMessage()?.message).toContain('(AWM-AUTH-004)');
  });

  it('rejects unknown accounts', async () => {
    await h.run(COMMANDS.accountsSignIn, { kind: 'account', accountId: ACCOUNT_GONE });
    expect(h.lastMessage()?.message).toContain('(AWM-CFG-006)');
    expect(h.services.login.login).not.toHaveBeenCalled();
  });
});

describe('accounts.verify', () => {
  it('verifies the account of the node and reports success', async () => {
    await h.run(COMMANDS.accountsVerify, nodeA);
    expect(h.services.accounts.verify).toHaveBeenCalledWith(ACCOUNT_A, { reason: 'user' });
    expect(h.lastMessage()).toMatchObject({ level: 'info', message: '"Account A" is signed in.' });
    expect(h.views.refreshAccounts).toHaveBeenCalled();
  });

  it.each([
    ['unauthenticated', 'Sign In', COMMANDS.accountsSignIn],
    ['expired', 'Sign In Again', COMMANDS.accountsSignIn],
    ['mismatch', 'Show Details', COMMANDS.accountsShowDetails],
    ['missing-directory', 'Show Details', COMMANDS.accountsShowDetails],
    ['unsupported-auth', 'Run Diagnostics', COMMANDS.diagnosticsRun],
    ['env-override', 'Run Diagnostics', COMMANDS.diagnosticsRun],
  ] as const)('reports %s with one follow-up', async (outcome, button, command) => {
    h.services.accounts.verify.mockResolvedValueOnce(verification(outcome));
    fake.queueAnswers(button);
    await h.run(COMMANDS.accountsVerify, nodeA);
    expect(h.messages()[0]).toMatchObject({ level: 'warning', items: [button] });
    expect(h.executed(command)).toHaveLength(1);
  });

  it('presents verification errors with the recorded code', async () => {
    h.services.accounts.verify.mockResolvedValueOnce(
      verification('error', { errorCode: 'AWM-CMP-002' }),
    );
    await h.run(COMMANDS.accountsVerify, nodeA);
    expect(h.lastMessage()).toMatchObject({ level: 'error' });
    expect(h.lastMessage()?.message).toContain('(AWM-CMP-002)');
  });

  it('picks the account when the argument is not a valid node', async () => {
    fake.queueAnswers(pickAccount(ACCOUNT_B));
    await h.run(COMMANDS.accountsVerify, { kind: 'account', accountId: 'forged' });
    expect(h.services.accounts.verify).toHaveBeenCalledWith(ACCOUNT_B, { reason: 'user' });
  });
});

describe('accounts.verifyAll', () => {
  it('verifies strictly one account after the other', async () => {
    let running = 0;
    let maxRunning = 0;
    h.services.accounts.verify.mockImplementation(async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return verification('authenticated');
    });
    await h.run(COMMANDS.accountsVerifyAll);
    expect(h.services.accounts.verify.mock.calls.map((call) => call[0])).toEqual([
      ACCOUNT_A,
      ACCOUNT_B,
    ]);
    expect(maxRunning).toBe(1);
    expect(h.lastMessage()?.message).toBe('Accounts checked: 2. All of them are signed in.');
  });

  it('summarizes accounts that need attention in one warning', async () => {
    h.services.accounts.verify.mockResolvedValueOnce(verification('authenticated'));
    h.services.accounts.verify.mockResolvedValueOnce(verification('expired'));
    fake.queueAnswers('Show Accounts');
    await h.run(COMMANDS.accountsVerifyAll);
    expect(h.messages()).toHaveLength(1);
    expect(h.lastMessage()).toMatchObject({
      level: 'warning',
      message: 'Accounts checked: 2. Accounts that need attention: 1.',
    });
    expect(h.executed('agentWorkspaceManager.accounts.focus')).toHaveLength(1);
  });

  it('stops before the next account when cancelled', async () => {
    vi.spyOn(fakeWindow, 'withProgress').mockImplementation(async (_options, task) =>
      task({ report: () => undefined }, { isCancellationRequested: true }),
    );
    await h.run(COMMANDS.accountsVerifyAll);
    expect(h.services.accounts.verify).not.toHaveBeenCalled();
    expect(h.lastMessage()?.message).toBe('Verification stopped after 0 of 2 accounts.');
  });

  it('offers to add an account when there is none', async () => {
    h.services.accounts.views = [];
    await h.run(COMMANDS.accountsVerifyAll);
    expect(h.lastMessage()).toMatchObject({
      message: 'There are no accounts to verify yet.',
      items: ['Add Account…'],
    });
  });
});

describe('accounts.import', () => {
  beforeEach(() => {
    h.services.accounts.discover.mockResolvedValue([
      {
        configDir: { kind: 'default' },
        displayPath: '~/.claude',
        sources: ['default-account'],
        looksLikeClaudeConfig: true,
        alreadyManaged: false,
      },
      {
        configDir: { kind: 'custom', path: `${HOME}/.claude-profiles/work` },
        displayPath: '~/.claude-profiles/work',
        sources: ['other-tool-profiles'],
        looksLikeClaudeConfig: true,
        alreadyManaged: false,
      },
      {
        configDir: { kind: 'custom', path: `${HOME}/.claude-clients/client-a` },
        displayPath: '~/.claude-clients/client-a',
        sources: ['accounts-root'],
        looksLikeClaudeConfig: false,
        alreadyManaged: true,
      },
    ]);
  });

  it('imports the default account after asking name and consent, then offers verification', async () => {
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    const inputBox = vi.spyOn(fakeWindow, 'showInputBox');
    fake.queueAnswers(
      value({ kind: 'folder', configDir: { kind: 'default' } }),
      'Personal',
      value(false),
      'Verify Now',
    );
    await h.run(COMMANDS.accountsImport);
    const items = quickPick.mock.calls[0]?.[0] as Array<{ label: string }>;
    expect(items.map((item) => item.label)).toEqual([
      'Default account',
      'work',
      'Choose a folder…',
    ]);
    expect((inputBox.mock.calls[0]?.[0] as { value?: string }).value).toBe('Default account');
    expect(h.services.accounts.import).toHaveBeenCalledWith({
      label: 'Personal',
      configDir: { kind: 'default' },
      rememberIdentity: false,
    });
    expect(h.messages()[0]?.message).toBe(
      'Account "Personal" was imported. Check its sign-in now?',
    );
    expect(h.services.accounts.verify).toHaveBeenCalledTimes(1);
  });

  it('imports a folder chosen in the open dialog', async () => {
    fake.queueAnswers(
      value({ kind: 'browse' }),
      [Uri.file(`${HOME}/claude-other`)],
      'Other',
      value(true),
      undefined,
    );
    await h.run(COMMANDS.accountsImport);
    expect(h.services.accounts.import).toHaveBeenCalledWith({
      label: 'Other',
      configDir: { kind: 'custom', path: `${HOME}/claude-other` },
      rememberIdentity: true,
    });
  });

  it('stops when the dialog or the source pick is dismissed', async () => {
    fake.queueAnswers(value({ kind: 'browse' }), undefined);
    await h.run(COMMANDS.accountsImport);
    await h.run(COMMANDS.accountsImport);
    expect(h.services.accounts.import).not.toHaveBeenCalled();
  });

  it('confirms folders named by automation arguments before importing them', async () => {
    const warnings = spyWarnings();
    fake.queueAnswers('Import Folder', value(false));
    await h.run(COMMANDS.accountsImport, { path: `${HOME}/.claude-profiles/work`, label: 'Work' });
    expect(isModal(warnings, 0)).toBe(true);
    expect(detailOf(warnings, 0)).toContain('~/.claude-profiles/work');
    expect(h.services.accounts.import).toHaveBeenCalledWith({
      label: 'Work',
      configDir: { kind: 'custom', path: `${HOME}/.claude-profiles/work` },
      rememberIdentity: false,
    });
  });

  it('never imports when the confirmation is declined', async () => {
    await h.run(COMMANDS.accountsImport, { default: true, label: 'Main', rememberIdentity: false });
    expect(h.services.accounts.import).not.toHaveBeenCalled();
    expect(h.lastMessage()?.modal).toBe(true);
  });

  it('imports the default account by automation after the confirmation', async () => {
    fake.queueAnswers('Import Folder');
    await h.run(COMMANDS.accountsImport, {
      default: true,
      label: 'Main',
      color: 'gray',
      rememberIdentity: false,
    });
    expect(h.services.accounts.import).toHaveBeenCalledWith({
      label: 'Main',
      configDir: { kind: 'default' },
      rememberIdentity: false,
      color: 'gray',
    });
  });
});

describe('accounts.discover', () => {
  it('reports when nothing was found or everything is managed', async () => {
    await h.run(COMMANDS.accountsDiscover);
    expect(h.lastMessage()?.message).toBe('No other Claude Code account folders were found.');
    h.services.accounts.discover.mockResolvedValueOnce([
      {
        configDir: { kind: 'default' },
        displayPath: '~/.claude',
        sources: ['default-account'],
        looksLikeClaudeConfig: true,
        alreadyManaged: true,
      },
    ]);
    await h.run(COMMANDS.accountsDiscover);
    expect(h.lastMessage()?.message).toBe(
      'Every Claude Code folder that was found is already managed.',
    );
  });

  it('lists every folder and continues with the import of the chosen one', async () => {
    const work = {
      configDir: { kind: 'custom', path: `${HOME}/.claude-profiles/work` },
      displayPath: '~/.claude-profiles/work',
      sources: ['other-tool-profiles', 'inherited-environment'],
      looksLikeClaudeConfig: false,
      alreadyManaged: false,
    } as const;
    const managed = { ...work, alreadyManaged: true, displayPath: '~/x' } as const;
    h.services.accounts.discover.mockResolvedValue([work, managed]);
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    fake.queueAnswers(value(work), 'Work', value(false));
    await h.run(COMMANDS.accountsDiscover);
    const items = quickPick.mock.calls[0]?.[0] as Array<{ description: string }>;
    expect(items[0]?.description).toBe(
      'used by another tool · inherited by VS Code · no Claude Code files found',
    );
    expect(items[1]?.description).toContain('already managed');
    expect(h.services.accounts.import).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Work', configDir: work.configDir }),
    );
  });

  it('needs a trusted workspace only to import the chosen folder', async () => {
    const work = {
      configDir: { kind: 'custom', path: `${HOME}/.claude-profiles/work` },
      displayPath: '~/.claude-profiles/work',
      sources: ['other-tool-profiles'],
      looksLikeClaudeConfig: true,
      alreadyManaged: false,
    } as const;
    h.services.accounts.discover.mockResolvedValue([work]);
    h.services.trusted = false;
    const assert = vi.spyOn(h.services.trust, 'assert');
    fake.queueAnswers(value(work));
    await h.run(COMMANDS.accountsDiscover);
    expect(assert).toHaveBeenCalledWith('manage-accounts');
    expect(h.services.accounts.import).not.toHaveBeenCalled();
    expect(h.lastMessage()?.message).toContain('Restricted Mode');
  });

  it('explains when an already managed folder is chosen', async () => {
    const managed = {
      configDir: { kind: 'custom', path: `${HOME}/x` },
      displayPath: '~/x',
      sources: ['accounts-root'],
      looksLikeClaudeConfig: true,
      alreadyManaged: true,
    } as const;
    h.services.accounts.discover.mockResolvedValue([
      managed,
      { ...managed, alreadyManaged: false },
    ]);
    fake.queueAnswers(value(managed));
    await h.run(COMMANDS.accountsDiscover);
    expect(h.lastMessage()?.message).toBe(
      'This folder is already managed by Agent Workspace Manager.',
    );
  });
});

describe('account edits', () => {
  it('renames an account (unchanged names and cancellations change nothing)', async () => {
    fake.queueAnswers('Client Alpha');
    await h.run(COMMANDS.accountsRename, nodeA);
    expect(h.services.accounts.rename).toHaveBeenCalledWith(ACCOUNT_A, 'Client Alpha');
    fake.queueAnswers('Account A');
    await h.run(COMMANDS.accountsRename, nodeA);
    await h.run(COMMANDS.accountsRename, nodeA);
    expect(h.services.accounts.rename).toHaveBeenCalledTimes(1);
  });

  it('changes or clears the colour', async () => {
    fake.queueAnswers(value({ color: 'red' }));
    await h.run(COMMANDS.accountsSetColor, nodeA);
    expect(h.services.accounts.setColor).toHaveBeenLastCalledWith(ACCOUNT_A, 'red');
    fake.queueAnswers(value({ color: undefined }));
    await h.run(COMMANDS.accountsSetColor, nodeA);
    expect(h.services.accounts.setColor).toHaveBeenLastCalledWith(ACCOUNT_A, undefined);
    fake.queueAnswers(value({ color: 'blue' }));
    await h.run(COMMANDS.accountsSetColor, nodeA);
    expect(h.services.accounts.setColor).toHaveBeenCalledTimes(2);
  });

  it('marks the current colour in the colour pick', async () => {
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    await h.run(COMMANDS.accountsSetColor, nodeA);
    const items = quickPick.mock.calls[0]?.[0] as Array<{ label: string; description?: string }>;
    expect(items.find((item) => item.label === 'Blue')?.description).toBe('current');
    expect(items.at(-1)?.label).toBe('No color');
  });

  it('sets the default account, or offers to clear it when it already is', async () => {
    await h.run(COMMANDS.accountsSetDefault, nodeA);
    expect(h.services.accounts.setDefault).toHaveBeenCalledWith(ACCOUNT_A);
    expect(h.lastMessage()?.message).toContain('is now the default account');
    h.services.accounts.views[0] = { ...h.services.accounts.views[0]!, isDefault: true };
    fake.queueAnswers('Stop Using as Default');
    await h.run(COMMANDS.accountsSetDefault, nodeA);
    expect(h.services.accounts.setDefault).toHaveBeenLastCalledWith(undefined);
  });
});

describe('details and folder', () => {
  it('opens the account details as a Markdown document with data in code spans', async () => {
    h.services.accounts.views[0] = accountView(
      accountRecord(ACCOUNT_A, { label: '[click](command:evil)' }),
      {
        identity: { email: 'a@example.com', orgName: 'Acme' },
        lastVerification: verification('authenticated', {
          authMethod: 'claude.ai',
          cliVersion: '2.1.334',
        }),
        boundWorkspaceCount: 2,
      },
    );
    const documents = spyDocuments();
    await h.run(COMMANDS.accountsShowDetails, nodeA);
    const content = documents.last();
    expect(documents.spy.mock.calls.at(-1)?.[0]).toMatchObject({ language: 'markdown' });
    expect(content).toContain('# Account `[click](command:evil)`');
    expect(content).toContain('`~/.claude-clients/client-a`');
    expect(content).toContain('`a@example.com` · `Acme`');
    expect(content).toContain('| Assigned workspaces | 2 |');
    expect(content).toContain('`2.1.334`');
  });

  it('reveals the folder, or explains that it is missing', async () => {
    await h.run(COMMANDS.accountsRevealFolder, nodeA);
    expect(h.executed('revealFileInOS')[0]?.args[0]).toMatchObject({
      fsPath: `${HOME}/.claude-clients/client-a`,
    });
    h.services.accounts.views[0] = { ...h.services.accounts.views[0]!, directoryExists: false };
    await h.run(COMMANDS.accountsRevealFolder, nodeA);
    expect(h.lastMessage()).toMatchObject({
      level: 'warning',
      message: 'The folder of "Account A" does not exist.',
    });
  });
});

describe('accounts.remove', () => {
  it('explains that nothing is deleted, names the consequences and removes after confirmation', async () => {
    h.services.accounts.views[0] = { ...h.services.accounts.views[0]!, boundWorkspaceCount: 2 };
    h.services.windowAccount.current = {
      ...h.services.windowAccount.current,
      selectedAccountId: ACCOUNT_A,
    };
    const warnings = spyWarnings();
    fake.queueAnswers('Remove from Manager', 'Show Assignments');
    await h.run(COMMANDS.accountsRemove, nodeA);
    expect(isModal(warnings, 0)).toBe(true);
    const detail = detailOf(warnings, 0);
    expect(detail).toContain('Nothing is deleted');
    expect(detail).toContain('~/.claude-clients/client-a');
    expect(detail).toContain('Workspace assignments that will point to a missing account: 2.');
    expect(detail).toContain('This window uses the account');
    expect(h.services.accounts.remove).toHaveBeenCalledWith(ACCOUNT_A);
    expect(h.services.windowAccount.refresh).toHaveBeenCalled();
    expect(h.messages()[1]?.message).toBe(
      '"Account A" was removed from the manager. Nothing was deleted. Workspace assignments without an account: 2.',
    );
    expect(h.executed(COMMANDS.workspacesShowAll)).toHaveLength(1);
  });

  it('removes nothing when the dialog is cancelled', async () => {
    await h.run(COMMANDS.accountsRemove, nodeA);
    expect(h.services.accounts.remove).not.toHaveBeenCalled();
  });

  it('reports a plain removal without orphaned assignments', async () => {
    fake.queueAnswers('Remove from Manager');
    await h.run(COMMANDS.accountsRemove, nodeA);
    expect(h.lastMessage()?.message).toBe(
      '"Account A" was removed from the manager. Nothing was deleted.',
    );
    expect(h.services.windowAccount.refresh).not.toHaveBeenCalled();
  });
});

describe('accounts.archiveFolder', () => {
  it('refuses imported folders', async () => {
    h.services.accounts.views[1] = accountView(
      accountRecord(ACCOUNT_B, { label: 'Account B', managedDirectory: false }),
    );
    await h.run(COMMANDS.accountsArchiveFolder, { kind: 'account', accountId: ACCOUNT_B });
    expect(h.lastMessage()?.message).toContain(
      'Only folders that Agent Workspace Manager created can be archived.',
    );
    expect(h.services.transactions.run).not.toHaveBeenCalled();
  });

  it('offers only managed accounts in the picker', async () => {
    h.services.accounts.views[1] = accountView(
      accountRecord(ACCOUNT_B, { label: 'Account B', managedDirectory: false }),
    );
    await h.run(COMMANDS.accountsArchiveFolder);
    const items = pickItems(h);
    expect(
      items.filter((item) => item.choice?.kind === 'account').map((item) => item.choice?.accountId),
    ).toEqual([ACCOUNT_A]);
  });

  it('refuses a folder that no longer exists', async () => {
    h.services.accounts.views[0] = { ...h.services.accounts.views[0]!, directoryExists: false };
    await h.run(COMMANDS.accountsArchiveFolder, nodeA);
    expect(h.lastMessage()?.message).toBe('The folder of "Account A" does not exist.');
  });

  it('guides the user to sign out first in a terminal with the account environment', async () => {
    const warnings = spyWarnings();
    fake.queueAnswers('Open Terminal to Sign Out');
    await h.run(COMMANDS.accountsArchiveFolder, nodeA);
    const detail = detailOf(warnings, 0);
    expect(detail).toContain(
      'Step 1: Sign out first. Agent Workspace Manager never signs out for you.',
    );
    expect(detail).toContain('claude auth logout');
    expect(detail).toContain('~/.agent-workspace-manager/quarantine/transactions');
    expect(h.services.terminal.shells).toHaveLength(1);
    expect(h.services.terminal.shells[0]?.spec.env).toEqual({
      CLAUDE_CONFIG_DIR: `${HOME}/.claude-clients/client-a`,
    });
    expect(h.lastMessage()?.message).toBe(
      'Run "claude auth logout" in the terminal "Claude Code · Account A", then run "Archive Account Folder" again.',
    );
    expect(h.services.accounts.remove).not.toHaveBeenCalled();
  });

  it('names the quarantine folder of the composition root in the dialog', async () => {
    (h.services as { quarantineRoot: string }).quarantineRoot = `${HOME}/elsewhere/quarantine`;
    const warnings = spyWarnings();
    await h.run(COMMANDS.accountsArchiveFolder, nodeA);
    expect(detailOf(warnings, 0)).toContain('~/elsewhere/quarantine/transactions');
    expect(h.services.accounts.remove).not.toHaveBeenCalled();
  });

  it('removes the account and moves the folder into the quarantine through a transaction', async () => {
    h.services.windowAccount.current = {
      ...h.services.windowAccount.current,
      selectedAccountId: ACCOUNT_A,
    };
    fake.queueAnswers('Remove and Archive', 'Reveal Archived Folder');
    await h.run(COMMANDS.accountsArchiveFolder, nodeA);
    expect(h.services.accounts.remove).toHaveBeenCalledWith(ACCOUNT_A);
    expect(h.services.windowAccount.clear).toHaveBeenCalled();
    const request = h.services.transactions.run.mock.calls[0]?.[0];
    expect(request?.operation).toBe('account.archive');
    expect(request?.steps).toHaveLength(1);
    expect(request?.steps[0]?.action).toBe('fs.quarantine');
    expect(request?.steps[0]?.params.path).toBe(`${HOME}/.claude-clients/client-a`);
    expect(request?.steps[0]?.params.quarantineName).toMatch(
      /^account-2026-12-02T12-00-00-000Z-00000000$/,
    );
    expect(h.lastMessage()?.message).toBe(
      'The folder of "Account A" was moved to the quarantine folder.',
    );
    const revealed = h.executed('revealFileInOS')[0]?.args[0] as { fsPath: string };
    expect(revealed.fsPath).toBe(
      `${QUARANTINE_ROOT}/transactions/${request?.steps[0]?.params.quarantineName}`,
    );
    expect(QUARANTINE_ROOT).toBe(`${DATA_ROOT}/quarantine`);
    expect(h.views.refreshTools).toHaveBeenCalledTimes(1);
  });

  it('reports a failed archive without undoing the removal', async () => {
    h.services.transactions.run.mockRejectedValueOnce(new AwmError('AWM-FS-010'));
    fake.queueAnswers('Remove and Archive');
    await h.run(COMMANDS.accountsArchiveFolder, nodeA);
    expect(h.services.accounts.remove).toHaveBeenCalled();
    expect(h.lastMessage()).toMatchObject({ level: 'warning', items: ['Show Logs'] });
    expect(h.lastMessage()?.message).toContain('was left unchanged at ~/.claude-clients/client-a');
    // A journal the failed transaction left behind is counted for recovery.
    expect(h.views.refreshTools).toHaveBeenCalledTimes(1);
  });

  it('changes nothing when the dialog is cancelled', async () => {
    await h.run(COMMANDS.accountsArchiveFolder, nodeA);
    expect(h.services.accounts.remove).not.toHaveBeenCalled();
    expect(h.services.terminal.shells).toHaveLength(0);
  });
});
