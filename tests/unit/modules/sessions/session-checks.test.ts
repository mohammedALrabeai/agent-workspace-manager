/**
 * Validation of the data that crosses the UI boundary (queries, session summaries, import plans) and the
 * small shared rules of the sessions module.
 */
import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { SessionSummary } from '../../../../src/domain/session';
import type { AccountView } from '../../../../src/modules/accounts/types';
import type { SessionImportPlan, SessionQuery } from '../../../../src/modules/sessions';
import {
  IN_USE_WINDOW_MS,
  invalidInput,
  isRecentlyModified,
  isoTime,
  ownerOf,
  requireAbsolutePath,
  requireAccountId,
  requireFolderName,
  requireImportMethod,
  requirePlan,
  requireQuery,
  requireSessionSummary,
  requireUsableAccountFolder,
  searchText,
} from '../../../../src/modules/sessions/session-checks';
import { testUuid } from '../../../fixtures/transcripts/builder';
import { expectThrownAwmError } from '../../../fixtures/transcripts/support';

const SUMMARY: SessionSummary = {
  sessionId: testUuid(1),
  location: {
    accountId: testUuid(1, 'acc0000a'),
    configDir: '/home/tester/.claude-clients/a',
    projectDirName: '-work-app',
    filePath: `/home/tester/.claude-clients/a/projects/-work-app/${testUuid(1)}.jsonl`,
    viaSharedStore: false,
  },
  cwd: '/work/app',
  createdAt: '2026-11-30T10:00:01.000Z',
  modifiedAt: '2026-12-02T11:00:00.000Z',
  sizeBytes: 100,
  health: 'ok',
};

const PLAN: SessionImportPlan = {
  method: 'copy',
  session: SUMMARY,
  sourceAccountId: testUuid(1, 'acc0000a'),
  targetAccountId: testUuid(2, 'acc0000a'),
  cwd: '/work/app',
  blockers: ['policy-denies'],
  warnings: ['possibly-in-use'],
  copies: [{ source: '/a/x.jsonl', destination: '/b/x.jsonl', kind: 'file' }],
  bytes: 100,
};

describe('identifiers and paths', () => {
  it('accepts non-empty account ids and refuses anything else', () => {
    expect(requireAccountId('abc', 'f')).toBe('abc');
    for (const value of ['', 'a\0b', 7, undefined]) {
      expectThrownAwmError(() => requireAccountId(value, 'f'), 'AWM-VAL-001');
    }
  });

  it('checks absolute paths with the rules of the given platform', () => {
    expect(requireAbsolutePath('/x', 'f', 'linux')).toBe('/x');
    expect(requireAbsolutePath('C:\\x', 'f', 'win32')).toBe('C:\\x');
    expectThrownAwmError(() => requireAbsolutePath('/x', 'f', 'win32'), 'AWM-VAL-001');
    expectThrownAwmError(() => requireAbsolutePath('x', 'f', 'linux'), 'AWM-VAL-001');
    expectThrownAwmError(() => requireAbsolutePath(5, 'f', 'linux'), 'AWM-VAL-001');
  });

  it('accepts one plain folder name only', () => {
    expect(requireFolderName('-work-app', 'f')).toBe('-work-app');
    for (const value of ['', '.', '..', 'a/b', 'a\\b', 'C:', 'a\0', 3]) {
      expectThrownAwmError(() => requireFolderName(value, 'f'), 'AWM-VAL-001');
    }
  });

  it('knows the two import methods', () => {
    expect(requireImportMethod('fork')).toBe('fork');
    expect(requireImportMethod('copy')).toBe('copy');
    expectThrownAwmError(() => requireImportMethod('link'), 'AWM-VAL-001');
  });

  it('describes invalid input without values', () => {
    const error = invalidInput('field', 'reason');
    expect(error).toBeInstanceOf(AwmError);
    expect(error.details).toEqual({ field: 'field', reason: 'reason' });
  });
});

describe('requireSessionSummary', () => {
  it('accepts a catalog summary and names its owner', () => {
    expect(requireSessionSummary(SUMMARY, 'linux')).toBe(SUMMARY);
    expect(ownerOf(SUMMARY)).toBe(SUMMARY.location.accountId);
    const { cwd: _cwd, createdAt: _createdAt, ...minimal } = SUMMARY;
    expect(requireSessionSummary(minimal, 'linux')).toBe(minimal);
  });

  it.each([
    ['not an object', null],
    ['session id', { ...SUMMARY, sessionId: 'x' }],
    ['location', { ...SUMMARY, location: 'x' }],
    ['account', { ...SUMMARY, location: { ...SUMMARY.location, accountId: undefined } }],
    ['config dir', { ...SUMMARY, location: { ...SUMMARY.location, configDir: 'rel' } }],
    ['file path', { ...SUMMARY, location: { ...SUMMARY.location, filePath: 'rel.jsonl' } }],
    ['folder name', { ...SUMMARY, location: { ...SUMMARY.location, projectDirName: '..' } }],
    ['shared store', { ...SUMMARY, location: { ...SUMMARY.location, viaSharedStore: true } }],
    ['cwd', { ...SUMMARY, cwd: 'relative' }],
    ['created at', { ...SUMMARY, createdAt: 5 }],
    ['modified at', { ...SUMMARY, modifiedAt: undefined }],
    ['size', { ...SUMMARY, sizeBytes: Number.POSITIVE_INFINITY }],
    ['health', { ...SUMMARY, health: 'fine' }],
  ])('refuses a summary with an invalid %s', (_label, value) => {
    expectThrownAwmError(() => requireSessionSummary(value, 'linux'), 'AWM-VAL-001');
  });
});

