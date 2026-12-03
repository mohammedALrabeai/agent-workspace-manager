/**
 * User-visible strings of the command flows (quick picks, input boxes, dialogs, notifications and
 * documents). Every string is a literal `vscode.l10n.t` call with positional placeholders, so the
 * translation bundle can be extracted from the source. Values inserted into placeholders are display data
 * that the callers have already reduced to plain text (../commands/format.ts) or Markdown code spans
 * (../commands/documents.ts).
 *
 * The legal notice (LEGAL_COMPLIANCE.md §9.3/§9.4) is the exception: it is kept verbatim in English and
 * Arabic (reviewed texts must not be re-translated) and chosen by the display language.
 */
import * as vscode from 'vscode';
import type { AccountColor, AccountHealth, VerificationOutcome } from '../../domain/account';
import type { HistoryPolicyMode } from '../../domain/history';
import type { ImportBlocker, ImportWarning, ResumeWarning } from '../../modules/sessions/types';

// ------------------------------------------------------------------------------------------------
// Shared
// ------------------------------------------------------------------------------------------------

export const common = {
  showLogs: () => vscode.l10n.t('Show Logs'),
  showDetails: () => vscode.l10n.t('Show Details'),
  reloadWindow: () => vscode.l10n.t('Reload Window'),
  addAccount: () => vscode.l10n.t('Add Account…'),
  importAccount: () => vscode.l10n.t('Import Account…'),
  switchAccount: () => vscode.l10n.t('Switch Account…'),
  runDiagnostics: () => vscode.l10n.t('Run Diagnostics'),
  manageTrust: () => vscode.l10n.t('Manage Workspace Trust'),
  openFolderFirst: () => vscode.l10n.t('Open a folder or a saved workspace first.'),
  saveWorkspaceFirst: () =>
    vscode.l10n.t(
      'Save this multi-root workspace first (File > Save Workspace As…), then try again.',
    ),
  localFoldersOnly: () =>
    vscode.l10n.t('Only folders on this computer can have an assigned account.'),
  noWindowAccount: () =>
    vscode.l10n.t('This window does not use an account yet. Choose one first.'),
  noAccounts: () =>
    vscode.l10n.t(
      'No accounts are managed yet. Add a new account or import the one you already use.',
    ),
  yes: () => vscode.l10n.t('Yes'),
  no: () => vscode.l10n.t('No'),
  unknownOrganization: () => vscode.l10n.t('organization unknown'),
  accountWithOrganization: (label: string, organization: string) =>
    vscode.l10n.t('"{0}" ({1})', label, organization),
};

// ------------------------------------------------------------------------------------------------
// Account display (health, colours, picker)
// ------------------------------------------------------------------------------------------------

/** Health text shown next to an account (DESIGN_SYSTEM.md "State vocabulary"). */
export function healthText(health: AccountHealth, verifiedAgo?: string): string {
  switch (health) {
    case 'connected':
      return verifiedAgo === undefined
        ? vscode.l10n.t('verified')
        : vscode.l10n.t('verified {0}', verifiedAgo);
    case 'unknown':
      return vscode.l10n.t('not verified yet');
    case 'verifying':
      return vscode.l10n.t('checking…');
    case 'disconnected':
      return vscode.l10n.t('signed out');
    case 'expired':
      return vscode.l10n.t('sign-in expired');
    case 'mismatch':
      return vscode.l10n.t('different account signed in');
    case 'env-override':
      return vscode.l10n.t('credentials from environment');
    case 'unsupported-auth':
      return vscode.l10n.t('unsupported sign-in method');
    case 'missing-directory':
      return vscode.l10n.t('folder missing');
    case 'invalid-configuration':
      return vscode.l10n.t('folder cannot be used');
    case 'error':
      return vscode.l10n.t('error (see details)');
  }
}

export function colorName(color: AccountColor): string {
  switch (color) {
    case 'blue':
      return vscode.l10n.t('Blue');
    case 'green':
      return vscode.l10n.t('Green');
    case 'yellow':
      return vscode.l10n.t('Yellow');
    case 'orange':
      return vscode.l10n.t('Orange');
    case 'red':
      return vscode.l10n.t('Red');
    case 'purple':
      return vscode.l10n.t('Purple');
    case 'magenta':
      return vscode.l10n.t('Magenta');
    case 'cyan':
      return vscode.l10n.t('Cyan');
    case 'gray':
      return vscode.l10n.t('Gray');
  }
}

export const pickerMessages = {
  thisWorkspace: () => vscode.l10n.t('This workspace'),
  accounts: () => vscode.l10n.t('Accounts'),
  actions: () => vscode.l10n.t('Actions'),
  addAccountItem: () => vscode.l10n.t('Add account…'),
  addAccountDetail: () => vscode.l10n.t('Create a new, separate account folder and sign in to it.'),
  importItem: () => vscode.l10n.t('Import…'),
  importDetail: () =>
    vscode.l10n.t('Manage a Claude Code account folder that already exists on this computer.'),
  chooseAccount: () => vscode.l10n.t('Choose an account'),
  usedInThisWindow: (health: string) => vscode.l10n.t('{0} · used in this window', health),
  defaultFolder: (path: string) => vscode.l10n.t('{0} · Claude Code default folder', path),
  verifyButton: () => vscode.l10n.t('Verify'),
  detailsButton: () => vscode.l10n.t('Show Details'),
  colorTitle: (label: string) => vscode.l10n.t('Color of "{0}"', label),
  colorPlaceholder: () => vscode.l10n.t('Choose a color that helps you recognize this account'),
  noColor: () => vscode.l10n.t('No color'),
  currentColor: () => vscode.l10n.t('current'),
  methodTitle: (label: string) => vscode.l10n.t('Sign in to "{0}"', label),
  methodPlaceholder: () => vscode.l10n.t('Choose how this account signs in to Claude Code'),
  methodClaudeAi: () => vscode.l10n.t('Claude account'),
  methodClaudeAiDetail: () =>
    vscode.l10n.t(
      'Pro, Max, Team or Enterprise subscription. You finish the sign-in in the browser.',
    ),
  methodConsole: () => vscode.l10n.t('Anthropic Console'),
  methodConsoleDetail: () => vscode.l10n.t('Billing through API usage in the Anthropic Console.'),
  methodSso: () => vscode.l10n.t('Single sign-on'),
  methodSsoDetail: () =>
    vscode.l10n.t('Sign in through the identity provider of your organization.'),
};

// ------------------------------------------------------------------------------------------------
// Accounts: add, import, discover, edits, removal, archive
// ------------------------------------------------------------------------------------------------

