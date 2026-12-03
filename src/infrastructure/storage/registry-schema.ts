/**
 * Validation of the local registry document, schema v1 (src/domain/registry.ts, account.ts,
 * workspace.ts and history.ts).
 *
 * `validateRegistry` checks every field and returns a sanitized copy plus warnings.
 *  Checked (any violation makes the document invalid):
 *   - required and optional fields and their types (JSON null is never a valid value);
 *   - ISO-8601 timestamps with a zone that name real calendar dates; uuids (returned in lower case);
 *     enum members (account colors, config-dir kinds, binding kinds, git kinds, verification outcomes,
 *     share-grant modes, import methods); absolute paths under the rules of the given platform; labels
 *     of 1..MAX_LABEL_LENGTH code points without control or bidi-override characters; SHA-256 digests;
 *   - unique ids within every collection and unique binding workspace keys; share grants name at least
 *     two distinct accounts, per-project grants carry a workspace key and global grants none.
 *  Repaired, with a warning (the document stays usable):
 *   - unknown fields are dropped;
 *   - identity values of accounts with rememberIdentity === false are dropped (they must never be
 *     persisted without consent);
 *   - import records beyond MAX_IMPORT_RECORDS are dropped, oldest first.
 *  Reported as warnings and kept: bindings, share grants and the default-account preference that
 *  reference unknown accounts (callers resolve them as "account unavailable").
 *
 * Errors: a newer schemaVersion throws AWM-CFG-004 { reason: 'newer-schema' } before anything else is
 * looked at; any other problem throws AWM-CFG-004 { reason: 'invalid' } whose details name field paths
 * and problem codes only - never values, which may hold personal data (paths, e-mails, labels).
 *
 * Forward compatibility (option `unknownContent: 'refuse'`, used for the stored file): windows of
 * different extension versions share one registry file while an update rolls out. A file whose ONLY
 * problems are fields or enum values this build does not know is therefore reported as 'newer-schema'
 * (details.unknownContent) - the store then goes read-only and leaves the file alone - instead of being
 * silently stripped or moved aside as corrupt.
 */
import { posix, win32 } from 'node:path';

import { AwmError, isAwmError } from '../../core/errors';
import {
  ACCOUNT_COLORS,
  MAX_LABEL_LENGTH,
  type AccountIdentity,
  type AccountRecord,
  type ConfigDirRef,
  type VerificationOutcome,
  type VerificationRecord,
} from '../../domain/account';
import { MAX_IMPORT_RECORDS, type ImportRecord, type ShareGrantRecord } from '../../domain/history';
import {
  REGISTRY_SCHEMA_VERSION,
  emptyRegistry,
  type RegistryDocument,
  type RegistryPreferences,
} from '../../domain/registry';
import type { GitFingerprint, WorkspaceBindingRecord } from '../../domain/workspace';
import { isUuid } from '../../shared/clock';

export interface RegistryValidationOptions {
  /** Platform whose absolute-path rules apply (default: the host). */
  readonly platform?: NodeJS.Platform;
  /**
   * What fields and enum values this build does not know mean:
   *  - 'drop' (default; for mutation results): unknown fields are dropped with a warning and an unknown
   *    enum value makes the document invalid;
   *  - 'refuse' (for a STORED file): they were written by a newer build that kept schemaVersion, so the
   *    document is refused as AWM-CFG-004 { reason: 'newer-schema', unknownContent: true } instead of
   *    being repaired (which would destroy the newer build's data at the next write) or taken for
   *    corrupt (which would move the file aside). A document with any other problem stays 'invalid'.
   */
  readonly unknownContent?: 'drop' | 'refuse';
}

export interface RegistryValidationResult {
  readonly document: RegistryDocument;
  /** Display-safe descriptions of repairs and findings: field paths, never field values. */
  readonly warnings: string[];
}

/** `details.reason` of the AWM-CFG-004 errors thrown by {@link validateRegistry}. */
export type RegistryProblem = 'invalid' | 'newer-schema';

