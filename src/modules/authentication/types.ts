import type { LoginMethod } from '../../adapters/claude/types';
import type { VerificationRecord } from '../../domain/account';

export interface LoginRequest {
  readonly accountId: string;
  readonly method: LoginMethod;
  /** 'add' for a new account, 'reconnect' for an existing one (expected identity applies). */
  readonly reason: 'add' | 'reconnect';
}

export type LoginOutcome =
  /** Verification after the terminal closed shows the account signed in (and matching, if expected). */
  | { readonly kind: 'signed-in'; readonly verification: VerificationRecord }
  /** Signed in, but to a different identity/organization than expected. */
  | { readonly kind: 'mismatch'; readonly verification: VerificationRecord }
  /** The user closed the terminal before signing in. */
  | { readonly kind: 'cancelled'; readonly verification?: VerificationRecord }
  /** The CLI reported a failure (exit code != 0) and the account is still signed out. */
  | { readonly kind: 'failed'; readonly errorCode: string; readonly exitCode?: number }
  /** The terminal ended without error but the account is still not signed in. */
  | { readonly kind: 'still-signed-out'; readonly verification: VerificationRecord };

/**
 * Login through Anthropic's own flow: a visible terminal runs `claude auth login` for the account
 * folder; the user completes it in the browser. The extension never reads codes, tokens or passwords,
 * never pre-fills e-mail addresses, and never logs out.
 */
export interface LoginService {
  login(request: LoginRequest): Promise<LoginOutcome>;
  isInProgress(accountId: string): boolean;
}