export const accountMessages = {
  addTitle: () => vscode.l10n.t('Add Account'),
  labelPrompt: () =>
    vscode.l10n.t('Name of the account, for example "Client A". Only you see this name.'),
  labelPlaceholder: () => vscode.l10n.t('Account name'),
  labelEmpty: () => vscode.l10n.t('Enter a name.'),
  labelTooLong: (max: number) => vscode.l10n.t('Use at most {0} characters.', max),
  labelUnsafe: () =>
    vscode.l10n.t('Remove control characters and text-direction characters from the name.'),
  labelTaken: () =>
    vscode.l10n.t('Another account already uses this name. Choose a different name.'),
  rememberTitle: () => vscode.l10n.t('Remember Account Identity?'),
  rememberPlaceholder: () =>
    vscode.l10n.t('Remember the e-mail/organization of this account for mismatch detection?'),
  rememberYes: () => vscode.l10n.t('Remember'),
  rememberYesDetail: () =>
    vscode.l10n.t(
      'Stored only on this computer. You are warned when a different account is signed in to this folder. You can turn this off at any time.',
    ),
  rememberNo: () => vscode.l10n.t('Do not remember'),
  rememberNoDetail: () =>
    vscode.l10n.t(
      'Nothing about the identity is stored. Mismatches are detected only until VS Code is closed.',
    ),
  added: (label: string) => vscode.l10n.t('Account "{0}" was added.', label),
  addedSignInOffer: (label: string) =>
    vscode.l10n.t('Account "{0}" was added. Sign in now?', label),
  signInNow: () => vscode.l10n.t('Sign In Now'),
  importTitle: () => vscode.l10n.t('Import Existing Account'),
  importPlaceholder: () => vscode.l10n.t('Choose the Claude Code folder to manage'),
  importDefault: () => vscode.l10n.t('Default account'),
  importDefaultDetail: () =>
    vscode.l10n.t(
      'The account Claude Code uses when no folder is configured. Nothing is moved or changed.',
    ),
  importChooseFolder: () => vscode.l10n.t('Choose a folder…'),
  importChooseFolderDetail: () =>
    vscode.l10n.t('Pick any existing Claude Code configuration folder.'),
  importDialogTitle: () => vscode.l10n.t('Choose a Claude Code Configuration Folder'),
  importDialogButton: () => vscode.l10n.t('Import Folder'),
  importConfirm: () => vscode.l10n.t('Import this folder as a Claude Code account?'),
  importConfirmDetail: (path: string) =>
    vscode.l10n.t(
      'Folder: {0}. The folder is registered as it is; nothing in it is moved or changed.',
      path,
    ),
  importConfirmButton: () => vscode.l10n.t('Import Folder'),
  importLabelPrompt: () =>
    vscode.l10n.t('Name of this account, for example "Personal". Only you see this name.'),
  defaultLabel: () => vscode.l10n.t('Default account'),
  imported: (label: string) =>
    vscode.l10n.t('Account "{0}" was imported. Check its sign-in now?', label),
  verifyNow: () => vscode.l10n.t('Verify Now'),
  sourceAccountsRoot: () => vscode.l10n.t('in the accounts folder'),
  sourceOtherTool: () => vscode.l10n.t('used by another tool'),
  sourcePanelSetting: () => vscode.l10n.t('set for the Claude Code panel'),
  sourceTerminalSetting: () => vscode.l10n.t('set in the terminal settings'),
  sourceInherited: () => vscode.l10n.t('inherited by VS Code'),
  sourceDefault: () => vscode.l10n.t('Claude Code default folder'),
  looksLikeClaude: () => vscode.l10n.t('contains Claude Code files'),
  noClaudeFiles: () => vscode.l10n.t('no Claude Code files found'),
  alreadyManaged: () => vscode.l10n.t('already managed'),
  discoverTitle: () => vscode.l10n.t('Discovered Account Folders'),
  discoverPlaceholder: () => vscode.l10n.t('Choose a folder to import'),
  discoverNone: () => vscode.l10n.t('No other Claude Code account folders were found.'),
  discoverAllManaged: () =>
    vscode.l10n.t('Every Claude Code folder that was found is already managed.'),
  folderAlreadyManaged: () =>
    vscode.l10n.t('This folder is already managed by Agent Workspace Manager.'),
  verifyTitle: () => vscode.l10n.t('Verify Account'),
  signInTitle: () => vscode.l10n.t('Sign In'),
  renameTitle: () => vscode.l10n.t('Rename Account'),
  renamePrompt: (label: string) => vscode.l10n.t('New name for "{0}".', label),
  colorTitle: () => vscode.l10n.t('Change Account Color'),
  defaultTitle: () => vscode.l10n.t('Set Default Account'),
  defaultSet: (label: string) =>
    vscode.l10n.t(
      '"{0}" is now the default account for windows without an assigned account.',
      label,
    ),
  alreadyDefault: (label: string) => vscode.l10n.t('"{0}" is already the default account.', label),
  stopDefault: () => vscode.l10n.t('Stop Using as Default'),
  detailsTitle: () => vscode.l10n.t('Show Account Details'),
  revealTitle: () => vscode.l10n.t('Reveal Account Folder'),
  folderMissing: (label: string) => vscode.l10n.t('The folder of "{0}" does not exist.', label),
  removeTitle: () => vscode.l10n.t('Remove Account from Manager'),
  removeConfirm: (label: string) =>
    vscode.l10n.t('Remove "{0}" from Agent Workspace Manager?', label),
  removeDetail: (path: string) =>
    vscode.l10n.t(
      'Nothing is deleted: the folder {0}, its conversations and its sign-in stay on this computer, and you can import the folder again later.',
      path,
    ),
  removeOrphans: (count: number) =>
    vscode.l10n.t('Workspace assignments that will point to a missing account: {0}.', count),
  removeWindowAccount: () =>
    vscode.l10n.t('This window uses the account; its terminals stop using it.'),
  removeButton: () => vscode.l10n.t('Remove from Manager'),
  removed: (label: string) =>
    vscode.l10n.t('"{0}" was removed from the manager. Nothing was deleted.', label),
  removedWithOrphans: (label: string, count: number) =>
    vscode.l10n.t(
      '"{0}" was removed from the manager. Nothing was deleted. Workspace assignments without an account: {1}.',
      label,
      count,
    ),
  showAssignments: () => vscode.l10n.t('Show Assignments'),
  archiveTitle: () => vscode.l10n.t('Archive Account Folder'),
  archiveNotManaged: (label: string) =>
    vscode.l10n.t(
      'Only folders that Agent Workspace Manager created can be archived. "{0}" uses a folder that you imported, so it is left as it is.',
      label,
    ),
  archiveConfirm: (label: string) => vscode.l10n.t('Archive the folder of "{0}"?', label),
  archiveStepSignOut: () =>
    vscode.l10n.t(
      'Step 1: Sign out first. Agent Workspace Manager never signs out for you. Choose "Open Terminal to Sign Out", run "claude auth logout" in that terminal, then run this command again.',
    ),
  archiveStepMove: (path: string, quarantine: string) =>
    vscode.l10n.t(
      'Step 2: Choose "Remove and Archive". The account is removed from the manager and its folder {0} is moved to {1}. Nothing is deleted; you can move the folder back at any time.',
      path,
      quarantine,
    ),
  archiveCloseTerminals: () =>
    vscode.l10n.t(
      'Close every Claude Code terminal and window that uses this account before you archive it.',
    ),
  archiveOpenTerminal: () => vscode.l10n.t('Open Terminal to Sign Out'),
  archiveButton: () => vscode.l10n.t('Remove and Archive'),
  archiveSignOutHint: (terminal: string) =>
    vscode.l10n.t(
      'Run "claude auth logout" in the terminal "{0}", then run "Archive Account Folder" again.',
      terminal,
    ),
  archived: (label: string) =>
    vscode.l10n.t('The folder of "{0}" was moved to the quarantine folder.', label),
  revealArchived: () => vscode.l10n.t('Reveal Archived Folder'),
  archiveFailed: (label: string, path: string) =>
    vscode.l10n.t(
      '"{0}" was removed from the manager, but its folder could not be archived. The folder was left unchanged at {1}.',
      label,
      path,
    ),
};

