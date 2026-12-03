import { beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../../../../src/shared/ids';
import { ALL_CAPABILITIES, installation } from '../../../support/fakes';
import { ThemeColor, ThemeIcon, fake } from '../../../support/vscode-fake';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_C,
  BINDING_1,
  HOME,
  PROJECT,
  accountRecord,
  accountView,
  bindingRecord,
  windowState,
} from './support/fake-services';
import {
  createHarness,
  detailOf,
  isModal,
  pickAccount,
  pickAction,
  pressButton,
  spyWarnings,
  type Harness,
} from './support/harness';

const nodeA = { kind: 'account', accountId: ACCOUNT_A };

let h: Harness;

beforeEach(() => {
  h = createHarness();
  h.services.accounts.views = [
    accountView(accountRecord(ACCOUNT_A, { label: 'Account A', color: 'blue' })),
    accountView(accountRecord(ACCOUNT_B, { label: 'Account B' }), {
      health: 'disconnected',
      lastVerification: undefined,
    }),
    accountView(
      accountRecord(ACCOUNT_C, {
        label: 'Default',
        configDir: { kind: 'default' },
        managedDirectory: false,
      }),
    ),
  ];
});

describe('switchAccount', () => {
  it('shows the account picker with groups, colour icons, health, folders and actions', async () => {
    h.services.bindings.resolve.mockResolvedValue({
      status: 'bound',
      binding: bindingRecord(BINDING_1, ACCOUNT_B),
      via: 'exact',
    });
    h.services.windowAccount.current = windowState({
      phase: 'active',
      selectedAccountId: ACCOUNT_A,
    });
    await h.run(COMMANDS.switchAccount);
    const picker = h.quickPicks[0];
    expect(picker?.title).toBe('Switch Account for This Window');
    const items = (picker?.items ?? []) as Array<Record<string, unknown>>;
    expect(items.map((item) => item.label)).toEqual([
      'This workspace',
      'Account B',
      'Accounts',
      'Account A',
      'Default',
      'Actions',
      'Add account…',
      'Import…',
    ]);
    expect(items[0]?.kind).toBe(-1);
    expect(items[1]).toMatchObject({
      description: 'signed out',
      detail: '~/.claude-clients/client-b',
    });
    expect(items[3]).toMatchObject({ description: 'verified 2 hours ago · used in this window' });
    expect(items[3]?.iconPath).toEqual(
      new ThemeIcon('circle-filled', new ThemeColor('terminal.ansiBlue')),
    );
    expect(items[4]).toMatchObject({
      detail: '~/.claude · Claude Code default folder',
      iconPath: new ThemeIcon('account'),
    });
    expect((items[3]?.buttons as unknown[]).length).toBe(2);
    expect(picker?.activeItems).toEqual([items[3]]);
    expect(picker?.disposed).toBe(true);
  });

  it('selects the chosen account for this window and offers the panel when it differs', async () => {
    h.services.windowAccount.select.mockResolvedValueOnce(
      windowState({
        phase: 'active',
        selectedAccountId: ACCOUNT_B,
        panel: { source: 'profile-setting', accountId: ACCOUNT_A, appliedByExtension: true },
      }),
    );
    fake.queueAnswers(pickAccount(ACCOUNT_B), 'Use in Claude Code Panel…');
    await h.run(COMMANDS.switchAccount);
    expect(h.services.windowAccount.select).toHaveBeenCalledWith(ACCOUNT_B, 'manual');
    expect(h.messages()[0]).toMatchObject({
      level: 'info',
      message: 'This window now uses "Account B" for Claude Code terminals.',
      items: ['Use in Claude Code Panel…'],
    });
    expect(h.executed(COMMANDS.panelApplyAccount)[0]?.args).toEqual([
      { kind: 'account', accountId: ACCOUNT_B },
    ]);
  });

  it('does not offer the panel when it already uses the account or is unavailable', async () => {
    h.services.windowAccount.select.mockResolvedValueOnce(
      windowState({
        phase: 'active',
        selectedAccountId: ACCOUNT_A,
        panel: { source: 'profile-setting', accountId: ACCOUNT_A, appliedByExtension: true },
      }),
    );
    await h.run(COMMANDS.switchAccount, nodeA);
    expect(h.lastMessage()?.items).toEqual([]);
    h.services.windowAccount.select.mockResolvedValueOnce(
      windowState({
        phase: 'active',
        selectedAccountId: ACCOUNT_A,
        panel: { source: 'unavailable', appliedByExtension: false },
      }),
    );
    await h.run(COMMANDS.switchAccount, nodeA);
    expect(h.lastMessage()?.items).toEqual([]);
    expect(h.quickPicks).toHaveLength(0);
  });

  it('runs the picker actions and item buttons instead of switching', async () => {
    fake.queueAnswers(pickAction('add'));
    await h.run(COMMANDS.switchAccount);
    expect(h.executed(COMMANDS.accountsAdd)).toHaveLength(1);
    fake.queueAnswers(pickAction('import'));
    await h.run(COMMANDS.switchAccount);
    expect(h.executed(COMMANDS.accountsImport)).toHaveLength(1);
    fake.queueAnswers(pressButton(ACCOUNT_B, 'verify'));
    await h.run(COMMANDS.switchAccount);
    expect(h.executed(COMMANDS.accountsVerify)[0]?.args).toEqual([
      { kind: 'account', accountId: ACCOUNT_B },
    ]);
    fake.queueAnswers(pressButton(ACCOUNT_A, 'details'));
    await h.run(COMMANDS.switchAccount);
    expect(h.executed(COMMANDS.accountsShowDetails)[0]?.args).toEqual([nodeA]);
    expect(h.services.windowAccount.select).not.toHaveBeenCalled();
  });

  it('does nothing when the picker is dismissed', async () => {
    await h.run(COMMANDS.switchAccount);
    expect(h.services.windowAccount.select).not.toHaveBeenCalled();
    expect(h.messages()).toHaveLength(0);
  });

  it('offers to verify again when the sign-in is not confirmed', async () => {
    h.services.windowAccount.select.mockResolvedValueOnce(
      windowState({ phase: 'error', selectedAccountId: ACCOUNT_A }),
    );
    h.services.windowAccount.verify.mockResolvedValueOnce(
      windowState({ phase: 'active', selectedAccountId: ACCOUNT_A }),
    );
    fake.queueAnswers('Verify');
    await h.run(COMMANDS.switchAccount, nodeA);
    expect(h.messages()[0]).toMatchObject({ level: 'warning', items: ['Verify'] });
    expect(h.services.windowAccount.verify).toHaveBeenCalled();
    expect(h.lastMessage()?.message).toBe(
      'This window now uses "Account A" for Claude Code terminals.',
    );
  });

  it.each([
    ['reload-required', 'info', 'Reload Window', 'workbench.action.reloadWindow'],
    ['conflict', 'warning', 'Run Diagnostics', COMMANDS.diagnosticsRun],
  ] as const)('reports the %s state with its next step', async (phase, level, button, command) => {
    h.services.windowAccount.select.mockResolvedValueOnce(
      windowState({ phase, selectedAccountId: ACCOUNT_A }),
    );
    fake.queueAnswers(button);
    await h.run(COMMANDS.switchAccount, nodeA);
    expect(h.messages()[0]).toMatchObject({ level, items: [button] });
    expect(h.executed(command)).toHaveLength(1);
  });

  it('stays silent for intermediate states', async () => {
    h.services.windowAccount.select.mockResolvedValueOnce(windowState({ phase: 'switching' }));
    await h.run(COMMANDS.switchAccount, nodeA);
    expect(h.messages()).toHaveLength(0);
  });

  it('shows only the actions when there is no account yet', async () => {
    h.services.accounts.views = [];
    await h.run(COMMANDS.switchAccount);
    expect((h.quickPicks[0]?.items ?? []).map((item) => (item as { label: string }).label)).toEqual(
      ['Actions', 'Add account…', 'Import…'],
    );
  });
});

