import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import { MAX_LABEL_LENGTH } from '../../../../src/domain/account';
import { MAX_IMPORT_RECORDS } from '../../../../src/domain/history';
import { emptyRegistry, type RegistryDocument } from '../../../../src/domain/registry';
import {
  isIsoTimestamp,
  registryProblemOf,
  validateRegistry,
} from '../../../../src/infrastructure/storage';
import {
  DIGEST,
  IDS,
  T0,
  catchAwmError,
  fixturePath,
  fullRegistry,
  mutableCopy,
  uuidFor,
} from './storage-test-support';

const POSIX = 'linux';
const REMOVE = Symbol('remove');
type Edit = readonly [path: string, value: unknown];

/** Sets (or, with REMOVE, deletes) the value at a path such as "accounts[0].configDir.path". */
function setAt(root: unknown, pathText: string, value: unknown): void {
  const keys = pathText.replace(/\[(\d+)\]/g, '.$1').split('.');
  const last = keys.pop() ?? '';
  let target = root as Record<string, unknown>;
  for (const key of keys) target = target[key] as Record<string, unknown>;
  if (value === REMOVE) delete target[last];
  else target[last] = value;
}

/** The full POSIX fixture with `edits` applied. */
function edited(...edits: readonly Edit[]): Record<string, unknown> {
  const document = mutableCopy(fullRegistry(POSIX));
  for (const [pathText, value] of edits) setAt(document, pathText, value);
  return document;
}

function invalidDetails(raw: unknown, platform: NodeJS.Platform = POSIX): AwmError['details'] {
  const error = catchAwmError(() => validateRegistry(raw, { platform }), 'AWM-CFG-004');
  expect(error.details.reason).toBe('invalid');
  return error.details;
}

function warningsOf(raw: unknown): string[] {
  return validateRegistry(raw, { platform: POSIX }).warnings;
}

describe('validateRegistry: accepted documents', () => {
  it('accepts a document that uses every field and returns an identical, separate copy', () => {
    const input = fullRegistry(POSIX);
    const result = validateRegistry(input, { platform: POSIX });
    expect(result.warnings).toEqual([]);
    expect(result.document).toStrictEqual(input);
    expect(result.document).not.toBe(input);
    expect(result.document.accounts[0]).not.toBe(input.accounts[0]);
  });

  it('accepts the empty registry', () => {
    const empty = emptyRegistry(T0);
    expect(validateRegistry(empty)).toStrictEqual({ document: empty, warnings: [] });
  });

  it('applies the host platform rules when no platform is given', () => {
    const input = fullRegistry(process.platform);
    expect(validateRegistry(input).document).toStrictEqual(input);
  });

  it('is not affected by later changes to the input', () => {
    const input = edited();
    const { document } = validateRegistry(input, { platform: POSIX });
    setAt(input, 'accounts[0].label', 'Changed');
    setAt(input, 'preferences.defaultAccountId', IDS.personal);
    expect(document.accounts[0]?.label).toBe('Work');
    expect(document.preferences.defaultAccountId).toBe(IDS.work);
  });

  it('normalizes uuids to lower case so references still resolve', () => {
    const upper = IDS.work.toUpperCase();
    const result = validateRegistry(
      edited(
        ['accounts[0].id', upper],
        ['bindings[0].accountId', upper],
        ['shareGrants[0].accountIds', [upper, IDS.personal.toUpperCase()]],
        ['importRecords[0].sessionId', IDS.session.toUpperCase()],
        ['preferences.defaultAccountId', upper],
      ),
      { platform: POSIX },
    );
    expect(result.warnings).toEqual([]);
    expect(result.document.accounts[0]?.id).toBe(IDS.work);
    expect(result.document.bindings[0]?.accountId).toBe(IDS.work);
    expect(result.document.shareGrants[0]?.accountIds).toEqual([IDS.work, IDS.personal]);
    expect(result.document.importRecords[0]?.sessionId).toBe(IDS.session);
    expect(result.document.preferences.defaultAccountId).toBe(IDS.work);
  });

  it.each([
    ['48 astral code points (96 UTF-16 units)', '\u{1F600}'.repeat(MAX_LABEL_LENGTH)],
    ['Arabic text', '\u062d\u0633\u0627\u0628 \u0627\u0644\u0639\u0645\u0644'],
    ['exactly the maximum length', 'x'.repeat(MAX_LABEL_LENGTH)],
  ])('accepts a label of %s', (_name, label) => {
    const { document } = validateRegistry(edited(['accounts[0].label', label]), {
      platform: POSIX,
    });
    expect(document.accounts[0]?.label).toBe(label);
  });

  it('accepts timestamps with offsets and up to nine fractional digits', () => {
    const { document } = validateRegistry(
      edited(
        ['updatedAt', '2026-12-02T12:00:00+05:30'],
        ['accounts[0].createdAt', '2026-12-02T12:00:00.123456789Z'],
        ['bindings[0].lastSeenAt', '2028-02-29T23:59:59-08:00'],
      ),
      { platform: POSIX },
    );
    expect(document.updatedAt).toBe('2026-12-02T12:00:00+05:30');
  });
});

