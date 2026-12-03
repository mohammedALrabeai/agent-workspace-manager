/**
 * Sign-in and verification flows shared by the account commands. Sign-in always happens in Anthropic's own
 * flow inside a visible terminal (LoginService); verification runs the official `auth status` through the
 * AccountService (single-flight, never killed). Verifying all accounts runs strictly one after another.
 */
import { AwmError, ERROR_DEFINITIONS, type ErrorCode } from '../../core/errors';
import { maskEmail } from '../../core/redaction';
import type { AccountIdentity, VerificationRecord } from '../../domain/account';
import type { LoginMethod } from '../../adapters/claude/types';
import type { AccountView } from '../../modules/accounts/types';
import type { LoginOutcome } from '../../modules/authentication/types';
import { COMMANDS, VIEWS } from '../../shared/ids';
import { common, signInMessages, verificationMessage, verifyMessages } from '../messages/commands';
import { commandAction, notifyInfo, notifyWarning } from '../notifications/notifier';
import {
  accountNode,
  withNotificationProgress,
  withWindowProgress,
  type CommandContext,
} from './context';
import { plain } from './format';
import { pickLoginMethod } from './pickers';

/** The error code when it is one of ours, otherwise the fallback (codes from data are never trusted). */
export function knownErrorCode(code: string | undefined, fallback: ErrorCode): ErrorCode {
  return code !== undefined && Object.prototype.hasOwnProperty.call(ERROR_DEFINITIONS, code)
    ? (code as ErrorCode)
    : fallback;
}

/** Masked e-mail address and organization ("j***@e***.com · Acme"); undefined when nothing is known. */
export function identityDisplay(identity: AccountIdentity | undefined): string | undefined {
  const parts = [
    identity?.email === undefined ? undefined : maskEmail(identity.email),
    identity?.orgName === undefined ? undefined : plain(identity.orgName),
  ].filter((part): part is string => part !== undefined && part !== '');
  return parts.length === 0 ? undefined : parts.join(' · ');
}

// ------------------------------------------------------------------------------------------------
// Sign-in
// ------------------------------------------------------------------------------------------------

export async function showSignInOutcome(
  ctx: CommandContext,
  view: AccountView,
  outcome: LoginOutcome,
): Promise<void> {
  const label = plain(view.record.label);
  const node = accountNode(view.record.id);
  switch (outcome.kind) {
    case 'signed-in': {
      const identity = outcome.verification.identity;
      const shown = identityDisplay(identity);
      if (identity === undefined || shown === undefined)
        return notifyInfo(signInMessages.signedIn(label));
      return notifyInfo(signInMessages.signedInAs(label, shown), {
        title: signInMessages.confirmIdentity(),
        run: () => ctx.services.accounts.confirmIdentity(view.record.id, identity),
      });
    }
    case 'mismatch':
      return notifyWarning(
        signInMessages.mismatch(label),
        commandAction(common.showDetails(), COMMANDS.accountsShowDetails, node),
      );
    case 'cancelled':
      ctx.services.logger.info('The sign-in terminal was closed before the sign-in finished');
      return;
    case 'failed':
      throw new AwmError(knownErrorCode(outcome.errorCode, 'AWM-AUTH-004'), {
        details: {
          accountId: view.record.id,
          ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
        },
      });
    case 'still-signed-out':
      return notifyWarning(
        signInMessages.stillSignedOut(label),
        commandAction(signInMessages.signInAgain(), COMMANDS.accountsSignIn, node),
      );
  }
}

/** Opens the official sign-in for the account in a terminal and reports the outcome when it closes. */
export async function signInFlow(
  ctx: CommandContext,
  view: AccountView,
  reason: 'add' | 'reconnect',
  method?: LoginMethod,
): Promise<void> {
  ctx.services.trust.assert('sign-in');
  const label = plain(view.record.label);
  if (ctx.services.login.isInProgress(view.record.id)) {
    await notifyInfo(signInMessages.inProgress(label));
    return;
  }
  const chosen = method ?? (await pickLoginMethod(view.record.label));
  if (chosen === undefined) return;
  const outcome = await withWindowProgress(signInMessages.waiting(label), () =>
    ctx.services.login.login({ accountId: view.record.id, method: chosen, reason }),
  );
  ctx.views.refreshAccounts();
  await showSignInOutcome(ctx, view, outcome);
}