// ------------------------------------------------------------------------------------------------
// Sign-in and verification outcomes
// ------------------------------------------------------------------------------------------------

export const signInMessages = {
  inProgress: (label: string) =>
    vscode.l10n.t('A sign-in for "{0}" is already running in a terminal.', label),
  waiting: (label: string) =>
    vscode.l10n.t('Waiting for the sign-in of "{0}" to finish in the terminal…', label),
  signedIn: (label: string) => vscode.l10n.t('"{0}" is signed in.', label),
  signedInAs: (label: string, identity: string) =>
    vscode.l10n.t('"{0}" is signed in as {1}.', label, identity),
  confirmIdentity: () => vscode.l10n.t('Confirm This Identity'),
  mismatch: (label: string) =>
    vscode.l10n.t(
      '"{0}" is signed in to a different account or organization than expected.',
      label,
    ),
  stillSignedOut: (label: string) =>
    vscode.l10n.t('The terminal closed, but "{0}" is still signed out.', label),
  signInAgain: () => vscode.l10n.t('Sign In Again'),
};

export function verificationMessage(
  outcome: Exclude<VerificationOutcome, 'error'>,
  label: string,
): string {
  switch (outcome) {
    case 'authenticated':
      return vscode.l10n.t('"{0}" is signed in.', label);
    case 'unauthenticated':
      return vscode.l10n.t('"{0}" is signed out.', label);
    case 'expired':
      return vscode.l10n.t('The sign-in of "{0}" has expired.', label);
    case 'mismatch':
      return vscode.l10n.t(
        '"{0}" is signed in to a different account or organization than expected.',
        label,
      );
    case 'unsupported-auth':
      return vscode.l10n.t(
        '"{0}" uses a sign-in method that cannot be kept separate per account folder.',
        label,
      );
    case 'env-override':
      return vscode.l10n.t(
        'Credentials from an environment variable are used instead of the sign-in of "{0}".',
        label,
      );
    case 'missing-directory':
      return vscode.l10n.t('The folder of "{0}" is missing.', label);
  }
}

export const verifyMessages = {
  progress: (label: string) => vscode.l10n.t('Checking the sign-in of "{0}"…', label),
  signIn: () => vscode.l10n.t('Sign In'),
  allTitle: () => vscode.l10n.t('Verifying accounts'),
  allStep: (label: string, index: number, total: number) =>
    vscode.l10n.t('"{0}" ({1} of {2})', label, index, total),
  allNone: () => vscode.l10n.t('There are no accounts to verify yet.'),
  allSignedIn: (count: number) =>
    vscode.l10n.t('Accounts checked: {0}. All of them are signed in.', count),
  allAttention: (checked: number, attention: number) =>
    vscode.l10n.t('Accounts checked: {0}. Accounts that need attention: {1}.', checked, attention),
  allStopped: (checked: number, total: number) =>
    vscode.l10n.t('Verification stopped after {0} of {1} accounts.', checked, total),
  showAccounts: () => vscode.l10n.t('Show Accounts'),
};

// ------------------------------------------------------------------------------------------------
// Window account, terminals and the Claude Code panel
// ------------------------------------------------------------------------------------------------

export const switchMessages = {
  title: () => vscode.l10n.t('Switch Account for This Window'),
  placeholder: () => vscode.l10n.t("Choose the Claude Code account for this window's terminals"),
  progress: (label: string) => vscode.l10n.t('Switching to "{0}"…', label),
  active: (label: string) =>
    vscode.l10n.t('This window now uses "{0}" for Claude Code terminals.', label),
  usePanel: () => vscode.l10n.t('Use in Claude Code Panel…'),
  notConfirmed: (label: string) =>
    vscode.l10n.t(
      '"{0}" is selected for this window, but its sign-in is not confirmed yet.',
      label,
    ),
  verify: () => vscode.l10n.t('Verify'),
  reloadRequired: (label: string) =>
    vscode.l10n.t(
      '"{0}" is selected for this window. Reload the window to finish the switch.',
      label,
    ),
  conflict: (label: string) =>
    vscode.l10n.t('"{0}" is selected for this window, but conflicting settings were found.', label),
  workspaceUnbound: () => vscode.l10n.t('This workspace has no assigned account.'),
  assignAccount: () => vscode.l10n.t('Assign Account…'),
  workspaceUnavailable: () =>
    vscode.l10n.t('The account assigned to this workspace is no longer available.'),
  chooseAccount: () => vscode.l10n.t('Choose Account…'),
  workspaceMoved: () =>
    vscode.l10n.t('This workspace may be a moved folder that had an assigned account.'),
  relink: () => vscode.l10n.t('Relink…'),
  noDefault: () => vscode.l10n.t('No default account is set.'),
  setDefault: () => vscode.l10n.t('Set Default Account…'),
  terminalTitle: () => vscode.l10n.t('Open Claude Code in Terminal'),
  shellTitle: () => vscode.l10n.t('Open Terminal with Account'),
};

export const panelMessages = {
  title: () => vscode.l10n.t('Use an Account in the Claude Code Panel'),
  confirm: (label: string) => vscode.l10n.t('Use "{0}" in the Claude Code panel?', label),
  profileWide: () =>
    vscode.l10n.t(
      'This changes the Claude Code panel account for every window that uses this VS Code profile, not only for this window.',
    ),
  current: (current: string) => vscode.l10n.t('The panel currently uses: {0}.', current),
  otherWindows: (count: number) =>
    vscode.l10n.t('Other open windows known to use this profile: {0}.', count),
  backupNote: () =>
    vscode.l10n.t(
      'Your current setting is backed up first. You can undo the change with "Restore the Previous Claude Code Panel Account".',
    ),
  notVerifiedNote: () =>
    vscode.l10n.t(
      'The panel account is shown as "applied (not verified)", because Agent Workspace Manager cannot check which account the panel really uses.',
    ),
  confirmButton: (label: string) => vscode.l10n.t('Use "{0}" in the Panel', label),
  applying: (label: string) =>
    vscode.l10n.t('Changing the Claude Code panel account to "{0}"…', label),
  appliedReload: (label: string) =>
    vscode.l10n.t(
      'The Claude Code panel now uses "{0}" (applied, not verified). Reload the window so that the panel picks it up.',
      label,
    ),
  applied: (label: string) =>
    vscode.l10n.t('The Claude Code panel now uses "{0}" (applied, not verified).', label),
  currentDefault: () => vscode.l10n.t('the default account'),
  currentAccount: (label: string) => vscode.l10n.t('"{0}"', label),
  currentUnmanaged: () => vscode.l10n.t('a folder that Agent Workspace Manager does not manage'),
  currentUnavailable: () => vscode.l10n.t('unknown'),
  resetConfirm: () => vscode.l10n.t('Restore the previous Claude Code panel account?'),
  resetDetail: () =>
    vscode.l10n.t(
      'Agent Workspace Manager restores the value of the setting claudeCode.environmentVariables that existed before it changed the setting in this VS Code profile. This affects every window that uses this profile.',
    ),
  resetButton: () => vscode.l10n.t('Restore Previous Account'),
  nothingToReset: () =>
    vscode.l10n.t(
      'Agent Workspace Manager has not changed the Claude Code panel setting in this VS Code profile, so there is nothing to restore.',
    ),
  restored: () =>
    vscode.l10n.t(
      'The previous Claude Code panel setting was restored. Reload the window so that the panel picks it up.',
    ),
  originalConfirm: () => vscode.l10n.t('Restore your original VS Code settings?'),
  originalDetail: () =>
    vscode.l10n.t(
      'Agent Workspace Manager restores the Claude Code panel setting (claudeCode.environmentVariables) to the value it had before the extension first changed it in this VS Code profile. Run this before you uninstall the extension. The extension changes no other settings.',
    ),
  originalButton: () => vscode.l10n.t('Restore Original Settings'),
  originalRestored: () =>
    vscode.l10n.t(
      'Your original settings were restored. Reload the window so that the Claude Code panel picks them up.',
    ),
};