describe('validateRegistry: rejected documents', () => {
  it.each([
    ['an array', []],
    ['null', null],
    ['a string', 'registry'],
    ['a number', 42],
  ])('rejects %s as the document', (_name, raw) => {
    expect(invalidDetails(raw)).toMatchObject({ field: '(document)', problem: 'not-an-object' });
  });

  const cases: ReadonlyArray<readonly [string, readonly Edit[], string, string]> = [
    ['schemaVersion missing', [['schemaVersion', REMOVE]], 'schemaVersion', 'missing'],
    ['schemaVersion 0', [['schemaVersion', 0]], 'schemaVersion', 'unsupported-version'],
    ['schemaVersion as text', [['schemaVersion', '1']], 'schemaVersion', 'unsupported-version'],
    ['schemaVersion 1.5', [['schemaVersion', 1.5]], 'schemaVersion', 'unsupported-version'],
    ['negative revision', [['revision', -1]], 'revision', 'not-a-non-negative-integer'],
    ['fractional revision', [['revision', 1.5]], 'revision', 'not-a-non-negative-integer'],
    ['revision as text', [['revision', '7']], 'revision', 'not-a-non-negative-integer'],
    ['free-text updatedAt', [['updatedAt', 'yesterday']], 'updatedAt', 'not-an-iso-timestamp'],
    [
      'impossible date',
      [['updatedAt', '2026-02-30T00:00:00.000Z']],
      'updatedAt',
      'not-an-iso-timestamp',
    ],
    [
      'timestamp without zone',
      [['updatedAt', '2026-12-02T12:00:00']],
      'updatedAt',
      'not-an-iso-timestamp',
    ],
    ['date without time', [['updatedAt', '2026-12-02']], 'updatedAt', 'not-an-iso-timestamp'],
    ['accounts missing', [['accounts', REMOVE]], 'accounts', 'missing'],
    ['accounts not a list', [['accounts', {}]], 'accounts', 'not-an-array'],
    ['account not an object', [['accounts[0]', 'Work']], 'accounts[0]', 'not-an-object'],
    ['account null', [['accounts[0]', null]], 'accounts[0]', 'not-an-object'],
    ['account id not a uuid', [['accounts[0].id', 'work']], 'accounts[0].id', 'not-a-uuid'],
    ['account id a number', [['accounts[0].id', 42]], 'accounts[0].id', 'not-a-string'],
    ['account id missing', [['accounts[0].id', REMOVE]], 'accounts[0].id', 'missing'],
    ['empty label', [['accounts[0].label', '']], 'accounts[0].label', 'empty'],
    ['blank label', [['accounts[0].label', '   ']], 'accounts[0].label', 'empty'],
    [
      'label too long',
      [['accounts[0].label', 'x'.repeat(MAX_LABEL_LENGTH + 1)]],
      'accounts[0].label',
      'too-long',
    ],
    [
      'label with a bidi override',
      [['accounts[0].label', 'Work\u202egnp.exe']],
      'accounts[0].label',
      'control-characters',
    ],
    [
      'label with a tab',
      [['accounts[0].label', 'Wo\trk']],
      'accounts[0].label',
      'control-characters',
    ],
    [
      'label with a NUL',
      [['accounts[0].label', 'Wo\u0000rk']],
      'accounts[0].label',
      'control-characters',
    ],
    ['unknown color', [['accounts[0].color', 'pink']], 'accounts[0].color', 'unknown-value'],
    ['null color', [['accounts[0].color', null]], 'accounts[0].color', 'not-a-string'],
    ['configDir missing', [['accounts[0].configDir', REMOVE]], 'accounts[0].configDir', 'missing'],
    [
      'configDir not an object',
      [['accounts[0].configDir', '/awm-fixtures/x']],
      'accounts[0].configDir',
      'not-an-object',
    ],
    [
      'unknown configDir kind',
      [['accounts[0].configDir.kind', 'shared']],
      'accounts[0].configDir.kind',
      'unknown-value',
    ],
    [
      'custom configDir without path',
      [['accounts[0].configDir.path', REMOVE]],
      'accounts[0].configDir.path',
      'missing',
    ],
    [
      'relative configDir path',
      [['accounts[0].configDir.path', 'accounts/work']],
      'accounts[0].configDir.path',
      'not-absolute',
    ],
    [
      'tilde configDir path',
      [['accounts[0].configDir.path', '~/accounts/work']],
      'accounts[0].configDir.path',
      'not-absolute',
    ],
    [
      'Windows configDir path on POSIX',
      [['accounts[0].configDir.path', 'C:\\accounts\\work']],
      'accounts[0].configDir.path',
      'not-absolute',
    ],
    [
      'empty configDir path',
      [['accounts[0].configDir.path', '']],
      'accounts[0].configDir.path',
      'empty',
    ],
    [
      'configDir path with a NUL',
      [['accounts[0].configDir.path', '/awm\u0000x']],
      'accounts[0].configDir.path',
      'contains-nul',
    ],
    [
      'rememberIdentity as text',
      [['accounts[0].rememberIdentity', 'yes']],
      'accounts[0].rememberIdentity',
      'not-a-boolean',
    ],
    [
      'rememberIdentity missing',
      [['accounts[0].rememberIdentity', REMOVE]],
      'accounts[0].rememberIdentity',
      'missing',
    ],
    [
      'managedDirectory missing',
      [['accounts[0].managedDirectory', REMOVE]],
      'accounts[0].managedDirectory',
      'missing',
    ],
    [
      'account createdAt invalid',
      [['accounts[0].createdAt', 'now']],
      'accounts[0].createdAt',
      'not-an-iso-timestamp',
    ],
    [
      'identity not an object',
      [['accounts[0].expectedIdentity', 'owner']],
      'accounts[0].expectedIdentity',
      'not-an-object',
    ],
    [
      'identity e-mail a number',
      [['accounts[0].expectedIdentity.email', 42]],
      'accounts[0].expectedIdentity.email',
      'not-a-string',
    ],
    [
      'unknown verification outcome',
      [['accounts[0].lastVerification.outcome', 'great']],
      'accounts[0].lastVerification.outcome',
      'unknown-value',
    ],
    [
      'verification time missing',
      [['accounts[0].lastVerification.at', REMOVE]],
      'accounts[0].lastVerification.at',
      'missing',
    ],
    [
      'verification identity org a number',
      [['accounts[0].lastVerification.identity.orgId', 1]],
      'accounts[0].lastVerification.identity.orgId',
      'not-a-string',
    ],
    [
      'verification cliVersion a number',
      [['accounts[0].lastVerification.cliVersion', 2]],
      'accounts[0].lastVerification.cliVersion',
      'not-a-string',
    ],
    ['duplicate account id', [['accounts[1].id', IDS.work]], 'accounts[1].id', 'duplicate-id'],
    [
      'duplicate account id differing in case',
      [['accounts[1].id', IDS.work.toUpperCase()]],
      'accounts[1].id',
      'duplicate-id',
    ],
    ['bindings missing', [['bindings', REMOVE]], 'bindings', 'missing'],
    ['binding not an object', [['bindings[0]', 'app']], 'bindings[0]', 'not-an-object'],
    ['grant not an object', [['shareGrants[0]', 1]], 'shareGrants[0]', 'not-an-object'],
    [
      'import record not an object',
      [['importRecords[0]', []]],
      'importRecords[0]',
      'not-an-object',
    ],
    ['binding kind empty', [['bindings[0].kind', 'empty']], 'bindings[0].kind', 'unknown-value'],
    [
      'binding kind untitled',
      [['bindings[0].kind', 'untitled-multi-root']],
      'bindings[0].kind',
      'unknown-value',
    ],
    [
      'relative binding path',
      [['bindings[0].path', 'repos/app']],
      'bindings[0].path',
      'not-absolute',
    ],
    [
      'empty workspace key',
      [['bindings[0].workspaceKey', '']],
      'bindings[0].workspaceKey',
      'empty',
    ],
    [
      'displayName missing',
      [['bindings[0].displayName', REMOVE]],
      'bindings[0].displayName',
      'missing',
    ],
    [
      'displayName a number',
      [['bindings[0].displayName', 5]],
      'bindings[0].displayName',
      'not-a-string',
    ],
    [
      'binding account not a uuid',
      [['bindings[0].accountId', 'work']],
      'bindings[0].accountId',
      'not-a-uuid',
    ],
    [
      'applyToWorktrees as text',
      [['bindings[0].applyToWorktrees', 'true']],
      'bindings[0].applyToWorktrees',
      'not-a-boolean',
    ],
    ['git not an object', [['bindings[0].git', 'main']], 'bindings[0].git', 'not-an-object'],
    [
      'unknown git kind',
      [['bindings[0].git.kind', 'svn']],
      'bindings[0].git.kind',
      'unknown-value',
    ],
    [
      'remote hash not SHA-256',
      [['bindings[0].git.remoteHash', 'abc123']],
      'bindings[0].git.remoteHash',
      'not-a-sha256',
    ],
    [
      'relative git common dir',
      [['bindings[0].git.commonDir', '.git']],
      'bindings[0].git.commonDir',
      'not-absolute',
    ],
    [
      'lastSeenAt invalid',
      [['bindings[0].lastSeenAt', 'soon']],
      'bindings[0].lastSeenAt',
      'not-an-iso-timestamp',
    ],
    ['duplicate binding id', [['bindings[1].id', IDS.binding]], 'bindings[1].id', 'duplicate-id'],
    [
      'duplicate workspace key',
      [['bindings[1].workspaceKey', fixturePath(POSIX, 'repos', 'app').toLowerCase()]],
      'bindings[1].workspaceKey',
      'duplicate-workspace-key',
    ],
    ['share grants not a list', [['shareGrants', 'none']], 'shareGrants', 'not-an-array'],
    [
      'grant mode isolated',
      [['shareGrants[0].mode', 'isolated']],
      'shareGrants[0].mode',
      'unknown-value',
    ],
    [
      'grant with one account',
      [['shareGrants[0].accountIds', [IDS.work]]],
      'shareGrants[0].accountIds',
      'fewer-than-two-accounts',
    ],
    [
      'grant naming an account twice',
      [['shareGrants[0].accountIds', [IDS.work, IDS.work]]],
      'shareGrants[0].accountIds[1]',
      'duplicate-account',
    ],
    [
      'grant account not a uuid',
      [['shareGrants[0].accountIds', [IDS.work, 'personal']]],
      'shareGrants[0].accountIds[1]',
      'not-a-uuid',
    ],
    [
      'grant accounts not a list',
      [['shareGrants[0].accountIds', IDS.work]],
      'shareGrants[0].accountIds',
      'not-an-array',
    ],
    [
      'per-project grant without workspace key',
      [['shareGrants[0].workspaceKey', REMOVE]],
      'shareGrants[0].workspaceKey',
      'required-for-per-project',
    ],
    [
      'global grant with workspace key',
      [['shareGrants[1].workspaceKey', '/awm-fixtures/repos/app']],
      'shareGrants[1].workspaceKey',
      'not-allowed-for-global',
    ],
    [
      'global grant with workspace path',
      [['shareGrants[1].workspacePath', '/awm-fixtures/repos/app']],
      'shareGrants[1].workspacePath',
      'not-allowed-for-global',
    ],
    [
      'relative grant workspace path',
      [['shareGrants[0].workspacePath', 'repos/app']],
      'shareGrants[0].workspacePath',
      'not-absolute',
    ],
    ['duplicate grant id', [['shareGrants[1].id', IDS.grant]], 'shareGrants[1].id', 'duplicate-id'],
    ['import records missing', [['importRecords', REMOVE]], 'importRecords', 'missing'],
    [
      'unknown import method',
      [['importRecords[0].method', 'move']],
      'importRecords[0].method',
      'unknown-value',
    ],
    [
      'import session id not a uuid',
      [['importRecords[0].sessionId', 'abc']],
      'importRecords[0].sessionId',
      'not-a-uuid',
    ],
    [
      'import digest not SHA-256',
      [['importRecords[0].sourceSha256', 'xyz']],
      'importRecords[0].sourceSha256',
      'not-a-sha256',
    ],
    [
      'empty transaction id',
      [['importRecords[0].transactionId', '']],
      'importRecords[0].transactionId',
      'empty',
    ],
    ['import time missing', [['importRecords[0].at', REMOVE]], 'importRecords[0].at', 'missing'],
    [
      'import target missing',
      [['importRecords[0].targetAccountId', REMOVE]],
      'importRecords[0].targetAccountId',
      'missing',
    ],
    ['preferences missing', [['preferences', REMOVE]], 'preferences', 'missing'],
    ['preferences a list', [['preferences', []]], 'preferences', 'not-an-object'],
    [
      'default account not a uuid',
      [['preferences.defaultAccountId', 'work']],
      'preferences.defaultAccountId',
      'not-a-uuid',
    ],
    [
      'onboarding marker invalid',
      [['preferences.onboardingCompletedAt', 'done']],
      'preferences.onboardingCompletedAt',
      'not-an-iso-timestamp',
    ],
  ];

  it.each(cases)('rejects %s', (_name, edits, field, problem) => {
    expect(invalidDetails(edited(...edits))).toMatchObject({ field, problem, issueCount: 1 });
  });

  it('rejects a duplicate import record id', () => {
    const document = edited();
    const records = document.importRecords as unknown[];
    records.push({ ...(records[0] as object) });
    expect(invalidDetails(document)).toMatchObject({
      field: 'importRecords[1].id',
      problem: 'duplicate-id',
    });
  });

  it('collects every issue and lists the first ten in the details', () => {
    const details = invalidDetails(
      edited(
        ['revision', -1],
        ['accounts[0].label', ''],
        ['accounts[1]', 7],
        ['bindings[0].id', 1],
        ['bindings[0].kind', 1],
        ['bindings[0].path', 1],
      ),
    );
    expect(details.field).toBe('revision');
    expect(details.problem).toBe('not-a-non-negative-integer');
    expect(details.issueCount).toBe(6);
    expect(details.issues).toBe(
      [
        'revision: not-a-non-negative-integer',
        'accounts[0].label: empty',
        'accounts[1]: not-an-object',
        'bindings[0].id: not-a-string',
        'bindings[0].kind: not-a-string',
        'bindings[0].path: not-a-string',
      ].join('; '),
    );
  });

  it('caps the issue list at ten entries but counts all of them', () => {
    const accounts = Array.from({ length: 12 }, () => 'not an account');
    const details = invalidDetails(edited(['accounts', accounts]));
    expect(details.issueCount).toBe(12);
    expect(String(details.issues).split('; ')).toHaveLength(10);
  });

  it('never puts field values into the error details', () => {
    const details = invalidDetails(
      edited(
        ['accounts[0].label', `owner@example.com ${'x'.repeat(MAX_LABEL_LENGTH)}`],
        ['accounts[0].configDir.path', 'private-folder/clients'],
        ['bindings[0].displayName', 404],
      ),
    );
    const text = JSON.stringify(details);
    expect(details.issueCount).toBe(3);
    expect(text).not.toContain('owner@example.com');
    expect(text).not.toContain('private-folder');
    expect(text).not.toContain('404');
  });

  it('throws the newer-schema error before looking at anything else', () => {
    for (const raw of [
      { schemaVersion: 2 },
      { schemaVersion: 7, accounts: 'whatever', extra: 1 },
    ]) {
      const error = catchAwmError(() => validateRegistry(raw), 'AWM-CFG-004');
      expect(error.details).toStrictEqual({
        reason: 'newer-schema',
        schemaVersion: raw.schemaVersion,
        supportedSchemaVersion: 1,
      });
      expect(registryProblemOf(error)).toBe('newer-schema');
    }
  });
});

