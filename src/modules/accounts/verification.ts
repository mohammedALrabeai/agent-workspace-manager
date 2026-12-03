/**
 * Interpretation of `claude auth status --json` results (ADR-0012; CLAUDE_CODE_INTEGRATION.md §4, §12).
 * Pure functions: no I/O and no clock (callers pass the time).
 *
 * Order of the checks for a parsed status:
 *  1. `configDirectory` (CLI 2.1.268+) must equal the exact CLAUDE_CONFIG_DIR string that was passed
 *     (NFC; the default account: the platform's default config dir). Otherwise the folder's own
 *     settings redirect Claude Code elsewhere and every other field describes another folder:
 *     'mismatch' / AWM-CFG-003.
 *  2. Not logged in: 'unauthenticated'. Logged in with a non-zero exit code contradicts the CLI's
 *     documented contract: 'error' / AWM-AUTH-005.
 *  3. Where the credential comes from: a claude.ai login, or an API key stored by a Console `/login`
 *     ("/login managed key"), belong to the folder. Keys and tokens from the environment or an
 *     `apiKeyHelper` override it ('env-override' / AWM-AUTH-007); cloud providers and unknown methods are
 *     not account isolation ('unsupported-auth' / AWM-AUTH-006).
 *  4. The confirmed identity, if any, must match ('mismatch' / AWM-AUTH-002, or AWM-AUTH-008 when only
 *     the organization changed).
 *  5. A stored login whose `loginExpiresAt` lies in the past is 'expired' / AWM-AUTH-009.
 */
import type {
  AuthStatus,
  AuthStatusResult,
  ClaudeCapabilities,
  ClaudeVersion,
} from '../../adapters/claude/types';
import type { PlatformId } from '../../adapters/platforms/types';
import { AwmError, type ErrorCode } from '../../core/errors';
import {
  sameIdentity,
  type AccountIdentity,
  type VerificationOutcome,
  type VerificationRecord,
} from '../../domain/account';
import type { AccountAuthEvent } from '../../domain/state-machines';

/** `apiKeySource` of an API key that a Console `/login` stored in the account folder. */
export const LOGIN_MANAGED_KEY_SOURCE = '/login managed key';

/** Longest identity/provider text kept (an e-mail address is at most 320 characters). */
const MAX_TEXT_LENGTH = 320;
/** C0/C1 controls and bidi overrides/isolates: such values are dropped, never displayed. */
// eslint-disable-next-line no-control-regex -- matching control characters is the purpose of this pattern
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

export interface AuthStatusContext {
  /** Time of the verification (record timestamp and expiry reference). */
  readonly at: Date;
  readonly cliVersion: string;
  readonly capabilities: ClaudeCapabilities;
  /** Exact CLAUDE_CONFIG_DIR string passed to the CLI, or the default config dir for the default account. */
  readonly expectedConfigDirectory: string;
  /** Identity the user confirmed for the account (mismatch baseline). */
  readonly expectedIdentity?: AccountIdentity;
  readonly platform: PlatformId;
}

interface Classification {
  readonly outcome: VerificationOutcome;
  readonly errorCode?: ErrorCode;
}

const ENV_OVERRIDE: Classification = { outcome: 'env-override', errorCode: 'AWM-AUTH-007' };
const UNSUPPORTED: Classification = { outcome: 'unsupported-auth', errorCode: 'AWM-AUTH-006' };
const INCONSISTENT: Classification = { outcome: 'error', errorCode: 'AWM-AUTH-005' };

/** Removes properties whose value is undefined (persisted records stay minimal). */
function definedOnly<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** Trimmed NFC text of bounded length without control/bidi characters; undefined otherwise. */
export function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.normalize('NFC').trim();
  if (text.length === 0 || text.length > MAX_TEXT_LENGTH || UNSAFE_TEXT.test(text))
    return undefined;
  return text;
}