type FieldProblem =
  | 'missing'
  | 'not-an-object'
  | 'not-an-array'
  | 'not-a-string'
  | 'not-a-boolean'
  | 'not-a-non-negative-integer'
  | 'unsupported-version'
  | 'empty'
  | 'contains-nul'
  | 'too-long'
  | 'control-characters'
  | 'not-a-uuid'
  | 'not-an-iso-timestamp'
  | 'not-absolute'
  | 'not-a-sha256'
  | 'unknown-value'
  | 'duplicate-id'
  | 'duplicate-workspace-key'
  | 'duplicate-account'
  | 'fewer-than-two-accounts'
  | 'required-for-per-project'
  | 'not-allowed-for-global';

interface Issue {
  readonly field: string;
  readonly problem: FieldProblem;
}

/** Issues listed in `details.issues`; `details.issueCount` holds the total. */
const MAX_REPORTED_ISSUES = 10;
const ROOT_PATH = '';
const ROOT_DISPLAY_NAME = '(document)';
const UNKNOWN_ACCOUNT = 'references an unknown account';
const UNKNOWN_FIELD = 'unknown field dropped';
/** Unknown field names are echoed in warnings only when they look like identifiers. */
const SAFE_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/i;
/**
 * Windows: drive-absolute (`C:\`, `C:/`) or backslash UNC (`\\server`, `\\?\`) paths - the same rule
 * as the input validator (modules/security/validators.ts), so whatever input validation accepts can
 * be stored, and nothing else.
 */
const WINDOWS_ABSOLUTE_PREFIX = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const ISO_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
/** C0/C1 controls and Unicode bidi marks, overrides and isolates ("Trojan Source" spoofing). */
// eslint-disable-next-line no-control-regex -- matching control characters is the purpose of this pattern
const FORBIDDEN_IN_LABELS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/** Member list of a string union; the Record type makes the compiler demand every member. */
function membersOf<T extends string>(members: Record<T, true>): readonly T[] {
  return Object.keys(members) as T[];
}

/** Field list of a record type; the Record type makes the compiler demand every field. */
function fieldsOf<T>(fields: Record<keyof T, true>): readonly string[] {
  return Object.keys(fields);
}

const CONFIG_DIR_KINDS = membersOf<ConfigDirRef['kind']>({ default: true, custom: true });
const VERIFICATION_OUTCOMES = membersOf<VerificationOutcome>({
  authenticated: true,
  unauthenticated: true,
  expired: true,
  mismatch: true,
  'unsupported-auth': true,
  'env-override': true,
  'missing-directory': true,
  error: true,
});
const BINDING_KINDS = membersOf<WorkspaceBindingRecord['kind']>({
  folder: true,
  'workspace-file': true,
});
const GIT_KINDS = membersOf<GitFingerprint['kind']>({ main: true, worktree: true, none: true });
const SHARE_MODES = membersOf<ShareGrantRecord['mode']>({ 'per-project': true, global: true });
const IMPORT_METHODS = membersOf<ImportRecord['method']>({ fork: true, copy: true });

const DOCUMENT_FIELDS = fieldsOf<RegistryDocument>({
  schemaVersion: true,
  revision: true,
  updatedAt: true,
  accounts: true,
  bindings: true,
  shareGrants: true,
  importRecords: true,
  preferences: true,
});
const PREFERENCE_FIELDS = fieldsOf<RegistryPreferences>({
  defaultAccountId: true,
  onboardingCompletedAt: true,
});
const ACCOUNT_FIELDS = fieldsOf<AccountRecord>({
  id: true,
  label: true,
  color: true,
  configDir: true,
  expectedIdentity: true,
  rememberIdentity: true,
  lastVerification: true,
  managedDirectory: true,
  createdAt: true,
  updatedAt: true,
});
const CONFIG_DIR_FIELDS = fieldsOf<Extract<ConfigDirRef, { kind: 'custom' }>>({
  kind: true,
  path: true,
});
const IDENTITY_FIELDS = fieldsOf<AccountIdentity>({ email: true, orgId: true, orgName: true });
const VERIFICATION_FIELDS = fieldsOf<VerificationRecord>({
  at: true,
  outcome: true,
  identity: true,
  authMethod: true,
  apiProvider: true,
  subscriptionType: true,
  cliVersion: true,
  errorCode: true,
});
const BINDING_FIELDS = fieldsOf<WorkspaceBindingRecord>({
  id: true,
  workspaceKey: true,
  kind: true,
  path: true,
  displayName: true,
  accountId: true,
  git: true,
  applyToWorktrees: true,
  createdAt: true,
  updatedAt: true,
  lastSeenAt: true,
});
const GIT_FIELDS = fieldsOf<GitFingerprint>({ kind: true, commonDir: true, remoteHash: true });
const SHARE_GRANT_FIELDS = fieldsOf<ShareGrantRecord>({
  id: true,
  mode: true,
  workspaceKey: true,
  workspacePath: true,
  accountIds: true,
  createdAt: true,
  updatedAt: true,
});
const IMPORT_FIELDS = fieldsOf<ImportRecord>({
  id: true,
  method: true,
  sessionId: true,
  sourceAccountId: true,
  targetAccountId: true,
  sourceSha256: true,
  workspaceKey: true,
  at: true,
  transactionId: true,
});