describe('validateRegistry: repairs and findings reported as warnings', () => {
  it('drops unknown fields at every level and names them', () => {
    const result = validateRegistry(
      edited(
        ['extra', true],
        ['accounts[0].nickname', 'w'],
        ['accounts[0].configDir.flags', 1],
        ['accounts[0].expectedIdentity.phone', '1'],
        ['accounts[0].lastVerification.debug', {}],
        ['accounts[0].lastVerification.identity.avatar', 'a'],
        ['bindings[0].git.branch', 'main'],
        ['shareGrants[0].note', 'n'],
        ['importRecords[0].size', 3],
        ['preferences.theme', 'dark'],
      ),
      { platform: POSIX },
    );
    expect(result.document).toStrictEqual(fullRegistry(POSIX));
    expect(result.warnings).toEqual([
      'extra: unknown field dropped',
      'accounts[0].nickname: unknown field dropped',
      'accounts[0].configDir.flags: unknown field dropped',
      'accounts[0].expectedIdentity.phone: unknown field dropped',
      'accounts[0].lastVerification.debug: unknown field dropped',
      'accounts[0].lastVerification.identity.avatar: unknown field dropped',
      'bindings[0].git.branch: unknown field dropped',
      'shareGrants[0].note: unknown field dropped',
      'importRecords[0].size: unknown field dropped',
      'preferences.theme: unknown field dropped',
    ]);
  });

  it('does not echo unknown field names that are not identifiers', () => {
    const document = edited(['/awm-fixtures/a b', 1]);
    const accounts = document.accounts as Array<Record<string, unknown>>;
    accounts[0] = { ...accounts[0], 'owner@example.com': 'x' };
    const warnings = warningsOf(document);
    expect(warnings.join('\n')).not.toMatch(/example|awm-fixtures/);
    expect(warnings).toEqual([
      '<redacted>: unknown field dropped',
      'accounts[0].<redacted>: unknown field dropped',
    ]);
  });

  it('keeps but reports references to unknown accounts', () => {
    const result = validateRegistry(
      edited(
        ['bindings[0].accountId', IDS.unknownAccount],
        ['shareGrants[1].accountIds', [IDS.work, IDS.unknownAccount]],
        ['preferences.defaultAccountId', IDS.unknownAccount],
      ),
      { platform: POSIX },
    );
    expect(result.document.bindings[0]?.accountId).toBe(IDS.unknownAccount);
    expect(result.document.shareGrants[1]?.accountIds).toEqual([IDS.work, IDS.unknownAccount]);
    expect(result.document.preferences.defaultAccountId).toBe(IDS.unknownAccount);
    expect(result.warnings).toEqual([
      'bindings[0].accountId: references an unknown account',
      'shareGrants[1].accountIds[1]: references an unknown account',
      'preferences.defaultAccountId: references an unknown account',
    ]);
  });

  it('drops identity values of accounts that did not consent to remembering them', () => {
    const result = validateRegistry(
      edited(
        ['accounts[1].expectedIdentity', { email: 'someone@example.com' }],
        ['accounts[1].lastVerification.identity', { orgId: 'org-2' }],
      ),
      { platform: POSIX },
    );
    const personal = result.document.accounts[1];
    expect(personal?.expectedIdentity).toBeUndefined();
    expect(personal?.lastVerification).toStrictEqual({
      at: T0,
      outcome: 'error',
      errorCode: 'AWM-PROC-002',
    });
    expect(JSON.stringify(result.document)).not.toContain('someone@example.com');
    expect(result.warnings).toEqual([
      'accounts[1].expectedIdentity: dropped because rememberIdentity is false',
      'accounts[1].lastVerification.identity: dropped because rememberIdentity is false',
    ]);
  });

  it(`keeps only the newest ${MAX_IMPORT_RECORDS} import records`, () => {
    const total = MAX_IMPORT_RECORDS + 2;
    const records = Array.from({ length: total }, (_, index) => ({
      id: uuidFor(index + 1),
      method: 'fork',
      sessionId: IDS.session,
      sourceAccountId: IDS.work,
      targetAccountId: IDS.personal,
      at: T0,
    }));
    // The dropped (oldest) records are not validated: an invalid one does not reject the document.
    records[0] = { ...records[0], id: 'not-a-uuid' } as (typeof records)[number];
    const result = validateRegistry(edited(['importRecords', records]), { platform: POSIX });
    expect(result.document.importRecords).toHaveLength(MAX_IMPORT_RECORDS);
    expect(result.document.importRecords[0]?.id).toBe(uuidFor(3));
    expect(result.document.importRecords.at(-1)?.id).toBe(uuidFor(total));
    expect(result.warnings).toEqual([
      `importRecords: 2 oldest record(s) dropped (limit ${MAX_IMPORT_RECORDS})`,
    ]);
  });

  it('reports invalid import records with their original index after the cap', () => {
    const records = Array.from({ length: MAX_IMPORT_RECORDS + 1 }, (_, index) => ({
      id: uuidFor(index + 1),
      method: 'copy',
      sessionId: IDS.session,
      sourceAccountId: IDS.work,
      targetAccountId: IDS.personal,
      at: T0,
    }));
    records[MAX_IMPORT_RECORDS] = {
      ...records[MAX_IMPORT_RECORDS],
      at: 'later',
    } as (typeof records)[number];
    expect(invalidDetails(edited(['importRecords', records]))).toMatchObject({
      field: `importRecords[${MAX_IMPORT_RECORDS}].at`,
      problem: 'not-an-iso-timestamp',
    });
  });

  it('drops a path given for the default configuration directory', () => {
    const result = validateRegistry(edited(['accounts[1].configDir.path', '/awm-fixtures/x']), {
      platform: POSIX,
    });
    expect(result.document.accounts[1]?.configDir).toStrictEqual({ kind: 'default' });
    expect(result.warnings).toEqual([
      'accounts[1].configDir.path: not used by the default configuration directory; dropped',
    ]);
  });
});

