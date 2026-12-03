/**
 * User-visible text of the tree views, the view notices, the status bar and the diagnostic checks
 * (UX_GUIDELINES.md §2-§3, DESIGN_SYSTEM.md, LEGAL_COMPLIANCE.md §9.1).
 *
 * Every string is a literal English message passed to `vscode.l10n.t`, so `npm run l10n:export` can
 * extract it for the Arabic bundle. Data (labels, paths, counts, times) is inserted only through
 * placeholders; callers never concatenate sentences. Callers escape the returned text before putting it
 * into Markdown (see ../views/format.ts).
 */
import * as vscode from 'vscode';

import type { RecoveryAction } from '../../core/errors';
import type { AccountIdentity, VerificationOutcome } from '../../domain/account';
import type { HistoryPolicyMode } from '../../domain/history';
import type { SessionHealth } from '../../domain/session';
import type { TargetVerification } from '../../domain/state-machines';
import type {
  CheckCategory,
  CheckSeverity,
  DiagnosticCheck,
} from '../../modules/diagnostics/types';
import type { ConflictKind } from '../../modules/switching/types';
import type { ToolId } from '../views/nodes';

// ------------------------------------------------------------------------------------------------
// Shared
// ------------------------------------------------------------------------------------------------

export function justNow(): string {
  return vscode.l10n.t('just now');
}

export function unknownAccount(): string {
  return vscode.l10n.t('Unknown account');
}

/** Joins short facts ("2 hours ago", "main") of a description; the separator is translatable. */
export function joinFacts(facts: readonly string[]): string {
  return facts
    .filter((fact) => fact !== '')
    .reduce(
      (joined, fact) => (joined === '' ? fact : vscode.l10n.t('{0} · {1}', joined, fact)),
      '',
    );
}

/** Joins complete sentences (each already ends with its punctuation). */
export function joinSentences(sentences: readonly string[]): string {
  return sentences
    .filter((sentence) => sentence !== '')
    .reduce(
      (joined, sentence) => (joined === '' ? sentence : vscode.l10n.t('{0} {1}', joined, sentence)),
      '',
    );
}

export function viewLoadFailed(): string {
  return vscode.l10n.t('This list could not be loaded. Show the logs for details.');
}

export function folderLine(displayPath: string): string {
  return vscode.l10n.t('Folder: {0}', displayPath);
}

// ------------------------------------------------------------------------------------------------
// Accounts view
// ------------------------------------------------------------------------------------------------

/** Account states of the DESIGN_SYSTEM state vocabulary (text is always shown next to the icon). */
export type AccountStateKind =
  | 'verified'
  | 'verification-required'
  | 'checking'
  | 'signing-in'
  | 'signed-out'
  | 'expired'
  | 'mismatch'
  | 'env-override'
  | 'unsupported-auth'
  | 'folder-missing'
  | 'invalid-folder'
  | 'error';

export function accountStateText(kind: AccountStateKind, verifiedAgo?: string): string {
  switch (kind) {
    case 'verified':
      return verifiedAgo === undefined
        ? vscode.l10n.t('verified')
        : vscode.l10n.t('verified · {0}', verifiedAgo);
    case 'verification-required':
      return vscode.l10n.t('verification required');
    case 'checking':
      return vscode.l10n.t('checking…');
    case 'signing-in':
      return vscode.l10n.t('signing in…');
    case 'signed-out':
      return vscode.l10n.t('signed out');
    case 'expired':
      return vscode.l10n.t('sign-in expired');
    case 'mismatch':
      return vscode.l10n.t('different account signed in');
    case 'env-override':
      return vscode.l10n.t('credentials from environment');
    case 'unsupported-auth':
      return vscode.l10n.t('unsupported sign-in method');
    case 'folder-missing':
      return vscode.l10n.t('folder missing');
    case 'invalid-folder':
      return vscode.l10n.t('folder not usable');
    case 'error':
      return vscode.l10n.t('error (see details)');
  }
}

export function accountDescription(stateText: string, isDefault: boolean): string {
  return isDefault ? vscode.l10n.t('{0} · default', stateText) : stateText;
}

export function accountAccessibility(label: string, stateText: string, isDefault: boolean): string {
  return isDefault
    ? vscode.l10n.t('Account {0}, {1}. Default account for new windows.', label, stateText)
    : vscode.l10n.t('Account {0}, {1}.', label, stateText);
}

export function accountDefaultFolderLine(displayPath: string): string {
  return vscode.l10n.t('Folder: {0} (Claude Code default folder)', displayPath);
}

export function accountLastVerifiedLine(absolute: string, relative: string): string {
  return vscode.l10n.t('Last verified: {0} ({1})', absolute, relative);
}

export function accountNeverVerifiedLine(): string {
  return vscode.l10n.t('Not verified yet.');
}

/** Identity remembered with the user's consent; labelled "last known" (ACCOUNT_ISOLATION R6). */
export function accountIdentityLine(identity: AccountIdentity): string | undefined {
  const email = identity.email?.trim();
  const organization = identity.orgName?.trim();
  if (email && organization) {
    return vscode.l10n.t('Last known sign-in: {0} ({1})', email, organization);
  }
  if (email) return vscode.l10n.t('Last known sign-in: {0}', email);
  if (organization) return vscode.l10n.t('Last known organization: {0}', organization);
  return undefined;
}

export function accountWorkspacesLine(count: number): string {
  if (count === 0) return vscode.l10n.t('No workspace is assigned to this account.');
  if (count === 1) return vscode.l10n.t('One workspace is assigned to this account.');
  return vscode.l10n.t('Workspaces assigned to this account: {0}', count);
}

export function accountDefaultLine(): string {
  return vscode.l10n.t('Default account for new and unassigned windows.');
}

export function accountWindowLine(): string {
  return vscode.l10n.t('This window uses this account.');
}

export function accountManagedLine(): string {
  return vscode.l10n.t('Folder created by Agent Workspace Manager.');
}

// ------------------------------------------------------------------------------------------------
// Workspaces view
// ------------------------------------------------------------------------------------------------

export function workspaceGroupCurrent(): string {
  return vscode.l10n.t('This workspace');
}

export function workspaceGroupAll(): string {
  return vscode.l10n.t('All assignments');
}

export function bindingDescription(accountLabel: string | undefined, pathExists: boolean): string {
  if (accountLabel !== undefined) {
    return pathExists ? accountLabel : vscode.l10n.t('{0} · folder missing', accountLabel);
  }
  return pathExists
    ? vscode.l10n.t('account missing')
    : vscode.l10n.t('account missing · folder missing');
}

