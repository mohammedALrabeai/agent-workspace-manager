/**
 * Typed error model. Every failure surfaced to users carries a stable code, a category, an English
 * technical message (for logs), optional safe interpolation params and sanitized technical details.
 * User-facing, localized text (message / likely cause / resolution) is produced in the UI layer
 * (`src/ui/error-catalog.ts`) from the code, so modules never build UI strings.
 */

export type ErrorCategory =
  | 'authentication'
  | 'configuration'
  | 'compatibility'
  | 'filesystem'
  | 'permission'
  | 'session'
  | 'network'
  | 'validation'
  | 'concurrency'
  | 'internal';

interface ErrorDefinition {
  readonly category: ErrorCategory;
  /** English technical summary used in logs and as a last-resort fallback. */
  readonly summary: string;
  /** Command id (without prefix) the UI can offer as a recovery action. */
  readonly recovery?: RecoveryAction;
}

export type RecoveryAction =
  | 'verifyAccount'
  | 'loginAccount'
  | 'reconnectAccount'
  | 'chooseAccount'
  | 'openSettings'
  | 'installClaude'
  | 'runDiagnostics'
  | 'recoverOperations'
  | 'restoreBackup'
  | 'reloadWindow'
  | 'trustWorkspace'
  | 'relinkWorkspace'
  | 'showLogs';