describe('validateRegistry: content of a newer build (unknownContent: refuse)', () => {
  const refuse = { platform: POSIX, unknownContent: 'refuse' } as const;

  it('accepts a document with only known content', () => {
    expect(validateRegistry(fullRegistry(POSIX), refuse).warnings).toEqual([]);
  });

  it('reports unknown fields as a newer schema instead of dropping them', () => {
    const error = catchAwmError(
      () => validateRegistry(edited(['preferences.theme', 'dark'], ['extra', 1]), refuse),
      'AWM-CFG-004',
    );
    expect(registryProblemOf(error)).toBe('newer-schema');
    expect(error.details).toMatchObject({
      unknownContent: true,
      unknownFields: 2,
      unknownValues: 0,
      schemaVersion: 1,
      supportedSchemaVersion: 1,
    });
  });

  it('reports unknown enum values as a newer schema and names the field, never the value', () => {
    const error = catchAwmError(
      () => validateRegistry(edited(['accounts[0].color', 'ultraviolet']), refuse),
      'AWM-CFG-004',
    );
    expect(registryProblemOf(error)).toBe('newer-schema');
    expect(error.details).toMatchObject({ unknownValues: 1, field: 'accounts[0].color' });
    expect(JSON.stringify(error.details)).not.toContain('ultraviolet');
  });

  it('keeps a document with any other problem invalid, also next to unknown content', () => {
    const error = catchAwmError(
      () => validateRegistry(edited(['extra', 1], ['accounts[0].label', 7]), refuse),
      'AWM-CFG-004',
    );
    expect(registryProblemOf(error)).toBe('invalid');
  });

  it('still drops unknown fields by default (mutation results)', () => {
    const { document, warnings } = validateRegistry(edited(['extra', 1]), { platform: POSIX });
    expect(warnings).toEqual(['extra: unknown field dropped']);
    expect(document).not.toHaveProperty('extra');
  });
});