describe('requireQuery', () => {
  it('de-duplicates folders and accounts and normalizes the search text', () => {
    const query: SessionQuery = {
      workspaceFolders: ['/a', '/a', '/b'],
      accountIds: ['x', 'x', 'y'],
      windowAccountId: 'x',
      text: '  Ä\u0301 Mix ',
      includeUnhealthy: true,
    };
    expect(requireQuery(query, 'linux')).toEqual({
      workspaceFolders: ['/a', '/b'],
      accountIds: ['x', 'y'],
      windowAccountId: 'x',
      text: 'ä\u0301 mix'.normalize('NFC'),
      includeUnhealthy: true,
    });
  });

  it('leaves out optional filters that are not set', () => {
    expect(requireQuery({ workspaceFolders: [], accountIds: [], text: '   ' }, 'linux')).toEqual({
      workspaceFolders: [],
      accountIds: [],
      includeUnhealthy: false,
    });
  });

  it('normalizes search text', () => {
    expect(searchText('  ÉCOLE ')).toBe('école');
  });
});

describe('requirePlan', () => {
  it('accepts a well-formed plan', () => {
    expect(requirePlan(PLAN, 'linux')).toBe(PLAN);
    expect(requirePlan({ ...PLAN, forkSpec: { args: [] } }, 'linux')).toBeDefined();
  });

  it.each([
    ['target account', { ...PLAN, targetAccountId: '' }],
    ['copies', { ...PLAN, copies: {} }],
    ['copy destination', { ...PLAN, copies: [{ source: '/a', destination: 'b', kind: 'file' }] }],
    ['bytes', { ...PLAN, bytes: '100' }],
    ['blockers', { ...PLAN, blockers: [1] }],
    ['source identity', { ...PLAN, sourceIdentity: 'abc' }],
    ['source hash', { ...PLAN, sourceIdentity: { sizeBytes: 1, mtimeMs: 1, sha256: 'ABC' } }],
    [
      'source size',
      { ...PLAN, sourceIdentity: { sizeBytes: -1, mtimeMs: 1, sha256: 'a'.repeat(64) } },
    ],
    [
      'source time',
      { ...PLAN, sourceIdentity: { sizeBytes: 1, mtimeMs: '1', sha256: 'a'.repeat(64) } },
    ],
  ])('refuses a plan with an invalid %s', (_label, value) => {
    expectThrownAwmError(() => requirePlan(value, 'linux'), 'AWM-VAL-001');
  });

  it('accepts the content identity a plan was confirmed with and the volume blocker', () => {
    const bound = {
      ...PLAN,
      blockers: ['target-on-other-volume' as const],
      sourceIdentity: { sizeBytes: 10, mtimeMs: 1_796_212_800_000.5, sha256: 'a'.repeat(64) },
    };
    expect(requirePlan(bound, 'linux')).toBe(bound);
  });
});

describe('shared rules', () => {
  it('treats files changed within the last minute as possibly in use', () => {
    const now = Date.parse('2026-12-02T12:00:00.000Z');
    expect(isRecentlyModified(now - IN_USE_WINDOW_MS + 1, now)).toBe(true);
    expect(isRecentlyModified(now + 5_000, now)).toBe(true);
    expect(isRecentlyModified(now - IN_USE_WINDOW_MS, now)).toBe(false);
  });

  it('formats file times and falls back to the epoch for impossible ones', () => {
    expect(isoTime(0)).toBe('1970-01-01T00:00:00.000Z');
    expect(isoTime(Date.parse('2026-12-02T12:00:00.000Z'))).toBe('2026-12-02T12:00:00.000Z');
    expect(isoTime(Number.NaN)).toBe('1970-01-01T00:00:00.000Z');
    expect(isoTime(8.64e15 + 1)).toBe('1970-01-01T00:00:00.000Z');
  });

  it('requires custom account folders to exist, but not the default folder', () => {
    const view = (kind: 'default' | 'custom', directoryExists: boolean): AccountView =>
      ({
        record: {
          configDir:
            kind === 'default' ? { kind } : { kind, path: '/home/tester/.claude-clients/a' },
        },
        directoryExists,
      }) as unknown as AccountView;
    expect(() => requireUsableAccountFolder(view('custom', true))).not.toThrow();
    expect(() => requireUsableAccountFolder(view('default', false))).not.toThrow();
    expectThrownAwmError(() => requireUsableAccountFolder(view('custom', false)), 'AWM-CFG-001');
  });
});