describe('workspace and default accounts', () => {
  it('uses the account bound to the workspace', async () => {
    h.services.bindings.resolve.mockResolvedValue({
      status: 'bound',
      binding: bindingRecord(BINDING_1, ACCOUNT_B),
      via: 'exact',
    });
    await h.run(COMMANDS.useWorkspaceAccount);
    expect(h.services.windowAccount.select).toHaveBeenCalledWith(ACCOUNT_B, 'workspace-binding');
  });

  it.each([
    [
      { status: 'unbound' },
      'This workspace has no assigned account.',
      'Assign Account…',
      COMMANDS.workspacesAssign,
    ],
    [
      { status: 'account-unavailable', binding: bindingRecord(BINDING_1, ACCOUNT_B) },
      'The account assigned to this workspace is no longer available.',
      'Choose Account…',
      COMMANDS.workspacesChangeBinding,
    ],
    [
      { status: 'possibly-moved', candidates: [] },
      'This workspace may be a moved folder that had an assigned account.',
      'Relink…',
      COMMANDS.workspacesRelink,
    ],
  ] as const)('explains the binding state %j', async (resolution, message, button, command) => {
    h.services.bindings.resolve.mockResolvedValue(resolution);
    fake.queueAnswers(button);
    await h.run(COMMANDS.useWorkspaceAccount);
    expect(h.messages()[0]).toMatchObject({ message, items: [button] });
    expect(h.executed(command)).toHaveLength(1);
    expect(h.services.windowAccount.select).not.toHaveBeenCalled();
  });

  it('passes the binding id when the bound account is unavailable', async () => {
    h.services.bindings.resolve.mockResolvedValue({
      status: 'account-unavailable',
      binding: bindingRecord(BINDING_1, ACCOUNT_B),
    });
    fake.queueAnswers('Choose Account…');
    await h.run(COMMANDS.useWorkspaceAccount);
    expect(h.executed(COMMANDS.workspacesChangeBinding)[0]?.args).toEqual([
      { kind: 'binding', bindingId: BINDING_1 },
    ]);
  });

  it.each([
    ['empty-window', 'Open a folder or a saved workspace first.'],
    [
      'untitled-multi-root',
      'Save this multi-root workspace first (File > Save Workspace As…), then try again.',
    ],
    ['non-file', 'Only folders on this computer can have an assigned account.'],
  ] as const)('explains why a %s workspace has no account', async (reason, message) => {
    h.services.bindings.resolve.mockResolvedValue({ status: 'not-bindable', reason });
    await h.run(COMMANDS.useWorkspaceAccount);
    expect(h.lastMessage()?.message).toBe(message);
  });

  it('uses the default account, or offers to set one', async () => {
    await h.run(COMMANDS.useDefaultAccount);
    expect(h.lastMessage()).toMatchObject({
      message: 'No default account is set.',
      items: ['Set Default Account…'],
    });
    h.services.accounts.views[1] = { ...h.services.accounts.views[1]!, isDefault: true };
    await h.run(COMMANDS.useDefaultAccount);
    expect(h.services.windowAccount.select).toHaveBeenCalledWith(ACCOUNT_B, 'default-account');
  });
});

