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

import type { ErrorCode, RecoveryAction } from '../../core/errors';
import type { AccountIdentity, VerificationOutcome } from '../../domain/account';
import type { HistoryPolicyMode } from '../../domain/history';
import type { SessionHealth } from '../../domain/session';
import type { TargetVerification } from '../../domain/state-machines';
import type {
  CheckCategory,
  CheckSeverity,
  DiagnosticCheck,
} from '../../modules/diagnostics/types';
import { DEFAULT_CLEANUP_PERIOD_DAYS } from '../../modules/history/retention';
import type { ConflictKind } from '../../modules/switching/types';
import { absoluteTime, displayLocale, formatBytes, formatList } from '../commands/format';
import type { ToolId } from '../views/nodes';
import { operationName } from './commands';
import { ERROR_TEXTS } from './errors';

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

/** The recorded organization as a short label (`idSuffix`: the last characters of its id). */
export function sessionOrganizationLine(idSuffix: string): string {
  return vscode.l10n.t('Recorded under organization …{0}', idSuffix);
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
  /** Name of the check (the same for every result of its id). */
  readonly title: () => string;
  /**
   * What one result says, read from exactly the params the check produces for it (see the check's
   * definition in src/modules/diagnostics/checks). Undefined for any other shape, in particular the
   * generic result of a check that failed as a whole (severity 'error', an error code, `errno`/`reason`).
   */
  readonly detail: (check: DiagnosticCheck) => string | undefined;
  /** The item a per-item result is about (account, variable, file, folder, backup, operation). */
  readonly subject?: (check: DiagnosticCheck) => string | undefined;
}

// Param readers: a param of the wrong type counts as absent ------------------------------------------

