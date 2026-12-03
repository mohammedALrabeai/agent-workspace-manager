/**
 * Account domain model. An "account" is a label + an isolated Claude configuration directory.
 * The extension never stores secrets: identity fields come from the official CLI's `auth status`
 * output and are persisted only with the user's consent (see `rememberIdentity`).
 */

/** Where the account's Claude configuration lives. */
export type ConfigDirRef =
  /** The CLI default: CLAUDE_CONFIG_DIR is left UNSET (not the same as explicitly pointing at ~/.claude). */
  | { readonly kind: 'default' }
  /** An isolated directory passed to the CLI as CLAUDE_CONFIG_DIR (absolute, canonical). */
  | { readonly kind: 'custom'; readonly path: string };

/** Fixed palette (mapped to theme colors in the UI) so we never depend on raw hex values. */
export const ACCOUNT_COLORS = [
  'blue',
  'green',
  'yellow',
  'orange',
  'red',
  'purple',
  'magenta',
  'cyan',
  'gray',
] as const;
export type AccountColor = (typeof ACCOUNT_COLORS)[number];

/** Non-secret identity facts reported by `claude auth status`. */
export interface AccountIdentity {
  readonly email?: string;
  readonly orgId?: string;
  readonly orgName?: string;
}

/** Result of the latest verification through the official CLI. */
export interface VerificationRecord {
  readonly at: string; // ISO timestamp
  readonly outcome: VerificationOutcome;
  readonly identity?: AccountIdentity;
  readonly authMethod?: string;
  readonly apiProvider?: string;
  readonly subscriptionType?: string;
  readonly cliVersion?: string;
  /** Error code explaining any outcome other than 'authenticated' (e.g. AWM-AUTH-007 for env-override). */
  readonly errorCode?: string;
}

export type VerificationOutcome =
  | 'authenticated'
  | 'unauthenticated'
  /** Signed in, but the stored login's `loginExpiresAt` lies in the past (CLI 2.1.318+). */
  | 'expired'
  | 'mismatch'
  | 'unsupported-auth'
  | 'env-override'
  | 'missing-directory'
  | 'error';

export interface AccountRecord {
  readonly id: string; // uuid
  readonly label: string;
  readonly color?: AccountColor;
  readonly configDir: ConfigDirRef;
  /** Identity the user confirmed for this account; used for mismatch detection. Stored only with consent. */
  readonly expectedIdentity?: AccountIdentity;
  /** When false, identity values are kept in memory only (never persisted). */
  readonly rememberIdentity: boolean;
  readonly lastVerification?: VerificationRecord;
  /** Account was created by this extension (its directory lives under the managed accounts root). */
  readonly managedDirectory: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Derived, display-oriented health of an account (not persisted). */
export type AccountHealth =
  | 'unknown'
  | 'verifying'
  | 'connected'
  | 'disconnected'
  | 'mismatch'
  | 'expired'
  | 'missing-directory'
  | 'invalid-configuration'
  | 'unsupported-auth'
  | 'env-override'
  | 'error';

export const MAX_LABEL_LENGTH = 48;

export function isSameConfigDir(
  a: ConfigDirRef,
  b: ConfigDirRef,
  keyOf: (p: string) => string,
): boolean {
  if (a.kind === 'default' || b.kind === 'default') return a.kind === b.kind;
  return keyOf(a.path) === keyOf(b.path);
}

export function sameIdentity(
  a: AccountIdentity | undefined,
  b: AccountIdentity | undefined,
): boolean {
  if (!a || !b) return false;
  const norm = (v: string | undefined): string | undefined => v?.trim().toLowerCase();
  if (a.email && b.email && norm(a.email) !== norm(b.email)) return false;
  if (a.orgId && b.orgId && a.orgId !== b.orgId) return false;
  return Boolean((a.email && b.email) || (a.orgId && b.orgId));
}

export function healthFromVerification(v: VerificationRecord | undefined): AccountHealth {
  if (!v) return 'unknown';
  switch (v.outcome) {
    case 'authenticated':
      return 'connected';
    case 'unauthenticated':
      return 'disconnected';
    case 'expired':
      return 'expired';
    case 'mismatch':
      return 'mismatch';
    case 'unsupported-auth':
      return 'unsupported-auth';
    case 'env-override':
      return 'env-override';
    case 'missing-directory':
      return 'missing-directory';
    case 'error':
      return 'error';
  }
}