describe('terminals', () => {
  it('opens Claude Code for the window account without asking', async () => {
    h.services.windowAccount.current = windowState({
      phase: 'active',
      selectedAccountId: ACCOUNT_A,
    });
    await h.run(COMMANDS.openClaudeTerminal);
    expect(h.quickPicks).toHaveLength(0);
    expect(h.services.launchSpecs.interactive).toHaveBeenCalledWith(
      '/usr/local/bin/claude',
      { kind: 'custom', path: `${HOME}/.claude-clients/client-a` },
      'Account A',
      PROJECT,
    );
    expect(h.services.terminal.launched).toHaveLength(1);
    expect(h.services.terminal.launched[0]?.shown).toBe(true);
  });

  it('opens Claude Code for the account of the node, or asks', async () => {
    await h.run(COMMANDS.openClaudeTerminal, { kind: 'account', accountId: ACCOUNT_B });
    expect(h.services.launchSpecs.interactive.mock.calls[0]?.[2]).toBe('Account B');
    fake.queueAnswers(pickAccount(ACCOUNT_C));
    await h.run(COMMANDS.openClaudeTerminal);
    expect(h.services.launchSpecs.interactive.mock.calls[1]?.[1]).toEqual({ kind: 'default' });
  });

  it('starts in the home folder when no folder is open', async () => {
    h.services.workspace.change({ kind: 'empty', folders: [] });
    await h.run(COMMANDS.openClaudeTerminal, nodeA);
    expect(h.services.launchSpecs.interactive.mock.calls[0]?.[3]).toBe(HOME);
  });

  it('checks the installation and the folder before launching', async () => {
    h.services.runtime.installationValue = { candidates: [], selectionReason: 'none' };
    await h.run(COMMANDS.openClaudeTerminal, nodeA);
    expect(h.lastMessage()?.message).toContain('(AWM-CMP-001)');
    h.services.runtime.installationValue = {
      ...installation(),
      selected: { path: '/usr/local/bin/claude', source: 'path', errorCode: 'AWM-PROC-001' },
    };
    await h.run(COMMANDS.openClaudeTerminal, nodeA);
    expect(h.lastMessage()?.message).toContain('(AWM-PROC-001)');
    h.services.runtime.installationValue = installation();
    h.services.runtime.capabilitiesValue = undefined;
    await h.run(COMMANDS.openClaudeTerminal, nodeA);
    expect(h.lastMessage()?.message).toContain('(AWM-CMP-002)');
    h.services.runtime.capabilitiesValue = ALL_CAPABILITIES;
    h.services.accounts.views[0] = { ...h.services.accounts.views[0]!, directoryExists: false };
    await h.run(COMMANDS.openClaudeTerminal, nodeA);
    expect(h.lastMessage()?.message).toContain('(AWM-CFG-001)');
    expect(h.services.terminal.launched).toHaveLength(0);
  });

  it('lets the default account start even though its folder is not checked', async () => {
    h.services.accounts.views[2] = { ...h.services.accounts.views[2]!, directoryExists: false };
    await h.run(COMMANDS.openClaudeTerminal, { kind: 'account', accountId: ACCOUNT_C });
    expect(h.services.terminal.launched).toHaveLength(1);
  });

  it('opens a shell with the account environment', async () => {
    await h.run(COMMANDS.openShellTerminal, nodeA);
    expect(h.services.terminal.shells).toHaveLength(1);
    expect(h.services.terminal.shells[0]?.spec).toEqual({
      name: 'Claude Code · Account A',
      cwd: PROJECT,
      env: { CLAUDE_CONFIG_DIR: `${HOME}/.claude-clients/client-a` },
      iconId: 'account',
      colorId: 'terminal.ansiBlue',
    });
    await h.run(COMMANDS.openShellTerminal);
    expect(h.services.terminal.shells).toHaveLength(1);
  });

  it('omits icon and colour of the shell when the spec has none', async () => {
    h.services.launchSpecs.interactive.mockReturnValueOnce({
      name: 'Claude Code · Account A',
      executable: '/usr/local/bin/claude',
      args: [],
      cwd: PROJECT,
      env: {},
    });
    await h.run(COMMANDS.openShellTerminal, nodeA);
    expect(h.services.terminal.shells[0]?.spec).toEqual({
      name: 'Claude Code · Account A',
      cwd: PROJECT,
      env: {},
    });
  });
});