describe('validateRegistry: platform path rules', () => {
  function configDirProblem(value: string, platform: NodeJS.Platform): unknown {
    const document = mutableCopy(fullRegistry(platform));
    setAt(document, 'accounts[0].configDir.path', value);
    try {
      validateRegistry(document, { platform });
      return undefined;
    } catch (error) {
      return (error as AwmError).details.problem;
    }
  }

  it.each([
    'C:\\awm-fixtures\\work',
    'c:/awm-fixtures/work',
    '\\\\server\\share\\work',
    '\\\\?\\C:\\awm-fixtures\\work',
  ])('accepts the Windows absolute path %s on win32', (value) => {
    expect(configDirProblem(value, 'win32')).toBeUndefined();
  });

  // The same rule as the input validator: forward-slash UNC and rooted paths without a drive are refused.
  it.each([
    '/awm-fixtures/work',
    '//server/share/work',
    'awm-fixtures\\work',
    '\\awm-fixtures\\work',
    'C:awm',
    '~\\work',
  ])('rejects %s on win32', (value) => {
    expect(configDirProblem(value, 'win32')).toBe('not-absolute');
  });

  it.each(['darwin', 'linux'] as const)('applies POSIX rules on %s', (platform) => {
    expect(configDirProblem('/awm-fixtures/work', platform)).toBeUndefined();
    expect(configDirProblem('C:\\awm-fixtures\\work', platform)).toBe('not-absolute');
    expect(configDirProblem('awm-fixtures/work', platform)).toBe('not-absolute');
  });
});