export const ERROR_DEFINITIONS = {
  // Authentication
  'AWM-AUTH-001': {
    category: 'authentication',
    summary: 'Account is not logged in.',
    recovery: 'loginAccount',
  },
  'AWM-AUTH-002': {
    category: 'authentication',
    summary: 'Logged-in identity does not match the expected account.',
    recovery: 'reconnectAccount',
  },
  'AWM-AUTH-003': { category: 'authentication', summary: 'Login was cancelled by the user.' },
  'AWM-AUTH-004': {
    category: 'authentication',
    summary: 'Login failed.',
    recovery: 'loginAccount',
  },
  'AWM-AUTH-005': {
    category: 'authentication',
    summary: 'Claude CLI returned unexpected authentication output.',
    recovery: 'runDiagnostics',
  },
  'AWM-AUTH-006': {
    category: 'authentication',
    summary: 'Authentication method is not supported for account isolation.',
    recovery: 'runDiagnostics',
  },
  'AWM-AUTH-007': {
    category: 'authentication',
    summary: 'An environment variable overrides config-directory authentication.',
    recovery: 'runDiagnostics',
  },
  'AWM-AUTH-008': {
    category: 'authentication',
    summary: 'The organization of the account changed since the last verification.',
    recovery: 'verifyAccount',
  },
  'AWM-AUTH-009': {
    category: 'authentication',
    summary: 'Authentication appears to have expired.',
    recovery: 'reconnectAccount',
  },
  // Configuration
  'AWM-CFG-001': {
    category: 'configuration',
    summary: 'Account configuration directory is missing.',
    recovery: 'reconnectAccount',
  },
  'AWM-CFG-002': {
    category: 'configuration',
    summary: 'Account configuration directory is invalid.',
    recovery: 'runDiagnostics',
  },
  'AWM-CFG-003': {
    category: 'configuration',
    summary: 'Conflicting CLAUDE_CONFIG_DIR configuration detected.',
    recovery: 'runDiagnostics',
  },
  'AWM-CFG-004': {
    category: 'configuration',
    summary: 'Local registry is corrupted or has an unsupported schema.',
    recovery: 'restoreBackup',
  },
  'AWM-CFG-005': { category: 'configuration', summary: 'Account already exists in the manager.' },
  'AWM-CFG-006': { category: 'configuration', summary: 'Account not found in the manager.' },
  'AWM-CFG-007': {
    category: 'configuration',
    summary: 'Workspace is bound to an account that is not available.',
    recovery: 'chooseAccount',
  },
  'AWM-CFG-008': {
    category: 'configuration',
    summary: 'Settings change could not be applied.',
    recovery: 'restoreBackup',
  },
  'AWM-CFG-009': { category: 'configuration', summary: 'Workspace binding not found.' },
  'AWM-CFG-010': {
    category: 'configuration',
    summary: 'The workspace already has a binding.',
    recovery: 'relinkWorkspace',
  },
  // Compatibility
  'AWM-CMP-001': {
    category: 'compatibility',
    summary: 'Claude Code CLI was not found.',
    recovery: 'installClaude',
  },
  'AWM-CMP-002': {
    category: 'compatibility',
    summary: 'Claude Code CLI version is not supported.',
    recovery: 'installClaude',
  },
  'AWM-CMP-003': {
    category: 'compatibility',
    summary: 'Official Claude Code extension is not installed.',
  },
  'AWM-CMP-004': {
    category: 'compatibility',
    summary: 'Official Claude Code extension version has not been tested.',
  },
  'AWM-CMP-005': {
    category: 'compatibility',
    summary: 'This environment (remote/web/fork) is not supported.',
  },
  'AWM-CMP-006': {
    category: 'compatibility',
    summary: 'Feature is not available on this platform or version.',
  },
  'AWM-CMP-007': {
    category: 'compatibility',
    summary:
      'The Claude Code launcher cannot be started safely from its current location (unsupported characters for cmd.exe).',
    recovery: 'installClaude',
  },
  // File system
  'AWM-FS-001': { category: 'filesystem', summary: 'File or directory not found.' },
  'AWM-FS-002': { category: 'filesystem', summary: 'File could not be read.' },
  'AWM-FS-003': { category: 'filesystem', summary: 'File could not be written.' },
  'AWM-FS-004': { category: 'filesystem', summary: 'Path is outside the allowed directories.' },
  'AWM-FS-005': {
    category: 'filesystem',
    summary: 'Symbolic link points outside the allowed directories.',
  },
  'AWM-FS-006': { category: 'filesystem', summary: 'Circular or broken link detected.' },
  'AWM-FS-007': { category: 'filesystem', summary: 'Links/junctions are not supported here.' },
  'AWM-FS-008': { category: 'filesystem', summary: 'File is larger than the allowed limit.' },
  'AWM-FS-009': {
    category: 'filesystem',
    summary: 'Integrity check failed (checksum mismatch).',
    recovery: 'restoreBackup',
  },
  'AWM-FS-010': { category: 'filesystem', summary: 'Destination already exists.' },
  // Permission
  'AWM-PERM-001': { category: 'permission', summary: 'Permission denied.' },
  'AWM-PERM-002': {
    category: 'permission',
    summary: 'Operation is not allowed in an untrusted workspace.',
    recovery: 'trustWorkspace',
  },
  'AWM-PERM-003': { category: 'permission', summary: 'Directory permissions are too permissive.' },
  // Session
  'AWM-SES-001': { category: 'session', summary: 'Session not found.' },
  'AWM-SES-002': { category: 'session', summary: 'Session file is corrupted.' },
  'AWM-SES-003': { category: 'session', summary: 'Session format is not supported.' },
  'AWM-SES-004': { category: 'session', summary: 'Duplicate session detected.' },
  'AWM-SES-005': {
    category: 'session',
    summary: 'Session conflicts with an existing session in the destination.',
  },
  'AWM-SES-006': {
    category: 'session',
    summary: 'Cross-account access to this session is not allowed by the sharing policy.',
  },
  'AWM-SES-007': { category: 'session', summary: 'Session is in use by another process.' },
  'AWM-SES-008': {
    category: 'session',
    summary: 'The conversation changed after the import was confirmed; review it again.',
  },
  // Network
  'AWM-NET-001': { category: 'network', summary: 'Network is unavailable.' },
  // Validation
  'AWM-VAL-001': { category: 'validation', summary: 'Input is not valid.' },
  // Concurrency
  'AWM-CONC-001': {
    category: 'concurrency',
    summary: 'Registry was changed by another window; the operation was retried or aborted.',
  },
  'AWM-CONC-002': { category: 'concurrency', summary: 'Timed out waiting for a lock.' },
  'AWM-CONC-003': { category: 'concurrency', summary: 'Another operation is already in progress.' },
  // Process
  'AWM-PROC-001': { category: 'internal', summary: 'Process could not be started.' },
  'AWM-PROC-002': { category: 'internal', summary: 'Process timed out.' },
  'AWM-PROC-003': { category: 'internal', summary: 'Process exited with an error.' },
  // Transactions / backup
  'AWM-TX-001': {
    category: 'concurrency',
    summary: 'An interrupted operation needs recovery.',
    recovery: 'recoverOperations',
  },
  'AWM-TX-002': {
    category: 'internal',
    summary: 'Rollback failed; manual recovery may be required.',
    recovery: 'restoreBackup',
  },
  'AWM-BAK-001': {
    category: 'filesystem',
    summary: 'Backup could not be created; the operation was not started.',
  },
  'AWM-BAK-002': { category: 'filesystem', summary: 'Backup integrity verification failed.' },
  'AWM-BAK-003': { category: 'filesystem', summary: 'Backup not found.' },
  // Internal
  'AWM-INT-001': {
    category: 'internal',
    summary: 'Unexpected internal error.',
    recovery: 'showLogs',
  },
} as const satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof ERROR_DEFINITIONS;