// ------------------------------------------------------------------------------------------------
// Workspaces
// ------------------------------------------------------------------------------------------------

export const workspaceMessages = {
  assignTitle: () => vscode.l10n.t('Assign Account to This Workspace'),
  assignPlaceholder: () => vscode.l10n.t('Choose the account this workspace uses'),
  assigned: (label: string) => vscode.l10n.t('This workspace now uses "{0}".', label),
  notAssigned: () => vscode.l10n.t('This workspace has no assigned account.'),
  unassigned: () => vscode.l10n.t('The account assignment was removed from this workspace.'),
  allTitle: () => vscode.l10n.t('Workspace Assignments'),
  allPlaceholder: () => vscode.l10n.t('Choose an assignment to manage'),
  noneAssigned: () => vscode.l10n.t('No workspace has an assigned account yet.'),
  accountMissing: () => vscode.l10n.t('account missing'),
  folderMissing: () => vscode.l10n.t('folder missing'),
  thisWorkspace: () => vscode.l10n.t('this workspace'),
  looksLikeThisWorkspace: () => vscode.l10n.t('looks like this workspace'),
  otherWindows: (count: number) => vscode.l10n.t('open in other windows: {0}', count),
  actionOpen: () => vscode.l10n.t('Open in New Window'),
  actionChange: () => vscode.l10n.t('Change Assigned Account…'),
  actionRelink: () => vscode.l10n.t('Relink to This Workspace…'),
  actionRemove: () => vscode.l10n.t('Remove Assignment'),
  relinkTitle: () => vscode.l10n.t('Relink Moved Workspace'),
  relinkPlaceholder: () =>
    vscode.l10n.t('Choose the assignment that belonged to this folder before it was moved'),
  relinkNone: () => vscode.l10n.t('There is no assignment whose folder is missing.'),
  relinked: (name: string) =>
    vscode.l10n.t('The assignment of "{0}" now points to this workspace.', name),
  changeTitle: (name: string) => vscode.l10n.t('Account for "{0}"', name),
  changed: (name: string, label: string) => vscode.l10n.t('"{0}" now uses "{1}".', name, label),
  removed: (name: string) => vscode.l10n.t('The assignment of "{0}" was removed.', name),
  openMissing: (name: string) => vscode.l10n.t('The folder of "{0}" no longer exists.', name),
};

// ------------------------------------------------------------------------------------------------
// Sessions and cross-account continuation
// ------------------------------------------------------------------------------------------------

export const sessionMessages = {
  searchTitle: () => vscode.l10n.t('Search Sessions'),
  searchPrompt: () =>
    vscode.l10n.t(
      'Search titles, previews, branches and session IDs. Leave the box empty to show all sessions.',
    ),
  searchPlaceholder: () => vscode.l10n.t('Text to search for'),
  filterTitle: () => vscode.l10n.t('Filter Sessions by Account'),
  filterPlaceholder: () => vscode.l10n.t('Choose the accounts whose sessions are shown'),
  filterNone: () => vscode.l10n.t('No accounts can be shown for this workspace yet.'),
  filterEmpty: () => vscode.l10n.t('Select at least one account.'),
  resumeTitle: () => vscode.l10n.t('Resume Session'),
  continueTitle: () => vscode.l10n.t('Continue Latest Session'),
  resumePlaceholder: (label: string) => vscode.l10n.t('Choose a conversation of "{0}"', label),
  resumeNone: (label: string) =>
    vscode.l10n.t('There are no conversations of "{0}" for this workspace.', label),
  untitled: () => vscode.l10n.t('Untitled conversation'),
  branch: (branch: string) => vscode.l10n.t('branch {0}', branch),
  warningsConfirm: () => vscode.l10n.t('Resume this conversation?'),
  resumeAnyway: () => vscode.l10n.t('Resume Anyway'),
  chooseSessionFirst: () => vscode.l10n.t('Choose a conversation in the Sessions view first.'),
  copied: () => vscode.l10n.t('The session ID was copied to the clipboard.'),
};

export function resumeWarningText(warning: ResumeWarning): string {
  switch (warning) {
    case 'possibly-in-use':
      return vscode.l10n.t(
        'The conversation changed in the last minute, so it may be open somewhere else. Resuming it twice creates two diverging histories.',
      );
    case 'cwd-missing':
      return vscode.l10n.t(
        'The folder in which the conversation was recorded no longer exists. Claude Code starts in the workspace folder instead.',
      );
    case 'unsupported-cli':
      return vscode.l10n.t(
        'The installed Claude Code version may not support resuming this conversation.',
      );
    case 'old-cli-same-project-only':
      return vscode.l10n.t(
        'The installed Claude Code version can resume conversations only from the same project folder.',
      );
  }
}