describe('isIsoTimestamp', () => {
  it.each([
    '2026-12-02T12:00:00.000Z',
    '2026-12-02T12:00:00Z',
    '2026-12-02T12:00:00.1Z',
    '2026-12-02T12:00:00.123456789Z',
    '2026-12-02T12:00:00+05:30',
    '2026-12-02T00:00:00-23:59',
    '2028-02-29T00:00:00Z',
  ])('accepts %s', (value) => {
    expect(isIsoTimestamp(value)).toBe(true);
  });

  it.each([
    '2026-02-29T00:00:00Z',
    '2026-04-31T00:00:00Z',
    '2026-13-01T00:00:00Z',
    '2026-00-10T00:00:00Z',
    '2026-12-02T24:00:00Z',
    '2026-12-02T12:60:00Z',
    '2026-12-02T12:00:60Z',
    '2026-12-02T12:00:00',
    '2026-12-02T12:00Z',
    '2026-12-02',
    '2026-12-02T12:00:00.Z',
    '2026-12-02T12:00:00+24:00',
    ' 2026-12-02T12:00:00Z',
    '2026-12-02T12:00:00Z\n',
    'yesterday',
    '',
  ])('rejects %j', (value) => {
    expect(isIsoTimestamp(value)).toBe(false);
  });
});

