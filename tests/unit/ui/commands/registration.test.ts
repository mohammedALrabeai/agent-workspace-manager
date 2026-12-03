import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { GuardedOperation } from '../../../../src/modules/security/trust-guard';
import { COMMANDS, type CommandId } from '../../../../src/shared/ids';
import { COMMAND_GUARDS } from '../../../../src/ui/commands';
import {
  fake,
  window as fakeWindow,
  workspace as fakeWorkspace,
} from '../../../support/vscode-fake';
import {
  ACCOUNT_A,
  BINDING_1,
  SESSION_1,
  accountRecord,
  accountView,
  bindingRecord,
  bindingView,
  sessionSummary,
} from './support/fake-services';
import { createHarness, type Harness } from './support/harness';

interface ManifestCommand {
  readonly command: string;
}

const manifest = JSON.parse(
  readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'),
) as {
  contributes: { commands: ManifestCommand[] };
};

/** Every command that changes accounts, settings, bindings or data, or starts Claude Code. */
const EXPECTED_GUARDS: Readonly<Partial<Record<CommandId, GuardedOperation>>> = {
  [COMMANDS.accountsAdd]: 'manage-accounts',
  [COMMANDS.accountsImport]: 'manage-accounts',
  [COMMANDS.accountsVerify]: 'verify',
  [COMMANDS.accountsVerifyAll]: 'verify',
  [COMMANDS.accountsSignIn]: 'sign-in',
  [COMMANDS.accountsRename]: 'manage-accounts',
  [COMMANDS.accountsSetColor]: 'manage-accounts',
  [COMMANDS.accountsSetDefault]: 'manage-accounts',
  [COMMANDS.accountsRemove]: 'manage-accounts',
  [COMMANDS.accountsArchiveFolder]: 'manage-accounts',
  [COMMANDS.switchAccount]: 'switch-account',
  [COMMANDS.useWorkspaceAccount]: 'switch-account',
  [COMMANDS.useDefaultAccount]: 'switch-account',
  [COMMANDS.openClaudeTerminal]: 'launch-terminal',
  [COMMANDS.openShellTerminal]: 'launch-terminal',
  [COMMANDS.panelApplyAccount]: 'apply-panel-account',
  [COMMANDS.panelReset]: 'apply-panel-account',
  [COMMANDS.workspacesAssign]: 'assign-workspace',
  [COMMANDS.workspacesUnassign]: 'assign-workspace',
  [COMMANDS.workspacesRelink]: 'assign-workspace',
  [COMMANDS.workspacesChangeBinding]: 'assign-workspace',
  [COMMANDS.workspacesRemoveBinding]: 'assign-workspace',
  [COMMANDS.sessionsResume]: 'resume-session',
  [COMMANDS.sessionsContinueLatest]: 'resume-session',
  [COMMANDS.sessionsContinueInAccount]: 'import-session',
  [COMMANDS.sessionsImportCopy]: 'import-session',
  [COMMANDS.historyConfigureSharing]: 'share-history',
  [COMMANDS.historyStopSharing]: 'share-history',
  [COMMANDS.backupCreate]: 'manage-backups',
  [COMMANDS.backupRestore]: 'restore-backup',
  [COMMANDS.backupRestoreOriginalSettings]: 'apply-panel-account',
  [COMMANDS.recoveryRecover]: 'restore-backup',
  [COMMANDS.diagnosticsRestoreSafeConfiguration]: 'switch-account',
};

const accountNode = { kind: 'account', accountId: ACCOUNT_A };
const sessionNode = { kind: 'session', accountId: ACCOUNT_A, sessionId: SESSION_1 };
const bindingNode = { kind: 'binding', bindingId: BINDING_1 };

/** The most specific argument each command accepts (so a missing guard cannot hide behind a prompt). */
function argumentFor(id: CommandId): unknown {
  if (id.includes('.sessions.')) return sessionNode;
  if (id.includes('.workspaces.') && id !== COMMANDS.workspacesAssign) return bindingNode;
  if (id === COMMANDS.accountsAdd)
    return { label: 'Automation', rememberIdentity: false, signIn: false };
  if (id === COMMANDS.accountsImport) return { default: true };
  return accountNode;
}

function seed(h: Harness): void {
  h.services.accounts.views = [accountView(accountRecord(ACCOUNT_A))];
  h.services.bindings.views = [bindingView(bindingRecord(BINDING_1, ACCOUNT_A))];
  h.services.sessions.sessions = [sessionSummary(SESSION_1, ACCOUNT_A)];
  h.services.windowAccount.current = {
    ...h.services.windowAccount.current,
    selectedAccountId: ACCOUNT_A,
  };
}