/**
 * Validates a registry document (parsed JSON or a mutation result) and returns a sanitized copy.
 * Throws AWM-CFG-004 with details.reason 'newer-schema' or 'invalid' (see the module comment).
 */
export function validateRegistry(
  raw: unknown,
  options: RegistryValidationOptions = {},
): RegistryValidationResult {
  const validation = new Validation(options.platform ?? process.platform);
  const document = readDocument(validation, raw);
  if (options.unknownContent === 'refuse' && validation.hasOnlyUnknownContent()) {
    throw validation.newerContentError();
  }
  const error = validation.error();
  if (error !== undefined) throw error;
  return { document, warnings: validation.warnings };
}

/** The registry problem an error reports (an AWM-CFG-004 from validateRegistry), if any. */
export function registryProblemOf(error: unknown): RegistryProblem | undefined {
  if (!isAwmError(error) || error.code !== 'AWM-CFG-004') return undefined;
  const reason = error.details.reason;
  return reason === 'invalid' || reason === 'newer-schema' ? reason : undefined;
}

/** ISO-8601 date-time with seconds and a zone (Z, +hh:mm or -hh:mm) naming a real calendar date. */
export function isIsoTimestamp(value: string): boolean {
  const match = ISO_TIMESTAMP.exec(value);
  if (match === null || !Number.isFinite(Date.parse(value))) return false;
  return isCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

// ------------------------------------------------------------------------------------------------
// Validation context and field access
// ------------------------------------------------------------------------------------------------

class Validation {
  readonly issues: Issue[] = [];
  readonly warnings: string[] = [];
  /** Fields this build does not know (dropped from the sanitized copy). */
  unknownFields = 0;

  constructor(readonly platform: NodeJS.Platform) {}

  /**
   * True when everything wrong with the document is content this build does not know: unknown fields
   * and/or unknown enum values, and nothing else. That is what a newer build writes, not damage.
   */
  hasOnlyUnknownContent(): boolean {
    const unknownValues = this.issues.filter((issue) => issue.problem === 'unknown-value').length;
    if (unknownValues !== this.issues.length) return false;
    return unknownValues > 0 || this.unknownFields > 0;
  }

  /** AWM-CFG-004 { reason: 'newer-schema' } for unknown content under the current schemaVersion. */
  newerContentError(): AwmError {
    const [first] = this.issues;
    return new AwmError('AWM-CFG-004', {
      details: {
        reason: 'newer-schema',
        schemaVersion: REGISTRY_SCHEMA_VERSION,
        supportedSchemaVersion: REGISTRY_SCHEMA_VERSION,
        unknownContent: true,
        unknownFields: this.unknownFields,
        unknownValues: this.issues.length,
        ...(first === undefined ? {} : { field: displayField(first.field) }),
      },
    });
  }

  fail(field: string, problem: FieldProblem): void {
    this.issues.push({ field, problem });
  }

  warn(field: string, message: string): void {
    this.warnings.push(`${field}: ${message}`);
  }

  /** AWM-CFG-004 describing the recorded issues (paths and codes only); undefined without issues. */
  error(): AwmError | undefined {
    const [first] = this.issues;
    if (first === undefined) return undefined;
    return new AwmError('AWM-CFG-004', {
      details: {
        reason: 'invalid',
        field: displayField(first.field),
        problem: first.problem,
        issueCount: this.issues.length,
        issues: this.issues
          .slice(0, MAX_REPORTED_ISSUES)
          .map((issue) => `${displayField(issue.field)}: ${issue.problem}`)
          .join('; '),
      },
    });
  }
}

type Parsed<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: FieldProblem };

