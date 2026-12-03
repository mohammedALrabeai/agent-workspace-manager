/**
 * Journaled step handlers of the copy import: parameter validation (before anything runs), set-times,
 * SHA-256 verification and the provenance record with its undo; plus the pure registry mutations.
 */
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import { MAX_IMPORT_RECORDS, type ImportRecord } from '../../../../src/domain/history';
import type { ValidatingStepHandler } from '../../../../src/modules/recovery';
import {
  SESSION_STEP_ACTIONS,
  createSessionImportStepHandlers,
  importRecordOf,
  importRecordParams,
  withImportRecord,
  withImportTransaction,
  withoutImportRecord,
} from '../../../../src/modules/sessions';
import { MemoryRegistryStore } from '../../../support/fakes';
import { testUuid } from '../../../fixtures/transcripts/builder';
import {
  expectAwmError,
  expectThrownAwmError,
  memoryLogger,
} from '../../../fixtures/transcripts/support';

const FILE = path.resolve('/', 'target', 'projects', '-work-app', `${testUuid(1)}.jsonl`);
const SHA = 'a'.repeat(64);
const AT = '2026-12-02T12:00:00.000Z';

const RECORD: ImportRecord = {
  id: testUuid(5, 'eeeeeeee'),
  method: 'copy',
  sessionId: testUuid(1),
  sourceAccountId: testUuid(1, 'acc0000a'),
  targetAccountId: testUuid(2, 'acc0000a'),
  sourceSha256: SHA,
  workspaceKey: 'folder:/work/app',
  at: AT,
};

interface FsCall {
  readonly method: string;
  readonly args: readonly unknown[];
}

let calls: FsCall[];
let hash: string;
let registry: MemoryRegistryStore;
let handlers: Map<string, ValidatingStepHandler>;
let log: ReturnType<typeof memoryLogger>;

beforeEach(() => {
  calls = [];
  hash = SHA;
  registry = new MemoryRegistryStore();
  log = memoryLogger();
  const created = createSessionImportStepHandlers({
    fs: {
      setTimes: async (...args) => {
        calls.push({ method: 'setTimes', args });
      },
      sha256File: async (...args) => {
        calls.push({ method: 'sha256File', args });
        return hash;
      },
    },
    registry,
    logger: log.logger,
  });
  handlers = new Map(created.map((handler) => [handler.action, handler]));
});

function handler(action: string): ValidatingStepHandler {
  const found = handlers.get(action);
  if (found === undefined) throw new Error(`no handler for ${action}`);
  return found;
}