/** Values that are safe to show/log (already redacted or non-personal). */
export type SafeParams = Readonly<Record<string, string | number | boolean | undefined>>;

export interface AwmErrorOptions {
  /** Safe interpolation parameters for the localized message (e.g. account label). */
  readonly params?: SafeParams;
  /** Sanitized technical details for logs/diagnostics. Never include secrets or raw CLI output. */
  readonly details?: SafeParams;
  /** Underlying error (kept for logs; never shown to users). */
  readonly cause?: unknown;
}

export class AwmError extends Error {
  readonly code: ErrorCode;
  readonly category: ErrorCategory;
  readonly recovery: RecoveryAction | undefined;
  readonly params: SafeParams;
  readonly details: SafeParams;

  constructor(code: ErrorCode, options: AwmErrorOptions = {}) {
    const def: ErrorDefinition = ERROR_DEFINITIONS[code];
    super(def.summary, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AwmError';
    this.code = code;
    this.category = def.category;
    this.recovery = def.recovery;
    this.params = options.params ?? {};
    this.details = options.details ?? {};
  }
}

export function isAwmError(value: unknown): value is AwmError {
  return value instanceof AwmError;
}

/** Returns the Node.js errno string (e.g. "ENOENT") of an error-like value, if any. */
export function errnoOf(value: unknown): string | undefined {
  return typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof value.code === 'string'
    ? value.code
    : undefined;
}

/** Normalizes anything thrown into an AwmError without leaking raw messages into params. */
export function toAwmError(value: unknown, fallback: ErrorCode = 'AWM-INT-001'): AwmError {
  if (isAwmError(value)) return value;
  const nodeCode = errnoOf(value);
  switch (nodeCode) {
    case 'ENOENT':
      return new AwmError('AWM-FS-001', { cause: value, details: { errno: nodeCode } });
    case 'EACCES':
    case 'EPERM':
      return new AwmError('AWM-PERM-001', { cause: value, details: { errno: nodeCode } });
    case 'EEXIST':
      return new AwmError('AWM-FS-010', { cause: value, details: { errno: nodeCode } });
    case 'ELOOP':
      return new AwmError('AWM-FS-006', { cause: value, details: { errno: nodeCode } });
    default:
      return new AwmError(fallback, {
        cause: value,
        details: nodeCode === undefined ? {} : { errno: nodeCode },
      });
  }
}