export function bindingAccessibility(
  name: string,
  accountLabel: string | undefined,
  pathExists: boolean,
): string {
  if (accountLabel !== undefined) {
    return pathExists
      ? vscode.l10n.t('Workspace {0}, assigned to {1}.', name, accountLabel)
      : vscode.l10n.t('Workspace {0}, assigned to {1}. Its folder is missing.', name, accountLabel);
  }
  return pathExists
    ? vscode.l10n.t('Workspace {0}. Its assigned account is missing.', name)
    : vscode.l10n.t('Workspace {0}. Its assigned account and its folder are missing.', name);
}

export function bindingAccountLine(accountLabel: string): string {
  return vscode.l10n.t('Account: {0}', accountLabel);
}

export function bindingAccountMissingLine(): string {
  return vscode.l10n.t(
    'The assigned account is no longer managed. Change the assignment or remove it.',
  );
}

export function bindingFolderMissingLine(): string {
  return vscode.l10n.t(
    'The folder no longer exists. If it was moved, open it and relink this assignment.',
  );
}

export function bindingWorktreesLine(): string {
  return vscode.l10n.t('Linked git worktrees of this repository use the same account.');
}

export function bindingOtherWindowsLine(count: number): string {
  return vscode.l10n.t('Also open in other windows: {0}', count);
}

export function bindingLastSeenLine(absolute: string): string {
  return vscode.l10n.t('Last opened: {0}', absolute);
}

export function bindingCurrentLine(): string {
  return vscode.l10n.t('This workspace is open in this window.');
}

export function bindingInheritedLine(): string {
  return vscode.l10n.t('This window inherits the assignment of the main worktree.');
}

export function bindingUnavailable(): string {
  return vscode.l10n.t('This assignment is no longer available.');
}

export function workspaceUnassigned(): string {
  return vscode.l10n.t('This workspace has no assigned account.');
}

export function workspaceEmptyWindow(): string {
  return vscode.l10n.t('Open a folder or workspace to assign an account to it.');
}

export function workspaceUntitled(): string {
  return vscode.l10n.t('Save this workspace to a file to assign an account to it.');
}

export function workspaceNonFile(): string {
  return vscode.l10n.t('Folders that are not on this computer cannot be assigned to an account.');
}

export function workspacePossiblyMoved(): string {
  return vscode.l10n.t(
    'This folder may have been moved. Relink its previous assignment from All assignments.',
  );
}

// ------------------------------------------------------------------------------------------------
// Sessions view
// ------------------------------------------------------------------------------------------------

export function sessionsNoWindowAccount(): string {
  return vscode.l10n.t('Select an account for this window to see its sessions.');
}

export function sessionsNoWorkspace(): string {
  return vscode.l10n.t('This window has no local folder, so there are no sessions to show.');
}

export function sessionsNoAccountMatchesFilter(): string {
  return vscode.l10n.t('None of the filtered accounts can be shown in this window.');
}

export function sessionsEmpty(): string {
  return vscode.l10n.t('No sessions in this workspace yet.');
}

export function sessionsNoMatch(): string {
  return vscode.l10n.t('No sessions match the filter.');
}

export function sessionsTruncated(limit: number): string {
  return vscode.l10n.t('Only the newest {0} sessions are shown.', limit);
}

export function sessionsCollisions(): string {
  return vscode.l10n.t('Some sessions belong to other folders with a similar name.');
}

export function sessionsAnomalies(): string {
  return vscode.l10n.t('Some session folders are links or could not be read. They were skipped.');
}

export function sessionsListFailed(): string {
  return vscode.l10n.t(
    'The sessions of this account could not be listed. Show the logs for details.',
  );
}

export function sessionCount(count: number): string {
  if (count === 0) return vscode.l10n.t('no sessions');
  if (count === 1) return vscode.l10n.t('1 session');
  return vscode.l10n.t('{0} sessions', count);
}

export function sessionGroupTooltip(accountLabel: string, isWindowAccount: boolean): string {
  return isWindowAccount
    ? vscode.l10n.t('Sessions of {0}, the account of this window, in this workspace.', accountLabel)
    : vscode.l10n.t(
        "Sessions of {0}, shown because history sharing includes this account. Continuing one in this window imports it into this window's account.",
        accountLabel,
      );
}

export function sessionGroupAccessibility(
  accountLabel: string,
  countText: string | undefined,
  isWindowAccount: boolean,
): string {
  if (countText === undefined) {
    return isWindowAccount
      ? vscode.l10n.t('Sessions of {0}, the account of this window.', accountLabel)
      : vscode.l10n.t('Shared sessions of {0}.', accountLabel);
  }
  return isWindowAccount
    ? vscode.l10n.t('Sessions of {0}, the account of this window: {1}.', accountLabel, countText)
    : vscode.l10n.t('Shared sessions of {0}: {1}.', accountLabel, countText);
}

export function sessionHealthText(health: SessionHealth): string {
  switch (health) {
    case 'ok':
      return vscode.l10n.t('readable');
    case 'corrupted':
      return vscode.l10n.t('damaged file');
    case 'unsupported-format':
      return vscode.l10n.t('unsupported format');
    case 'missing':
      return vscode.l10n.t('file missing');
    case 'empty':
      return vscode.l10n.t('empty');
  }
}

export function sessionAccountLine(accountLabel: string): string {
  return vscode.l10n.t('Account: {0}', accountLabel);
}

export function sessionSharedLine(accountLabel: string): string {
  return vscode.l10n.t(
    'Stored in {0}. It is listed here because history sharing includes that account.',
    accountLabel,
  );
}

export function sessionCreatedLine(absolute: string): string {
  return vscode.l10n.t('Created: {0}', absolute);
}

export function sessionModifiedLine(absolute: string, relative: string): string {
  return vscode.l10n.t('Last modified: {0} ({1})', absolute, relative);
}

export function sessionBranchLine(branch: string): string {
  return vscode.l10n.t('Git branch: {0}', branch);
}

export function sessionCliVersionLine(version: string): string {
  return vscode.l10n.t('Claude Code version: {0}', version);
}

export function sessionOrganizationLine(organization: string): string {
  return vscode.l10n.t('Organization: {0}', organization);
}

export function sessionRestrictedLine(): string {
  return vscode.l10n.t(
    'Restricted by its organization: it cannot be continued in or copied to another account.',
  );
}

export function sessionHealthLine(healthText: string): string {
  return vscode.l10n.t('File status: {0}', healthText);
}

export function sessionPreviewLine(preview: string): string {
  return vscode.l10n.t('First prompt: {0}', preview);
}

export function sessionIdLine(sessionId: string): string {
  return vscode.l10n.t('Session ID: {0}', sessionId);
}

export function sessionAccessibility(label: string, modifiedAgo: string | undefined): string {
  return modifiedAgo === undefined
    ? vscode.l10n.t('Session {0}.', label)
    : vscode.l10n.t('Session {0}, modified {1}.', label, modifiedAgo);
}

