/**
 * Localized, user-facing text for every error code of src/core/errors.ts: one message, the likely cause
 * and the resolution (UX_GUIDELINES.md §2 "Notifications", FR-DIA-03). Texts are generic on purpose: they
 * never interpolate error params or details, so nothing taken from files, settings or the CLI can reach a
 * notification through an error. Every string is a literal `vscode.l10n.t` call so it can be extracted
 * into the translation bundle.
 */
import * as vscode from 'vscode';
import type { ErrorCode, RecoveryAction } from '../../core/errors';

export interface ErrorText {
  readonly message: () => string;
  readonly cause: () => string;
  readonly resolution: () => string;
}

/** One entry per error code; the mapped type makes a missing code a compile error. */
export const ERROR_TEXTS: { readonly [Code in ErrorCode]: ErrorText } = {
  // Authentication
  'AWM-AUTH-001': {
    message: () => vscode.l10n.t('The account is not signed in to Claude Code.'),
    cause: () =>
      vscode.l10n.t('Nobody has signed in to this account folder yet, or the sign-in was removed.'),
    resolution: () => vscode.l10n.t('Sign in through Claude Code in a terminal.'),
  },
  'AWM-AUTH-002': {
    message: () => vscode.l10n.t('A different account is signed in than expected.'),
    cause: () =>
      vscode.l10n.t(
        'Someone signed in to this account folder with another e-mail address or organization.',
      ),
    resolution: () =>
      vscode.l10n.t(
        'Sign in again with the expected account, or confirm the new identity after the next check.',
      ),
  },
  'AWM-AUTH-003': {
    message: () => vscode.l10n.t('The sign-in was cancelled.'),
    cause: () => vscode.l10n.t('The sign-in terminal was closed before the sign-in finished.'),
    resolution: () => vscode.l10n.t('Start the sign-in again when you are ready.'),
  },
  'AWM-AUTH-004': {
    message: () => vscode.l10n.t('The sign-in failed.'),
    cause: () =>
      vscode.l10n.t(
        'Claude Code reported an error during the sign-in, or the browser step was not completed.',
      ),
    resolution: () =>
      vscode.l10n.t(
        'Try to sign in again. If it keeps failing, read the messages in the sign-in terminal.',
      ),
  },
  'AWM-AUTH-005': {
    message: () => vscode.l10n.t('Claude Code returned an answer that could not be understood.'),
    cause: () =>
      vscode.l10n.t(
        'The installed Claude Code version may report its sign-in status in a different format.',
      ),
    resolution: () => vscode.l10n.t('Update Claude Code, then run the diagnostics.'),
  },
  'AWM-AUTH-006': {
    message: () => vscode.l10n.t('This sign-in method cannot be kept separate per account.'),
    cause: () =>
      vscode.l10n.t(
        'The account signs in through a method that does not keep its sign-in in the account folder, such as a cloud provider.',
      ),
    resolution: () =>
      vscode.l10n.t(
        'Run the diagnostics to see which method is used. Sign in with a Claude, Console or single sign-on account to keep accounts separate.',
      ),
  },
  'AWM-AUTH-007': {
    message: () =>
      vscode.l10n.t('An environment variable overrides the sign-in of the account folder.'),
    cause: () =>
      vscode.l10n.t(
        'A variable such as ANTHROPIC_API_KEY is set, and Claude Code uses it instead of the sign-in stored for the folder.',
      ),
    resolution: () =>
      vscode.l10n.t(
        'Remove the variable from your shell or VS Code environment, then verify the account again. The diagnostics show the names of the variables.',
      ),
  },
  'AWM-AUTH-008': {
    message: () => vscode.l10n.t('The organization of the account changed since the last check.'),
    cause: () =>
      vscode.l10n.t('The account folder was signed in again under a different organization.'),
    resolution: () =>
      vscode.l10n.t(
        'Verify the account and make sure that the organization is the one you expect.',
      ),
  },
  'AWM-AUTH-009': {
    message: () => vscode.l10n.t('The sign-in of the account has expired.'),
    cause: () => vscode.l10n.t('The stored sign-in is older than its validity period.'),
    resolution: () => vscode.l10n.t('Sign in again through Claude Code in a terminal.'),
  },
  // Configuration
  'AWM-CFG-001': {
    message: () => vscode.l10n.t('The account folder is missing.'),
    cause: () =>
      vscode.l10n.t('The folder was moved, renamed or deleted outside Agent Workspace Manager.'),
    resolution: () =>
      vscode.l10n.t(
        'Put the folder back, or remove the account and import the folder from its new location.',
      ),
  },
  'AWM-CFG-002': {
    message: () => vscode.l10n.t('The account folder cannot be used.'),
    cause: () =>
      vscode.l10n.t('The path does not point to a folder, or the folder cannot be read.'),
    resolution: () =>
      vscode.l10n.t('Check the folder and its permissions, then run the diagnostics.'),
  },
  'AWM-CFG-003': {
    message: () => vscode.l10n.t('Conflicting CLAUDE_CONFIG_DIR settings were found.'),
    cause: () =>
      vscode.l10n.t(
        'CLAUDE_CONFIG_DIR is also set in your shell, in the VS Code terminal settings or in the Claude Code extension settings.',
      ),
    resolution: () =>
      vscode.l10n.t(
        'Run the diagnostics to see where it is set, then remove the setting you do not need.',
      ),
  },
  'AWM-CFG-004': {
    message: () => vscode.l10n.t('The local registry of Agent Workspace Manager cannot be read.'),
    cause: () =>
      vscode.l10n.t(
        'The registry file is damaged or was written by a newer version of the extension. A damaged file is kept aside, never overwritten.',
      ),
    resolution: () =>
      vscode.l10n.t('Restore a backup, or update the extension if a newer version wrote the file.'),
  },
  'AWM-CFG-005': {
    message: () => vscode.l10n.t('This account is already managed.'),
    cause: () =>
      vscode.l10n.t('The same folder is already registered, possibly under another name.'),
    resolution: () => vscode.l10n.t('Use the existing account, or choose a different folder.'),
  },
  'AWM-CFG-006': {
    message: () => vscode.l10n.t('The account no longer exists in Agent Workspace Manager.'),
    cause: () => vscode.l10n.t('It was removed, possibly in another window.'),
    resolution: () => vscode.l10n.t('Refresh the Accounts view and choose an existing account.'),
  },
  'AWM-CFG-007': {
    message: () => vscode.l10n.t('The account assigned to this workspace is not available.'),
    cause: () => vscode.l10n.t('The assigned account was removed from the manager.'),
    resolution: () => vscode.l10n.t('Choose another account for this workspace.'),
  },
  'AWM-CFG-008': {
    message: () => vscode.l10n.t('The settings change could not be applied.'),
    cause: () =>
      vscode.l10n.t(
        'VS Code refused to write the setting, or the written value could not be read back. The previous value was kept.',
      ),
    resolution: () =>
      vscode.l10n.t(
        'Check your settings file for errors, then try again. You can also restore a backup.',
      ),
  },
  'AWM-CFG-009': {
    message: () => vscode.l10n.t('The workspace assignment no longer exists.'),
    cause: () => vscode.l10n.t('It was removed, possibly in another window.'),
    resolution: () => vscode.l10n.t('Refresh the Workspaces view.'),
  },
  'AWM-CFG-010': {
    message: () => vscode.l10n.t('This workspace already has an assigned account.'),
    cause: () => vscode.l10n.t('Another assignment already points to this folder.'),
    resolution: () => vscode.l10n.t('Change the existing assignment instead, or relink it.'),
  },
  // Compatibility
  'AWM-CMP-001': {
    message: () => vscode.l10n.t('Claude Code was not found on this computer.'),
    cause: () =>
      vscode.l10n.t(
        'Claude Code is not installed, or it is installed in a place that is not searched.',
      ),
    resolution: () =>
      vscode.l10n.t(
        'Install Claude Code, or enter the path of the Claude Code program in the extension settings.',
      ),
  },
  'AWM-CMP-002': {
    message: () => vscode.l10n.t('The installed Claude Code version is not supported.'),
    cause: () => vscode.l10n.t('This feature needs a newer version of Claude Code.'),
    resolution: () => vscode.l10n.t('Update Claude Code, then try again.'),
  },
  'AWM-CMP-003': {
    message: () => vscode.l10n.t('The Claude Code extension for VS Code is not installed.'),
    cause: () =>
      vscode.l10n.t('The Claude Code panel is provided by the official Claude Code extension.'),
    resolution: () =>
      vscode.l10n.t('Install the Claude Code extension from the Extensions view, then try again.'),
  },
  'AWM-CMP-004': {
    message: () =>
      vscode.l10n.t(
        'This version of the Claude Code extension does not support a separate account folder for the panel.',
      ),
    cause: () =>
      vscode.l10n.t(
        'Older versions of the Claude Code extension ignore the account folder setting.',
      ),
    resolution: () => vscode.l10n.t('Update the Claude Code extension, then try again.'),
  },
  'AWM-CMP-005': {
    message: () => vscode.l10n.t('This window is not supported.'),
    cause: () =>
      vscode.l10n.t(
        'Agent Workspace Manager manages accounts only in local desktop windows, not in remote, container or web windows.',
      ),
    resolution: () => vscode.l10n.t('Open the folder in a local VS Code window.'),
  },
  'AWM-CMP-006': {
    message: () => vscode.l10n.t('This feature is not available here.'),
    cause: () => vscode.l10n.t('Your platform, VS Code version or settings do not allow it.'),
    resolution: () => vscode.l10n.t('Run the diagnostics for details.'),
  },
  'AWM-CMP-007': {
    message: () => vscode.l10n.t('Claude Code cannot be started safely from its current location.'),
    cause: () =>
      vscode.l10n.t(
        'The path of the Claude Code launcher contains characters that Windows cannot pass to it safely.',
      ),
    resolution: () =>
      vscode.l10n.t(
        'Install Claude Code in a folder with a simple path, or enter the path of claude.exe in the extension settings.',
      ),
  },
  // File system
  'AWM-FS-001': {
    message: () => vscode.l10n.t('A file or folder was not found.'),
    cause: () => vscode.l10n.t('It was moved or deleted.'),
    resolution: () => vscode.l10n.t('Check that the file or folder exists, then try again.'),
  },
  'AWM-FS-002': {
    message: () => vscode.l10n.t('A file could not be read.'),
    cause: () => vscode.l10n.t('The file is locked, damaged or not accessible.'),
    resolution: () => vscode.l10n.t('Check the permissions of the file, then try again.'),
  },
  'AWM-FS-003': {
    message: () => vscode.l10n.t('A file could not be written.'),
    cause: () => vscode.l10n.t('The disk may be full, or the folder may be read-only.'),
    resolution: () =>
      vscode.l10n.t('Free up disk space or check the permissions of the folder, then try again.'),
  },
  'AWM-FS-004': {
    message: () =>
      vscode.l10n.t('The path is outside the folders that Agent Workspace Manager may change.'),
    cause: () =>
      vscode.l10n.t(
        'For safety, the extension changes files only in its own folders and in your account folders.',
      ),
    resolution: () => vscode.l10n.t('Choose a path inside an allowed folder.'),
  },
  'AWM-FS-005': {
    message: () => vscode.l10n.t('A link points outside the allowed folders.'),
    cause: () =>
      vscode.l10n.t('A symbolic link leads to a place that the extension must not change.'),
    resolution: () => vscode.l10n.t('Replace the link with a real folder, or choose another path.'),
  },
  'AWM-FS-006': {
    message: () => vscode.l10n.t('A circular or broken link was found.'),
    cause: () => vscode.l10n.t('A link points to itself or to a place that does not exist.'),
    resolution: () => vscode.l10n.t('Fix or remove the link, then try again.'),
  },
  'AWM-FS-007': {
    message: () => vscode.l10n.t('Links are not supported here.'),
    cause: () =>
      vscode.l10n.t(
        'To protect your data, Agent Workspace Manager never follows links in this place.',
      ),
    resolution: () => vscode.l10n.t('Use a real folder instead of a link.'),
  },
  'AWM-FS-008': {
    message: () => vscode.l10n.t('A file is larger than the allowed limit.'),
    cause: () => vscode.l10n.t('The extension reads and copies files only up to a safe size.'),
    resolution: () => vscode.l10n.t('Make the file smaller, or handle it yourself.'),
  },
  'AWM-FS-009': {
    message: () => vscode.l10n.t('A file does not match its recorded checksum.'),
    cause: () => vscode.l10n.t('The file changed or was damaged after it was saved.'),
    resolution: () => vscode.l10n.t('Restore the file from another backup.'),
  },
  'AWM-FS-010': {
    message: () => vscode.l10n.t('The destination already exists.'),
    cause: () =>
      vscode.l10n.t(
        'A file or folder with the same name is already there, and the extension never overwrites it.',
      ),
    resolution: () => vscode.l10n.t('Move or rename the existing item, then try again.'),
  },
  // Permission
  'AWM-PERM-001': {
    message: () => vscode.l10n.t('Permission was denied.'),
    cause: () =>
      vscode.l10n.t('Your user account is not allowed to read or change this file or folder.'),
    resolution: () => vscode.l10n.t('Check the permissions of the file or folder.'),
  },
  'AWM-PERM-002': {
    message: () => vscode.l10n.t('This action is not available in Restricted Mode.'),
    cause: () =>
      vscode.l10n.t(
        'The workspace is not trusted, so switching accounts, starting Claude Code and moving or changing data are blocked.',
      ),
    resolution: () =>
      vscode.l10n.t('Trust the workspace if you trust its contents, then try again.'),
  },
  'AWM-PERM-003': {
    message: () => vscode.l10n.t('The folder permissions are too open.'),
    cause: () => vscode.l10n.t('Other users of this computer could read the folder.'),
    resolution: () => vscode.l10n.t('Restrict the folder so that only your user can open it.'),
  },
  // Session
  'AWM-SES-001': {
    message: () => vscode.l10n.t('The conversation was not found.'),
    cause: () =>
      vscode.l10n.t('It was deleted, cleaned up by Claude Code or moved to another folder.'),
    resolution: () => vscode.l10n.t('Refresh the Sessions view.'),
  },
  'AWM-SES-002': {
    message: () => vscode.l10n.t('The conversation file is damaged.'),
    cause: () => vscode.l10n.t('Its content could not be read as a Claude Code conversation.'),
    resolution: () =>
      vscode.l10n.t('Open it in Claude Code to check it, or restore it from a backup.'),
  },
  'AWM-SES-003': {
    message: () => vscode.l10n.t('The format of the conversation is not supported.'),
    cause: () =>
      vscode.l10n.t(
        'It was written by a Claude Code version that this extension does not understand.',
      ),
    resolution: () => vscode.l10n.t('Update Agent Workspace Manager and Claude Code.'),
  },
  'AWM-SES-004': {
    message: () => vscode.l10n.t('The same conversation exists more than once.'),
    cause: () => vscode.l10n.t('Its ID was found in several account folders.'),
    resolution: () =>
      vscode.l10n.t('Keep the copy you need. Agent Workspace Manager never deletes conversations.'),
  },
  'AWM-SES-005': {
    message: () =>
      vscode.l10n.t('The conversation conflicts with a conversation in the target account.'),
    cause: () => vscode.l10n.t('The target account already has a conversation with the same ID.'),
    resolution: () =>
      vscode.l10n.t('Continue the existing conversation in the target account instead.'),
  },
  'AWM-SES-006': {
    message: () => vscode.l10n.t('History sharing does not allow this.'),
    cause: () =>
      vscode.l10n.t(
        'Each account sees only its own conversations unless history sharing for this workspace includes both accounts.',
      ),
    resolution: () =>
      vscode.l10n.t(
        'Configure history sharing for this workspace if you are allowed to share its conversations.',
      ),
  },
  'AWM-SES-007': {
    message: () => vscode.l10n.t('The conversation is in use by another process.'),
    cause: () =>
      vscode.l10n.t('Claude Code may still be writing to it in another terminal or window.'),
    resolution: () => vscode.l10n.t('Close the other Claude Code session, then try again.'),
  },
  'AWM-SES-008': {
    message: () => vscode.l10n.t('The conversation changed after you confirmed the import.'),
    cause: () =>
      vscode.l10n.t(
        'Claude Code wrote to the conversation in the meantime, so the confirmed copy would be out of date.',
      ),
    resolution: () =>
      vscode.l10n.t('Start the import again and review the conversation and the dialog once more.'),
  },
  // Network
  'AWM-NET-001': {
    message: () => vscode.l10n.t('The network is not available.'),
    cause: () => vscode.l10n.t('Claude Code needs a network connection for this step.'),
    resolution: () => vscode.l10n.t('Check your connection, then try again.'),
  },
  // Validation
  'AWM-VAL-001': {
    message: () => vscode.l10n.t('The input is not valid.'),
    cause: () => vscode.l10n.t('A value contains characters or has a format that is not allowed.'),
    resolution: () => vscode.l10n.t('Correct the value, then try again.'),
  },
  // Concurrency
  'AWM-CONC-001': {
    message: () => vscode.l10n.t('Another window changed the same data at the same time.'),
    cause: () =>
      vscode.l10n.t('Several VS Code windows changed the accounts or assignments at once.'),
    resolution: () => vscode.l10n.t('Try again. The views show the latest state.'),
  },
  'AWM-CONC-002': {
    message: () => vscode.l10n.t('Waiting for another window took too long.'),
    cause: () => vscode.l10n.t('Another VS Code window is still working with the same data.'),
    resolution: () => vscode.l10n.t('Wait a moment, then try again.'),
  },
  'AWM-CONC-003': {
    message: () => vscode.l10n.t('Another operation is already in progress.'),
    cause: () =>
      vscode.l10n.t('The same action is already running, for example a sign-in for this account.'),
    resolution: () => vscode.l10n.t('Wait until it finishes, then try again.'),
  },
  // Process
  'AWM-PROC-001': {
    message: () => vscode.l10n.t('Claude Code could not be started.'),
    cause: () =>
      vscode.l10n.t(
        'The program could not be run, for example because it was moved or is blocked.',
      ),
    resolution: () => vscode.l10n.t('Run the diagnostics to check the installation.'),
  },
  'AWM-PROC-002': {
    message: () => vscode.l10n.t('Claude Code did not answer in time.'),
    cause: () => vscode.l10n.t('The computer is busy, or Claude Code is waiting for something.'),
    resolution: () => vscode.l10n.t('Try again in a moment.'),
  },
  'AWM-PROC-003': {
    message: () => vscode.l10n.t('Claude Code ended with an error.'),
    cause: () => vscode.l10n.t('Claude Code reported a problem while it was running.'),
    resolution: () => vscode.l10n.t('Run the diagnostics, or read the messages in the terminal.'),
  },
  // Transactions and backups
  'AWM-TX-001': {
    message: () => vscode.l10n.t('An interrupted operation needs to be recovered.'),
    cause: () =>
      vscode.l10n.t('VS Code was closed or stopped while the extension was changing files.'),
    resolution: () =>
      vscode.l10n.t('Recover the interrupted operation to undo its completed steps.'),
  },
  'AWM-TX-002': {
    message: () => vscode.l10n.t('An operation could not be undone completely.'),
    cause: () => vscode.l10n.t('Some files changed while the operation was being undone.'),
    resolution: () =>
      vscode.l10n.t('Restore a backup, and look in the quarantine folder for moved items.'),
  },
  'AWM-BAK-001': {
    message: () =>
      vscode.l10n.t('The backup could not be created, so the operation was not started.'),
    cause: () =>
      vscode.l10n.t('The disk may be full, or the files are too large or cannot be read.'),
    resolution: () => vscode.l10n.t('Free up disk space or check the permissions, then try again.'),
  },
  'AWM-BAK-002': {
    message: () => vscode.l10n.t('The backup is damaged.'),
    cause: () =>
      vscode.l10n.t('Some of its files are missing or changed after the backup was made.'),
    resolution: () => vscode.l10n.t('Use another backup.'),
  },
  'AWM-BAK-003': {
    message: () => vscode.l10n.t('The backup was not found.'),
    cause: () => vscode.l10n.t('It was removed by the retention rules or by hand.'),
    resolution: () => vscode.l10n.t('Choose another backup.'),
  },
  // Internal
  'AWM-INT-001': {
    message: () => vscode.l10n.t('Something unexpected went wrong.'),
    cause: () => vscode.l10n.t('This is probably a defect in Agent Workspace Manager.'),
    resolution: () =>
      vscode.l10n.t(
        'Show the logs for details. You can report the problem together with an exported diagnostic report.',
      ),
  },
};