type Parser<T> = (value: unknown, platform: NodeJS.Platform) => Parsed<T>;

type JsonObject = Readonly<Record<string, unknown>>;

/** Field access to one JSON object; problems are recorded against the field's path. */
class ObjectReader {
  private constructor(
    readonly validation: Validation,
    private readonly source: JsonObject,
    private readonly path: string,
  ) {}

  /** Opens `value` as an object with the given fields; other fields are reported as dropped. */
  static open(
    validation: Validation,
    value: unknown,
    path: string,
    fields: readonly string[],
  ): ObjectReader | undefined {
    if (!isJsonObject(value)) {
      validation.fail(path, 'not-an-object');
      return undefined;
    }
    for (const key of Object.keys(value)) {
      if (fields.includes(key)) continue;
      validation.unknownFields += 1;
      validation.warn(childPath(path, safeFieldName(key)), UNKNOWN_FIELD);
    }
    return new ObjectReader(validation, value, path);
  }

  pathOf(key: string): string {
    return childPath(this.path, key);
  }

  has(key: string): boolean {
    return this.raw(key) !== undefined;
  }

  raw(key: string): unknown {
    return Object.hasOwn(this.source, key) ? this.source[key] : undefined;
  }

  fail(key: string, problem: FieldProblem): void {
    this.validation.fail(this.pathOf(key), problem);
  }

  /** A required field; `fallback` stands in for a missing or invalid value (the issue is recorded). */
  required<T>(key: string, parser: Parser<T>, fallback: T): T {
    const raw = this.raw(key);
    if (raw === undefined) {
      this.fail(key, 'missing');
      return fallback;
    }
    return this.parse(key, raw, parser) ?? fallback;
  }

  optional<T>(key: string, parser: Parser<T>): T | undefined {
    const raw = this.raw(key);
    return raw === undefined ? undefined : this.parse(key, raw, parser);
  }

  object(key: string, fields: readonly string[]): ObjectReader | undefined {
    if (this.has(key)) return this.optionalObject(key, fields);
    this.fail(key, 'missing');
    return undefined;
  }

  optionalObject(key: string, fields: readonly string[]): ObjectReader | undefined {
    const raw = this.raw(key);
    if (raw === undefined) return undefined;
    return ObjectReader.open(this.validation, raw, this.pathOf(key), fields);
  }

  array(key: string): readonly unknown[] {
    const raw = this.raw(key);
    if (Array.isArray(raw)) return raw as readonly unknown[];
    this.fail(key, raw === undefined ? 'missing' : 'not-an-array');
    return [];
  }

  private parse<T>(key: string, raw: unknown, parser: Parser<T>): T | undefined {
    const parsed = parser(raw, this.validation.platform);
    if (parsed.ok) return parsed.value;
    this.fail(key, parsed.problem);
    return undefined;
  }
}

// ------------------------------------------------------------------------------------------------
// Value parsers
// ------------------------------------------------------------------------------------------------

function accept<T>(value: T): Parsed<T> {
  return { ok: true, value };
}

function reject(problem: FieldProblem): Parsed<never> {
  return { ok: false, problem };
}

/** A string parser from a check that names the problem of a string (undefined when it is fine). */
function stringParser(
  check: (value: string, platform: NodeJS.Platform) => FieldProblem | undefined,
): Parser<string> {
  return (value, platform) => {
    if (typeof value !== 'string') return reject('not-a-string');
    const problem = check(value, platform);
    return problem === undefined ? accept(value) : reject(problem);
  };
}

