/**
 * Turns anything thrown by a command into ONE localized notification (UX_GUIDELINES.md §2, FR-DIA-03):
 * message + likely cause + resolution + error code, a "Show Details" button (opens the logs) and the
 * recovery action named by the error definition. Stack traces and raw messages are never shown; the
 * error is written to the redacting logger instead. Cancellations by the user are silent.
 */
import * as vscode from 'vscode';
import {
  errnoOf,
  isAwmError,
  toAwmError,
  type AwmError,
  type RecoveryAction,
} from '../../core/errors';
import type { Logger } from '../../core/logger';
import { isUuid } from '../../shared/clock';
import { COMMANDS, SETTINGS } from '../../shared/ids';
import { RECOVERY_LABELS, errorMessages } from '../messages/errors';

/** Built-in workbench commands used as recovery actions (present since VS Code 1.94). */
export const WORKBENCH_COMMANDS = {
  reloadWindow: 'workbench.action.reloadWindow',
  manageTrust: 'workbench.trust.manage',
  openSettings: 'workbench.action.openSettings',
  openWalkthrough: 'workbench.action.openWalkthrough',
  revealFileInOS: 'revealFileInOS',
  openFolder: 'vscode.openFolder',
} as const;

export interface CommandInvocation {
  readonly command: string;
  readonly args: readonly unknown[];
}

/** The command a recovery button runs. Account-specific actions target the account named by the error. */
export function recoveryCommand(action: RecoveryAction, error: AwmError): CommandInvocation {
  switch (action) {
    case 'verifyAccount':
      return { command: COMMANDS.accountsVerify, args: accountArgs(error) };
    case 'loginAccount':
    case 'reconnectAccount':
      return { command: COMMANDS.accountsSignIn, args: accountArgs(error) };
    case 'chooseAccount':
      return { command: COMMANDS.switchAccount, args: [] };
    case 'openSettings':
      return { command: COMMANDS.openSettings, args: [] };
    case 'installClaude':
      return { command: COMMANDS.openSettings, args: [{ setting: SETTINGS.claudeExecutablePath }] };
    case 'runDiagnostics':
      return { command: COMMANDS.diagnosticsRun, args: [] };
    case 'recoverOperations':
      return { command: COMMANDS.recoveryRecover, args: [] };
    case 'restoreBackup':
      return { command: COMMANDS.backupRestore, args: [] };
    case 'reloadWindow':
      return { command: WORKBENCH_COMMANDS.reloadWindow, args: [] };
    case 'trustWorkspace':
      return { command: WORKBENCH_COMMANDS.manageTrust, args: [] };
    case 'relinkWorkspace':
      return { command: COMMANDS.workspacesRelink, args: [] };
    case 'showLogs':
      return { command: COMMANDS.showLogs, args: [] };
  }
}

/** An account node for the account named by the error (ids only; the command re-resolves it). */
function accountArgs(error: AwmError): readonly unknown[] {
  const id = error.params.accountId ?? error.details.accountId;
  return typeof id === 'string' && isUuid(id) ? [{ kind: 'account', accountId: id }] : [];
}

/** VS Code's CancellationError is named "Canceled"; AWM-AUTH-003 is a sign-in the user cancelled. */
export function isUserCancellation(error: unknown): boolean {
  if (isAwmError(error)) return error.code === 'AWM-AUTH-003';
  return error instanceof Error && error.name === 'Canceled';
}

/** Degraded states and refusals are warnings; failures are errors. */
export function notificationLevel(error: AwmError): 'warning' | 'error' {
  switch (error.code) {
    case 'AWM-PERM-002':
    case 'AWM-CMP-005':
    case 'AWM-CMP-006':
      return 'warning';
    default:
      return error.category === 'validation' || error.category === 'concurrency'
        ? 'warning'
        : 'error';
  }
}

export interface PresentErrorContext {
  readonly logger: Logger;
}

/**
 * Logs the error and shows it. Never throws: a failure while presenting is logged only. Resolves after the
 * chosen button's command was started (or the notification was dismissed).
 */
export async function presentError(
  error: unknown,
  services: PresentErrorContext,
  source?: string,
): Promise<void> {
  if (isUserCancellation(error)) {
    services.logger.debug('Operation cancelled by the user', { source });
    return;
  }
  const awmError = toAwmError(error);
  services.logger.error('Operation failed', awmError, { source });
  if (awmError.cause !== undefined && !isAwmError(awmError.cause)) {
    services.logger.debug('Underlying error of the failed operation', {
      source,
      cause: causeText(awmError.cause),
    });
  }
  try {
    await showError(awmError);
  } catch (presentationError) {
    services.logger.error(
      'The error notification or its follow-up action failed',
      presentationError,
      {
        source,
      },
    );
  }
}

/** Name, errno and message of a non-AwmError cause (the logger redacts personal data and secrets). */
function causeText(cause: unknown): string {
  if (!(cause instanceof Error)) return Object.prototype.toString.call(cause);
  const code = errnoOf(cause);
  return `${cause.name}${code === undefined ? '' : ` (${code})`}: ${cause.message}`;
}

async function showError(error: AwmError): Promise<void> {
  const details = errorMessages.showDetails();
  const recovery =
    error.recovery !== undefined && error.recovery !== 'showLogs' ? error.recovery : undefined;
  const recoveryLabel = recovery === undefined ? undefined : RECOVERY_LABELS[recovery]();
  const buttons = recoveryLabel === undefined ? [details] : [recoveryLabel, details];
  const text = errorMessages.notification(error.code);
  const choice =
    notificationLevel(error) === 'warning'
      ? await vscode.window.showWarningMessage(text, ...buttons)
      : await vscode.window.showErrorMessage(text, ...buttons);
  if (choice === details) {
    await vscode.commands.executeCommand(COMMANDS.showLogs);
  } else if (recovery !== undefined && choice === recoveryLabel) {
    const invocation = recoveryCommand(recovery, error);
    await vscode.commands.executeCommand(invocation.command, ...invocation.args);
  }
}
