/**
 * Workspace Trust gate per command (spec §21, FR-SEC-01). Every command that changes accounts, settings,
 * bindings or data, or that starts Claude Code, asserts its operation BEFORE any prompt is shown; the
 * command runner does this centrally. Commands that are not listed only read (details, refresh, show*,
 * export, open folder, view filters) and stay available in Restricted Mode. Flows that continue into
 * another guarded operation (for example a sign-in offered after adding an account) assert it again.
 */
import type { GuardedOperation } from '../../modules/security/trust-guard';
import { COMMANDS, type CommandId } from '../../shared/ids';

export const COMMAND_GUARDS: { readonly [Id in CommandId]?: GuardedOperation } = {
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