export const importMessages = {
  continueTitle: () => vscode.l10n.t('Continue in Another Account'),
  copyTitle: () => vscode.l10n.t('Import a Copy into Another Account'),
  targetPlaceholder: () => vscode.l10n.t('Choose the account that receives this conversation'),
  noOtherAccount: () => vscode.l10n.t('Add another account first.'),
  blocked: (target: string) => vscode.l10n.t('This conversation cannot be moved to "{0}".', target),
  configureSharing: () => vscode.l10n.t('Configure History Sharing…'),
  consentFork: (target: string) => vscode.l10n.t('Continue this conversation under "{0}"?', target),
  consentCopy: (target: string) =>
    vscode.l10n.t('Import a copy of this conversation into "{0}"?', target),
  consentParties: (source: string, sourceOrg: string, target: string, targetOrg: string) =>
    vscode.l10n.t(
      'This conversation was created under "{0}" ({1}). Continuing it under "{2}" ({3}) sends the whole conversation, including any code, file contents and command output it contains, to Anthropic under "{2}".',
      source,
      sourceOrg,
      target,
      targetOrg,
    ),
  consentForkMethod: (target: string, source: string) =>
    vscode.l10n.t(
      'The conversation becomes data of "{0}": Claude Code starts a new session (a fork) in the history of "{0}", which is kept under the retention settings of that account. The original conversation in "{1}" is not changed.',
      target,
      source,
    ),
  consentCopyMethod: (target: string, source: string) =>
    vscode.l10n.t(
      'The conversation becomes data of "{0}": a copy of its files is added to the history of "{0}" and kept under the retention settings of that account. The original conversation in "{1}" is not changed. To undo the import later, move the copied file out of the folder of "{0}".',
      target,
      source,
    ),
  consentSecrets: () =>
    vscode.l10n.t(
      'Conversations can contain secrets from tool output, such as keys or passwords printed by commands. They travel with the conversation.',
    ),
  consentOrganizations: () =>
    vscode.l10n.t(
      'The two accounts belong to different organizations. Content of an organization account may be confidential to that organization.',
    ),
  consentWarnings: () => vscode.l10n.t('Please note:'),
  continueButton: (target: string) => vscode.l10n.t('Continue under "{0}"', target),
  openInSourceButton: (source: string) => vscode.l10n.t('Open under "{0}" Instead', source),
  copyButton: (target: string) => vscode.l10n.t('Import a Copy into "{0}"', target),
  copyProgress: (target: string) => vscode.l10n.t('Importing a copy into "{0}"…', target),
  copied: (target: string) =>
    vscode.l10n.t(
      'A copy of the conversation was imported into "{0}". The original is unchanged. To undo the import, move the copied file out of the folder of "{0}".',
      target,
    ),
  revealCopy: () => vscode.l10n.t('Reveal Copy'),
};

export function importBlockerText(blocker: ImportBlocker): string {
  switch (blocker) {
    case 'restricted-session':
      return vscode.l10n.t(
        'Claude Code marked the conversation as restricted (an organization with limited data retention), so it is never moved to another account.',
      );
    case 'duplicate-session-id':
      return vscode.l10n.t('A conversation with the same ID already exists in the target account.');
    case 'cwd-mismatch':
      return vscode.l10n.t(
        'The conversation was recorded in a folder that is not open in this window.',
      );
    case 'cwd-missing':
      return vscode.l10n.t('The conversation has no recorded folder.');
    case 'policy-denies':
      return vscode.l10n.t('History sharing for this workspace does not include both accounts.');
    case 'same-account':
      return vscode.l10n.t('The conversation already belongs to the target account.');
    case 'unsupported-cli':
      return vscode.l10n.t(
        'The installed Claude Code version cannot continue a conversation of another account.',
      );
    case 'session-unhealthy':
      return vscode.l10n.t(
        'The conversation file is damaged or has a format that is not supported.',
      );
    case 'untrusted-workspace':
      return vscode.l10n.t('The workspace is not trusted.');
    case 'target-on-other-volume':
      return vscode.l10n.t(
        'The folder of the target account is on a different drive than the data folder of this extension, so a copy that fails could not be moved to the quarantine. Continue the conversation in the other account instead of copying it.',
      );
  }
}

export function importWarningText(
  warning: Exclude<ImportWarning, 'organization-mismatch'>,
): string {
  switch (warning) {
    case 'possibly-in-use':
      return vscode.l10n.t(
        'The conversation changed in the last minute and may still be open somewhere else.',
      );
    case 'target-retention-shorter':
      return vscode.l10n.t(
        'The target account keeps conversations for a shorter time than the age of this conversation, so Claude Code may clean it up soon.',
      );
    case 'large-transcript':
      return vscode.l10n.t('The conversation is larger than 50 MB.');
    case 'checkpoints-not-copied':
      return vscode.l10n.t('File checkpoints (the rewind history) are not copied.');
    case 'target-signed-out':
      return vscode.l10n.t(
        'The target account is signed out. Sign in before you continue the conversation.',
      );
  }
}

// ------------------------------------------------------------------------------------------------
// History sharing
// ------------------------------------------------------------------------------------------------

export const historyMessages = {
  configureTitle: () => vscode.l10n.t('Configure History Sharing'),
  needTwoAccounts: () =>
    vscode.l10n.t('History sharing needs at least two accounts. Add another account first.'),
  scopePlaceholder: () => vscode.l10n.t('Choose what to share'),
  scopeProject: () => vscode.l10n.t("Share this workspace's history"),
  scopeProjectDetail: () =>
    vscode.l10n.t(
      "Selected accounts can see and import each other's conversations of this workspace only. Recommended.",
    ),
  scopeGlobal: () => vscode.l10n.t('Share history across all projects (advanced)'),
  scopeGlobalDetail: () =>
    vscode.l10n.t(
      "Selected accounts can see and import each other's conversations of every project. This can mix data of different clients or organizations.",
    ),
  accountsTitle: () => vscode.l10n.t('Accounts That Share History'),
  accountsPlaceholder: () => vscode.l10n.t('Select at least two accounts'),
  selectTwo: () => vscode.l10n.t('Select at least two accounts to share history.'),
  globalTyped: () =>
    vscode.l10n.t('Type GLOBAL to allow sharing across all projects of the selected accounts.'),
  globalTypedInvalid: () => vscode.l10n.t('Type GLOBAL to confirm, or press Escape to cancel.'),
  consentProject: () =>
    vscode.l10n.t('Share conversation history between accounts for this project?'),
  consentGlobal: () =>
    vscode.l10n.t('Share conversation history between accounts for all projects?'),
  consentProjectScope: (project: string, accounts: string) =>
    vscode.l10n.t('Project: {0}. Accounts: {1}.', project, accounts),
  consentGlobalScope: (accounts: string) =>
    vscode.l10n.t(
      'All projects. Accounts: {0}. This can mix data of different clients or organizations.',
      accounts,
    ),
  consentWhatIsShared: () =>
    vscode.l10n.t(
      "When sharing is on, each listed account can see the other listed accounts' conversations and import a conversation into its own history. Sign-ins, settings, auto memory and prompt history are never shared.",
    ),
  consentAnthropic: () =>
    vscode.l10n.t(
      'Any conversation you continue or import is sent to Anthropic under the account you are using at that moment.',
    ),
  consentRules: () =>
    vscode.l10n.t(
      "Accounts can have different rules for model training, data retention and administrator access. For example, an organization's administrators may be able to access data sent under its accounts, and a personal account may allow use for model training.",
    ),
  consentAuthorization: () =>
    vscode.l10n.t(
      "Continue only if you are allowed to move this content between these accounts, including under your employer's or client's policies. By choosing the button below you confirm that you are authorized to share this content between these accounts.",
    ),
  consentRevoke: () =>
    vscode.l10n.t(
      'You can stop sharing at any time. Conversations that were already imported stay in the account they were imported into.',
    ),
  enableProjectButton: () => vscode.l10n.t('I Am Authorized: Enable Sharing'),
  enableGlobalButton: () => vscode.l10n.t('I Am Authorized: Enable Global Sharing'),
  enabledProject: (accounts: string) =>
    vscode.l10n.t('History sharing is on for this workspace. Accounts: {0}.', accounts),
  enabledGlobal: (accounts: string) =>
    vscode.l10n.t('History sharing is on for all projects. Accounts: {0}.', accounts),
  alreadyIsolated: () =>
    vscode.l10n.t('This workspace already keeps the history of each account separate.'),
  stopProjectConfirm: () => vscode.l10n.t('Stop sharing history for this workspace?'),
  stopProjectDetail: () =>
    vscode.l10n.t(
      "Each account again sees only its own conversations of this workspace. Conversations that were already imported stay in the account they were imported into, because they are that account's data now.",
    ),
  stopGlobalConfirm: () => vscode.l10n.t('Stop sharing history across all projects?'),
  stopGlobalDetail: () =>
    vscode.l10n.t(
      "Each account again sees only its own conversations in every project. Conversations that were already imported stay in the account they were imported into, because they are that account's data now.",
    ),
  stopButton: () => vscode.l10n.t('Stop Sharing'),
  stopped: () => vscode.l10n.t('History sharing is off.'),
};

