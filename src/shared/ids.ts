/**
 * UI identifiers (contract shared by all layers). Generated once from scripts/dev/generate-ui-catalog.py; keep in sync with
 * package.json `contributes`. Command handlers, views and when-clauses must use these constants.
 */

export const EXTENSION_ID = 'Intshar.agent-workspace-manager';
export const PREFIX = 'agentWorkspaceManager';

export const COMMANDS = {
  accountsAdd: 'agentWorkspaceManager.accounts.add',
  accountsImport: 'agentWorkspaceManager.accounts.import',
  accountsDiscover: 'agentWorkspaceManager.accounts.discover',
  accountsRefresh: 'agentWorkspaceManager.accounts.refresh',
  accountsVerify: 'agentWorkspaceManager.accounts.verify',
  accountsVerifyAll: 'agentWorkspaceManager.accounts.verifyAll',
  accountsSignIn: 'agentWorkspaceManager.accounts.signIn',
  accountsRename: 'agentWorkspaceManager.accounts.rename',
  accountsSetColor: 'agentWorkspaceManager.accounts.setColor',
  accountsSetDefault: 'agentWorkspaceManager.accounts.setDefault',
  accountsShowDetails: 'agentWorkspaceManager.accounts.showDetails',
  accountsRevealFolder: 'agentWorkspaceManager.accounts.revealFolder',
  accountsRemove: 'agentWorkspaceManager.accounts.remove',
  accountsArchiveFolder: 'agentWorkspaceManager.accounts.archiveFolder',
  switchAccount: 'agentWorkspaceManager.switchAccount',
  useWorkspaceAccount: 'agentWorkspaceManager.useWorkspaceAccount',
  useDefaultAccount: 'agentWorkspaceManager.useDefaultAccount',
  openClaudeTerminal: 'agentWorkspaceManager.openClaudeTerminal',
  openShellTerminal: 'agentWorkspaceManager.openShellTerminal',
  panelApplyAccount: 'agentWorkspaceManager.panel.applyAccount',
  panelReset: 'agentWorkspaceManager.panel.reset',
  workspacesAssign: 'agentWorkspaceManager.workspaces.assign',
  workspacesUnassign: 'agentWorkspaceManager.workspaces.unassign',
  workspacesShowAll: 'agentWorkspaceManager.workspaces.showAll',
  workspacesRelink: 'agentWorkspaceManager.workspaces.relink',
  workspacesChangeBinding: 'agentWorkspaceManager.workspaces.changeBinding',
  workspacesRemoveBinding: 'agentWorkspaceManager.workspaces.removeBinding',
  workspacesOpenWorkspace: 'agentWorkspaceManager.workspaces.openWorkspace',
  sessionsRefresh: 'agentWorkspaceManager.sessions.refresh',
  sessionsSearch: 'agentWorkspaceManager.sessions.search',
  sessionsClearFilter: 'agentWorkspaceManager.sessions.clearFilter',
  sessionsFilterByAccount: 'agentWorkspaceManager.sessions.filterByAccount',
  sessionsResume: 'agentWorkspaceManager.sessions.resume',
  sessionsContinueLatest: 'agentWorkspaceManager.sessions.continueLatest',
  sessionsContinueInAccount: 'agentWorkspaceManager.sessions.continueInAccount',
  sessionsImportCopy: 'agentWorkspaceManager.sessions.importCopy',
  sessionsRevealFile: 'agentWorkspaceManager.sessions.revealFile',
  sessionsCopyId: 'agentWorkspaceManager.sessions.copyId',
  historyConfigureSharing: 'agentWorkspaceManager.history.configureSharing',
  historyStopSharing: 'agentWorkspaceManager.history.stopSharing',
  historyShowPolicy: 'agentWorkspaceManager.history.showPolicy',
  historyShowRetention: 'agentWorkspaceManager.history.showRetention',
  backupCreate: 'agentWorkspaceManager.backup.create',
  backupRestore: 'agentWorkspaceManager.backup.restore',
  backupVerify: 'agentWorkspaceManager.backup.verify',
  backupOpenFolder: 'agentWorkspaceManager.backup.openFolder',
  backupRestoreOriginalSettings: 'agentWorkspaceManager.backup.restoreOriginalSettings',
  recoveryRecover: 'agentWorkspaceManager.recovery.recover',
  diagnosticsRun: 'agentWorkspaceManager.diagnostics.run',
  diagnosticsExport: 'agentWorkspaceManager.diagnostics.export',
  diagnosticsRestoreSafeConfiguration: 'agentWorkspaceManager.diagnostics.restoreSafeConfiguration',
  showLogs: 'agentWorkspaceManager.showLogs',
  openSettings: 'agentWorkspaceManager.openSettings',
  getStarted: 'agentWorkspaceManager.getStarted',
  about: 'agentWorkspaceManager.about',
} as const;

