/**
 * Input validation and shared rules of the sessions module. Session summaries, queries and import plans
 * cross the UI boundary as plain data, so every service re-validates the fields it relies on before any
 * path is built from them (AWM-VAL-001 with `details.field` / `details.reason`, never the value itself).
 */
import { isFullyQualifiedPath } from '../../adapters/platforms';
import type { PlatformId } from '../../adapters/platforms/types';
import { AwmError } from '../../core/errors';
import type { SessionHealth, SessionSummary } from '../../domain/session';
import { isUuid } from '../../shared/clock';
import type { AccountView } from '../accounts/types';
import type {
  ImportBlocker,
  ImportMethod,
  ImportWarning,
  SessionImportPlan,
  SessionQuery,
} from './types';

/** A transcript modified less than this long ago may be open in a running Claude Code process. */
export const IN_USE_WINDOW_MS = 60_000;

const IMPORT_METHODS: readonly ImportMethod[] = ['fork', 'copy'];
const SESSION_HEALTHS: readonly SessionHealth[] = [
  'ok',
  'corrupted',
  'unsupported-format',
  'missing',
  'empty',
];
const IMPORT_BLOCKERS: readonly ImportBlocker[] = [
  'restricted-session',
  'duplicate-session-id',
  'cwd-mismatch',
  'cwd-missing',
  'policy-denies',
  'same-account',
  'unsupported-cli',
  'session-unhealthy',
  'untrusted-workspace',
  'target-on-other-volume',
];
const IMPORT_WARNINGS: readonly ImportWarning[] = [
  'organization-mismatch',
  'possibly-in-use',
  'target-retention-shorter',
  'large-transcript',
  'checkpoints-not-copied',
  'target-signed-out',
];
const SHA256_HEX = /^[0-9a-f]{64}$/;
/** Separators, the drive/alternate-stream colon and NUL never occur in one folder name. */
const UNSAFE_SEGMENT_CHARACTER = /[/\\:\0]/;

export function invalidInput(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

/** A non-empty string without NUL (account ids are registry uuids; unknown ids simply match nothing). */
export function requireAccountId(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    throw invalidInput(field, 'not-an-account-id');
  }
  return value;
}

/** A fully qualified absolute path under the rules of `platform`. */
export function requireAbsolutePath(value: unknown, field: string, platform: PlatformId): string {
  if (typeof value !== 'string' || !isFullyQualifiedPath(platform, value)) {
    throw invalidInput(field, 'not-absolute');
  }
  return value;
}

/** One plain folder name: not empty, not "." or "..", no separator, colon or NUL. */
export function requireFolderName(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value === '.' ||
    value === '..' ||
    UNSAFE_SEGMENT_CHARACTER.test(value)
  ) {
    throw invalidInput(field, 'not-a-folder-name');
  }
  return value;
}

export function requireImportMethod(value: unknown): ImportMethod {
  if (!isOneOf(value, IMPORT_METHODS)) throw invalidInput('method', 'unknown-method');
  return value;
}

/**
 * A session summary as produced by the catalog: a UUID session id, an account, absolute config-dir and
 * transcript paths, a plain project folder name and, when present, an absolute recorded cwd. Summaries
 * that claim to come from a shared (linked) store are refused: links are never followed (ADR-0011).
 */
export function requireSessionSummary(value: unknown, platform: PlatformId): SessionSummary {
  if (!isRecord(value)) throw invalidInput('session', 'not-an-object');
  if (typeof value.sessionId !== 'string' || !isUuid(value.sessionId)) {
    throw invalidInput('session.sessionId', 'not-a-uuid');
  }
  const location = value.location;
  if (!isRecord(location)) throw invalidInput('session.location', 'not-an-object');
  requireAccountId(location.accountId, 'session.location.accountId');
  requireAbsolutePath(location.configDir, 'session.location.configDir', platform);
  requireAbsolutePath(location.filePath, 'session.location.filePath', platform);
  requireFolderName(location.projectDirName, 'session.location.projectDirName');
  if (location.viaSharedStore !== false) {
    throw invalidInput('session.location.viaSharedStore', 'shared-store-not-supported');
  }
  if (value.cwd !== undefined) requireAbsolutePath(value.cwd, 'session.cwd', platform);
  if (value.createdAt !== undefined && typeof value.createdAt !== 'string') {
    throw invalidInput('session.createdAt', 'not-a-string');
  }
  if (typeof value.modifiedAt !== 'string')
    throw invalidInput('session.modifiedAt', 'not-a-string');
  if (typeof value.sizeBytes !== 'number' || !Number.isFinite(value.sizeBytes)) {
    throw invalidInput('session.sizeBytes', 'not-a-number');
  }
  if (!isOneOf(value.health, SESSION_HEALTHS))
    throw invalidInput('session.health', 'unknown-health');
  return value as unknown as SessionSummary;
}

/** The account that owns a validated summary. */
export function ownerOf(session: SessionSummary): string {
  return requireAccountId(session.location.accountId, 'session.location.accountId');
}

/** Validated, de-duplicated form of a catalog query. */
export interface CatalogRequest {
  readonly workspaceFolders: readonly string[];
  readonly accountIds: readonly string[];
  readonly windowAccountId?: string;
  /** Lower-cased NFC search text; undefined when no text filter applies. */
  readonly text?: string;
  readonly includeUnhealthy: boolean;
}