export function policyModeText(mode: HistoryPolicyMode): string {
  switch (mode) {
    case 'isolated':
      return vscode.l10n.t('Isolated: each account sees only its own conversations (default).');
    case 'per-project':
      return vscode.l10n.t(
        "Shared for this workspace: selected accounts see each other's conversations of this workspace.",
      );
    case 'global':
      return vscode.l10n.t(
        "Shared across all projects: selected accounts see each other's conversations of every project.",
      );
  }
}

// ------------------------------------------------------------------------------------------------
// Backups and recovery
// ------------------------------------------------------------------------------------------------

export const backupMessages = {
  createTitle: () => vscode.l10n.t('Create Backup'),
  createPrompt: () =>
    vscode.l10n.t(
      'Optional description of this backup, for example "Before reorganizing accounts".',
    ),
  descriptionUnsafe: () =>
    vscode.l10n.t('Remove control characters and text-direction characters from the description.'),
  descriptionTooLong: (max: number) => vscode.l10n.t('Use at most {0} characters.', max),
  defaultDescription: () => vscode.l10n.t('Manual backup'),
  creating: () => vscode.l10n.t('Creating a backup…'),
  created: (files: number) => vscode.l10n.t('Backup created. Files saved: {0}.', files),
  openFolder: () => vscode.l10n.t('Open Backups Folder'),
  none: () => vscode.l10n.t('There are no backups yet.'),
  restoreTitle: () => vscode.l10n.t('Restore Backup'),
  restorePlaceholder: () => vscode.l10n.t('Choose the backup to restore'),
  kindManual: () => vscode.l10n.t('manual'),
  kindAutomatic: () => vscode.l10n.t('automatic'),
  backupDetail: (files: number, size: string) =>
    vscode.l10n.t('Files: {0} · Size: {1}', files, size),
  previewTitle: () => vscode.l10n.t('Items in This Backup'),
  previewPlaceholder: () =>
    vscode.l10n.t('Clear the items you do not want to restore, then press Enter'),
  itemFile: () => vscode.l10n.t('file'),
  itemLink: () => vscode.l10n.t('link'),
  itemSetting: () => vscode.l10n.t('User setting'),
  restoreConfirm: (date: string) =>
    vscode.l10n.t('Restore the selected items from the backup of {0}?', date),
  restoreSelected: (count: number) => vscode.l10n.t('Items selected: {0}.', count),
  restoreQuarantineNote: () =>
    vscode.l10n.t(
      'Current files that differ from the backup are moved to the quarantine folder first; nothing is deleted.',
    ),
  restoreSettingsNote: () =>
    vscode.l10n.t('Selected settings are written to the User settings of this VS Code profile.'),
  restoreButton: () => vscode.l10n.t('Restore'),
  restoring: () => vscode.l10n.t('Restoring the backup…'),
  restored: (files: number, quarantined: number, settings: number) =>
    vscode.l10n.t(
      'Backup restored. Files and links restored: {0}. Items moved to the quarantine folder: {1}. Settings restored: {2}.',
      files,
      quarantined,
      settings,
    ),
  restoredWithSkips: (files: number, skipped: number) =>
    vscode.l10n.t(
      'Backup partly restored. Files and links restored: {0}. Items that could not be restored: {1}.',
      files,
      skipped,
    ),
  verifying: () => vscode.l10n.t('Verifying backups…'),
  verifyStep: (index: number, total: number) => vscode.l10n.t('Backup {0} of {1}', index, total),
};

export const recoveryMessages = {
  none: () => vscode.l10n.t('There are no interrupted operations to recover.'),
  title: () => vscode.l10n.t('Recover Interrupted Operations'),
  placeholder: () => vscode.l10n.t('Choose an interrupted operation'),
  steps: (done: number, total: number) => vscode.l10n.t('Steps completed: {0} of {1}', done, total),
  confirm: (operation: string) =>
    vscode.l10n.t('Recover the interrupted operation "{0}"?', operation),
  rollbackExplanation: () =>
    vscode.l10n.t(
      'Roll Back undoes the completed steps in reverse order. Files that the operation created are moved to the quarantine folder and moved items are put back; nothing is deleted.',
    ),
  resolveExplanation: () =>
    vscode.l10n.t(
      'Mark as Resolved is only for operations you have already fixed yourself, for example by restoring a backup. Files are not changed.',
    ),
  started: (when: string, done: number, total: number) =>
    vscode.l10n.t('Started: {0}. Steps completed: {1} of {2}.', when, done, total),
  rollBack: () => vscode.l10n.t('Roll Back'),
  markResolved: () => vscode.l10n.t('Mark as Resolved'),
  rolledBack: () => vscode.l10n.t('The interrupted operation was rolled back.'),
  rollbackIncomplete: () =>
    vscode.l10n.t(
      'Some steps of the interrupted operation could not be undone. Restore a backup, or look in the quarantine folder.',
    ),
  restoreBackup: () => vscode.l10n.t('Restore Backup…'),
  resolved: () => vscode.l10n.t('The interrupted operation was marked as resolved.'),
  failedLabel: () => vscode.l10n.t('Rollback incomplete'),
  confirmFailed: (operation: string) =>
    vscode.l10n.t('The operation "{0}" could not be rolled back completely.', operation),
  failedExplanation: () =>
    vscode.l10n.t(
      'Some of its changes could not be undone automatically, for example because a copied file was changed afterwards. Nothing was deleted. Restore a backup or check the affected folders yourself, then mark the operation as resolved.',
    ),
};

/** Display name of a journaled operation id (unknown ids are shown as they are). */
export function operationName(operation: string): string | undefined {
  switch (operation) {
    case 'history.share':
      return vscode.l10n.t('History sharing');
    case 'settings.apply':
      return vscode.l10n.t('Claude Code panel account change');
    case 'session.import':
      return vscode.l10n.t('Conversation import');
    case 'account.archive':
      return vscode.l10n.t('Account folder archive');
    case 'manual':
      return vscode.l10n.t('Manual backup');
    default:
      return undefined;
  }
}