describe('registryProblemOf', () => {
  it('names the problem of registry validation errors only', () => {
    expect(registryProblemOf(new AwmError('AWM-CFG-004', { details: { reason: 'invalid' } }))).toBe(
      'invalid',
    );
    expect(
      registryProblemOf(new AwmError('AWM-CFG-004', { details: { reason: 'newer-schema' } })),
    ).toBe('newer-schema');
    expect(registryProblemOf(new AwmError('AWM-CFG-004'))).toBeUndefined();
    expect(
      registryProblemOf(new AwmError('AWM-VAL-001', { details: { reason: 'invalid' } })),
    ).toBeUndefined();
    expect(registryProblemOf(new Error('invalid'))).toBeUndefined();
    expect(registryProblemOf(undefined)).toBeUndefined();
  });

  it('identifies the errors thrown for invalid documents', () => {
    const error = catchAwmError(() => validateRegistry({}), 'AWM-CFG-004');
    expect(registryProblemOf(error)).toBe('invalid');
  });
});

describe('validateRegistry: typing of the returned document', () => {
  it('produces a document usable as RegistryDocument with optional fields omitted', () => {
    const document: RegistryDocument = validateRegistry(fullRegistry(POSIX), {
      platform: POSIX,
    }).document;
    expect(Object.keys(document.accounts[1] ?? {})).toEqual([
      'id',
      'label',
      'configDir',
      'rememberIdentity',
      'lastVerification',
      'managedDirectory',
      'createdAt',
      'updatedAt',
    ]);
    expect(document.importRecords[0]?.sourceSha256).toBe(DIGEST);
  });
});