describe('Claude Code panel', () => {
  it('explains the profile-wide effect and names the accounts before applying', async () => {
    h.services.panelAccount.panelState = {
      source: 'profile-setting',
      accountId: ACCOUNT_B,
      appliedByExtension: true,
    };
    h.services.panelAccount.preflight.mockResolvedValueOnce({
      officialExtensionInstalled: true,
      versionSupported: true,
      environmentSupported: true,
      otherWindowsKnown: 2,
    });
    const warnings = spyWarnings();
    fake.queueAnswers('Use "Account A" in the Panel', 'Reload Window');
    await h.run(COMMANDS.panelApplyAccount, nodeA);
    expect(isModal(warnings, 0)).toBe(true);
    expect(warnings.mock.calls[0]?.[0]).toBe('Use "Account A" in the Claude Code panel?');
    const detail = detailOf(warnings, 0);
    expect(detail).toContain(
      'This changes the Claude Code panel account for every window that uses this VS Code profile',
    );
    expect(detail).toContain('The panel currently uses: "Account B".');
    expect(detail).toContain('Other open windows known to use this profile: 2.');
    expect(detail).toContain('applied (not verified)');
    expect(h.services.panelAccount.apply).toHaveBeenCalledWith(ACCOUNT_A);
    expect(h.messages()[1]?.message).toContain('Reload the window');
    expect(h.executed('workbench.action.reloadWindow')).toHaveLength(1);
  });

  it.each([
    [{ source: 'default', appliedByExtension: false }, 'the default account'],
    [
      { source: 'inherited-environment', configDir: '/x', appliedByExtension: false },
      'a folder that Agent Workspace Manager does not manage',
    ],
    [
      {
        source: 'profile-setting',
        accountId: '00000000-0000-4000-8000-0000000000ee',
        appliedByExtension: false,
      },
      'a folder that Agent Workspace Manager does not manage',
    ],
    [{ source: 'unavailable', appliedByExtension: false }, 'unknown'],
  ] as const)('describes the current panel account %j', async (state, text) => {
    h.services.panelAccount.panelState = state;
    const warnings = spyWarnings();
    await h.run(COMMANDS.panelApplyAccount, nodeA);
    expect(detailOf(warnings, 0)).toContain(`The panel currently uses: ${text}.`);
    expect(h.services.panelAccount.apply).not.toHaveBeenCalled();
  });

  it('reports the applied account without a reload when none is needed', async () => {
    h.services.panelAccount.apply.mockResolvedValueOnce({
      backupId: 'b',
      reloadRecommended: false,
    });
    fake.queueAnswers('Use "Account A" in the Panel');
    await h.run(COMMANDS.panelApplyAccount, nodeA);
    expect(h.lastMessage()).toMatchObject({
      message: 'The Claude Code panel now uses "Account A" (applied, not verified).',
      items: [],
    });
  });

  it.each([
    [{ environmentSupported: false }, 'AWM-CMP-005'],
    [{ officialExtensionInstalled: false }, 'AWM-CMP-003'],
    [{ versionSupported: false, officialExtensionVersion: '2.1.200' }, 'AWM-CMP-004'],
    [{ versionSupported: false }, 'AWM-CMP-004'],
  ] as const)('refuses unsupported setups %j', async (problem, code) => {
    h.services.panelAccount.preflight.mockResolvedValueOnce({
      officialExtensionInstalled: true,
      versionSupported: true,
      environmentSupported: true,
      otherWindowsKnown: 0,
      ...problem,
    });
    await h.run(COMMANDS.panelApplyAccount, nodeA);
    expect(h.lastMessage()?.message).toContain(`(${code})`);
    expect(h.services.panelAccount.apply).not.toHaveBeenCalled();
  });

  it('restores the previous panel value only when this extension set the current one', async () => {
    await h.run(COMMANDS.panelReset);
    expect(h.lastMessage()?.message).toContain('there is nothing to restore');
    h.services.panelAccount.panelState = {
      source: 'profile-setting',
      accountId: ACCOUNT_A,
      appliedByExtension: true,
    };
    await h.run(COMMANDS.panelReset);
    expect(h.services.panelAccount.restorePrevious).not.toHaveBeenCalled();
    const warnings = spyWarnings();
    fake.queueAnswers('Restore Previous Account');
    await h.run(COMMANDS.panelReset);
    expect(detailOf(warnings)).toContain('affects every window that uses this profile');
    expect(h.services.panelAccount.restorePrevious).toHaveBeenCalledTimes(1);
    expect(h.lastMessage()).toMatchObject({ items: ['Reload Window'] });
  });
});