/** Button labels of the recovery actions named by error definitions. */
export const RECOVERY_LABELS: { readonly [Action in RecoveryAction]: () => string } = {
  verifyAccount: () => vscode.l10n.t('Verify Account'),
  loginAccount: () => vscode.l10n.t('Sign In'),
  reconnectAccount: () => vscode.l10n.t('Sign In Again'),
  chooseAccount: () => vscode.l10n.t('Choose Account'),
  openSettings: () => vscode.l10n.t('Open Settings'),
  installClaude: () => vscode.l10n.t('Locate Claude Code'),
  runDiagnostics: () => vscode.l10n.t('Run Diagnostics'),
  recoverOperations: () => vscode.l10n.t('Recover Operations'),
  restoreBackup: () => vscode.l10n.t('Restore Backup'),
  reloadWindow: () => vscode.l10n.t('Reload Window'),
  trustWorkspace: () => vscode.l10n.t('Manage Workspace Trust'),
  relinkWorkspace: () => vscode.l10n.t('Relink Workspace'),
  showLogs: () => vscode.l10n.t('Show Logs'),
};

export const errorMessages = {
  /** Full notification text: message, likely cause, resolution and the stable code for support. */
  notification: (code: ErrorCode): string => {
    const text = ERROR_TEXTS[code];
    return vscode.l10n.t(
      '{0} Likely cause: {1} What to do: {2} ({3})',
      text.message(),
      text.cause(),
      text.resolution(),
      code,
    );
  },
  showDetails: () => vscode.l10n.t('Show Details'),
};