/** Keeps only clean e-mail/organization strings; undefined when nothing is left. */
export function sanitizeIdentity(
  identity: AccountIdentity | null | undefined,
): AccountIdentity | undefined {
  if (!identity) return undefined;
  const clean: AccountIdentity = definedOnly({
    email: cleanText(identity.email),
    orgId: cleanText(identity.orgId),
    orgName: cleanText(identity.orgName),
  });
  return Object.keys(clean).length === 0 ? undefined : clean;
}

/** Sanitized identity usable as a mismatch baseline (an e-mail or an organization id); AWM-VAL-001 otherwise. */
export function confirmableIdentity(identity: AccountIdentity): AccountIdentity {
  const clean = sanitizeIdentity(identity);
  if (clean === undefined || (clean.email === undefined && clean.orgId === undefined)) {
    throw new AwmError('AWM-VAL-001', {
      details: { field: 'identity', reason: 'no-email-or-organization' },
    });
  }
  return clean;
}

export function identitiesEqual(
  a: AccountIdentity | undefined,
  b: AccountIdentity | undefined,
): boolean {
  return a?.email === b?.email && a?.orgId === b?.orgId && a?.orgName === b?.orgName;
}

/**
 * Compares a reported identity with the confirmed one: a different e-mail is AWM-AUTH-002, the same
 * e-mail in another organization AWM-AUTH-008. When the report has nothing comparable (no e-mail and no
 * organization), the confirmed identity cannot be proven, which is reported as AWM-AUTH-002 too.
 */
export function identityMismatchCode(
  expected: AccountIdentity | undefined,
  actual: AccountIdentity | undefined,
): 'AWM-AUTH-002' | 'AWM-AUTH-008' | undefined {
  if (expected === undefined || sameIdentity(expected, actual)) return undefined;
  const email = (value: string): string => value.trim().toLowerCase();
  if (expected.email && actual?.email && email(expected.email) !== email(actual.email)) {
    return 'AWM-AUTH-002';
  }
  if (expected.orgId && actual?.orgId && expected.orgId !== actual.orgId) return 'AWM-AUTH-008';
  return 'AWM-AUTH-002';
}

/**
 * Same CLAUDE_CONFIG_DIR string? Exact after NFC (Claude Code normalizes the value itself), so a
 * trailing slash or another spelling of the same folder counts as different (it is another credential
 * slot on macOS). On Windows only the drive letter's case is ignored.
 */
export function sameConfigDirectoryString(
  reported: string,
  expected: string,
  platform: PlatformId,
): boolean {
  const normalize = (value: string): string => {
    const nfc = value.normalize('NFC');
    return platform === 'win32' ? nfc.replace(/^[a-z]:/, (drive) => drive.toUpperCase()) : nfc;
  };
  return normalize(reported) === normalize(expected);
}

export function formatCliVersion(version: ClaudeVersion): string {
  return [version.major, version.minor, version.patch].join('.');
}

/** A record that carries only an outcome (no CLI status), e.g. when the CLI was not run. */
export function outcomeOnly(
  at: string,
  outcome: VerificationOutcome,
  errorCode: string | undefined,
  cliVersion?: string,
): VerificationRecord {
  return definedOnly({ at, outcome, errorCode, cliVersion });
}

export function failedVerification(
  at: string,
  errorCode: string,
  cliVersion?: string,
): VerificationRecord {
  return outcomeOnly(at, 'error', errorCode, cliVersion);
}

function isRedirected(status: AuthStatus, ctx: AuthStatusContext): boolean {
  if (!ctx.capabilities.configDirectoryField || status.configDirectory === undefined) return false;
  return !sameConfigDirectoryString(
    status.configDirectory,
    ctx.expectedConfigDirectory,
    ctx.platform,
  );
}

function classifyMethod(status: AuthStatus): Classification | undefined {
  switch (status.authMethod) {
    case 'claude.ai':
      return undefined;
    case 'api_key':
      return status.apiKeySource === LOGIN_MANAGED_KEY_SOURCE ? undefined : ENV_OVERRIDE;
    case 'oauth_token':
    case 'api_key_helper':
      return ENV_OVERRIDE;
    case 'third_party':
    case 'unknown':
      return UNSUPPORTED;
    case 'none':
      // "Logged in" without any method contradicts itself.
      return INCONSISTENT;
  }
}