/**
 * Display title of a backup the extension made on its own, by its operation id. Modules store an English
 * description in the manifest; the interface shows this localized title instead. Undefined for manual
 * backups and unknown operations: their stored description (typed by the user) is shown as it is.
 */
export function automaticBackupTitle(operation: string): string | undefined {
  switch (operation) {
    case 'settings.baseline':
      return vscode.l10n.t('Original Claude Code panel settings (before the first change)');
    case 'settings.apply':
      return vscode.l10n.t('Before changing the Claude Code panel account');
    case 'settings.restore':
      return vscode.l10n.t('Before restoring the previous Claude Code panel account');
    case 'session.import':
      return vscode.l10n.t('Before importing a conversation from another account');
    default:
      return undefined;
  }
}

// ------------------------------------------------------------------------------------------------
// Diagnostics
// ------------------------------------------------------------------------------------------------

export const diagnosticsMessages = {
  running: () => vscode.l10n.t('Running diagnostics…'),
  runningWithVerification: () => vscode.l10n.t('Running diagnostics with account verification…'),
  finished: (errors: number, warnings: number) =>
    vscode.l10n.t('Diagnostics finished. Errors: {0}. Warnings: {1}.', errors, warnings),
  includeVerification: () => vscode.l10n.t('Include Account Verification'),
  safeConfirm: () => vscode.l10n.t('Restore a safe configuration?'),
  safeIntro: () => vscode.l10n.t('Agent Workspace Manager will:'),
  safeStepTerminals: () =>
    vscode.l10n.t(
      '1. Stop applying an account to the terminals of this window. Choose an account again when you are ready.',
    ),
  safeStepPanel: () =>
    vscode.l10n.t(
      '2. Restore the Claude Code panel setting that existed before Agent Workspace Manager changed it in this VS Code profile, if it changed it.',
    ),
  safeStepRecovery: () =>
    vscode.l10n.t('3. Look for interrupted operations and offer to recover them.'),
  safeNothingDeleted: () => vscode.l10n.t('Nothing is deleted and no account is signed out.'),
  safeButton: () => vscode.l10n.t('Restore Safe Configuration'),
  safeDone: () => vscode.l10n.t('A safe configuration was restored.'),
  safeDoneReload: () =>
    vscode.l10n.t(
      'A safe configuration was restored. Reload the window so that the Claude Code panel picks up the restored setting.',
    ),
  safeDoneRecovery: () =>
    vscode.l10n.t('A safe configuration was restored. Interrupted operations were found.'),
  recover: () => vscode.l10n.t('Recover…'),
  safePartial: () =>
    vscode.l10n.t('A safe configuration was only partly restored, because some steps failed.'),
};

// ------------------------------------------------------------------------------------------------
// Documents (untitled Markdown previews)
// ------------------------------------------------------------------------------------------------

export const documentMessages = {
  property: () => vscode.l10n.t('Property'),
  value: () => vscode.l10n.t('Value'),
  accountHeading: (label: string) => vscode.l10n.t('Account {0}', label),
  state: () => vscode.l10n.t('State'),
  folder: () => vscode.l10n.t('Folder'),
  folderKind: () => vscode.l10n.t('Folder type'),
  folderManaged: () => vscode.l10n.t('Created by Agent Workspace Manager'),
  folderImported: () => vscode.l10n.t('Imported'),
  folderDefault: () => vscode.l10n.t('Claude Code default folder'),
  folderExists: () => vscode.l10n.t('Folder exists'),
  defaultAccount: () => vscode.l10n.t('Default account'),
  color: () => vscode.l10n.t('Color'),
  noColor: () => vscode.l10n.t('none'),
  workspaces: () => vscode.l10n.t('Assigned workspaces'),
  lastVerification: () => vscode.l10n.t('Last verification'),
  never: () => vscode.l10n.t('never'),
  timeWithRelative: (absolute: string, relative: string) =>
    vscode.l10n.t('{0} ({1})', absolute, relative),
  identity: () => vscode.l10n.t('Signed-in identity (last known)'),
  identityRemembered: () => vscode.l10n.t('Identity remembered'),
  expectedIdentity: () => vscode.l10n.t('Expected identity'),
  authMethod: () => vscode.l10n.t('Sign-in method'),
  provider: () => vscode.l10n.t('Provider'),
  subscription: () => vscode.l10n.t('Subscription'),
  cliVersion: () => vscode.l10n.t('Claude Code version'),
  unknown: () => vscode.l10n.t('unknown'),
  accountNote: () =>
    vscode.l10n.t(
      'Agent Workspace Manager never reads passwords, tokens or credential files. Identity values come from "claude auth status" and are stored only if you allowed it for this account.',
    ),
  policyHeading: () => vscode.l10n.t('History Policy'),
  policyWorkspace: (workspace: string) => vscode.l10n.t('Workspace: {0}', workspace),
  policyNoWorkspace: () =>
    vscode.l10n.t('No folder is open in this window, so no project policy applies.'),
  policyCurrent: () => vscode.l10n.t('Current policy'),
  policyAccounts: (accounts: string) => vscode.l10n.t('Accounts that share history: {0}', accounts),
  policySince: (when: string) => vscode.l10n.t('Shared since: {0}', when),
  policyAllowsHeading: () => vscode.l10n.t('What sharing allows'),
  policyAllowsView: () =>
    vscode.l10n.t(
      "Each listed account can see the other listed accounts' conversations in the Sessions view.",
    ),
  policyAllowsImport: () =>
    vscode.l10n.t(
      'A conversation moves to another account only when you continue or import it, and only after you confirm a dialog that names both accounts.',
    ),
  policyNeverHeading: () => vscode.l10n.t('Never shared'),
  policyNever: () =>
    vscode.l10n.t(
      'Sign-ins and credentials, settings, hooks, plugins, skills, agents, commands, MCP configuration, prompt history, auto memory, caches, plans and tasks, and conversations that Claude Code marked as restricted.',
    ),
  policyChangeHeading: () => vscode.l10n.t('How to change it'),
  policyChange: () =>
    vscode.l10n.t(
      'Use "Configure History Sharing for This Workspace" to share, and "Stop Sharing History for This Workspace" to return to isolated history.',
    ),
  retentionHeading: () => vscode.l10n.t('History Retention per Account'),
  retentionIntro: () =>
    vscode.l10n.t(
      'Claude Code deletes local conversations that are older than the retention period of the account (the setting cleanupPeriodDays). Managed or project settings can override the value shown here.',
    ),
  retentionAccount: () => vscode.l10n.t('Account'),
  retentionPeriod: () => vscode.l10n.t('Retention'),
  retentionNote: () => vscode.l10n.t('Note'),
  retentionDays: (days: number) => vscode.l10n.t('{0} days', days),
  retentionDefault: (days: number) => vscode.l10n.t('{0} days (Claude Code default)', days),
  retentionShort: () =>
    vscode.l10n.t(
      'Shorter than usual: Claude Code deletes older conversations of this account sooner.',
    ),
  retentionUnreadable: () =>
    vscode.l10n.t(
      'The setting could not be read; the default applies unless it is configured elsewhere.',
    ),
  retentionNone: () => vscode.l10n.t('There are no accounts yet.'),
  verificationHeading: () => vscode.l10n.t('Backup Verification'),
  verificationBackup: () => vscode.l10n.t('Backup'),
  verificationCreated: () => vscode.l10n.t('Created'),
  verificationResult: () => vscode.l10n.t('Result'),
  verificationMissing: () => vscode.l10n.t('Missing files'),
  verificationChanged: () => vscode.l10n.t('Changed files'),
  verificationOk: () => vscode.l10n.t('intact'),
  verificationDamaged: () => vscode.l10n.t('damaged'),
  verificationInvalidManifest: () => vscode.l10n.t('unreadable manifest'),
  aboutHeading: () => vscode.l10n.t('About Agent Workspace Manager'),
};