export function sessionSharedSentence(accountLabel: string): string {
  return vscode.l10n.t('Shared from the account {0}.', accountLabel);
}

export function sessionRestrictedSentence(): string {
  return vscode.l10n.t('Restricted by its organization.');
}

export function sessionUnhealthySentence(healthText: string): string {
  return vscode.l10n.t('File status: {0}.', healthText);
}

export function sessionsFilterDescription(text: string | undefined, byAccount: boolean): string {
  if (text !== undefined && byAccount) {
    return vscode.l10n.t('Filter: {0} · selected accounts', text);
  }
  if (text !== undefined) return vscode.l10n.t('Filter: {0}', text);
  return vscode.l10n.t('Filter: selected accounts');
}

// ------------------------------------------------------------------------------------------------
// Settings & Tools view
// ------------------------------------------------------------------------------------------------

export function toolLabel(tool: ToolId): string {
  switch (tool) {
    case 'history-policy':
      return vscode.l10n.t('History policy');
    case 'retention':
      return vscode.l10n.t('History retention');
    case 'backups':
      return vscode.l10n.t('Backups');
    case 'restore-settings':
      return vscode.l10n.t('Restore original VS Code settings');
    case 'recovery':
      return vscode.l10n.t('Recover interrupted operations');
    case 'account-preferences':
      return vscode.l10n.t('Account preferences');
    case 'platform-settings':
      return vscode.l10n.t('Platform settings');
    case 'language':
      return vscode.l10n.t('Language');
    case 'advanced':
      return vscode.l10n.t('Advanced settings');
    case 'about':
      return vscode.l10n.t('About and legal notice');
  }
}

export function toolTooltip(tool: ToolId): string {
  switch (tool) {
    case 'history-policy':
      return vscode.l10n.t('Show which accounts can see the conversations of this workspace.');
    case 'retention':
      return vscode.l10n.t('Show how long each account keeps its conversations.');
    case 'backups':
      return vscode.l10n.t('Open the folder with the backups made before each change.');
    case 'restore-settings':
      return vscode.l10n.t(
        'Restore the VS Code settings that existed before Agent Workspace Manager changed them.',
      );
    case 'recovery':
      return vscode.l10n.t('Undo operations that were interrupted, for example by a crash.');
    case 'account-preferences':
      return vscode.l10n.t(
        'Settings for accounts, verification, the status bar and session lists.',
      );
    case 'platform-settings':
      return vscode.l10n.t('Settings for finding Claude Code and starting terminals.');
    case 'language':
      return vscode.l10n.t(
        'Change the display language of VS Code. Agent Workspace Manager follows it.',
      );
    case 'advanced':
      return vscode.l10n.t(
        'Settings for global history sharing, backup retention and diagnostic reports.',
      );
    case 'about':
      return vscode.l10n.t('Version, privacy information and legal notice.');
  }
}

export function policyModeText(mode: HistoryPolicyMode): string {
  switch (mode) {
    case 'isolated':
      return vscode.l10n.t('isolated');
    case 'per-project':
      return vscode.l10n.t('shared for this project');
    case 'global':
      return vscode.l10n.t('shared for all projects');
  }
}

export function versionText(version: string): string {
  return vscode.l10n.t('version {0}', version);
}

export function recoveryPendingText(count: number): string {
  return vscode.l10n.t('needs attention: {0}', count);
}

export function recoveryBadgeTooltip(count: number): string {
  return vscode.l10n.t('Interrupted operations that need recovery: {0}', count);
}

export function toolAccessibility(label: string, description: string | undefined): string {
  return description === undefined ? label : vscode.l10n.t('{0}, {1}', label, description);
}

// ------------------------------------------------------------------------------------------------
// Diagnostics view
// ------------------------------------------------------------------------------------------------

export function diagnosticCategoryLabel(category: CheckCategory): string {
  switch (category) {
    case 'installation':
      return vscode.l10n.t('Installation');
    case 'compatibility':
      return vscode.l10n.t('Compatibility');
    case 'environment':
      return vscode.l10n.t('Environment');
    case 'accounts':
      return vscode.l10n.t('Accounts');
    case 'settings':
      return vscode.l10n.t('Settings');
    case 'workspace':
      return vscode.l10n.t('Workspace');
    case 'history':
      return vscode.l10n.t('History');
    case 'backups':
      return vscode.l10n.t('Backups');
    case 'recovery':
      return vscode.l10n.t('Recovery');
  }
}

export function severityText(severity: CheckSeverity): string {
  switch (severity) {
    case 'ok':
      return vscode.l10n.t('passed');
    case 'info':
      return vscode.l10n.t('information');
    case 'warning':
      return vscode.l10n.t('warning');
    case 'error':
      return vscode.l10n.t('error');
  }
}

export function categorySummary(errors: number, warnings: number): string {
  if (errors > 0 && warnings > 0) {
    return vscode.l10n.t('errors: {0}, warnings: {1}', errors, warnings);
  }
  if (errors > 0) return vscode.l10n.t('errors: {0}', errors);
  if (warnings > 0) return vscode.l10n.t('warnings: {0}', warnings);
  return vscode.l10n.t('no problems');
}

export function categoryAccessibility(label: string, summary: string): string {
  return vscode.l10n.t('{0}: {1}', label, summary);
}

export function diagnosticsReportDescription(absolute: string): string {
  return vscode.l10n.t('Report of {0}', absolute);
}

export function checkAccessibility(title: string, severity: string, detail?: string): string {
  return detail === undefined
    ? vscode.l10n.t('{0}: {1}.', title, severity)
    : vscode.l10n.t('{0}: {1}. {2}', title, severity, detail);
}

export function checkSeverityLine(severity: string): string {
  return vscode.l10n.t('Result: {0}', severity);
}

export function checkErrorCodeLine(code: string): string {
  return vscode.l10n.t('Error code: {0}', code);
}

export function checkActionLine(action: string): string {
  return vscode.l10n.t('Select this item to run: {0}', action);
}

export function recoveryActionLabel(action: RecoveryAction): string {
  switch (action) {
    case 'verifyAccount':
      return vscode.l10n.t('Verify the account');
    case 'loginAccount':
      return vscode.l10n.t('Sign in');
    case 'reconnectAccount':
      return vscode.l10n.t('Sign in again');
    case 'chooseAccount':
      return vscode.l10n.t('Choose an account');
    case 'openSettings':
      return vscode.l10n.t('Open the settings');
    case 'installClaude':
      return vscode.l10n.t('Set the location of Claude Code');
    case 'runDiagnostics':
      return vscode.l10n.t('Run diagnostics again');
    case 'recoverOperations':
      return vscode.l10n.t('Recover interrupted operations');
    case 'restoreBackup':
      return vscode.l10n.t('Restore a backup');
    case 'reloadWindow':
      return vscode.l10n.t('Reload the window');
    case 'trustWorkspace':
      return vscode.l10n.t('Manage workspace trust');
    case 'relinkWorkspace':
      return vscode.l10n.t('Relink the workspace');
    case 'showLogs':
      return vscode.l10n.t('Show the logs');
  }
}