const anyText = stringParser(() => undefined);
const nonEmptyText = stringParser(textProblem);
const labelText = stringParser(labelProblem);
const absolutePathText = stringParser(absolutePathProblem);
const timestampText = stringParser((value) =>
  isIsoTimestamp(value) ? undefined : 'not-an-iso-timestamp',
);
const sha256Text = stringParser((value) => (SHA256_HEX.test(value) ? undefined : 'not-a-sha256'));

const uuidText: Parser<string> = (value) => {
  if (typeof value !== 'string') return reject('not-a-string');
  return isUuid(value) ? accept(value.toLowerCase()) : reject('not-a-uuid');
};

const booleanValue: Parser<boolean> = (value) =>
  typeof value === 'boolean' ? accept(value) : reject('not-a-boolean');

const revisionNumber: Parser<number> = (value) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? accept(value)
    : reject('not-a-non-negative-integer');

function oneOf<T extends string>(members: readonly T[]): Parser<T> {
  return (value) => {
    if (typeof value !== 'string') return reject('not-a-string');
    const member = members.find((candidate) => candidate === value);
    return member === undefined ? reject('unknown-value') : accept(member);
  };
}

function textProblem(value: string): FieldProblem | undefined {
  if (value.length === 0) return 'empty';
  return value.includes('\0') ? 'contains-nul' : undefined;
}

/** Same rules as the label input validator: 1..MAX_LABEL_LENGTH code points, no controls. */
function labelProblem(value: string): FieldProblem | undefined {
  if (value.trim().length === 0) return 'empty';
  if (FORBIDDEN_IN_LABELS.test(value)) return 'control-characters';
  return [...value].length > MAX_LABEL_LENGTH ? 'too-long' : undefined;
}

function absolutePathProblem(value: string, platform: NodeJS.Platform): FieldProblem | undefined {
  const problem = textProblem(value);
  if (problem !== undefined) return problem;
  const absolute =
    platform === 'win32'
      ? win32.isAbsolute(value) && WINDOWS_ABSOLUTE_PREFIX.test(value)
      : posix.isAbsolute(value);
  return absolute ? undefined : 'not-absolute';
}

