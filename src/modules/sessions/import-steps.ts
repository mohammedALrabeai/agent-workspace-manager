/**
 * Journaled step handlers of the copy import (ADR-0004, HISTORY_SHARING_SPECIFICATION.md §3).
 *
 * The copy import runs as ONE transaction: mkdir → copy transcript → copy sidecars → set mtime →
 * provenance record. The copy steps verify what they wrote against the confirmed SHA-256 before they
 * publish it (fs.copy-file / fs.copy-dir of the recovery module); setting the time and recording
 * provenance are steps of that same journal (not code after it) because a committed journal can no longer
 * be rolled back: a failed registry write must undo every copy (moved to the quarantine) and every
 * folder the import created. The handlers re-derive everything from their params, so a transaction
 * interrupted by a crash can be rolled back from the journal alone:
 *  - session.set-times: sets atime/mtime of the copied transcript to the import time (lutimes, never
 *    through a link) so the target account's retention sweep does not delete it at once. Undo: nothing (the
 *    copy itself is quarantined by the copy step's undo);
 *  - session.verify-sha256: AWM-FS-009 when the copy differs from the source hash. Undo: nothing. No
 *    longer planned (the copy step verifies before publishing); kept for journals of older versions;
 *  - session.record-import: appends the provenance record to the registry (capped at MAX_IMPORT_RECORDS,
 *    oldest dropped). Undo: removes that record again (idempotent).
 */
import { AwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import { MAX_IMPORT_RECORDS, type ImportRecord } from '../../domain/history';
import type { RegistryDocument } from '../../domain/registry';
import type { FileSystem } from '../../infrastructure/fs/types';
import type { RegistryStore } from '../../infrastructure/storage/types';
import { isUuid } from '../../shared/clock';
import { requireAbsolutePath, type ValidatingStepHandler } from '../recovery';

export const SESSION_STEP_ACTIONS = {
  /** params: path, time (ISO 8601). */
  setTimes: 'session.set-times',
  /** params: path, sha256 (lower-case hex). */
  verifySha256: 'session.verify-sha256',
  /** params: id, method, sessionId, sourceAccountId, targetAccountId, at [, sourceSha256, workspaceKey]. */
  recordImport: 'session.record-import',
} as const;

export interface SessionImportStepDeps {
  readonly fs: Pick<FileSystem, 'setTimes' | 'sha256File'>;
  readonly registry: Pick<RegistryStore, 'update'>;
  readonly logger: Logger;
}

type StepParams = Readonly<Record<string, string>>;

const SHA256_HEX = /^[0-9a-f]{64}$/;
const MAX_WORKSPACE_KEY_LENGTH = 4096;

function invalidParam(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

function param(params: StepParams, key: string): string {
  if (typeof params !== 'object' || params === null || !Object.hasOwn(params, key)) {
    throw invalidParam(key, 'missing');
  }
  const value: unknown = params[key];
  if (typeof value !== 'string') throw invalidParam(key, 'not-a-string');
  return value;
}

function optionalParam(params: StepParams, key: string): string | undefined {
  return Object.hasOwn(params, key) ? param(params, key) : undefined;
}

function isoParam(params: StepParams, key: string): Date {
  const value = param(params, key);
  const time = new Date(value);
  if (Number.isNaN(time.getTime()) || time.toISOString() !== value) {
    throw invalidParam(key, 'not-an-iso-timestamp');
  }
  return time;
}

function uuidParam(params: StepParams, key: string): string {
  const value = param(params, key);
  if (!isUuid(value)) throw invalidParam(key, 'not-a-uuid');
  return value.toLowerCase();
}

function sha256Param(params: StepParams, key: string): string {
  const value = param(params, key);
  if (!SHA256_HEX.test(value)) throw invalidParam(key, 'not-a-sha256');
  return value;
}

function pathParam(params: StepParams): string {
  return requireAbsolutePath(param(params, 'path'), 'path');
}

/** The provenance record described by step params (all values validated). */
export function importRecordOf(params: StepParams): ImportRecord {
  const method = param(params, 'method');
  if (method !== 'fork' && method !== 'copy') throw invalidParam('method', 'unknown-method');
  const sourceSha256 = optionalParam(params, 'sourceSha256');
  const workspaceKey = optionalParam(params, 'workspaceKey');
  if (
    workspaceKey !== undefined &&
    (workspaceKey.length === 0 ||
      workspaceKey.length > MAX_WORKSPACE_KEY_LENGTH ||
      workspaceKey.includes('\0'))
  ) {
    throw invalidParam('workspaceKey', 'invalid-key');
  }
  isoParam(params, 'at');
  return {
    id: uuidParam(params, 'id'),
    method,
    sessionId: uuidParam(params, 'sessionId'),
    sourceAccountId: uuidParam(params, 'sourceAccountId'),
    targetAccountId: uuidParam(params, 'targetAccountId'),
    ...(sourceSha256 === undefined ? {} : { sourceSha256: sha256Param(params, 'sourceSha256') }),
    ...(workspaceKey === undefined ? {} : { workspaceKey }),
    at: param(params, 'at'),
  };
}

/** Step params describing a provenance record (inverse of importRecordOf; transactionId excluded). */
export function importRecordParams(record: ImportRecord): StepParams {
  return {
    id: record.id,
    method: record.method,
    sessionId: record.sessionId,
    sourceAccountId: record.sourceAccountId,
    targetAccountId: record.targetAccountId,
    at: record.at,
    ...(record.sourceSha256 === undefined ? {} : { sourceSha256: record.sourceSha256 }),
    ...(record.workspaceKey === undefined ? {} : { workspaceKey: record.workspaceKey }),
  };
}

// ------------------------------------------------------------------------------------------------
// Registry mutations (pure; unchanged documents are returned as they are, so nothing is written)
// ------------------------------------------------------------------------------------------------

/** Appends a record (newest last), keeping at most MAX_IMPORT_RECORDS; idempotent by id. */
export function withImportRecord(doc: RegistryDocument, record: ImportRecord): RegistryDocument {
  if (doc.importRecords.some((existing) => existing.id === record.id)) return doc;
  return { ...doc, importRecords: [...doc.importRecords, record].slice(-MAX_IMPORT_RECORDS) };
}

export function withoutImportRecord(doc: RegistryDocument, id: string): RegistryDocument {
  if (!doc.importRecords.some((existing) => existing.id === id)) return doc;
  return { ...doc, importRecords: doc.importRecords.filter((existing) => existing.id !== id) };
}

/** Links a record to the transaction that performed the import. */
export function withImportTransaction(
  doc: RegistryDocument,
  id: string,
  transactionId: string,
): RegistryDocument {
  const index = doc.importRecords.findIndex((existing) => existing.id === id);
  const current = doc.importRecords[index];
  if (current === undefined || current.transactionId === transactionId) return doc;
  const importRecords = [...doc.importRecords];
  importRecords[index] = { ...current, transactionId };
  return { ...doc, importRecords };
}

// ------------------------------------------------------------------------------------------------
// Handlers
// ------------------------------------------------------------------------------------------------

function defineHandler<P>(
  action: string,
  parse: (params: StepParams) => P,
  execute: (parsed: P) => Promise<void>,
  undo: (parsed: P) => Promise<void>,
): ValidatingStepHandler {
  return {
    action,
    validate: (params) => {
      parse(params);
    },
    execute: async (params) => execute(parse(params)),
    undo: async (params) => undo(parse(params)),
  };
}

const nothingToUndo = (): Promise<void> => Promise.resolve();

/** One handler per SESSION_STEP_ACTIONS entry. */
export function createSessionImportStepHandlers(
  deps: SessionImportStepDeps,
): readonly ValidatingStepHandler[] {
  const logger = deps.logger.child('import-steps');
  return [
    defineHandler(
      SESSION_STEP_ACTIONS.setTimes,
      (params) => ({ path: pathParam(params), time: isoParam(params, 'time') }),
      async ({ path, time }) => deps.fs.setTimes(path, time, time),
      nothingToUndo,
    ),
    defineHandler(
      SESSION_STEP_ACTIONS.verifySha256,
      (params) => ({ path: pathParam(params), sha256: sha256Param(params, 'sha256') }),
      async ({ path, sha256 }) => {
        if ((await deps.fs.sha256File(path)) !== sha256) {
          logger.warn('Copied transcript differs from its source; the import is rolled back');
          throw new AwmError('AWM-FS-009', { details: { reason: 'copy-checksum-mismatch' } });
        }
      },
      nothingToUndo,
    ),
    defineHandler(
      SESSION_STEP_ACTIONS.recordImport,
      importRecordOf,
      async (record) => {
        await deps.registry.update((doc) => withImportRecord(doc, record));
      },
      async (record) => {
        await deps.registry.update((doc) => withoutImportRecord(doc, record.id));
      },
    ),
  ];
}