function requireStringArray(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) throw invalidInput(field, 'not-an-array');
  return value as readonly unknown[];
}

export function requireQuery(query: SessionQuery, platform: PlatformId): CatalogRequest {
  const value: unknown = query;
  if (!isRecord(value)) throw invalidInput('query', 'not-an-object');
  const folders = requireStringArray(value.workspaceFolders, 'query.workspaceFolders').map(
    (folder) => requireAbsolutePath(folder, 'query.workspaceFolders', platform),
  );
  const accountIds = requireStringArray(value.accountIds, 'query.accountIds').map((id) =>
    requireAccountId(id, 'query.accountIds'),
  );
  const windowAccountId =
    value.windowAccountId === undefined
      ? undefined
      : requireAccountId(value.windowAccountId, 'query.windowAccountId');
  if (value.text !== undefined && typeof value.text !== 'string') {
    throw invalidInput('query.text', 'not-a-string');
  }
  if (value.includeUnhealthy !== undefined && typeof value.includeUnhealthy !== 'boolean') {
    throw invalidInput('query.includeUnhealthy', 'not-a-boolean');
  }
  const text = typeof value.text === 'string' ? searchText(value.text) : '';
  return {
    workspaceFolders: [...new Set(folders)],
    accountIds: [...new Set(accountIds)],
    ...(windowAccountId === undefined ? {} : { windowAccountId }),
    ...(text === '' ? {} : { text }),
    includeUnhealthy: value.includeUnhealthy === true,
  };
}

/** Normal form used for case-insensitive text search (NFC, lower case, trimmed). */
export function searchText(value: string): string {
  return value.normalize('NFC').toLowerCase().trim();
}

function requirePlanCopies(value: unknown, platform: PlatformId): SessionImportPlan['copies'] {
  return requireStringArray(value, 'plan.copies').map((entry) => {
    if (!isRecord(entry)) throw invalidInput('plan.copies', 'not-an-object');
    requireAbsolutePath(entry.source, 'plan.copies.source', platform);
    requireAbsolutePath(entry.destination, 'plan.copies.destination', platform);
    if (entry.kind !== 'file' && entry.kind !== 'dir') throw invalidInput('plan.copies', 'kind');
    return entry as unknown as SessionImportPlan['copies'][number];
  });
}

/** Shape check of a plan handed back for execution; its content is re-derived and compared later. */
export function requirePlan(value: unknown, platform: PlatformId): SessionImportPlan {
  if (!isRecord(value)) throw invalidInput('plan', 'not-an-object');
  requireImportMethod(value.method);
  requireSessionSummary(value.session, platform);
  requireAccountId(value.sourceAccountId, 'plan.sourceAccountId');
  requireAccountId(value.targetAccountId, 'plan.targetAccountId');
  if (typeof value.cwd !== 'string') throw invalidInput('plan.cwd', 'not-a-string');
  for (const blocker of requireStringArray(value.blockers, 'plan.blockers')) {
    if (!isOneOf(blocker, IMPORT_BLOCKERS)) throw invalidInput('plan.blockers', 'unknown-blocker');
  }
  for (const warning of requireStringArray(value.warnings, 'plan.warnings')) {
    if (!isOneOf(warning, IMPORT_WARNINGS)) throw invalidInput('plan.warnings', 'unknown-warning');
  }
  requirePlanCopies(value.copies, platform);
  if (typeof value.bytes !== 'number' || !Number.isFinite(value.bytes)) {
    throw invalidInput('plan.bytes', 'not-a-number');
  }
  if (value.forkSpec !== undefined && !isRecord(value.forkSpec)) {
    throw invalidInput('plan.forkSpec', 'not-an-object');
  }
  if (value.sourceIdentity !== undefined) requireSourceIdentity(value.sourceIdentity);
  return value as unknown as SessionImportPlan;
}

function requireSourceIdentity(value: unknown): void {
  if (!isRecord(value)) throw invalidInput('plan.sourceIdentity', 'not-an-object');
  if (typeof value.sha256 !== 'string' || !SHA256_HEX.test(value.sha256)) {
    throw invalidInput('plan.sourceIdentity.sha256', 'not-a-sha256');
  }
  for (const key of ['sizeBytes', 'mtimeMs'] as const) {
    const field: unknown = value[key];
    if (typeof field !== 'number' || !Number.isFinite(field) || field < 0) {
      throw invalidInput(`plan.sourceIdentity.${key}`, 'not-a-number');
    }
  }
}

/**
 * A custom account folder must exist before Claude Code is started for it: the CLI would silently create
 * a missing folder (ACCOUNT_ISOLATION_SPECIFICATION.md R3). The default account's folder is created by
 * Claude Code on first use and is not required here.
 */
export function requireUsableAccountFolder(account: AccountView): void {
  if (account.record.configDir.kind === 'custom' && !account.directoryExists) {
    throw new AwmError('AWM-CFG-001', { details: { reason: 'config-dir-missing' } });
  }
}

/** True when a file modified at `mtimeMs` may still be written by a running Claude Code process. */
export function isRecentlyModified(mtimeMs: number, nowMs: number): boolean {
  return nowMs - mtimeMs < IN_USE_WINDOW_MS;
}

/** ISO form of a file time; times a Date cannot represent fall back to the epoch. */
export function isoTime(ms: number): string {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}
