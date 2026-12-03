import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMANDS } from '../../../../src/shared/ids';
import { fake, window as fakeWindow } from '../../../support/vscode-fake';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_C,
  PROJECT,
  accountRecord,
  accountView,
  defaultSettings,
  grant,
  windowState,
} from './support/fake-services';
import {
  createHarness,
  detailOf,
  isModal,
  spyDocuments,
  spyWarnings,
  value,
  type Harness,
} from './support/harness';

let h: Harness;
const REF = { key: `folder:${PROJECT}`, path: PROJECT };

beforeEach(() => {
  h = createHarness();
  h.services.accounts.views = [
    accountView(accountRecord(ACCOUNT_A, { label: 'Account A' }), {
      identity: { orgName: 'Acme' },
    }),
    accountView(accountRecord(ACCOUNT_B, { label: 'Account B' })),
    accountView(accountRecord(ACCOUNT_C, { label: 'Account C' })),
  ];
  h.services.windowAccount.current = windowState({ phase: 'active', selectedAccountId: ACCOUNT_A });
});

function views(...ids: string[]) {
  return ids.map((id) => value(h.services.accounts.views.find((view) => view.record.id === id)));
}

describe('history.configureSharing', () => {
  it('shares this workspace between the selected accounts after consent', async () => {
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    const warnings = spyWarnings();
    fake.queueAnswers(views(ACCOUNT_A, ACCOUNT_B), 'I Am Authorized: Enable Sharing');
    await h.run(COMMANDS.historyConfigureSharing);
    const items = quickPick.mock.calls[0]?.[0] as Array<{
      label: string;
      description: string;
      picked: boolean;
    }>;
    expect(items.map((item) => [item.label, item.description, item.picked])).toEqual([
      ['Account A', 'Acme', true],
      ['Account B', 'organization unknown', false],
      ['Account C', 'organization unknown', false],
    ]);
    expect(isModal(warnings)).toBe(true);
    expect(warnings.mock.calls[0]?.[0]).toBe(
      'Share conversation history between accounts for this project?',
    );
    const detail = detailOf(warnings);
    expect(detail).toContain(
      'Project: ~/work/project. Accounts: "Account A" (Acme) and "Account B" (organization unknown).',
    );
    expect(detail).toContain('sent to Anthropic under the account you are using');
    expect(detail).toContain('auto memory and prompt history are never shared');
    expect(detail).toContain('you confirm that you are authorized');
    expect(h.services.history.enableProjectSharing).toHaveBeenCalledWith(REF, [
      ACCOUNT_A,
      ACCOUNT_B,
    ]);
    expect(h.views.refreshSessions).toHaveBeenCalled();
    expect(h.lastMessage()?.message).toBe(
      'History sharing is on for this workspace. Accounts: Account A and Account B.',
    );
  });

  it('never enables sharing without consent', async () => {
    fake.queueAnswers(views(ACCOUNT_A, ACCOUNT_B));
    await h.run(COMMANDS.historyConfigureSharing);
    expect(h.services.history.enableProjectSharing).not.toHaveBeenCalled();
  });

  it('preselects the accounts of the existing grant', async () => {
    h.services.history.policy = {
      mode: 'per-project',
      grant: grant('per-project', [ACCOUNT_B, ACCOUNT_C]),
    };
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    await h.run(COMMANDS.historyConfigureSharing);
    const items = quickPick.mock.calls[0]?.[0] as Array<{ picked: boolean }>;
    expect(items.map((item) => item.picked)).toEqual([true, true, true]);
  });

  it('needs at least two selected accounts', async () => {
    fake.queueAnswers(views(ACCOUNT_A));
    await h.run(COMMANDS.historyConfigureSharing);
    expect(h.lastMessage()).toMatchObject({
      level: 'warning',
      message: 'Select at least two accounts to share history.',
    });
    await h.run(COMMANDS.historyConfigureSharing);
    expect(h.services.history.enableProjectSharing).not.toHaveBeenCalled();
  });

  it('needs two accounts and an open workspace', async () => {
    h.services.accounts.views = [h.services.accounts.views[0]!];
    await h.run(COMMANDS.historyConfigureSharing);
    expect(h.lastMessage()).toMatchObject({ items: ['Add Account…'] });
    h.services.bindings.identify.mockResolvedValueOnce({
      bindable: false,
      reason: 'empty-window',
    });
    await h.run(COMMANDS.historyConfigureSharing);
    expect(h.lastMessage()?.message).toBe('Open a folder or a saved workspace first.');
  });

  it('offers global sharing only when the advanced setting allows it, with a typed confirmation', async () => {
    h.services.settings.snapshot = defaultSettings({ enableGlobalSharing: true });
    const warnings = spyWarnings();
    const inputBox = vi.spyOn(fakeWindow, 'showInputBox');
    fake.queueAnswers(
      value('global'),
      views(ACCOUNT_B, ACCOUNT_C),
      'GLOBAL',
      'I Am Authorized: Enable Global Sharing',
    );
    await h.run(COMMANDS.historyConfigureSharing);
    const validate = (
      inputBox.mock.calls[0]?.[0] as { validateInput: (v: string) => string | undefined }
    ).validateInput;
    expect(validate('global')).toContain('Type GLOBAL');
    expect(validate(' GLOBAL ')).toBeUndefined();
    expect(warnings.mock.calls[0]?.[0]).toBe(
      'Share conversation history between accounts for all projects?',
    );
    expect(detailOf(warnings)).toContain('All projects.');
    expect(h.services.history.enableGlobalSharing).toHaveBeenCalledWith([ACCOUNT_B, ACCOUNT_C]);
    expect(h.lastMessage()?.message).toBe(
      'History sharing is on for all projects. Accounts: Account B and Account C.',
    );
  });

  it('stops global sharing setup without the typed word or scope', async () => {
    h.services.settings.snapshot = defaultSettings({ enableGlobalSharing: true });
    fake.queueAnswers(value('global'), views(ACCOUNT_B, ACCOUNT_C), 'global');
    await h.run(COMMANDS.historyConfigureSharing);
    await h.run(COMMANDS.historyConfigureSharing);
    expect(h.services.history.enableGlobalSharing).not.toHaveBeenCalled();
    expect(h.services.history.enableProjectSharing).not.toHaveBeenCalled();
  });

  it('keeps the project choice when global sharing is allowed', async () => {
    h.services.settings.snapshot = defaultSettings({ enableGlobalSharing: true });
    fake.queueAnswers(
      value('project'),
      views(ACCOUNT_A, ACCOUNT_C),
      'I Am Authorized: Enable Sharing',
    );
    await h.run(COMMANDS.historyConfigureSharing);
    expect(h.services.history.enableProjectSharing).toHaveBeenCalledWith(REF, [
      ACCOUNT_A,
      ACCOUNT_C,
    ]);
  });
});