function text(check: DiagnosticCheck, name: string): string | undefined {
  const value = check.params[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function count(check: DiagnosticCheck, name: string): number | undefined {
  const value = check.params[name];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function flag(check: DiagnosticCheck, name: string): boolean | undefined {
  const value = check.params[name];
  return typeof value === 'boolean' ? value : undefined;
}

/** Tokens of a comma-separated param ("global,workspace"). */
function tokens(check: DiagnosticCheck, name: string): string[] {
  return (text(check, name) ?? '')
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token !== '');
}

/** "A, B and C" in the display language. */
function listText(values: readonly string[]): string {
  return formatList(values, vscode.env.language);
}

/** "5 minutes ago", "3 hours ago", "2 days ago" in the display language. */
function minutesAgoText(minutes: number): string {
  if (minutes < 1) return justNow();
  const format = new Intl.RelativeTimeFormat(displayLocale(vscode.env.language), {
    numeric: 'auto',
  });
  if (minutes < 60) return format.format(-Math.round(minutes), 'minute');
  if (minutes < 48 * 60) return format.format(-Math.round(minutes / 60), 'hour');
  return format.format(-Math.round(minutes / (24 * 60)), 'day');
}

/** Localized message of an error code (undefined for codes this release does not know). */
function errorMessage(code: string | undefined): string | undefined {
  return code !== undefined && Object.hasOwn(ERROR_TEXTS, code)
    ? ERROR_TEXTS[code as ErrorCode].message()
    : undefined;
}

/** Marker the installation checks use when the CLI did not report its version. */
const UNKNOWN_VERSION = 'unknown';

/** First block of a backup id, enough to tell backups apart in a list. */
const BACKUP_ID_LENGTH = 8;

// Value vocabularies ----------------------------------------------------------------------------------

/** Where a Claude Code executable was found (ExecutableSource). */
function executableSourceText(source: string): string {
  switch (source) {
    case 'setting':
      return vscode.l10n.t('location set in the settings');
    case 'path':
      return vscode.l10n.t('PATH');
    case 'native-installer':
      return vscode.l10n.t('native installer');
    case 'homebrew':
      return vscode.l10n.t('Homebrew');
    case 'npm-global':
      return vscode.l10n.t('global npm installation');
    case 'legacy-local':
      return vscode.l10n.t('local installation');
    case 'system':
      return vscode.l10n.t('system installation');
    case 'official-extension':
      return vscode.l10n.t('Claude Code extension');
    default:
      return source;
  }
}

/** Why a CLAUDE_CONFIG_DIR value cannot be used (ConfigDirProblem). */
function configDirProblemText(problem: string | undefined): string | undefined {
  switch (problem) {
    case 'empty':
      return vscode.l10n.t('an empty value');
    case 'nul-byte':
      return vscode.l10n.t('a value with a NUL character');
    case 'tilde':
      return vscode.l10n.t('a path that starts with "~"');
    case 'relative':
      return vscode.l10n.t('a relative path');
    default:
      return undefined;
  }
}

/** Settings layers reported by the settings checks. */
function settingsScopeText(scope: string): string {
  switch (scope) {
    case 'global':
      return vscode.l10n.t('User settings');
    case 'workspace':
      return vscode.l10n.t('workspace settings');
    case 'workspaceFolder':
      return vscode.l10n.t('folder settings');
    default:
      return scope;
  }
}

/** Risks of an account folder path (AccountPathRisk). */
function pathRiskText(risk: string): string {
  switch (risk) {
    case 'non-ascii':
      return vscode.l10n.t('characters outside ASCII');
    case 'rtl-unsupported-cli':
      return vscode.l10n.t('right-to-left text that this Claude Code version shows incorrectly');
    case 'onedrive':
      return vscode.l10n.t('a OneDrive location');
    case 'unc':
      return vscode.l10n.t('a network (UNC) location');
    default:
      return risk;
  }
}

/** Characters of a workspace path that Claude Code replaces in folder names (CollisionRiskKind). */
function collisionCharactersText(kind: string): string {
  switch (kind) {
    case 'non-ascii':
      return vscode.l10n.t('characters outside ASCII');
    case 'punctuation':
      return vscode.l10n.t('punctuation');
    default:
      return kind;
  }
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

// Installation -----------------------------------------------------------------------------------------

/** ok: { source, version }; error: { candidates } (AWM-CMP-001). */
function cliFound(check: DiagnosticCheck): string | undefined {
  if (check.severity === 'ok') {
    const source = text(check, 'source');
    const version = text(check, 'version');
    if (source === undefined || version === undefined) return undefined;
    return version === UNKNOWN_VERSION
      ? vscode.l10n.t(
          'Claude Code was found (source: {0}), but its version could not be read.',
          executableSourceText(source),
        )
      : vscode.l10n.t(
          'Claude Code {0} was found (source: {1}).',
          version,
          executableSourceText(source),
        );
  }
  const candidates = count(check, 'candidates');
  if (candidates === undefined) return undefined;
  return candidates === 0
    ? vscode.l10n.t('Claude Code was not found. Install it, or set its location in the settings.')
    : vscode.l10n.t(
        'None of the Claude Code executables found ({0}) can be used. Install Claude Code, or set its location in the settings.',
        candidates,
      );
}

/** ok: { path, source, version, selection }. */
function cliSelected(check: DiagnosticCheck): string | undefined {
  const path = text(check, 'path');
  const version = text(check, 'version');
  if (path === undefined || version === undefined) return undefined;
  const shown = version === UNKNOWN_VERSION ? vscode.l10n.t('unknown') : version;
  switch (text(check, 'selection')) {
    case 'setting':
      return vscode.l10n.t(
        'Agent Workspace Manager uses {0} (version {1}), the location set in the settings.',
        path,
        shown,
      );
    case 'highest-version':
      return vscode.l10n.t(
        'Agent Workspace Manager uses {0} (version {1}), the newest version found.',
        path,
        shown,
      );
    default:
      return vscode.l10n.t('Agent Workspace Manager uses {0} (version {1}).', path, shown);
  }
}

/** { version, status, minimum, maxTested }: ok supported, info untested-newer, error too-old. */
function cliVersionSupport(check: DiagnosticCheck): string | undefined {
  const version = text(check, 'version');
  const minimum = text(check, 'minimum');
  const maxTested = text(check, 'maxTested');
  if (version === undefined || minimum === undefined || maxTested === undefined) return undefined;
  switch (text(check, 'status')) {
    case 'supported':
      return vscode.l10n.t(
        'Version {0} is supported (tested from {1} to {2}).',
        version,
        minimum,
        maxTested,
      );
    case 'untested-newer':
      return vscode.l10n.t(
        'Version {0} is newer than {1}, the newest version tested with this release. It is used, but it was not tested.',
        version,
        maxTested,
      );
    case 'too-old':
      return vscode.l10n.t(
        'Version {0} is older than {1}, the oldest supported version. Update Claude Code to verify accounts safely.',
        version,
        minimum,
      );
    default:
      return undefined;
  }
}

/** ok: { path, version }; error: { path, reason: 'not-discovered' } or { path } with the CLI's code. */
function cliSettingInvalid(check: DiagnosticCheck): string | undefined {
  const path = text(check, 'path');
  if (path === undefined) return undefined;
  if (check.severity === 'ok') {
    const version = text(check, 'version');
    return version === undefined
      ? undefined
      : vscode.l10n.t('The configured location {0} can be used (Claude Code {1}).', path, version);
  }
  return text(check, 'reason') === 'not-discovered'
    ? vscode.l10n.t(
        'The configured location {0} is not a Claude Code executable that can be used. Correct it or clear the setting.',
        path,
      )
    : vscode.l10n.t(
        'Claude Code at the configured location {0} cannot be used. Correct the setting or update Claude Code.',
        path,
      );
}

/** { selectedVersion, bundledVersion, bundledSource, skew }: ok none, info patch, warning minor/major. */
function cliVersionSkew(check: DiagnosticCheck): string | undefined {
  const selected = text(check, 'selectedVersion');
  const bundled = text(check, 'bundledVersion');
  if (selected === undefined || bundled === undefined) return undefined;
  const fromExtension =
    text(check, 'bundledSource') === 'extension'
      ? vscode.l10n.t(
          'The bundled version was taken from the version of the Claude Code extension.',
        )
      : '';
  switch (text(check, 'skew')) {
    case 'none':
      return joinSentences([
        vscode.l10n.t(
          'The selected Claude Code and the one bundled with the Claude Code extension have the same version ({0}).',
          selected,
        ),
        fromExtension,
      ]);
    case 'patch':
      return joinSentences([
        vscode.l10n.t(
          'The selected Claude Code ({0}) and the one bundled with the Claude Code extension ({1}) differ only in the patch version.',
          selected,
          bundled,
        ),
        fromExtension,
      ]);
    case 'minor':
    case 'major':
      return joinSentences([
        vscode.l10n.t(
          'The selected Claude Code ({0}) and the one bundled with the Claude Code extension ({1}) differ. Terminals and the panel may write different records into the same account folders.',
          selected,
          bundled,
        ),
        fromExtension,
      ]);
    default:
      return undefined;
  }
}

/** { count, usable, failed, candidates? } ("<path> (<source>, <version or error>); ..."). */
function cliCandidates(check: DiagnosticCheck): string | undefined {
  const total = count(check, 'count');
  const usable = count(check, 'usable');
  const failed = count(check, 'failed');
  if (total === undefined || usable === undefined || failed === undefined) return undefined;
  if (total === 0) return vscode.l10n.t('No Claude Code installation was found.');
  const list = text(check, 'candidates');
  return joinSentences([
    failed === 0
      ? vscode.l10n.t('Claude Code installations found: {0}. All of them can be used.', total)
      : vscode.l10n.t(
          'Claude Code installations found: {0}. Usable: {1}. Not usable: {2}.',
          total,
          usable,
          failed,
        ),
    list === undefined ? '' : vscode.l10n.t('Found: {0}.', list),
  ]);
}

// Compatibility ----------------------------------------------------------------------------------------

/** { installed: false } (AWM-CMP-003) or { installed: true, version?, versionStatus, maxTested }. */
function officialInstalled(check: DiagnosticCheck): string | undefined {
  const installed = flag(check, 'installed');
  if (installed === false) {
    return vscode.l10n.t(
      'The Claude Code extension is not installed. Accounts still work in terminals.',
    );
  }
  if (installed !== true) return undefined;
  const version = text(check, 'version');
  const maxTested = text(check, 'maxTested');
  switch (text(check, 'versionStatus')) {
    case 'unknown':
      return vscode.l10n.t(
        'The Claude Code extension is installed, but its version could not be read.',
      );
    case 'supported':
      return version === undefined
        ? undefined
        : vscode.l10n.t(
            'The Claude Code extension {0} is installed and was tested with this release.',
            version,
          );
    case 'too-old':
      return version === undefined
        ? undefined
        : vscode.l10n.t(
            'The Claude Code extension {0} is installed. It is too old to change the panel account.',
            version,
          );
    case 'untested-newer':
      return version === undefined || maxTested === undefined
        ? undefined
        : vscode.l10n.t(
            'The Claude Code extension {0} is newer than {1}, the newest version tested with this release.',
            version,
            maxTested,
          );
    default:
      return undefined;
  }
}

/** { version?, minimum }: ok, or warning (AWM-CMP-006 too old, AWM-CMP-004 version unknown). */
function officialPanelSwitch(check: DiagnosticCheck): string | undefined {
  const minimum = text(check, 'minimum');
  if (minimum === undefined) return undefined;
  const version = text(check, 'version');
  if (check.severity === 'ok') {
    return version === undefined
      ? undefined
      : vscode.l10n.t(
          'The Claude Code extension {0} can use the account you choose for the panel.',
          version,
        );
  }
  return version === undefined
    ? vscode.l10n.t(
        'The version of the Claude Code extension could not be read, so the panel account cannot be changed. Version {0} or later is needed.',
        minimum,
      )
    : vscode.l10n.t(
        'The Claude Code extension {0} cannot change the panel account. Update it to {1} or later.',
        version,
        minimum,
      );
}

/** { setting } when unset; { setting, scopes } when set (warning with User settings, else info). */
function officialProcessWrapper(check: DiagnosticCheck): string | undefined {
  const setting = text(check, 'setting');
  if (setting === undefined) return undefined;
  if (check.severity === 'ok') return vscode.l10n.t('{0} is not set.', setting);
  const scopes = tokens(check, 'scopes');
  if (scopes.length === 0) return undefined;
  return scopes.includes('global')
    ? vscode.l10n.t(
        '{0} is set in your User settings. It intercepts every launch of the Claude Code extension and may start Claude Code with another account than the one you chose.',
        setting,
      )
    : vscode.l10n.t(
        '{0} is set only in the {1}, where VS Code does not apply it. Remove it there to avoid confusion.',
        setting,
        listText(scopes.map(settingsScopeText)),
      );
}

// Environment ------------------------------------------------------------------------------------------

/** { appName, reason?, remoteName? }: reason fork-untested (info), non-file-workspace, web, remote. */
function envSupported(check: DiagnosticCheck): string | undefined {
  const appName = text(check, 'appName');
  if (appName === undefined) return undefined;
  switch (text(check, 'reason')) {
    case undefined:
      return check.severity === 'ok'
        ? vscode.l10n.t('{0} in a local desktop window is supported.', appName)
        : undefined;
    case 'fork-untested':
      return vscode.l10n.t(
        '{0} is based on VS Code but was not tested with this release. Most features should work.',
        appName,
      );
    case 'non-file-workspace':
      return vscode.l10n.t(
        'Some folders of this workspace are not on the local file system. Agent Workspace Manager works with local folders only.',
      );
    case 'web':
      return vscode.l10n.t(
        'VS Code for the Web is not supported. Agent Workspace Manager needs a local desktop window.',
      );
    case 'remote': {
      const remote = text(check, 'remoteName');
      return remote === undefined
        ? undefined
        : vscode.l10n.t(
            'Remote windows ({0}) are not supported. Agent Workspace Manager works in local desktop windows only.',
            remote,
          );
    }
    default:
      return undefined;
  }
}

/** { variable } when unset; { variable, valid: true } inherited; { variable, valid: false, problem? }. */
function envInheritedConfigDir(check: DiagnosticCheck): string | undefined {
  const variable = text(check, 'variable');
  if (variable === undefined) return undefined;
  if (check.severity === 'ok')
    return vscode.l10n.t('VS Code was not started with {0} set.', variable);
  const valid = flag(check, 'valid');
  if (valid === true) {
    return vscode.l10n.t(
      'VS Code was started with {0} set. Terminals of this window cannot use the default account, and the Claude Code panel may use that folder.',
      variable,
    );
  }
  if (valid !== false) return undefined;
  const problem = configDirProblemText(text(check, 'problem'));
  return problem === undefined
    ? vscode.l10n.t(
        'VS Code was started with an unusable {0} value. Claude Code cannot use it as an account folder.',
        variable,
      )
    : vscode.l10n.t(
        'VS Code was started with {0} set to {1}. Claude Code cannot use it as an account folder.',
        variable,
        problem,
      );
}

/** ok: { count: 0 }; one warning per variable: { variable, kind: 'credential' | 'provider' }. */
function envCredentialOverride(check: DiagnosticCheck): string | undefined {
  if (check.severity === 'ok') {
    return count(check, 'count') === 0
      ? vscode.l10n.t('No environment variable overrides the sign-in of the accounts.')
      : undefined;
  }
  const variable = text(check, 'variable');
  if (variable === undefined) return undefined;
  switch (text(check, 'kind')) {
    case 'credential':
      return vscode.l10n.t(
        '{0} is set in the environment. Claude Code uses it instead of the sign-in of every account folder.',
        variable,
      );
    case 'provider':
      return vscode.l10n.t(
        '{0} is set in the environment. Claude Code then uses another provider instead of the sign-in of the account folders.',
        variable,
      );
    default:
      return undefined;
  }
}

/** { variable } when unset; { variable, empty } when set. */
function envSecureStorageRedirect(check: DiagnosticCheck): string | undefined {
  const variable = text(check, 'variable');
  if (variable === undefined) return undefined;
  if (check.severity === 'ok') return vscode.l10n.t('{0} is not set.', variable);
  const empty = flag(check, 'empty');
  if (empty === undefined) return undefined;
  return empty
    ? vscode.l10n.t(
        '{0} is set to an empty value, which still makes all accounts share one credential store. Remove it to keep the accounts apart.',
        variable,
      )
    : vscode.l10n.t(
        '{0} is set, so all accounts share one credential store. Remove it to keep the accounts apart.',
        variable,
      );
}

/** { variable }: ok when unset, warning when set. */
function envProjectDirOverride(check: DiagnosticCheck): string | undefined {
  const variable = text(check, 'variable');
  if (variable === undefined) return undefined;
  return check.severity === 'ok'
    ? vscode.l10n.t('{0} is not set.', variable)
    : vscode.l10n.t(
        '{0} is set. Claude Code stores every conversation in one fixed project folder, so conversations may not be listed for their workspace.',
        variable,
      );
}

/** { variable }: ok when unset, info when set. */
function envSubprocessScrub(check: DiagnosticCheck): string | undefined {
  const variable = text(check, 'variable');
  if (variable === undefined) return undefined;
  return check.severity === 'ok'
    ? vscode.l10n.t('{0} is not set.', variable)
    : vscode.l10n.t(
        '{0} is set. Hooks and scripts that Claude Code runs do not receive CLAUDE_CONFIG_DIR, so they may use the default account.',
        variable,
      );
}

/** One warning per matching file: { file }; ok: { scanned, skipped }. */
function shellExportsConfigDir(check: DiagnosticCheck): string | undefined {
  if (check.severity !== 'ok') {
    return text(check, 'file') === undefined
      ? undefined
      : vscode.l10n.t(
          'This startup file sets CLAUDE_CONFIG_DIR. It can override the account of terminals in every window.',
        );
  }
  const scanned = count(check, 'scanned');
  const skipped = count(check, 'skipped');
  if (scanned === undefined || skipped === undefined) return undefined;
  if (skipped > 0) {
    return vscode.l10n.t(
      'None of the shell startup files checked sets CLAUDE_CONFIG_DIR (files checked: {0}). Files that could not be read or were too large: {1}.',
      scanned,
      skipped,
    );
  }
  return scanned === 0
    ? vscode.l10n.t('No shell startup file was found.')
    : vscode.l10n.t('No shell startup file sets CLAUDE_CONFIG_DIR (files checked: {0}).', scanned);
}

// Accounts (per-account results carry { accountId, account }) ------------------------------------------

/** { kind, path, exists? }: ok, info (default folder not created yet), error with the folder's code. */
function accountDirectory(check: DiagnosticCheck): string | undefined {
  const path = text(check, 'path');
  if (path === undefined) return undefined;
  if (check.severity === 'ok') return vscode.l10n.t('The folder {0} exists.', path);
  if (check.severity === 'info') {
    return flag(check, 'exists') === false
      ? vscode.l10n.t(
          'The default folder {0} does not exist yet. Claude Code creates it when it is used for the first time.',
          path,
        )
      : undefined;
  }
  switch (check.errorCode) {
    case 'AWM-CFG-001':
      return vscode.l10n.t(
        'The folder {0} does not exist. Restore it, or remove the account from Agent Workspace Manager.',
        path,
      );
    case 'AWM-CFG-002':
      return vscode.l10n.t('{0} exists, but it is not a folder.', path);
    case undefined:
      return undefined;
    default:
      return joinSentences([
        vscode.l10n.t('The folder {0} could not be checked.', path),
        errorMessage(check.errorCode) ?? '',
      ]);
  }
}

/** { mode } (octal permission bits): ok without group/other bits, warning otherwise. */
function accountPermissions(check: DiagnosticCheck): string | undefined {
  const mode = text(check, 'mode');
  if (mode === undefined) return undefined;
  return check.severity === 'ok'
    ? vscode.l10n.t('Only you can open the folder (permissions {0}).', mode)
    : vscode.l10n.t(
        'Other users can open the folder (permissions {0}). Restrict it to your user.',
        mode,
      );
}

/** { outcome: 'never' } or { outcome, at?, ageMinutes?, cliVersion?, stale? } of the newest record. */
function accountLastVerification(check: DiagnosticCheck): string | undefined {
  const outcome = text(check, 'outcome');
  if (outcome === 'never') {
    return vscode.l10n.t(
      'The account was never verified. Verify it to confirm which account is signed in.',
    );
  }
  if (outcome === 'unknown') {
    return vscode.l10n.t(
      'The result of the last verification is not recognized. Verify the account again.',
    );
  }
  if (!isOutcome(outcome)) return undefined;
  const age = count(check, 'ageMinutes');
  if (flag(check, 'stale') === true) {
    return age === undefined
      ? vscode.l10n.t(
          'Signed in at the last verification, but its time is unknown. Verify the account again.',
        )
      : vscode.l10n.t(
          'Signed in at the last verification, {0}. That is longer ago than the configured maximum age, so verify the account again.',
          minutesAgoText(age),
        );
  }
  return age === undefined
    ? vscode.l10n.t('Result of the last verification: {0}.', verificationOutcomeText(outcome))
    : vscode.l10n.t(
        'Result of the last verification, {0}: {1}.',
        minutesAgoText(age),
        verificationOutcomeText(outcome),
      );
}

/** Fresh `auth status`: { outcome, at, ageMinutes, cliVersion? }, or { skipped: true } with the reason code. */
function accountVerification(check: DiagnosticCheck): string | undefined {
  if (flag(check, 'skipped') === true) {
    switch (check.errorCode) {
      case 'AWM-CMP-001':
        return vscode.l10n.t('Not verified: Claude Code was not found.');
      case 'AWM-CMP-002':
        return vscode.l10n.t(
          'Not verified: the selected Claude Code is too old to check the sign-in safely. Update Claude Code.',
        );
      default:
        return vscode.l10n.t('Not verified: Claude Code cannot check the sign-in.');
    }
  }
  const outcome = text(check, 'outcome');
  if (outcome === 'unknown') {
    return vscode.l10n.t('The verification returned a result that is not recognized.');
  }
  return isOutcome(outcome)
    ? vscode.l10n.t('Verified now: {0}.', verificationOutcomeText(outcome))
    : undefined;
}

/** ok: { accounts: <number compared> }; warning: { reason, accounts: "<labels>", accountIds }. */
function accountDuplicate(check: DiagnosticCheck): string | undefined {
  if (check.severity === 'ok') {
    const compared = count(check, 'accounts');
    if (compared === undefined) return undefined;
    return compared < 2
      ? vscode.l10n.t('There are fewer than two accounts, so none can share a folder or a sign-in.')
      : vscode.l10n.t(
          'No two accounts share a folder or a sign-in (accounts compared: {0}).',
          compared,
        );
  }
  const labels = text(check, 'accounts');
  if (labels === undefined) return undefined;
  switch (text(check, 'reason')) {
    case 'same-folder':
      return vscode.l10n.t(
        'These accounts use the same folder: {0}. Keep one of them and remove the others from Agent Workspace Manager.',
        labels,
      );
    case 'same-identity':
      return vscode.l10n.t(
        'These accounts are signed in with the same e-mail address and organization: {0}.',
        labels,
      );
    default:
      return undefined;
  }
}

/** ok without risks; info/warning: { path, risks: "non-ascii,rtl-unsupported-cli,onedrive,unc" }. */
function accountPathRisk(check: DiagnosticCheck): string | undefined {
  if (check.severity === 'ok') return vscode.l10n.t('The folder path is safe to use.');
  const path = text(check, 'path');
  const risks = tokens(check, 'risks');
  if (path === undefined || risks.length === 0) return undefined;
  return vscode.l10n.t(
    'The folder path {0} has {1}. Claude Code may not handle it well; consider a simpler local path.',
    path,
    listText(risks.map(pathRiskText)),
  );
}

// Settings ---------------------------------------------------------------------------------------------

/** ok: { setting, configured }; warning: { setting, problem: 'not-a-list' | ConfigDirProblem }. */
function settingsPanelConfigDirInvalid(check: DiagnosticCheck): string | undefined {
  const setting = text(check, 'setting');
  if (setting === undefined) return undefined;
  if (check.severity === 'ok') {
    const configured = flag(check, 'configured');
    if (configured === undefined) return undefined;
    return configured
      ? vscode.l10n.t(
          '{0} sets a usable CLAUDE_CONFIG_DIR value for the Claude Code panel.',
          setting,
        )
      : vscode.l10n.t(
          '{0} sets no CLAUDE_CONFIG_DIR, so the Claude Code panel uses the default account.',
          setting,
        );
  }
  const problem = text(check, 'problem');
  if (problem === 'not-a-list') {
    return vscode.l10n.t(
      '{0} is not a list of variables. The Claude Code extension ignores it.',
      setting,
    );
  }
  const value = configDirProblemText(problem);
  return value === undefined
    ? undefined
    : vscode.l10n.t(
        '{0} sets CLAUDE_CONFIG_DIR to {1}. The Claude Code extension ignores this value and uses the default account.',
        setting,
        value,
      );
}

/** ok: { setting }; warning: { setting, scopes }. */
function settingsTerminalEnvConfigDir(check: DiagnosticCheck): string | undefined {
  const setting = text(check, 'setting');
  if (setting === undefined) return undefined;
  if (check.severity === 'ok') return vscode.l10n.t('{0} does not set CLAUDE_CONFIG_DIR.', setting);
  const scopes = tokens(check, 'scopes');
  if (scopes.length === 0) return undefined;
  return vscode.l10n.t(
    "{0} sets CLAUDE_CONFIG_DIR in the {1}. It competes with the account of this window's terminals, which can be confusing.",
    setting,
    listText(scopes.map(settingsScopeText)),
  );
}

// Workspace --------------------------------------------------------------------------------------------

/** { status, ... } of the binding resolution: bound, unbound, account-unavailable, possibly-moved, not-bindable. */
function workspaceBinding(check: DiagnosticCheck): string | undefined {
  switch (text(check, 'status')) {
    case 'bound': {
      const account = text(check, 'account');
      if (text(check, 'via') === 'worktree') {
        return account === undefined
          ? vscode.l10n.t(
              'This workspace uses the account assigned to another worktree of its repository.',
            )
          : vscode.l10n.t(
              'This workspace uses {0}, the account assigned to another worktree of its repository.',
              account,
            );
      }
      return account === undefined
        ? vscode.l10n.t('This workspace has an assigned account.')
        : vscode.l10n.t('This workspace is assigned to {0}.', account);
    }
    case 'unbound':
      return vscode.l10n.t('This workspace has no assigned account.');
    case 'account-unavailable':
      return vscode.l10n.t(
        'The account assigned to this workspace is not available. Choose another account.',
      );
    case 'possibly-moved': {
      const candidates = count(check, 'candidates');
      return candidates === undefined
        ? undefined
        : vscode.l10n.t(
            'This folder looks like a moved or renamed workspace that had an assigned account (matching assignments: {0}). Relink it to keep its account.',
            candidates,
          );
    }
    case 'not-bindable':
      return notBindableText(text(check, 'reason'));
    default:
      return undefined;
  }
}

function notBindableText(reason: string | undefined): string | undefined {
  switch (reason) {
    case 'empty-window':
      return vscode.l10n.t('No folder is open, so no account can be assigned.');
    case 'untitled-multi-root':
      return vscode.l10n.t('Save the workspace to assign an account to it.');
    case 'non-file':
      return vscode.l10n.t(
        'Only workspaces on the local file system can have an assigned account.',
      );
    default:
      return undefined;
  }
}

/** Per folder: { folder, characters?, sharedWith? }: ok, info (risky characters), warning (shared). */
function workspacePathCollision(check: DiagnosticCheck): string | undefined {
  if (check.severity === 'error' || text(check, 'folder') === undefined) return undefined;
  const sharedWith = count(check, 'sharedWith');
  const characters = tokens(check, 'characters');
  if (sharedWith !== undefined && sharedWith > 0) {
    return vscode.l10n.t(
      'Other assigned workspaces store their conversations in the same Claude Code folder as this one: {0}. Their sessions can appear here.',
      sharedWith,
    );
  }
  if (characters.length > 0) {
    return vscode.l10n.t(
      "The path contains {0}. Claude Code replaces such characters in its folder names, so other folders could share this workspace's conversations.",
      listText(characters.map(collisionCharactersText)),
    );
  }
  return sharedWith === undefined
    ? vscode.l10n.t(
        'The path contains no characters that Claude Code replaces in its folder names.',
      )
    : vscode.l10n.t(
        'No other assigned workspace shares the conversation folder of this workspace.',
      );
}

/** { count } of other live windows showing this workspace. */
function workspaceOtherWindows(check: DiagnosticCheck): string | undefined {
  const windows = count(check, 'count');
  if (windows === undefined) return undefined;
  return windows === 0
    ? vscode.l10n.t('No other window shows this workspace.')
    : vscode.l10n.t(
        'Other windows showing this workspace: {0}. They use the same assigned account and the same panel account of the VS Code profile.',
        windows,
      );
}

// History ----------------------------------------------------------------------------------------------

/** { mode } (isolated) or { mode, accounts? } (per-project, global). */
function historyPolicy(check: DiagnosticCheck): string | undefined {
  const accounts = count(check, 'accounts');
  switch (text(check, 'mode')) {
    case 'isolated':
      return vscode.l10n.t('Isolated: each account sees only its own conversations.');
    case 'per-project':
      return accounts === undefined
        ? vscode.l10n.t(
            "Shared for this project: the selected accounts see each other's conversations of this workspace.",
          )
        : vscode.l10n.t(
            "Shared for this project: {0} accounts see each other's conversations of this workspace.",
            accounts,
          );
    case 'global':
      return accounts === undefined
        ? vscode.l10n.t(
            "Shared for all projects: the selected accounts see each other's conversations everywhere.",
          )
        : vscode.l10n.t(
            "Shared for all projects: {0} accounts see each other's conversations everywhere.",
            accounts,
          );
    default:
      return undefined;
  }
}

/** { days?, assumedDefault, warning?: 'short' | 'unreadable' } (RetentionInfo of the account). */
function historyRetention(check: DiagnosticCheck): string | undefined {
  const assumedDefault = flag(check, 'assumedDefault');
  if (assumedDefault === undefined) return undefined;
  const warning = text(check, 'warning');
  if (warning === 'unreadable') {
    return vscode.l10n.t(
      "The retention setting could not be read, so Claude Code's default of {0} days is assumed.",
      DEFAULT_CLEANUP_PERIOD_DAYS,
    );
  }
  const short = warning === 'short';
  if (assumedDefault) {
    return short
      ? vscode.l10n.t(
          "Conversations are kept for {0} days, Claude Code's default. Claude Code deletes older conversations automatically.",
          DEFAULT_CLEANUP_PERIOD_DAYS,
        )
      : vscode.l10n.t(
          "Conversations are kept for {0} days, Claude Code's default.",
          DEFAULT_CLEANUP_PERIOD_DAYS,
        );
  }
  const days = count(check, 'days');
  if (days === undefined) return undefined;
  return short
    ? vscode.l10n.t(
        'Conversations are kept for only {0} days. Claude Code deletes older conversations automatically.',
        days,
      )
    : vscode.l10n.t('Conversations are kept for {0} days.', days);
}

/**
 * { accountSource, scanned, links, unreadable?, truncated? } or { accountSource, problem } for the
 * `projects/` folder of the account this window uses without a manual choice.
 */
function historyLinkAnomalies(check: DiagnosticCheck): string | undefined {
  if (text(check, 'accountSource') === undefined) return undefined;
  const problem = text(check, 'problem');
  if (problem === 'projects-folder-is-link') {
    return vscode.l10n.t(
      'The projects folder of the account is a link. Claude Code refuses or skips linked conversation folders.',
    );
  }
  if (problem === 'projects-not-a-folder') {
    return vscode.l10n.t(
      'The projects entry of the account is not a folder, so its conversations cannot be listed.',
    );
  }
  const scanned = count(check, 'scanned');
  const links = count(check, 'links');
  if (problem !== undefined || scanned === undefined || links === undefined) return undefined;
  const unreadable = count(check, 'unreadable');
  return joinSentences([
    linkScanText(scanned, links),
    unreadable === undefined
      ? ''
      : vscode.l10n.t('Folders that could not be checked: {0}.', unreadable),
    flag(check, 'truncated') === true
      ? vscode.l10n.t('Only the first {0} folders were checked.', scanned)
      : '',
  ]);
}

function linkScanText(scanned: number, links: number): string {
  if (links > 0) {
    return vscode.l10n.t(
      'Conversation folders that are links: {0} of {1}. Claude Code skips them, and Agent Workspace Manager never follows them.',
      links,
      scanned,
    );
  }
  return scanned === 0
    ? vscode.l10n.t('The account has no conversation folders yet.')
    : vscode.l10n.t('Conversation folders checked: {0}. None of them is a link.', scanned);
}

// Backups and recovery ---------------------------------------------------------------------------------

/**
 * ok: { verified }; per problem: { backupId, manifestValid, missing, mismatched } (AWM-BAK-002) or
 * { backupId, state: 'incomplete' } (info).
 */
function backupsIntegrity(check: DiagnosticCheck): string | undefined {
  if (check.severity === 'ok') {
    const verified = count(check, 'verified');
    if (verified === undefined) return undefined;
    return verified === 0
      ? vscode.l10n.t('There are no backups to verify.')
      : vscode.l10n.t('Backups verified without problems: {0}.', verified);
  }
  if (text(check, 'backupId') === undefined) return undefined;
  if (text(check, 'state') === 'incomplete') {
    return vscode.l10n.t(
      'This backup is incomplete: it is still being written, or writing it was interrupted.',
    );
  }
  const manifestValid = flag(check, 'manifestValid');
  if (manifestValid === false) {
    return vscode.l10n.t(
      'The manifest of this backup cannot be read, so the backup cannot be verified or restored.',
    );
  }
  const missing = count(check, 'missing');
  const mismatched = count(check, 'mismatched');
  if (manifestValid !== true || missing === undefined || mismatched === undefined) return undefined;
  return vscode.l10n.t(
    'This backup is damaged. Missing files: {0}. Changed files: {1}.',
    missing,
    mismatched,
  );
}

/** { total, automatic, manual, totalBytes, maxAutomatic }: info when automatic > maxAutomatic. */
function backupsCount(check: DiagnosticCheck): string | undefined {
  const total = count(check, 'total');
  const automatic = count(check, 'automatic');
  const manual = count(check, 'manual');
  const totalBytes = count(check, 'totalBytes');
  const maxAutomatic = count(check, 'maxAutomatic');
  if (
    total === undefined ||
    automatic === undefined ||
    manual === undefined ||
    totalBytes === undefined ||
    maxAutomatic === undefined
  ) {
    return undefined;
  }
  if (check.severity !== 'ok') {
    return vscode.l10n.t(
      'Automatic backups: {0}, more than the configured maximum of {1}. The oldest ones are removed at the next clean-up; the manual backups ({2}) are never removed automatically.',
      automatic,
      maxAutomatic,
      manual,
    );
  }
  return total === 0
    ? vscode.l10n.t('There are no backups yet.')
    : vscode.l10n.t(
        'Backups kept: {0} (automatic: {1}, manual: {2}), {3} in total.',
        total,
        automatic,
        manual,
        formatBytes(totalBytes, vscode.env.language),
      );
}

/** ok: { count: 0 }; per journal: { journalId, operation, status, createdAt, stepsDone, steps }. */
function recoveryIncomplete(check: DiagnosticCheck): string | undefined {
  if (check.severity === 'ok') {
    return count(check, 'count') === 0 ? vscode.l10n.t('No operation was interrupted.') : undefined;
  }
  const status = text(check, 'status');
  const createdAt = text(check, 'createdAt');
  const done = count(check, 'stepsDone');
  const steps = count(check, 'steps');
  if (
    status === undefined ||
    createdAt === undefined ||
    done === undefined ||
    steps === undefined
  ) {
    return undefined;
  }
  const started = absoluteTime(createdAt, vscode.env.language) ?? createdAt;
  return status === 'rolling-back'
    ? vscode.l10n.t(
        'This operation (started {0}) was interrupted while it was being rolled back. Steps still to undo: {1} of {2}. Recover it to finish the rollback.',
        started,
        done,
        steps,
      )
    : vscode.l10n.t(
        'This operation (started {0}) was interrupted. Steps completed: {1} of {2}. Recover it to undo the completed steps.',
        started,
        done,
        steps,
      );
}

// Subjects of per-item results -------------------------------------------------------------------------

function accountSubject(check: DiagnosticCheck): string | undefined {
  return text(check, 'account');
}

function backupSubject(check: DiagnosticCheck): string | undefined {
  const id = text(check, 'backupId');
  return id === undefined ? undefined : vscode.l10n.t('backup {0}', id.slice(0, BACKUP_ID_LENGTH));
}

function operationSubject(check: DiagnosticCheck): string | undefined {
  const operation = text(check, 'operation');
  return operation === undefined ? undefined : (operationName(operation) ?? operation);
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
      subject: (check) => text(check, 'variable'),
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
    {
      title: () => vscode.l10n.t('Shell startup files'),
      detail: shellExportsConfigDir,
      subject: (check) => text(check, 'file'),
    },
  ],
  [
    'account.directory',
    {
      title: () => vscode.l10n.t('Account folder'),
      detail: accountDirectory,
      subject: accountSubject,
    },
  ],
  [
    'account.permissions',
    {
      title: () => vscode.l10n.t('Account folder permissions'),
      detail: accountPermissions,
      subject: accountSubject,
    },
  ],
  [
    'account.last-verification',
    {
      title: () => vscode.l10n.t('Last verification'),
      detail: accountLastVerification,
      subject: accountSubject,
    },
  ],
  [
    'account.verification',
    {
      title: () => vscode.l10n.t('Account sign-in'),
      detail: accountVerification,
      subject: accountSubject,
    },
  ],
  [
    'account.duplicate',
    { title: () => vscode.l10n.t('Duplicate accounts'), detail: accountDuplicate },
  ],
  [
    'account.path-risk',
    {
      title: () => vscode.l10n.t('Account folder path'),
      detail: accountPathRisk,
      subject: accountSubject,
    },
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
    {
      title: () => vscode.l10n.t('Similar folder names'),
      detail: workspacePathCollision,
      subject: (check) => text(check, 'folder'),
    },
  ],
  [
    'workspace.other-windows',
    { title: () => vscode.l10n.t('Other windows'), detail: workspaceOtherWindows },
  ],
  ['history.policy', { title: () => vscode.l10n.t('History policy'), detail: historyPolicy }],
  [
    'history.retention',
    {
      title: () => vscode.l10n.t('History retention'),
      detail: historyRetention,
      subject: accountSubject,
    },
  ],
  [
    'history.link-anomalies',
    {
      title: () => vscode.l10n.t('Linked session folders'),
      detail: historyLinkAnomalies,
      subject: accountSubject,
    },
  ],
  [
    'backups.integrity',
    {
      title: () => vscode.l10n.t('Backup integrity'),
      detail: backupsIntegrity,
      subject: backupSubject,
    },
  ],
  ['backups.count', { title: () => vscode.l10n.t('Backups'), detail: backupsCount }],
  [
    'recovery.incomplete-transactions',
    {
      title: () => vscode.l10n.t('Interrupted operations'),
      detail: recoveryIncomplete,
      subject: operationSubject,
    },
  ],
]);

/** Ids of the checks described by {@link describeCheck} (every id of DIAGNOSTIC_CHECKS). */
export const DESCRIBED_CHECK_IDS: readonly string[] = [...DESCRIBERS.keys()];

/** Detail of a check that failed as a whole: severity 'error' with the error's localized message. */
function failedCheckText(check: DiagnosticCheck): string | undefined {
  if (check.severity !== 'error') return undefined;
  return joinSentences([
    vscode.l10n.t('The check could not be completed.'),
    errorMessage(check.errorCode) ?? '',
  ]);
}

/**
 * Localized title and detail of a diagnostic check, shared by the Diagnostics view and exported reports
 * (`ReportExportOptions.describe`). The title names the check, plus the item a per-item result is about
 * ("Account folder: Client A"); the detail says what the result means, read from exactly the params the
 * check produces for that result. A check that failed as a whole is described as such, with its error.
 * Unknown ids (a newer module) get a generic title naming the id and, if any, their error's message.
 */
export function describeCheck(check: DiagnosticCheck): CheckDescription {
  const describer = DESCRIBERS.get(check.id);
  if (describer === undefined) {
    const problem = errorMessage(check.errorCode);
    const generic = vscode.l10n.t('Check {0}', check.id);
    return problem === undefined ? { title: generic } : { title: generic, detail: problem };
  }
  const subject = describer.subject?.(check);
  const title =
    subject === undefined
      ? describer.title()
      : vscode.l10n.t('{0}: {1}', describer.title(), subject);
  const detail = describer.detail(check) ?? failedCheckText(check);
  return detail === undefined ? { title } : { title, detail };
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