function isCalendarDate(year: number, month: number, day: number): boolean {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

// ------------------------------------------------------------------------------------------------
// Document sections
// ------------------------------------------------------------------------------------------------

/** A record read from a collection, with the path it was read from (for later checks). */
interface Item<T> {
  readonly path: string;
  readonly record: T;
}

type ItemReader<T> = (validation: Validation, value: unknown, path: string) => T | undefined;

function readItems<T>(
  validation: Validation,
  values: readonly unknown[],
  collection: string,
  readItem: ItemReader<T>,
  firstIndex = 0,
): Item<T>[] {
  const items: Item<T>[] = [];
  for (let index = firstIndex; index < values.length; index += 1) {
    const path = itemPath(collection, index);
    const record = readItem(validation, values[index], path);
    if (record !== undefined) items.push({ path, record });
  }
  return items;
}

function recordsOf<T>(items: readonly Item<T>[]): T[] {
  return items.map((item) => item.record);
}

/**
 * Reads the whole document. Invalid parts are recorded as issues and replaced by fallbacks, so the
 * result is only meaningful when no issue was recorded.
 */
function readDocument(validation: Validation, raw: unknown): RegistryDocument {
  const root = ObjectReader.open(validation, raw, ROOT_PATH, DOCUMENT_FIELDS);
  if (root === undefined) return emptyRegistry('');
  requireSupportedSchema(root);
  const revision = root.required('revision', revisionNumber, 0);
  const updatedAt = root.required('updatedAt', timestampText, '');
  const accounts = readItems(validation, root.array('accounts'), 'accounts', readAccount);
  const bindings = readItems(validation, root.array('bindings'), 'bindings', readBinding);
  const shareGrants = readItems(
    validation,
    root.array('shareGrants'),
    'shareGrants',
    readShareGrant,
  );
  const importRecords = readImportRecords(root);
  const preferences = readPreferences(root);
  requireUniqueKeys(validation, accounts, bindings, shareGrants, importRecords);
  reportUnknownAccounts(validation, accounts, bindings, shareGrants, preferences);
  return {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    revision,
    updatedAt,
    accounts: recordsOf(accounts),
    bindings: recordsOf(bindings),
    shareGrants: recordsOf(shareGrants),
    importRecords: recordsOf(importRecords),
    preferences,
  };
}

function requireSupportedSchema(root: ObjectReader): void {
  const version = root.raw('schemaVersion');
  if (version === REGISTRY_SCHEMA_VERSION) return;
  if (
    typeof version === 'number' &&
    Number.isSafeInteger(version) &&
    version > REGISTRY_SCHEMA_VERSION
  ) {
    throw new AwmError('AWM-CFG-004', {
      details: {
        reason: 'newer-schema',
        schemaVersion: version,
        supportedSchemaVersion: REGISTRY_SCHEMA_VERSION,
      },
    });
  }
  root.fail('schemaVersion', version === undefined ? 'missing' : 'unsupported-version');
}

function readAccount(
  validation: Validation,
  value: unknown,
  path: string,
): AccountRecord | undefined {
  const reader = ObjectReader.open(validation, value, path, ACCOUNT_FIELDS);
  if (reader === undefined) return undefined;
  const rememberIdentity = reader.required('rememberIdentity', booleanValue, false);
  return compact<AccountRecord>({
    id: reader.required('id', uuidText, ''),
    label: reader.required('label', labelText, ''),
    color: reader.optional('color', oneOf(ACCOUNT_COLORS)),
    configDir: readConfigDir(reader),
    expectedIdentity: readIdentity(reader, 'expectedIdentity', rememberIdentity),
    rememberIdentity,
    lastVerification: readVerification(reader, rememberIdentity),
    managedDirectory: reader.required('managedDirectory', booleanValue, false),
    createdAt: reader.required('createdAt', timestampText, ''),
    updatedAt: reader.required('updatedAt', timestampText, ''),
  });
}

function readConfigDir(account: ObjectReader): ConfigDirRef {
  const reader = account.object('configDir', CONFIG_DIR_FIELDS);
  if (reader === undefined) return { kind: 'default' };
  const kind = reader.required('kind', oneOf(CONFIG_DIR_KINDS), 'default');
  if (kind === 'custom') return { kind, path: reader.required('path', absolutePathText, '') };
  if (reader.has('path')) {
    reader.validation.warn(
      reader.pathOf('path'),
      'not used by the default configuration directory; dropped',
    );
  }
  return { kind };
}

/** Identity facts; dropped with a warning when the user did not consent to remembering them. */
function readIdentity(
  owner: ObjectReader,
  key: string,
  rememberIdentity: boolean,
): AccountIdentity | undefined {
  if (!owner.has(key)) return undefined;
  if (!rememberIdentity) {
    owner.validation.warn(owner.pathOf(key), 'dropped because rememberIdentity is false');
    return undefined;
  }
  const reader = owner.optionalObject(key, IDENTITY_FIELDS);
  if (reader === undefined) return undefined;
  return compact<AccountIdentity>({
    email: reader.optional('email', anyText),
    orgId: reader.optional('orgId', anyText),
    orgName: reader.optional('orgName', anyText),
  });
}

function readVerification(
  account: ObjectReader,
  rememberIdentity: boolean,
): VerificationRecord | undefined {
  const reader = account.optionalObject('lastVerification', VERIFICATION_FIELDS);
  if (reader === undefined) return undefined;
  return compact<VerificationRecord>({
    at: reader.required('at', timestampText, ''),
    outcome: reader.required('outcome', oneOf(VERIFICATION_OUTCOMES), 'error'),
    identity: readIdentity(reader, 'identity', rememberIdentity),
    authMethod: reader.optional('authMethod', anyText),
    apiProvider: reader.optional('apiProvider', anyText),
    subscriptionType: reader.optional('subscriptionType', anyText),
    cliVersion: reader.optional('cliVersion', anyText),
    errorCode: reader.optional('errorCode', anyText),
  });
}

function readBinding(
  validation: Validation,
  value: unknown,
  path: string,
): WorkspaceBindingRecord | undefined {
  const reader = ObjectReader.open(validation, value, path, BINDING_FIELDS);
  if (reader === undefined) return undefined;
  return compact<WorkspaceBindingRecord>({
    id: reader.required('id', uuidText, ''),
    workspaceKey: reader.required('workspaceKey', nonEmptyText, ''),
    kind: reader.required('kind', oneOf(BINDING_KINDS), 'folder'),
    path: reader.required('path', absolutePathText, ''),
    displayName: reader.required('displayName', anyText, ''),
    accountId: reader.required('accountId', uuidText, ''),
    git: readGitFingerprint(reader),
    applyToWorktrees: reader.required('applyToWorktrees', booleanValue, false),
    createdAt: reader.required('createdAt', timestampText, ''),
    updatedAt: reader.required('updatedAt', timestampText, ''),
    lastSeenAt: reader.optional('lastSeenAt', timestampText),
  });
}

function readGitFingerprint(binding: ObjectReader): GitFingerprint | undefined {
  const reader = binding.optionalObject('git', GIT_FIELDS);
  if (reader === undefined) return undefined;
  return compact<GitFingerprint>({
    kind: reader.required('kind', oneOf(GIT_KINDS), 'none'),
    commonDir: reader.optional('commonDir', absolutePathText),
    remoteHash: reader.optional('remoteHash', sha256Text),
  });
}

function readShareGrant(
  validation: Validation,
  value: unknown,
  path: string,
): ShareGrantRecord | undefined {
  const reader = ObjectReader.open(validation, value, path, SHARE_GRANT_FIELDS);
  if (reader === undefined) return undefined;
  const grant = compact<ShareGrantRecord>({
    id: reader.required('id', uuidText, ''),
    mode: reader.required('mode', oneOf(SHARE_MODES), 'per-project'),
    workspaceKey: reader.optional('workspaceKey', nonEmptyText),
    workspacePath: reader.optional('workspacePath', absolutePathText),
    accountIds: readGrantAccounts(reader),
    createdAt: reader.required('createdAt', timestampText, ''),
    updatedAt: reader.required('updatedAt', timestampText, ''),
  });
  requireGrantScope(reader, grant.mode);
  return grant;
}

/** Distinct account ids of a grant; at least two are required. */
function readGrantAccounts(grant: ObjectReader): string[] {
  const validation = grant.validation;
  const path = grant.pathOf('accountIds');
  const issuesBefore = validation.issues.length;
  const ids: string[] = [];
  grant.array('accountIds').forEach((value, index) => {
    const parsed = uuidText(value, validation.platform);
    if (!parsed.ok) validation.fail(itemPath(path, index), parsed.problem);
    else if (ids.includes(parsed.value))
      validation.fail(itemPath(path, index), 'duplicate-account');
    else ids.push(parsed.value);
  });
  if (validation.issues.length === issuesBefore && ids.length < 2) {
    validation.fail(path, 'fewer-than-two-accounts');
  }
  return ids;
}

function requireGrantScope(grant: ObjectReader, mode: ShareGrantRecord['mode']): void {
  if (mode === 'per-project') {
    if (!grant.has('workspaceKey')) grant.fail('workspaceKey', 'required-for-per-project');
    return;
  }
  for (const key of ['workspaceKey', 'workspacePath']) {
    if (grant.has(key)) grant.fail(key, 'not-allowed-for-global');
  }
}

/** Import records, newest last; beyond MAX_IMPORT_RECORDS the oldest are dropped. */
function readImportRecords(root: ObjectReader): Item<ImportRecord>[] {
  const values = root.array('importRecords');
  const excess = Math.max(0, values.length - MAX_IMPORT_RECORDS);
  if (excess > 0) {
    root.validation.warn(
      'importRecords',
      `${excess} oldest record(s) dropped (limit ${MAX_IMPORT_RECORDS})`,
    );
  }
  return readItems(root.validation, values, 'importRecords', readImportRecord, excess);
}

function readImportRecord(
  validation: Validation,
  value: unknown,
  path: string,
): ImportRecord | undefined {
  const reader = ObjectReader.open(validation, value, path, IMPORT_FIELDS);
  if (reader === undefined) return undefined;
  return compact<ImportRecord>({
    id: reader.required('id', uuidText, ''),
    method: reader.required('method', oneOf(IMPORT_METHODS), 'copy'),
    sessionId: reader.required('sessionId', uuidText, ''),
    sourceAccountId: reader.required('sourceAccountId', uuidText, ''),
    targetAccountId: reader.required('targetAccountId', uuidText, ''),
    sourceSha256: reader.optional('sourceSha256', sha256Text),
    workspaceKey: reader.optional('workspaceKey', nonEmptyText),
    at: reader.required('at', timestampText, ''),
    transactionId: reader.optional('transactionId', nonEmptyText),
  });
}

function readPreferences(root: ObjectReader): RegistryPreferences {
  const reader = root.object('preferences', PREFERENCE_FIELDS);
  if (reader === undefined) return {};
  return compact<RegistryPreferences>({
    defaultAccountId: reader.optional('defaultAccountId', uuidText),
    onboardingCompletedAt: reader.optional('onboardingCompletedAt', timestampText),
  });
}

// ------------------------------------------------------------------------------------------------
// Cross-record checks
// ------------------------------------------------------------------------------------------------

function requireUniqueKeys(
  validation: Validation,
  accounts: readonly Item<AccountRecord>[],
  bindings: readonly Item<WorkspaceBindingRecord>[],
  shareGrants: readonly Item<ShareGrantRecord>[],
  importRecords: readonly Item<ImportRecord>[],
): void {
  requireUnique(validation, accounts, 'id', (record) => record.id, 'duplicate-id');
  requireUnique(validation, bindings, 'id', (record) => record.id, 'duplicate-id');
  requireUnique(
    validation,
    bindings,
    'workspaceKey',
    (record) => record.workspaceKey,
    'duplicate-workspace-key',
  );
  requireUnique(validation, shareGrants, 'id', (record) => record.id, 'duplicate-id');
  requireUnique(validation, importRecords, 'id', (record) => record.id, 'duplicate-id');
}

function requireUnique<T>(
  validation: Validation,
  items: readonly Item<T>[],
  field: string,
  keyOf: (record: T) => string,
  problem: FieldProblem,
): void {
  const seen = new Set<string>();
  for (const { path, record } of items) {
    const key = keyOf(record);
    // An empty key stands in for an invalid value that was already reported.
    if (key === '') continue;
    if (seen.has(key)) validation.fail(childPath(path, field), problem);
    seen.add(key);
  }
}

function reportUnknownAccounts(
  validation: Validation,
  accounts: readonly Item<AccountRecord>[],
  bindings: readonly Item<WorkspaceBindingRecord>[],
  shareGrants: readonly Item<ShareGrantRecord>[],
  preferences: RegistryPreferences,
): void {
  const known = new Set(accounts.map((item) => item.record.id));
  for (const { path, record } of bindings) {
    if (!known.has(record.accountId))
      validation.warn(childPath(path, 'accountId'), UNKNOWN_ACCOUNT);
  }
  for (const { path, record } of shareGrants) {
    record.accountIds.forEach((id, index) => {
      if (!known.has(id)) {
        validation.warn(itemPath(childPath(path, 'accountIds'), index), UNKNOWN_ACCOUNT);
      }
    });
  }
  const defaultAccountId = preferences.defaultAccountId;
  if (defaultAccountId !== undefined && !known.has(defaultAccountId)) {
    validation.warn('preferences.defaultAccountId', UNKNOWN_ACCOUNT);
  }
}

// ------------------------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------------------------

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Copy without the keys whose value is undefined: optional fields are omitted, never undefined. */
function compact<T extends object>(record: T): T {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as T;
}

function childPath(path: string, key: string): string {
  return path === ROOT_PATH ? key : `${path}.${key}`;
}

function itemPath(path: string, index: number): string {
  return `${path}[${index}]`;
}

function displayField(path: string): string {
  return path === ROOT_PATH ? ROOT_DISPLAY_NAME : path;
}

function safeFieldName(key: string): string {
  return SAFE_FIELD_NAME.test(key) ? key : '<redacted>';
}