describe('history.stopSharing', () => {
  it('explains that isolated history needs nothing', async () => {
    await h.run(COMMANDS.historyStopSharing);
    expect(h.lastMessage()?.message).toBe(
      'This workspace already keeps the history of each account separate.',
    );
  });

  it('stops project sharing after confirmation', async () => {
    h.services.history.policy = {
      mode: 'per-project',
      grant: grant('per-project', [ACCOUNT_A, ACCOUNT_B]),
    };
    const warnings = spyWarnings();
    fake.queueAnswers('Stop Sharing');
    await h.run(COMMANDS.historyStopSharing);
    expect(warnings.mock.calls[0]?.[0]).toBe('Stop sharing history for this workspace?');
    expect(detailOf(warnings)).toContain('already imported stay in the account');
    expect(h.services.history.disableProjectSharing).toHaveBeenCalledWith(REF);
    expect(h.lastMessage()?.message).toBe('History sharing is off.');
  });

  it('stops global sharing after confirmation and does nothing when cancelled', async () => {
    h.services.history.policy = { mode: 'global', grant: grant('global', [ACCOUNT_A, ACCOUNT_B]) };
    await h.run(COMMANDS.historyStopSharing);
    expect(h.services.history.disableGlobalSharing).not.toHaveBeenCalled();
    fake.queueAnswers('Stop Sharing');
    await h.run(COMMANDS.historyStopSharing);
    expect(h.services.history.disableGlobalSharing).toHaveBeenCalled();
    expect(h.services.history.disableProjectSharing).not.toHaveBeenCalled();
  });

  it('needs an open workspace', async () => {
    h.services.bindings.identify.mockResolvedValueOnce({
      bindable: false,
      reason: 'non-file',
    });
    await h.run(COMMANDS.historyStopSharing);
    expect(h.lastMessage()?.message).toBe('Open a folder or a saved workspace first.');
  });
});

describe('history documents', () => {
  it('shows the policy of this workspace with the sharing accounts', async () => {
    h.services.history.policy = {
      mode: 'per-project',
      grant: grant('per-project', [ACCOUNT_A, '00000000-0000-4000-8000-0000000000ee']),
    };
    const documents = spyDocuments();
    await h.run(COMMANDS.historyShowPolicy);
    const content = documents.last();
    expect(content).toContain('# History Policy');
    expect(content).toContain('Workspace: `~/work/project`');
    expect(content).toContain('Shared for this workspace');
    expect(content).toContain(
      'Accounts that share history: `Account A`, `00000000-0000-4000-8000-0000000000ee`',
    );
    expect(content).toContain('## Never shared');
  });

  it('explains the policy without a workspace', async () => {
    h.services.bindings.identify.mockResolvedValueOnce({
      bindable: false,
      reason: 'empty-window',
    });
    const documents = spyDocuments();
    await h.run(COMMANDS.historyShowPolicy);
    expect(documents.last()).toContain('No folder is open in this window');
    expect(h.services.history.policyFor).not.toHaveBeenCalled();
  });

  it('shows the retention of every account', async () => {
    h.services.history.retention.mockResolvedValueOnce([
      { accountId: ACCOUNT_A, cleanupPeriodDays: 7, assumedDefault: false, warning: 'short' },
      { accountId: ACCOUNT_B, assumedDefault: true, warning: 'unreadable' },
      { accountId: ACCOUNT_C, cleanupPeriodDays: 90, assumedDefault: false },
    ]);
    const documents = spyDocuments();
    await h.run(COMMANDS.historyShowRetention);
    expect(h.services.history.retention).toHaveBeenCalledWith([ACCOUNT_A, ACCOUNT_B, ACCOUNT_C]);
    const content = documents.last();
    expect(content).toContain('| `Account A` | 7 days | Shorter than usual');
    expect(content).toContain(
      '| `Account B` | 30 days (Claude Code default) | The setting could not be read',
    );
    expect(content).toContain('| `Account C` | 90 days |  |');
  });

  it('shows an empty retention document without accounts', async () => {
    h.services.accounts.views = [];
    const documents = spyDocuments();
    await h.run(COMMANDS.historyShowRetention);
    expect(h.services.history.retention).not.toHaveBeenCalled();
    expect(documents.last()).toContain('There are no accounts yet.');
  });
});