export type CommandId = (typeof COMMANDS)[keyof typeof COMMANDS];

export const VIEWS = {
  accounts: 'agentWorkspaceManager.accounts',
  workspaces: 'agentWorkspaceManager.workspaces',
  sessions: 'agentWorkspaceManager.sessions',
  tools: 'agentWorkspaceManager.tools',
  diagnostics: 'agentWorkspaceManager.diagnostics',
} as const;

export const VIEW_CONTAINER = 'agentWorkspaceManager';
export const WALKTHROUGH = 'Intshar.agent-workspace-manager#gettingStarted';

export const CONTEXT_KEYS = {
  accountCount: 'agentWorkspaceManager.accountCount',
  workspaceBound: 'agentWorkspaceManager.workspaceBound',
  windowPhase: 'agentWorkspaceManager.windowPhase',
  officialExtensionInstalled: 'agentWorkspaceManager.officialExtensionInstalled',
  environmentSupported: 'agentWorkspaceManager.environmentSupported',
  sessionsFiltered: 'agentWorkspaceManager.sessionsFiltered',
  panelSwitchAvailable: 'agentWorkspaceManager.panelSwitchAvailable',
  pendingRecovery: 'agentWorkspaceManager.pendingRecovery',
} as const;

/** Setting keys (relative to the `agentWorkspaceManager` section). */
export const SETTINGS = {
  claudeExecutablePath: 'claude.executablePath',
  claudeUseOfficialExtensionBinary: 'claude.useOfficialExtensionBinary',
  accountsRoot: 'accounts.root',
  verificationVerifyOnWindowOpen: 'verification.verifyOnWindowOpen',
  verificationMaxAgeMinutes: 'verification.maxAgeMinutes',
  terminalApplyToNewTerminals: 'terminal.applyToNewTerminals',
  terminalSkipIdeAutoInstall: 'terminal.skipIdeAutoInstall',
  sessionsShowPreviews: 'sessions.showPreviews',
  sessionsMaxPerAccount: 'sessions.maxPerAccount',
  historyEnableGlobalSharing: 'history.enableGlobalSharing',
  backupMaxAutomaticBackups: 'backup.maxAutomaticBackups',
  backupMaxAgeDays: 'backup.maxAgeDays',
  statusBarEnabled: 'statusBar.enabled',
  statusBarShowIdentityInTooltip: 'statusBar.showIdentityInTooltip',
  diagnosticsRedactReports: 'diagnostics.redactReports',
} as const;

/** Settings of the official Claude Code extension that we read or (on explicit request) write. */
export const OFFICIAL_SETTINGS = {
  environmentVariables: 'claudeCode.environmentVariables',
  claudeProcessWrapper: 'claudeCode.claudeProcessWrapper',
  useTerminal: 'claudeCode.useTerminal',
} as const;

/** Tree item contextValue prefixes; flags are appended as ";flag" (see package.json menus). */
export const CONTEXT_VALUES = {
  account: 'awm.account',
  binding: 'awm.binding',
  session: 'awm.session',
  tool: 'awm.tool',
  diagnostic: 'awm.diagnostic',
  group: 'awm.group',
} as const;

export function contextValue(prefix: string, flags: readonly string[]): string {
  return [prefix, ...flags.filter(Boolean)].join(';');
}