/** Names of service mocks that were called (state reads included). */
function calledServiceMocks(h: Harness): string[] {
  const called: string[] = [];
  for (const [serviceName, service] of Object.entries(h.services)) {
    if (typeof service !== 'object' || service === null) continue;
    for (const [member, candidate] of Object.entries(service)) {
      if (vi.isMockFunction(candidate) && candidate.mock.calls.length > 0)
        called.push(`${serviceName}.${member}`);
    }
  }
  return called;
}

describe('registerCommands', () => {
  it('registers exactly the command ids of src/shared/ids.ts and package.json', () => {
    const h = createHarness();
    const registered = [...fake.state.commands.keys()].sort();
    expect(registered).toEqual(Object.values(COMMANDS).sort());
    expect(registered).toEqual(manifest.contributes.commands.map((entry) => entry.command).sort());
    expect(h.subscriptions).toHaveLength(Object.values(COMMANDS).length);
  });

  it('adds one disposable per command to the subscriptions (disposing unregisters)', () => {
    const h = createHarness();
    for (const subscription of h.subscriptions) subscription.dispose();
    expect(fake.state.commands.size).toBe(0);
  });

  it('never rejects: handler failures become one localized notification and a log entry', async () => {
    const h = createHarness();
    h.services.accounts.list.mockRejectedValueOnce(
      Object.assign(new Error('EACCES: /home/tester/secret'), { code: 'EACCES' }),
    );
    await expect(h.run(COMMANDS.accountsVerifyAll)).resolves.toBeUndefined();
    expect(h.messages()).toHaveLength(1);
    expect(h.lastMessage()?.level).toBe('error');
    expect(h.lastMessage()?.message).toContain('AWM-PERM-001');
    expect(h.lastMessage()?.message).not.toContain('secret');
    const logged = h.services.logSink.lines.map((line) => line.line).join('\n');
    expect(logged).toContain('AWM-PERM-001');
    expect(logged).toContain(COMMANDS.accountsVerifyAll);
    expect(logged).not.toContain('/home/tester');
  });
});

describe('Workspace Trust gating', () => {
  it('guards exactly the mutating commands, each with its operation', () => {
    expect(COMMAND_GUARDS).toEqual(EXPECTED_GUARDS);
  });

  it.each(Object.entries(EXPECTED_GUARDS))(
    'blocks %s in Restricted Mode before any prompt or service call',
    async (id, operation) => {
      const h = createHarness();
      seed(h);
      h.services.trusted = false;
      const assert = vi.spyOn(h.services.trust, 'assert');
      const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
      const inputBox = vi.spyOn(fakeWindow, 'showInputBox');
      await h.run(id as CommandId, argumentFor(id as CommandId));
      expect(assert).toHaveBeenCalledWith(operation);
      expect(assert).toHaveBeenCalledTimes(1);
      expect(calledServiceMocks(h)).toEqual([]);
      expect(quickPick).not.toHaveBeenCalled();
      expect(inputBox).not.toHaveBeenCalled();
      expect(h.quickPicks).toHaveLength(0);
      expect(h.services.terminal.launched).toHaveLength(0);
      expect(h.messages()).toHaveLength(1);
      expect(h.lastMessage()).toMatchObject({ level: 'warning', modal: false });
      expect(h.lastMessage()?.message).toContain('Restricted Mode');
      expect(h.lastMessage()?.items).toEqual(['Manage Workspace Trust', 'Show Details']);
    },
  );

  it('keeps read-only commands available in Restricted Mode', async () => {
    const h = createHarness();
    seed(h);
    h.services.trusted = false;
    const documents = vi.spyOn(fakeWorkspace, 'openTextDocument');
    await h.run(COMMANDS.accountsShowDetails, accountNode);
    await h.run(COMMANDS.historyShowPolicy);
    await h.run(COMMANDS.historyShowRetention);
    await h.run(COMMANDS.about);
    await h.run(COMMANDS.diagnosticsExport);
    await h.run(COMMANDS.sessionsCopyId, sessionNode);
    await h.run(COMMANDS.sessionsClearFilter);
    await h.run(COMMANDS.accountsRefresh);
    expect(documents).toHaveBeenCalledTimes(5);
    expect(fake.state.clipboard).toBe(SESSION_1);
    expect(h.messages().every((message) => !message.message.includes('Restricted Mode'))).toBe(
      true,
    );
  });
});