function isExpired(loginExpiresAt: string | undefined, at: Date): boolean {
  if (loginExpiresAt === undefined) return false;
  const expiresAt = Date.parse(loginExpiresAt);
  return Number.isFinite(expiresAt) && expiresAt < at.getTime();
}

function classify(status: AuthStatus, exitCode: number, ctx: AuthStatusContext): Classification {
  if (isRedirected(status, ctx)) return { outcome: 'mismatch', errorCode: 'AWM-CFG-003' };
  if (!status.loggedIn) return { outcome: 'unauthenticated', errorCode: 'AWM-AUTH-001' };
  if (exitCode !== 0) return INCONSISTENT;
  const method = classifyMethod(status);
  if (method !== undefined) return method;
  const mismatch = identityMismatchCode(ctx.expectedIdentity, sanitizeIdentity(status.identity));
  if (mismatch !== undefined) return { outcome: 'mismatch', errorCode: mismatch };
  if (isExpired(status.loginExpiresAt, ctx.at)) {
    return { outcome: 'expired', errorCode: 'AWM-AUTH-009' };
  }
  return { outcome: 'authenticated' };
}

function statusRecord(
  status: AuthStatus,
  classification: Classification,
  at: string,
  cliVersion: string,
): VerificationRecord {
  return definedOnly({
    at,
    outcome: classification.outcome,
    identity: sanitizeIdentity(status.identity),
    authMethod: status.authMethod,
    apiProvider: cleanText(status.apiProvider),
    subscriptionType: cleanText(status.subscriptionType),
    cliVersion,
    errorCode: classification.errorCode,
  });
}

/** Full verification record (identity included) for one `auth status` result. */
export function verificationFromAuthStatus(
  result: AuthStatusResult,
  ctx: AuthStatusContext,
): VerificationRecord {
  const at = ctx.at.toISOString();
  switch (result.kind) {
    case 'timeout':
      // The CLI was left running (never killed); its answer is simply not awaited any longer.
      return failedVerification(at, 'AWM-PROC-002', ctx.cliVersion);
    case 'unparseable':
      return failedVerification(at, 'AWM-AUTH-005', ctx.cliVersion);
    case 'ok':
      return statusRecord(
        result.status,
        classify(result.status, result.exitCode, ctx),
        at,
        ctx.cliVersion,
      );
  }
}

/** The record without identity values (what is persisted when the user did not opt in). */
export function withoutIdentity(record: VerificationRecord): VerificationRecord {
  if (record.identity === undefined) return record;
  const { identity: _identity, ...rest } = record;
  return rest;
}

/** The more recent of two records (ties keep `preferred`, which may carry an in-memory identity). */
export function newerVerification(
  preferred: VerificationRecord | undefined,
  other: VerificationRecord | undefined,
): VerificationRecord | undefined {
  if (preferred === undefined) return other;
  if (other === undefined) return preferred;
  return Date.parse(other.at) > Date.parse(preferred.at) ? other : preferred;
}

/** Events that move the account authentication machine from 'verifying' to the outcome's state. */
export function authEventsForOutcome(outcome: VerificationOutcome): readonly AccountAuthEvent[] {
  switch (outcome) {
    case 'authenticated':
      return [{ type: 'VERIFIED_AUTHENTICATED' }];
    case 'unauthenticated':
      return [{ type: 'VERIFIED_UNAUTHENTICATED' }];
    case 'expired':
      // Signed in, but the stored login already ended.
      return [{ type: 'VERIFIED_AUTHENTICATED' }, { type: 'EXPIRY_DETECTED' }];
    case 'mismatch':
      return [{ type: 'VERIFIED_MISMATCH' }];
    case 'unsupported-auth':
    case 'env-override':
    case 'missing-directory':
    case 'error':
      return [{ type: 'VERIFY_FAILED' }];
  }
}