describe('handlers', () => {
  it('provides one handler per session step action', () => {
    expect([...handlers.keys()]).toEqual(Object.values(SESSION_STEP_ACTIONS));
  });

  it('sets both file times to the import time, never through a link, and undoes nothing', async () => {
    const setTimes = handler(SESSION_STEP_ACTIONS.setTimes);
    await setTimes.execute({ path: FILE, time: AT });
    expect(calls).toEqual([{ method: 'setTimes', args: [FILE, new Date(AT), new Date(AT)] }]);
    await setTimes.undo({ path: FILE, time: AT });
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['missing path', { time: AT }],
    ['relative path', { path: 'relative.jsonl', time: AT }],
    ['parent segment', { path: `${path.sep}a${path.sep}..${path.sep}b`, time: AT }],
    ['non-canonical time', { path: FILE, time: '2026-12-02T12:00:00Z' }],
    ['invalid time', { path: FILE, time: 'yesterday' }],
  ])('validates set-times params (%s)', (_label, params) => {
    expectThrownAwmError(
      () => handler(SESSION_STEP_ACTIONS.setTimes).validate(params),
      'AWM-VAL-001',
    );
  });

  it('verifies the copy against the source hash', async () => {
    const verify = handler(SESSION_STEP_ACTIONS.verifySha256);
    await verify.execute({ path: FILE, sha256: SHA });
    hash = 'b'.repeat(64);
    await expectAwmError(verify.execute({ path: FILE, sha256: SHA }), 'AWM-FS-009');
    expect(log.sink.lines.map((entry) => entry.line).join('\n')).toContain(
      'Copied transcript differs from its source',
    );
    await verify.undo({ path: FILE, sha256: SHA });
    expectThrownAwmError(() => verify.validate({ path: FILE, sha256: 'XYZ' }), 'AWM-VAL-001');
  });

  it('appends the provenance record once and removes it on undo', async () => {
    const record = handler(SESSION_STEP_ACTIONS.recordImport);
    const params = importRecordParams(RECORD);
    await record.execute(params);
    await record.execute(params);
    expect((await registry.read()).importRecords).toEqual([RECORD]);
    expect(registry.writes).toBe(1);
    await record.undo(params);
    await record.undo(params);
    expect((await registry.read()).importRecords).toEqual([]);
    expect(registry.writes).toBe(2);
  });

  it.each([
    ['params not an object', null],
    ['missing id', { ...importRecordParams(RECORD), id: undefined }],
    ['non-string value', { ...importRecordParams(RECORD), at: 5 }],
    ['method', { ...importRecordParams(RECORD), method: 'link' }],
    ['session id', { ...importRecordParams(RECORD), sessionId: 'abc' }],
    ['account id', { ...importRecordParams(RECORD), targetAccountId: 'b' }],
    ['time', { ...importRecordParams(RECORD), at: 'now' }],
    ['hash', { ...importRecordParams(RECORD), sourceSha256: 'abc' }],
    ['empty workspace key', { ...importRecordParams(RECORD), workspaceKey: '' }],
    ['workspace key with NUL', { ...importRecordParams(RECORD), workspaceKey: 'a\0b' }],
    ['long workspace key', { ...importRecordParams(RECORD), workspaceKey: 'k'.repeat(4097) }],
  ])('validates provenance params (%s)', (_label, params) => {
    const clean =
      params === null
        ? params
        : Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined));
    expectThrownAwmError(
      () =>
        handler(SESSION_STEP_ACTIONS.recordImport).validate(
          clean as unknown as Record<string, string>,
        ),
      'AWM-VAL-001',
    );
  });
});

describe('provenance records', () => {
  it('round-trips through step params, lower-casing ids', () => {
    expect(importRecordOf(importRecordParams(RECORD))).toEqual(RECORD);
    const minimal: ImportRecord = {
      id: testUuid(6, 'EEEEEEEE'),
      method: 'fork',
      sessionId: testUuid(2, 'ABCDEF00'),
      sourceAccountId: RECORD.sourceAccountId,
      targetAccountId: RECORD.targetAccountId,
      at: AT,
    };
    expect(importRecordOf(importRecordParams(minimal))).toEqual({
      ...minimal,
      id: minimal.id.toLowerCase(),
      sessionId: minimal.sessionId.toLowerCase(),
    });
    expect(importRecordParams({ ...RECORD, transactionId: testUuid(9) })).not.toHaveProperty(
      'transactionId',
    );
  });

  it('keeps at most MAX_IMPORT_RECORDS, dropping the oldest', async () => {
    const old = Array.from({ length: MAX_IMPORT_RECORDS }, (_, n) => ({
      ...RECORD,
      id: testUuid(n + 1, 'dddddddd'),
    }));
    const doc = { ...(await registry.read()), importRecords: old };
    const next = withImportRecord(doc, RECORD);
    expect(next.importRecords).toHaveLength(MAX_IMPORT_RECORDS);
    expect(next.importRecords[0]?.id).toBe(testUuid(2, 'dddddddd'));
    expect(next.importRecords.at(-1)).toBe(RECORD);
    expect(withImportRecord(next, RECORD)).toBe(next);
  });

  it('removes and links records by id, leaving other documents untouched', async () => {
    const doc = withImportRecord(await registry.read(), RECORD);
    expect(withoutImportRecord(doc, testUuid(99))).toBe(doc);
    const linked = withImportTransaction(doc, RECORD.id, testUuid(3, 'ffffffff'));
    expect(linked.importRecords).toEqual([{ ...RECORD, transactionId: testUuid(3, 'ffffffff') }]);
    expect(withImportTransaction(linked, RECORD.id, testUuid(3, 'ffffffff'))).toBe(linked);
    expect(withImportTransaction(doc, testUuid(99), testUuid(3, 'ffffffff'))).toBe(doc);
    expect(withoutImportRecord(linked, RECORD.id).importRecords).toEqual([]);
  });
});