export interface CheckDescription {
  readonly title: string;
  readonly detail?: string;
}

interface CheckDescriber {
  title(): string;
  detail(check: DiagnosticCheck): string;
}

/** First non-empty string (or finite number) among the named params. */
function param(check: DiagnosticCheck, ...names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = check.params[name];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function passed(check: DiagnosticCheck): boolean {
  return check.severity === 'ok';
}

function accountLabelOf(check: DiagnosticCheck): string | undefined {
  return param(check, 'label', 'account', 'accountLabel');
}

function cliFound(check: DiagnosticCheck): string {
  if (!passed(check)) {
    return vscode.l10n.t(
      'Claude Code was not found. Install it, or set its location in the settings.',
    );
  }
  const path = param(check, 'path');
  const version = param(check, 'version');
  if (path !== undefined && version !== undefined) {
    return vscode.l10n.t('Claude Code {0} was found at {1}.', version, path);
  }
  if (path !== undefined) return vscode.l10n.t('Claude Code was found at {0}.', path);
  return vscode.l10n.t('Claude Code was found.');
}

function cliSelected(check: DiagnosticCheck): string {
  const path = param(check, 'path');
  if (path !== undefined) return vscode.l10n.t('Agent Workspace Manager uses {0}.', path);
  return passed(check)
    ? vscode.l10n.t('A Claude Code executable was selected.')
    : vscode.l10n.t('No usable Claude Code executable was selected.');
}

function cliVersionSupport(check: DiagnosticCheck): string {
  const version = param(check, 'version');
  const minimum = param(check, 'minimum', 'required');
  if (passed(check)) {
    return version === undefined
      ? vscode.l10n.t('The installed version is supported.')
      : vscode.l10n.t('Version {0} is supported.', version);
  }
  if (version !== undefined && minimum !== undefined) {
    return vscode.l10n.t(
      'Version {0} is older than {1}. Update Claude Code to use every feature.',
      version,
      minimum,
    );
  }
  return vscode.l10n.t('This version of Claude Code is too old for some features. Update it.');
}

function cliSettingInvalid(check: DiagnosticCheck): string {
  if (passed(check)) return vscode.l10n.t('The configured location of Claude Code can be used.');
  const path = param(check, 'path', 'value');
  return path === undefined
    ? vscode.l10n.t(
        'The configured location of Claude Code cannot be used. Correct it or clear the setting.',
      )
    : vscode.l10n.t(
        'The configured location {0} cannot be used. Correct it or clear the setting.',
        path,
      );
}

function cliVersionSkew(check: DiagnosticCheck): string {
  if (passed(check)) {
    return vscode.l10n.t(
      'The selected Claude Code and the one bundled with the Claude Code extension have the same version.',
    );
  }
  const version = param(check, 'version', 'selectedVersion');
  const bundled = param(check, 'bundledVersion', 'officialVersion');
  if (version !== undefined && bundled !== undefined) {
    return vscode.l10n.t(
      'The selected Claude Code ({0}) and the one bundled with the Claude Code extension ({1}) differ. Terminals and the panel may behave differently.',
      version,
      bundled,
    );
  }
  return vscode.l10n.t(
    'The selected Claude Code and the one bundled with the Claude Code extension differ. Terminals and the panel may behave differently.',
  );
}

function cliCandidates(check: DiagnosticCheck): string {
  const count = param(check, 'count');
  if (count !== undefined) return vscode.l10n.t('Claude Code installations found: {0}.', count);
  return passed(check)
    ? vscode.l10n.t('No other Claude Code installation was found.')
    : vscode.l10n.t('Several Claude Code installations were found. Check which one is used.');
}

function officialInstalled(check: DiagnosticCheck): string {
  if (!passed(check)) {
    return vscode.l10n.t(
      'The Claude Code extension is not installed. Accounts still work in terminals.',
    );
  }
  const version = param(check, 'version');
  return version === undefined
    ? vscode.l10n.t('The Claude Code extension is installed.')
    : vscode.l10n.t('The Claude Code extension {0} is installed.', version);
}

function officialPanelSwitch(check: DiagnosticCheck): string {
  if (passed(check)) {
    return vscode.l10n.t('The Claude Code panel can use the account you choose for it.');
  }
  const minimum = param(check, 'minimum', 'required');
  return minimum === undefined
    ? vscode.l10n.t('This version of the Claude Code extension cannot change the panel account.')
    : vscode.l10n.t(
        'Update the Claude Code extension to {0} or later to change the panel account.',
        minimum,
      );
}

function officialProcessWrapper(check: DiagnosticCheck): string {
  return passed(check)
    ? vscode.l10n.t('claudeCode.claudeProcessWrapper is not set.')
    : vscode.l10n.t(
        'claudeCode.claudeProcessWrapper is set. It may start Claude Code with another account than the one you chose.',
      );
}

function envSupported(check: DiagnosticCheck): string {
  if (passed(check)) return vscode.l10n.t('This is a local desktop window.');
  const remote = param(check, 'remoteName');
  return remote === undefined
    ? vscode.l10n.t(
        'This environment is not supported. Agent Workspace Manager works in local desktop windows only.',
      )
    : vscode.l10n.t(
        'Remote windows ({0}) are not supported. Agent Workspace Manager works in local desktop windows only.',
        remote,
      );
}

function envInheritedConfigDir(check: DiagnosticCheck): string {
  return passed(check)
    ? vscode.l10n.t('VS Code was not started with CLAUDE_CONFIG_DIR set.')
    : vscode.l10n.t(
        'VS Code was started with CLAUDE_CONFIG_DIR set. Terminals of this window cannot use the default account, and the Claude Code panel may use that folder.',
      );
}

function envCredentialOverride(check: DiagnosticCheck): string {
  if (passed(check)) {
    return vscode.l10n.t('No environment variable overrides the sign-in of the accounts.');
  }
  const variable = param(check, 'variable', 'variables', 'name');
  return variable === undefined
    ? vscode.l10n.t('An environment variable overrides the sign-in of every account folder.')
    : vscode.l10n.t(
        '{0} is set in the environment. It overrides the sign-in of every account folder.',
        variable,
      );
}

function envSecureStorageRedirect(check: DiagnosticCheck): string {
  return passed(check)
    ? vscode.l10n.t('CLAUDE_SECURESTORAGE_CONFIG_DIR is not set.')
    : vscode.l10n.t(
        'CLAUDE_SECURESTORAGE_CONFIG_DIR is set, so all accounts share one credential store. Remove it to keep the accounts apart.',
      );
}

function envProjectDirOverride(check: DiagnosticCheck): string {
  return passed(check)
    ? vscode.l10n.t('CLAUDE_CODE_PROJECT_DIR_NAME is not set.')
    : vscode.l10n.t(
        'CLAUDE_CODE_PROJECT_DIR_NAME is set. Conversations may be stored in another folder than expected and may not be listed.',
      );
}

function envSubprocessScrub(check: DiagnosticCheck): string {
  return passed(check)
    ? vscode.l10n.t('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB is not set.')
    : vscode.l10n.t(
        'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB is set. Commands that Claude Code runs receive a reduced environment.',
      );
}

function shellExportsConfigDir(check: DiagnosticCheck): string {
  if (passed(check)) return vscode.l10n.t('No shell startup file sets CLAUDE_CONFIG_DIR.');
  const file = param(check, 'file', 'path');
  return file === undefined
    ? vscode.l10n.t(
        'A shell startup file sets CLAUDE_CONFIG_DIR. It can override the account of terminals in every window.',
      )
    : vscode.l10n.t(
        '{0} sets CLAUDE_CONFIG_DIR. It can override the account of terminals in every window.',
        file,
      );
}

function accountDirectory(check: DiagnosticCheck): string {
  const label = accountLabelOf(check);
  if (passed(check)) {
    return label === undefined
      ? vscode.l10n.t('The account folder exists.')
      : vscode.l10n.t('{0}: the folder exists.', label);
  }
  return label === undefined
    ? vscode.l10n.t('The account folder is missing or is not a folder.')
    : vscode.l10n.t('{0}: the folder is missing or is not a folder.', label);
}

function accountPermissions(check: DiagnosticCheck): string {
  const label = accountLabelOf(check);
  if (passed(check)) {
    return label === undefined
      ? vscode.l10n.t('Only you can open the account folder.')
      : vscode.l10n.t('{0}: only you can open the folder.', label);
  }
  return label === undefined
    ? vscode.l10n.t('Other users can open the account folder. Restrict it to your user.')
    : vscode.l10n.t('{0}: other users can open the folder. Restrict it to your user.', label);
}

function accountLastVerification(check: DiagnosticCheck): string {
  const label = accountLabelOf(check) ?? unknownAccount();
  const at = param(check, 'at', 'verifiedAt');
  if (passed(check)) {
    return at === undefined
      ? vscode.l10n.t('{0}: verified recently.', label)
      : vscode.l10n.t('{0}: last verified {1}.', label, at);
  }
  return vscode.l10n.t(
    '{0}: not verified recently. Verify the account to confirm which account is signed in.',
    label,
  );
}

function verificationOutcomeText(outcome: VerificationOutcome): string {
  switch (outcome) {
    case 'authenticated':
      return vscode.l10n.t('signed in');
    case 'unauthenticated':
      return vscode.l10n.t('signed out');
    case 'expired':
      return vscode.l10n.t('sign-in expired');
    case 'mismatch':
      return vscode.l10n.t('different account signed in');
    case 'unsupported-auth':
      return vscode.l10n.t('unsupported sign-in method');
    case 'env-override':
      return vscode.l10n.t('credentials from environment');
    case 'missing-directory':
      return vscode.l10n.t('folder missing');
    case 'error':
      return vscode.l10n.t('error (see details)');
  }
}

const OUTCOMES: ReadonlySet<string> = new Set<VerificationOutcome>([
  'authenticated',
  'unauthenticated',
  'expired',
  'mismatch',
  'unsupported-auth',
  'env-override',
  'missing-directory',
  'error',
]);

function isOutcome(value: string | undefined): value is VerificationOutcome {
  return value !== undefined && OUTCOMES.has(value);
}

function accountVerification(check: DiagnosticCheck): string {
  const label = accountLabelOf(check) ?? unknownAccount();
  const outcome = param(check, 'outcome');
  if (isOutcome(outcome))
    return vscode.l10n.t('{0}: {1}.', label, verificationOutcomeText(outcome));
  return passed(check)
    ? vscode.l10n.t('{0}: signed in.', label)
    : vscode.l10n.t('{0}: the sign-in could not be confirmed.', label);
}

function accountDuplicate(check: DiagnosticCheck): string {
  if (passed(check)) return vscode.l10n.t('Every account uses its own folder.');
  const label = accountLabelOf(check);
  const other = param(check, 'other', 'otherLabel');
  return label !== undefined && other !== undefined
    ? vscode.l10n.t('{0} and {1} use the same folder.', label, other)
    : vscode.l10n.t('Two accounts use the same folder.');
}

function accountPathRisk(check: DiagnosticCheck): string {
  const label = accountLabelOf(check) ?? unknownAccount();
  return passed(check)
    ? vscode.l10n.t('{0}: the folder path is safe to use.', label)
    : vscode.l10n.t(
        '{0}: the folder path contains characters that Claude Code may not handle on this system. Consider a simpler path.',
        label,
      );
}

function settingsPanelConfigDirInvalid(check: DiagnosticCheck): string {
  return passed(check)
    ? vscode.l10n.t('claudeCode.environmentVariables has no unusable CLAUDE_CONFIG_DIR value.')
    : vscode.l10n.t(
        'claudeCode.environmentVariables sets CLAUDE_CONFIG_DIR to an empty or relative value. The Claude Code extension ignores it.',
      );
}

function settingsTerminalEnvConfigDir(check: DiagnosticCheck): string {
  if (passed(check)) return vscode.l10n.t('No terminal setting sets CLAUDE_CONFIG_DIR.');
  const setting = param(check, 'setting', 'key');
  return setting === undefined
    ? vscode.l10n.t(
        "A terminal setting sets CLAUDE_CONFIG_DIR. This window's terminals use the selected account instead, which can be confusing.",
      )
    : vscode.l10n.t(
        "{0} sets CLAUDE_CONFIG_DIR. This window's terminals use the selected account instead, which can be confusing.",
        setting,
      );
}

function workspaceBinding(check: DiagnosticCheck): string {
  const label = accountLabelOf(check);
  switch (check.severity) {
    case 'ok':
      return label === undefined
        ? vscode.l10n.t('This workspace has an assigned account.')
        : vscode.l10n.t('This workspace is assigned to {0}.', label);
    case 'info':
      return vscode.l10n.t('This workspace has no assigned account.');
    case 'warning':
    case 'error':
      return vscode.l10n.t(
        'The account assigned to this workspace is not available. Choose another account.',
      );
  }
}

function workspacePathCollision(check: DiagnosticCheck): string {
  return passed(check)
    ? vscode.l10n.t('No other folder shares the conversation folder of this workspace.')
    : vscode.l10n.t(
        'Other folders share the conversation folder name of this workspace, so their sessions can appear here.',
      );
}

function workspaceOtherWindows(check: DiagnosticCheck): string {
  const count = param(check, 'count');
  if (count !== undefined) {
    return vscode.l10n.t('Other windows showing this workspace: {0}.', count);
  }
  return passed(check)
    ? vscode.l10n.t('No other window shows this workspace.')
    : vscode.l10n.t('Other windows show this workspace.');
}

const POLICY_MODES: ReadonlySet<string> = new Set<HistoryPolicyMode>([
  'isolated',
  'per-project',
  'global',
]);

function historyPolicy(check: DiagnosticCheck): string {
  const mode = param(check, 'mode', 'policy');
  if (mode === undefined || !POLICY_MODES.has(mode)) {
    return vscode.l10n.t('The history policy of this workspace could not be determined.');
  }
  switch (mode as HistoryPolicyMode) {
    case 'isolated':
      return vscode.l10n.t('Isolated: each account sees only its own conversations.');
    case 'per-project':
      return vscode.l10n.t(
        "Shared for this project: the selected accounts see each other's conversations of this workspace.",
      );
    case 'global':
      return vscode.l10n.t(
        "Shared for all projects: the selected accounts see each other's conversations everywhere.",
      );
  }
}

function historyRetention(check: DiagnosticCheck): string {
  const label = accountLabelOf(check) ?? unknownAccount();
  const days = param(check, 'days', 'cleanupPeriodDays');
  if (days === undefined) {
    return vscode.l10n.t(
      "{0}: the retention period could not be read, so Claude Code's default applies.",
      label,
    );
  }
  return passed(check)
    ? vscode.l10n.t('{0} keeps conversations for {1} days.', label, days)
    : vscode.l10n.t(
        '{0} keeps conversations for only {1} days. Claude Code deletes older conversations.',
        label,
        days,
      );
}

function historyLinkAnomalies(check: DiagnosticCheck): string {
  if (passed(check)) return vscode.l10n.t('No linked or unreadable session folders were found.');
  const count = param(check, 'count');
  return count === undefined
    ? vscode.l10n.t('Some session folders are links or unreadable. They are skipped.')
    : vscode.l10n.t('Session folders that are links or unreadable: {0}. They are skipped.', count);
}

function backupsIntegrity(check: DiagnosticCheck): string {
  if (passed(check)) return vscode.l10n.t('All backups passed verification.');
  const count = param(check, 'count', 'failed');
  return count === undefined
    ? vscode.l10n.t('Some backups failed verification.')
    : vscode.l10n.t('Backups that failed verification: {0}.', count);
}

function backupsCount(check: DiagnosticCheck): string {
  const count = param(check, 'count');
  if (count !== undefined) return vscode.l10n.t('Backups kept: {0}.', count);
  return passed(check)
    ? vscode.l10n.t('The backups are within the configured limits.')
    : vscode.l10n.t('The backups exceed the configured limits.');
}

function recoveryIncomplete(check: DiagnosticCheck): string {
  if (passed(check)) return vscode.l10n.t('No operation was interrupted.');
  const count = param(check, 'count');
  return count === undefined
    ? vscode.l10n.t('Some operations were interrupted and need recovery.')
    : vscode.l10n.t('Interrupted operations that need recovery: {0}.', count);
}

const DESCRIBERS: ReadonlyMap<string, CheckDescriber> = new Map<string, CheckDescriber>([
  ['cli.found', { title: () => vscode.l10n.t('Claude Code installation'), detail: cliFound }],
  ['cli.selected', { title: () => vscode.l10n.t('Selected Claude Code'), detail: cliSelected }],
  [
    'cli.version-support',
    { title: () => vscode.l10n.t('Claude Code version'), detail: cliVersionSupport },
  ],
  [
    'cli.setting-invalid',
    { title: () => vscode.l10n.t('Claude Code location setting'), detail: cliSettingInvalid },
  ],
  [
    'cli.version-skew',
    { title: () => vscode.l10n.t('Version difference'), detail: cliVersionSkew },
  ],
  [
    'cli.candidates',
    { title: () => vscode.l10n.t('Claude Code installations'), detail: cliCandidates },
  ],
  [
    'official.installed',
    { title: () => vscode.l10n.t('Claude Code extension'), detail: officialInstalled },
  ],
  [
    'official.panel-switch-supported',
    { title: () => vscode.l10n.t('Panel account switching'), detail: officialPanelSwitch },
  ],
  [
    'official.process-wrapper-set',
    { title: () => vscode.l10n.t('Claude Code process wrapper'), detail: officialProcessWrapper },
  ],
  ['env.supported', { title: () => vscode.l10n.t('Supported environment'), detail: envSupported }],
  [
    'env.inherited-config-dir',
    { title: () => vscode.l10n.t('Inherited CLAUDE_CONFIG_DIR'), detail: envInheritedConfigDir },
  ],
  [
    'env.credential-override',
    {
      title: () => vscode.l10n.t('Credentials from the environment'),
      detail: envCredentialOverride,
    },
  ],
  [
    'env.secure-storage-redirect',
    { title: () => vscode.l10n.t('Credential store redirect'), detail: envSecureStorageRedirect },
  ],
  [
    'env.project-dir-override',
    { title: () => vscode.l10n.t('Conversation folder override'), detail: envProjectDirOverride },
  ],
  [
    'env.subprocess-scrub',
    { title: () => vscode.l10n.t('Reduced command environment'), detail: envSubprocessScrub },
  ],
  [
    'shell.exports-config-dir',
    { title: () => vscode.l10n.t('Shell startup files'), detail: shellExportsConfigDir },
  ],
  ['account.directory', { title: () => vscode.l10n.t('Account folder'), detail: accountDirectory }],
  [
    'account.permissions',
    { title: () => vscode.l10n.t('Account folder permissions'), detail: accountPermissions },
  ],
  [
    'account.last-verification',
    { title: () => vscode.l10n.t('Last verification'), detail: accountLastVerification },
  ],
  [
    'account.verification',
    { title: () => vscode.l10n.t('Account sign-in'), detail: accountVerification },
  ],
  [
    'account.duplicate',
    { title: () => vscode.l10n.t('Duplicate account folders'), detail: accountDuplicate },
  ],
  [
    'account.path-risk',
    { title: () => vscode.l10n.t('Account folder path'), detail: accountPathRisk },
  ],
  [
    'settings.panel-config-dir-invalid',
    {
      title: () => vscode.l10n.t('Claude Code panel setting'),
      detail: settingsPanelConfigDirInvalid,
    },
  ],
  [
    'settings.terminal-env-config-dir',
    {
      title: () => vscode.l10n.t('Terminal environment setting'),
      detail: settingsTerminalEnvConfigDir,
    },
  ],
  [
    'workspace.binding',
    { title: () => vscode.l10n.t('Workspace assignment'), detail: workspaceBinding },
  ],
  [
    'workspace.path-collision-risk',
    { title: () => vscode.l10n.t('Similar folder names'), detail: workspacePathCollision },
  ],
  [
    'workspace.other-windows',
    { title: () => vscode.l10n.t('Other windows'), detail: workspaceOtherWindows },
  ],
  ['history.policy', { title: () => vscode.l10n.t('History policy'), detail: historyPolicy }],
  [
    'history.retention',
    { title: () => vscode.l10n.t('History retention'), detail: historyRetention },
  ],
  [
    'history.link-anomalies',
    { title: () => vscode.l10n.t('Linked session folders'), detail: historyLinkAnomalies },
  ],
  [
    'backups.integrity',
    { title: () => vscode.l10n.t('Backup integrity'), detail: backupsIntegrity },
  ],
  ['backups.count', { title: () => vscode.l10n.t('Backups'), detail: backupsCount }],
  [
    'recovery.incomplete-transactions',
    { title: () => vscode.l10n.t('Interrupted operations'), detail: recoveryIncomplete },
  ],
]);

/** Ids of the checks described by {@link describeCheck} (diagnostics work package). */
export const DESCRIBED_CHECK_IDS: readonly string[] = [...DESCRIBERS.keys()];

/**
 * Localized title and detail of a diagnostic check. Reused by the report exporter
 * (`ReportExportOptions.describe`). Unknown ids get a generic title naming the id.
 *
 * Params read (all optional; a sentence without the value is used when one is absent): `label`
 * (account label), `path`, `file`, `version`, `minimum`, `bundledVersion`, `count`, `variable`,
 * `setting`, `remoteName`, `outcome` (a VerificationOutcome), `other`, `at`, `days`, `mode`.
 */
export function describeCheck(check: DiagnosticCheck): CheckDescription {
  const describer = DESCRIBERS.get(check.id);
  if (describer === undefined) {
    return { title: vscode.l10n.t('Check {0}', check.id) };
  }
  return { title: describer.title(), detail: describer.detail(check) };
}

// ------------------------------------------------------------------------------------------------
// View notices (TreeView.message)
// ------------------------------------------------------------------------------------------------

export type NoticeView = 'accounts' | 'workspaces' | 'sessions' | 'tools' | 'diagnostics';

export function restrictedModeNotice(view: NoticeView): string {
  switch (view) {
    case 'accounts':
      return vscode.l10n.t(
        'Restricted Mode: you can browse accounts, but signing in, verifying and switching accounts require a trusted workspace.',
      );
    case 'workspaces':
      return vscode.l10n.t(
        'Restricted Mode: assigning accounts to workspaces requires a trusted workspace.',
      );
    case 'sessions':
      return vscode.l10n.t(
        'Restricted Mode: you can browse sessions, but resuming, continuing and importing them require a trusted workspace.',
      );
    case 'tools':
      return vscode.l10n.t(
        'Restricted Mode: restoring backups, recovering operations and sharing history require a trusted workspace.',
      );
    case 'diagnostics':
      return vscode.l10n.t(
        'Restricted Mode: checks that start Claude Code and most recovery actions require a trusted workspace.',
      );
  }
}

export function unsupportedWebNotice(): string {
  return vscode.l10n.t(
    'VS Code for the Web is not supported. Agent Workspace Manager works in local desktop windows only.',
  );
}

export function unsupportedRemoteNotice(remoteName: string): string {
  return vscode.l10n.t(
    'Remote windows ({0}) are not supported in this version. Agent Workspace Manager works in local desktop windows only.',
    remoteName,
  );
}

// ------------------------------------------------------------------------------------------------
// Status bar
// ------------------------------------------------------------------------------------------------

/** What the status bar shows for the window (window phase refined with account facts). */
export type StatusKind =
  | 'no-account'
  /** No account selected, and the window has a conflicting configuration. */
  | 'no-account-conflict'
  /** No account selected because selecting one failed. */
  | 'no-account-error'
  | 'switching'
  | 'reload-required'
  | 'verification-required'
  | 'active'
  | 'conflict'
  | 'error'
  | 'mismatch'
  | 'unavailable';

export function statusBarName(): string {
  return vscode.l10n.t('Agent Workspace Manager account');
}

/** Status bar text. `label` must already have its `$(icon)` syntax escaped. */
export function statusText(kind: StatusKind, label: string): string {
  switch (kind) {
    case 'no-account':
      return vscode.l10n.t('$(account) No account');
    case 'no-account-conflict':
    case 'no-account-error':
      return vscode.l10n.t('$(account) No account $(warning)');
    case 'switching':
      return vscode.l10n.t('$(account) {0} $(sync~spin)', label);
    case 'reload-required':
      return vscode.l10n.t('$(account) {0} · reload', label);
    case 'verification-required':
      return vscode.l10n.t('$(account) {0} · verify', label);
    case 'active':
      return vscode.l10n.t('$(account) {0}', label);
    case 'conflict':
    case 'error':
    case 'mismatch':
    case 'unavailable':
      return vscode.l10n.t('$(account) {0} $(warning)', label);
  }
}

export function statusTitle(): string {
  return vscode.l10n.t('Claude Code account for this window');
}

export function statusAccountLine(label: string): string {
  return vscode.l10n.t('Account: {0}', label);
}

export function statusLine(kind: StatusKind, verifiedAgo?: string, verifiedAt?: string): string {
  switch (kind) {
    case 'no-account':
      return vscode.l10n.t('No account is selected for this window.');
    case 'no-account-conflict':
      return vscode.l10n.t(
        'No account is selected for this window, and a conflicting configuration was found. See the details below.',
      );
    case 'no-account-error':
      return vscode.l10n.t(
        'No account could be selected for this window. Run diagnostics for details.',
      );
    case 'switching':
      return vscode.l10n.t('Switching the account…');
    case 'reload-required':
      return vscode.l10n.t('Reload the window to finish applying the account.');
    case 'verification-required':
      return vscode.l10n.t(
        'Not verified yet. Verify the account to confirm which account is signed in.',
      );
    case 'active':
      if (verifiedAgo !== undefined && verifiedAt !== undefined) {
        return vscode.l10n.t('Verified {0} ({1}).', verifiedAgo, verifiedAt);
      }
      return vscode.l10n.t('Verified.');
    case 'conflict':
      return vscode.l10n.t('A conflicting configuration was found. See the details below.');
    case 'error':
      return vscode.l10n.t('The account could not be verified. Run diagnostics for details.');
    case 'mismatch':
      return vscode.l10n.t("A different account is signed in to this account's folder.");
    case 'unavailable':
      return vscode.l10n.t(
        'The account selected for this window is no longer available. Choose another account.',
      );
  }
}

export function statusSourceLine(
  source: 'manual' | 'workspace-binding' | 'default-account',
): string {
  switch (source) {
    case 'manual':
      return vscode.l10n.t('Chosen for this window.');
    case 'workspace-binding':
      return vscode.l10n.t('Assigned to this workspace.');
    case 'default-account':
      return vscode.l10n.t('Used as the default account.');
  }
}

export function statusTerminalLine(verification: TargetVerification, verifiedAgo?: string): string {
  switch (verification) {
    case 'verified':
      return verifiedAgo === undefined
        ? vscode.l10n.t('Terminals: verified.')
        : vscode.l10n.t('Terminals: verified {0}.', verifiedAgo);
    case 'unverified':
      return vscode.l10n.t('Terminals: applied, not verified yet.');
    case 'unverifiable':
      return vscode.l10n.t('Terminals: applied, cannot be verified.');
    case 'failed':
      return vscode.l10n.t('Terminals: verification failed.');
    case 'not-applied':
      return vscode.l10n.t('Terminals: not applied.');
  }
}

export type PanelLineKind =
  | 'profile-setting'
  | 'applied-by-extension'
  | 'inherited-environment'
  | 'default'
  | 'invalid'
  | 'unavailable';

export function statusPanelLine(kind: PanelLineKind, account: string): string {
  switch (kind) {
    case 'applied-by-extension':
      return vscode.l10n.t(
        'Claude Code panel: {0} (applied by Agent Workspace Manager, not verified).',
        account,
      );
    case 'profile-setting':
      return vscode.l10n.t(
        'Claude Code panel: {0} (from your user settings, not verified).',
        account,
      );
    case 'inherited-environment':
      return vscode.l10n.t(
        'Claude Code panel: {0} (inherited from the environment VS Code started with, not verified).',
        account,
      );
    case 'default':
      return vscode.l10n.t('Claude Code panel: {0} (default folder, not verified).', account);
    case 'invalid':
      return vscode.l10n.t(
        'Claude Code panel: your settings contain an unusable CLAUDE_CONFIG_DIR value, which is ignored.',
      );
    case 'unavailable':
      return vscode.l10n.t('Claude Code panel: not available in this window.');
  }
}

export function panelDefaultAccountName(): string {
  return vscode.l10n.t('default account');
}

export function statusConflictsHeading(): string {
  return vscode.l10n.t('Conflicts:');
}

export function conflictText(kind: ConflictKind, subject: string | undefined): string {
  switch (kind) {
    case 'terminal-setting-config-dir':
      return subject === undefined
        ? vscode.l10n.t(
            "A terminal setting sets CLAUDE_CONFIG_DIR. This window's terminals use the selected account instead.",
          )
        : vscode.l10n.t(
            "{0} sets CLAUDE_CONFIG_DIR. This window's terminals use the selected account instead.",
            subject,
          );
    case 'default-not-representable':
      return vscode.l10n.t(
        'VS Code was started with CLAUDE_CONFIG_DIR set, so terminals cannot use the default account.',
      );
    case 'credential-environment':
      return subject === undefined
        ? vscode.l10n.t('An environment variable overrides the sign-in of every account.')
        : vscode.l10n.t(
            'The environment variable {0} overrides the sign-in of every account.',
            subject,
          );
    case 'secure-storage-redirect':
      return vscode.l10n.t(
        'CLAUDE_SECURESTORAGE_CONFIG_DIR makes all accounts share one credential store.',
      );
    case 'panel-mismatch':
      return vscode.l10n.t(
        'The Claude Code panel uses a different account than the terminals of this window.',
      );
    case 'process-wrapper-set':
      return vscode.l10n.t(
        'claudeCode.claudeProcessWrapper is set and may start Claude Code with another account.',
      );
  }
}

export function statusIdentityLine(identity: AccountIdentity): string | undefined {
  const email = identity.email?.trim();
  const organization = identity.orgName?.trim();
  if (email && organization) return vscode.l10n.t('Signed in as {0} ({1}).', email, organization);
  if (email) return vscode.l10n.t('Signed in as {0}.', email);
  if (organization) return vscode.l10n.t('Organization: {0}.', organization);
  return undefined;
}

export function statusLinkSwitch(): string {
  return vscode.l10n.t('Switch account');
}

export function statusLinkVerify(): string {
  return vscode.l10n.t('Verify');
}

export function statusLinkDiagnostics(): string {
  return vscode.l10n.t('Run diagnostics');
}

/** One-line notice for the status bar tooltip footer (LEGAL_COMPLIANCE.md §9.1). */
export function legalOneLine(): string {
  return vscode.l10n.t(
    'Independent extension by Intshar Marketing Agency. Not affiliated with or endorsed by Anthropic or Microsoft.',
  );
}

export function statusAccessibility(kind: StatusKind, label: string, verifiedAgo?: string): string {
  switch (kind) {
    case 'no-account':
      return vscode.l10n.t('Claude Code account for this window: none selected.');
    case 'no-account-conflict':
      return vscode.l10n.t(
        'Claude Code account for this window: none selected, conflict detected.',
      );
    case 'no-account-error':
      return vscode.l10n.t('Claude Code account for this window: none selected, error.');
    case 'switching':
      return vscode.l10n.t('Claude Code account for this window: switching to {0}.', label);
    case 'reload-required':
      return vscode.l10n.t('Claude Code account for this window: {0}, reload required.', label);
    case 'verification-required':
      return vscode.l10n.t(
        'Claude Code account for this window: {0}, verification required.',
        label,
      );
    case 'active':
      return verifiedAgo === undefined
        ? vscode.l10n.t('Claude Code account for this window: {0}, verified.', label)
        : vscode.l10n.t(
            'Claude Code account for this window: {0}, verified {1}.',
            label,
            verifiedAgo,
          );
    case 'conflict':
      return vscode.l10n.t('Claude Code account for this window: {0}, conflict detected.', label);
    case 'error':
      return vscode.l10n.t('Claude Code account for this window: {0}, error.', label);
    case 'mismatch':
      return vscode.l10n.t(
        'Claude Code account for this window: {0}, a different account is signed in.',
        label,
      );
    case 'unavailable':
      return vscode.l10n.t('Claude Code account for this window: {0}, not available.', label);
  }
}