// ------------------------------------------------------------------------------------------------
// Verification
// ------------------------------------------------------------------------------------------------

export async function showVerificationOutcome(
  view: AccountView,
  record: VerificationRecord,
): Promise<void> {
  const node = accountNode(view.record.id);
  const label = plain(view.record.label);
  switch (record.outcome) {
    case 'authenticated':
      return notifyInfo(verificationMessage('authenticated', label));
    case 'unauthenticated':
      return notifyWarning(
        verificationMessage('unauthenticated', label),
        commandAction(verifyMessages.signIn(), COMMANDS.accountsSignIn, node),
      );
    case 'expired':
      return notifyWarning(
        verificationMessage('expired', label),
        commandAction(signInMessages.signInAgain(), COMMANDS.accountsSignIn, node),
      );
    case 'mismatch':
    case 'missing-directory':
      return notifyWarning(
        verificationMessage(record.outcome, label),
        commandAction(common.showDetails(), COMMANDS.accountsShowDetails, node),
      );
    case 'unsupported-auth':
    case 'env-override':
      return notifyWarning(
        verificationMessage(record.outcome, label),
        commandAction(common.runDiagnostics(), COMMANDS.diagnosticsRun),
      );
    case 'error':
      throw new AwmError(knownErrorCode(record.errorCode, 'AWM-INT-001'), {
        details: { accountId: view.record.id },
      });
  }
}

/** Verifies one account with discreet progress and reports the result. */
export async function verifyFlow(ctx: CommandContext, view: AccountView): Promise<void> {
  ctx.services.trust.assert('verify');
  const record = await withWindowProgress(verifyMessages.progress(plain(view.record.label)), () =>
    ctx.services.accounts.verify(view.record.id, { reason: 'user' }),
  );
  ctx.views.refreshAccounts();
  await showVerificationOutcome(view, record);
}

interface VerifyAllResult {
  readonly checked: number;
  readonly attention: number;
  readonly stopped: boolean;
}

/** Verifies every account sequentially (never in parallel); cancellation stops before the next account. */
export async function verifyAllFlow(ctx: CommandContext): Promise<void> {
  ctx.services.trust.assert('verify');
  const views = await ctx.services.accounts.list();
  if (views.length === 0) {
    await notifyInfo(
      verifyMessages.allNone(),
      commandAction(common.addAccount(), COMMANDS.accountsAdd),
    );
    return;
  }
  const result = await withNotificationProgress(
    verifyMessages.allTitle(),
    async (report, isCancelled): Promise<VerifyAllResult> => {
      let checked = 0;
      let attention = 0;
      for (const view of views) {
        if (isCancelled()) return { checked, attention, stopped: true };
        report(verifyMessages.allStep(plain(view.record.label), checked + 1, views.length));
        const record = await ctx.services.accounts.verify(view.record.id, { reason: 'user' });
        checked += 1;
        if (record.outcome !== 'authenticated') attention += 1;
      }
      return { checked, attention, stopped: false };
    },
    true,
  );
  ctx.views.refreshAccounts();
  await showVerifyAllResult(result, views.length);
}

async function showVerifyAllResult(result: VerifyAllResult, total: number): Promise<void> {
  const showAccounts = commandAction(verifyMessages.showAccounts(), `${VIEWS.accounts}.focus`);
  if (result.stopped)
    return notifyInfo(verifyMessages.allStopped(result.checked, total), showAccounts);
  if (result.attention === 0) return notifyInfo(verifyMessages.allSignedIn(result.checked));
  return notifyWarning(verifyMessages.allAttention(result.checked, result.attention), showAccounts);
}