/** Legal notice texts, verbatim from LEGAL_COMPLIANCE.md §9.3 and §9.4 (reviewed; not re-translated). */
export interface LegalNotice {
  readonly heading: string;
  /** §9.4 snippet; `{version}` is replaced by the caller with a code span. */
  readonly snippet: string;
  readonly paragraphs: readonly string[];
}

export const LEGAL_NOTICE: { readonly en: LegalNotice; readonly ar: LegalNotice } = {
  en: {
    heading: 'Legal notice',
    snippet:
      'Agent Workspace Manager {version}. Independent extension by Intshar Marketing Agency, not affiliated with Anthropic or Microsoft. Works with Claude Code (installed separately).',
    paragraphs: [
      '**Independence.** Agent Workspace Manager is an independent, free project published by Intshar Marketing Agency. It is not affiliated with, sponsored by, endorsed by, or approved by Anthropic, PBC or Microsoft Corporation.',
      '**What it does.** It helps you keep a separate Claude Code configuration folder for each account you are authorized to use, and it starts the Claude Code software that you installed yourself, pointed at the folder you chose. It does not modify, include or redistribute Claude Code.',
      "**Signing in.** You sign in only inside Claude Code, through Anthropic's own sign-in flow. Agent Workspace Manager never sees, collects, stores, copies or transmits your passwords, OAuth or session tokens, API keys, one-time codes or other credentials, and never reads your system keychain or credential store.",
      '**Your responsibilities.** Each account you use is governed by its own agreement with Anthropic (Consumer Terms or Commercial Terms, and the Usage Policy) and by any policies of your employer, client or organization. Use only accounts you are authorized to use. Do not share accounts or credentials with others, and do not use multiple accounts to get around usage limits or other restrictions. Agent Workspace Manager never switches accounts automatically.',
      '**Conversation history.** Resuming or sharing a conversation across accounts sends its contents to Anthropic under the other account, where different rules for data use, retention and administrator access may apply. Agent Workspace Manager keeps accounts isolated by default and asks for your confirmation before any cross-account use.',
      "**Privacy.** Agent Workspace Manager collects no telemetry and sends no data to Intshar Marketing Agency or any other third party. Claude Code itself communicates with Anthropic under your account's terms and Anthropic's Privacy Policy.",
      '**No warranty.** Provided "as is" under the MIT License, without warranty of any kind.',
      '**Trademarks.** Anthropic, Claude and Claude Code are trademarks of Anthropic, PBC. Microsoft, Visual Studio Code and VS Code are trademarks of the Microsoft group of companies. Other names may be trademarks of their respective owners.',
    ],
  },
  ar: {
    heading: 'الإشعار القانوني',
    snippet:
      'إضافة Agent Workspace Manager، الإصدار {version}: إضافة مستقلة من Intshar Marketing Agency، غير تابعة لشركة Anthropic أو شركة Microsoft. تعمل مع برنامج Claude Code الذي يُثبَّت بشكل منفصل.',
    paragraphs: [
      '**الاستقلالية.** إضافة «Agent Workspace Manager» مشروعٌ مستقل ومجاني تنشره «Intshar Marketing Agency»، وهي غير تابعة لشركة Anthropic, PBC ولا لشركة Microsoft Corporation، ولا ترعاها أو تؤيدها أو تعتمدها أيٌّ من الشركتين.',
      '**وظيفة الإضافة.** تساعدك الإضافة على الاحتفاظ بمجلد إعدادات مستقل لبرنامج Claude Code لكل حساب يحق لك استخدامه، وتشغّل برنامج Claude Code الذي ثبّتَّه بنفسك موجِّهةً إياه إلى المجلد الذي اخترته. ولا تعدّل الإضافةُ برنامجَ Claude Code ولا تضمّنه في حزمتها ولا تعيد توزيعه.',
      '**تسجيل الدخول.** يتم تسجيل الدخول داخل Claude Code فقط، عبر مسار تسجيل الدخول الخاص بشركة Anthropic. ولا ترى الإضافة كلمات المرور أو رموز الوصول أو رموز الجلسات أو مفاتيح API أو رموز التحقق لمرة واحدة أو أي بيانات اعتماد أخرى، ولا تجمعها ولا تخزّنها ولا تنسخها ولا ترسلها، ولا تقرأ سلسلة المفاتيح في نظامك أو مخزن بيانات الاعتماد.',
      '**مسؤولياتك.** يخضع كل حساب تستخدمه لاتفاقيته الخاصة مع Anthropic (شروط المستهلك أو الشروط التجارية، وسياسة الاستخدام)، ولأي سياسات لدى جهة عملك أو عميلك أو مؤسستك. لا تستخدم إلا الحسابات المصرَّح لك باستخدامها، ولا تشارك الحسابات أو بيانات الاعتماد مع غيرك، ولا تستخدم حسابات متعددة للالتفاف على حدود الاستخدام أو أي قيود أخرى. ولا تبدّل الإضافة الحسابات تلقائيًّا أبدًا.',
      '**سجل المحادثات.** إن استئناف محادثةٍ أو مشاركتها بين الحسابات يعني إرسال محتواها إلى Anthropic تحت الحساب الآخر، حيث قد تنطبق قواعد مختلفة لاستخدام البيانات والاحتفاظ بها ووصول المسؤولين إليها. وتُبقي الإضافة الحسابات معزولةً افتراضيًّا، وتطلب تأكيدك قبل أي استخدام عابر للحسابات.',
      '**الخصوصية.** لا تجمع الإضافة أي بيانات قياس عن بُعد (Telemetry)، ولا ترسل أي بيانات إلى Intshar Marketing Agency أو إلى أي طرف ثالث. أما برنامج Claude Code نفسه فيتواصل مع Anthropic وفق شروط حسابك وسياسة الخصوصية لدى Anthropic.',
      '**إخلاء الضمان.** تُقدَّم الإضافة «كما هي» بموجب رخصة MIT، دون أي ضمان من أي نوع.',
      '**العلامات التجارية.** إن Anthropic وClaude وClaude Code علاماتٌ تجارية لشركة Anthropic, PBC، وإن Microsoft وVisual Studio Code وVS Code علاماتٌ تجارية لمجموعة شركات Microsoft، وقد تكون الأسماء الأخرى علاماتٍ تجارية لأصحابها.',
    ],
  },
};
