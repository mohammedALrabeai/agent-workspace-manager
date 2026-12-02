/**
 * Per-window, in-memory account facts. Nothing here is persisted:
 *  - the latest verification of each account, identity included even when the user did not consent to
 *    remembering it (`rememberIdentity: false`);
 *  - identities the user confirmed while remembering is off (mismatch baseline for this window only);
 *  - the live account authentication state machine (ACCOUNT_AUTH_MACHINE), driven by verifications and
 *    by the sign-in flow.
 */
import type { AccountIdentity, AccountRecord, VerificationRecord } from '../../domain/account';
import {
  ACCOUNT_AUTH_MACHINE,
  transition,
  type AccountAuthEvent,
  type AccountAuthState,
  type TransitionResult,
} from '../../domain/state-machines';
import { newerVerification } from './verification';

/** Receiver of account authentication events (implemented by RegistryAccountService). */
export interface AccountAuthEventSink {
  /** Feeds one event into the account's machine; returns the resulting state (unchanged if illegal). */
  applyAuthEvent(accountId: string, event: AccountAuthEvent): AccountAuthState;
}

export function isAccountAuthEventSink(value: unknown): value is AccountAuthEventSink {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<AccountAuthEventSink>).applyAuthEvent === 'function'
  );
}

export class AccountSessionState {
  private readonly verifications = new Map<string, VerificationRecord>();
  private readonly heldIdentities = new Map<string, AccountIdentity>();
  private readonly authStates = new Map<string, AccountAuthState>();

  /** The newer of this window's latest verification and the persisted one (another window may be newer). */
  latestVerification(record: AccountRecord): VerificationRecord | undefined {
    return newerVerification(this.verifications.get(record.id), record.lastVerification);
  }

  /** This window's latest verification of the account, identity included. */
  sessionVerification(accountId: string): VerificationRecord | undefined {
    return this.verifications.get(accountId);
  }

  recordVerification(accountId: string, verification: VerificationRecord): void {
    this.verifications.set(accountId, verification);
  }

  /** Mismatch baseline: the persisted confirmed identity, else one confirmed in this window. */
  expectedIdentity(record: AccountRecord): AccountIdentity | undefined {
    return record.expectedIdentity ?? this.heldIdentities.get(record.id);
  }

  heldIdentity(accountId: string): AccountIdentity | undefined {
    return this.heldIdentities.get(accountId);
  }

  holdIdentity(accountId: string, identity: AccountIdentity): void {
    this.heldIdentities.set(accountId, identity);
  }

  releaseIdentity(accountId: string): void {
    this.heldIdentities.delete(accountId);
  }

  authState(accountId: string): AccountAuthState {
    return this.authStates.get(accountId) ?? ACCOUNT_AUTH_MACHINE.initial;
  }

  applyAuthEvent(accountId: string, event: AccountAuthEvent): TransitionResult<AccountAuthState> {
    const result = transition(ACCOUNT_AUTH_MACHINE, this.authState(accountId), event);
    if (result.ok) this.authStates.set(accountId, result.to);
    return result;
  }

  /** Drops everything known about an account (it was removed from the registry). */
  forget(accountId: string): void {
    this.verifications.delete(accountId);
    this.heldIdentities.delete(accountId);
    this.authStates.delete(accountId);
  }
}
