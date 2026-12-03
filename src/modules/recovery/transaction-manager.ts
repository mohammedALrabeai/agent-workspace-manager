/**
 * Journaled, data-driven transactions (ADR-0004).
 *
 * Journal file: <dataRoot>/journals/<id>.json (0600, atomic writes). Lifecycle of run():
 *  1. every step is checked BEFORE anything executes: a registered action (AWM-VAL-001 otherwise),
 *     string params, and the handler's own validate() when it offers one;
 *  2. the journal is created as 'planned', then marked 'running' with its first step 'started' - both
 *     before the first step executes;
 *  3. write-ahead intent: a step is 'started' on disk BEFORE it executes. One atomic write records a step
 *     as 'done' and the next one as 'started', so a running journal always names the step in flight;
 *  4. on failure (a step, or persisting the journal) the failed step is marked 'failed' (it cleaned up
 *     after itself) or stays 'started' (its error was marked with withResidue: something is left behind),
 *     the steps that never ran 'skipped', the journal 'rolling-back', and every step that may have had an
 *     effect is undone in reverse order, each undo persisted. All undos are attempted even if one fails.
 *     The journal ends 'rolled-back' and the step's error is rethrown, or 'failed' with AWM-TX-002 when
 *     any undo failed;
 *  5. on success the journal is 'committed'.
 *
 * A journal ends 'rolled-back' only when every step that may have had an effect was undone: 'done' steps
 * (undo context 'completed') and the 'started' step (undo context 'interrupted': the handler inspects the
 * disk and takes away only what it can show the step created; otherwise it throws and the journal ends
 * 'failed'). 'pending' and 'skipped' steps never executed. Journals of versions that did not record
 * 'started' are read as well: in a 'running' journal without a started step, the first pending step was
 * the one in flight and is treated as started.
 *
 * Recovery: findIncomplete() lists the journals that need the user's attention - planned/running/
 * rolling-back ones that nobody is working on (the owner process is dead, or it is this process but the
 * transaction is not active here, or - pid reuse guard - the journal was not updated for `staleAfterMs`)
 * and 'failed' ones (manual recovery) until they are rolled back or marked resolved. rollback() claims a
 * journal (ownerPid := this process) before undoing, so two windows do not recover the same journal at
 * once.
 */
import * as path from 'node:path';

import { AwmError, isAwmError, toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { JournalStatus, JournalStep, TransactionJournal } from '../../domain/transactions';
import { isProcessAlive } from '../../infrastructure/fs';
import type { FileSystem } from '../../infrastructure/fs/types';
import { isUuid, type Clock, type IdGenerator } from '../../shared/clock';
import { requireAbsolutePath } from './quarantine';
import {
  leftResidue,
  type StepHandler,
  type TransactionManager,
  type TransactionRequest,
  type TransactionStepRequest,
  type UndoContext,
} from './types';

/** Non-terminal journals untouched for this long are recoverable even if their pid is alive again. */
export const DEFAULT_JOURNAL_STALE_MS = 24 * 60 * 60 * 1000;

const JOURNALS_DIRECTORY = 'journals';
const JOURNAL_FILE_MODE = 0o600;
const MAX_JOURNAL_BYTES = 8 * 1024 * 1024;
const MAX_DESCRIPTION_LENGTH = 1000;
/** Machine-readable ids such as "history.share" or "fs.copy-file". */
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const JOURNAL_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;
const JOURNAL_STATUSES: readonly JournalStatus[] = [
  'planned',
  'running',
  'committed',
  'rolling-back',
  'rolled-back',
  'failed',
  'resolved',
];
const STEP_STATUSES: readonly JournalStep['status'][] = [
  'pending',
  'started',
  'done',
  'undone',
  'failed',
  'skipped',
];
const INCOMPLETE_STATUSES: ReadonlySet<JournalStatus> = new Set([
  'planned',
  'running',
  'rolling-back',
]);

/**
 * A handler that can check params without side effects. The manager validates every step of a request
 * with it before the first step executes, so a malformed later step never leaves half an operation.
 */
export interface ValidatingStepHandler extends StepHandler {
  /** Throws AWM-VAL-001 when the params are not acceptable. */
  validate(params: Readonly<Record<string, string>>): void;
}

export interface JournalTransactionManagerDeps {
  readonly fs: FileSystem;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Absolute extension data root; journals live in <dataRoot>/journals. */
  readonly dataRoot: string;
  readonly logger: Logger;
  /** Liveness probe for journal owners (default: signal-0 probe). */
  readonly isPidAlive?: (pid: number) => boolean;
  /** PID recorded as journal owner (default: process.pid). */
  readonly pid?: number;
  /** See {@link DEFAULT_JOURNAL_STALE_MS}. */
  readonly staleAfterMs?: number;
  /** Handlers registered at construction (e.g. createBuiltInStepHandlers(...)). */
  readonly handlers?: readonly StepHandler[];
}

interface Plan {
  readonly operation: string;
  readonly backupId: string | undefined;
  readonly steps: readonly JournalStep[];
}

interface UndoFailure {
  readonly index: number;
  readonly error: AwmError;
}

interface UndoResult {
  readonly journal: TransactionJournal;
  readonly failures: readonly UndoFailure[];
}

type StepOutcome =
  | { readonly ok: true; readonly journal: TransactionJournal }
  | {
      readonly ok: false;
      readonly journal: TransactionJournal;
      readonly failedIndex: number | undefined;
      readonly error: unknown;
    };

export class JournalTransactionManager implements TransactionManager {
  /** Absolute path of <dataRoot>/journals. */
  readonly journalsPath: string;
  private readonly fs: FileSystem;
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly logger: Logger;
  private readonly pid: number;
  private readonly isPidAlive: (pid: number) => boolean;
  private readonly staleAfterMs: number;
  private readonly handlers = new Map<string, StepHandler>();
  /** Journals this instance is executing or rolling back right now. */
  private readonly active = new Set<string>();

  constructor(deps: JournalTransactionManagerDeps) {
    this.journalsPath = path.join(
      requireAbsolutePath(deps.dataRoot, 'dataRoot'),
      JOURNALS_DIRECTORY,
    );
    this.fs = deps.fs;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.logger = deps.logger.child('transactions');
    this.pid = requirePositiveInteger(deps.pid ?? process.pid, 'pid');
    this.isPidAlive = deps.isPidAlive ?? isProcessAlive;
    this.staleAfterMs = requirePositiveInteger(
      deps.staleAfterMs ?? DEFAULT_JOURNAL_STALE_MS,
      'staleAfterMs',
    );
    for (const handler of deps.handlers ?? []) this.registerHandler(handler);
  }

  registerHandler(handler: StepHandler): void {
    if (typeof handler.action !== 'string' || !IDENTIFIER.test(handler.action)) {
      throw invalid('action', 'invalid-action');
    }
    if (typeof handler.execute !== 'function' || typeof handler.undo !== 'function') {
      throw invalid('handler', 'incomplete-handler');
    }
    if (this.handlers.has(handler.action)) throw invalid('action', 'duplicate-handler');
    this.handlers.set(handler.action, handler);
  }

  async run(request: TransactionRequest): Promise<TransactionJournal> {
    const planned = this.newJournal(this.plan(request));
    await this.fs.writeTextAtomic(this.journalPath(planned.id), serialize(planned), {
      mode: JOURNAL_FILE_MODE,
      exclusive: true,
    });
    this.active.add(planned.id);
    try {
      return await this.execute(planned);
    } finally {
      this.active.delete(planned.id);
    }
  }

  async findIncomplete(): Promise<readonly TransactionJournal[]> {
    const journals = await this.readAllJournals();
    return journals.filter((journal) => this.needsAttention(journal)).sort(newestFirst);
  }

  async rollback(journalId: string): Promise<TransactionJournal> {
    const journal = await this.readJournal(requireJournalId(journalId));
    if (journal.status === 'rolled-back') return journal;
    if (journal.status === 'committed') throw invalid('journalId', 'journal-committed');
    // The user declared it handled (e.g. after a manual restore): undoing now could destroy that work.
    if (journal.status === 'resolved') throw invalid('journalId', 'journal-resolved');
    this.assertNotHeldElsewhere(journal);
    this.active.add(journal.id);
    try {
      const claimed = await this.persist({
        ...withStepInFlightStarted(journal),
        ownerPid: this.pid,
        status: 'rolling-back',
      });
      this.logger.info('Rolling back a transaction journal', { journalId: journal.id });
      const result = await this.undoExecutedSteps(claimed);
      if (result.failures.length > 0) throw rollbackFailed(result, undefined);
      return result.journal;
    } finally {
      this.active.delete(journal.id);
    }
  }

  async markResolved(journalId: string): Promise<TransactionJournal> {
    const journal = await this.readJournal(requireJournalId(journalId));
    // Incomplete journals and failed rollbacks (AWM-TX-002, manual recovery) can be acknowledged;
    // committed / rolled-back / resolved journals are returned unchanged.
    if (!INCOMPLETE_STATUSES.has(journal.status) && journal.status !== 'failed') return journal;
    this.assertNotHeldElsewhere(journal);
    const resolved = await this.persist({ ...journal, status: 'resolved' });
    this.logger.info('Transaction journal marked as resolved by the user', {
      journalId: journal.id,
    });
    return resolved;
  }

  async list(limit?: number): Promise<readonly TransactionJournal[]> {
    if (limit !== undefined) requirePositiveInteger(limit, 'limit');
    const journals = (await this.readAllJournals()).sort(newestFirst);
    return limit === undefined ? journals : journals.slice(0, limit);
  }

  // ----------------------------------------------------------------------------------------------
  // Planning
  // ----------------------------------------------------------------------------------------------

  private plan(request: TransactionRequest): Plan {
    if (typeof request !== 'object' || request === null) throw invalid('request', 'not-an-object');
    const operation = requireIdentifier(request.operation, 'operation');
    const backupId =
      request.backupId === undefined ? undefined : requireUuid(request.backupId, 'backupId');
    const steps: unknown = request.steps;
    if (!Array.isArray(steps)) throw invalid('steps', 'not-an-array');
    return {
      operation,
      backupId,
      steps: (steps as readonly unknown[]).map((step, index) => this.planStep(step, index)),
    };
  }

  /** Steps come from callers (and, after a reload, from disk): every field is checked at runtime. */
  private planStep(value: unknown, index: number): JournalStep {
    if (!isRecord(value)) throw invalidStep('step', 'not-an-object', index);
    const step = value as Partial<Record<keyof TransactionStepRequest, unknown>>;
    const action = step.action;
    const handler = typeof action === 'string' ? this.handlers.get(action) : undefined;
    if (typeof action !== 'string' || handler === undefined) {
      throw invalidStep('action', 'unknown-action', index);
    }
    const description = step.description;
    if (typeof description !== 'string' || description.length > MAX_DESCRIPTION_LENGTH) {
      throw invalidStep('description', 'invalid-description', index);
    }
    const params = requireStringRecord(step.params, index);
    if (canValidate(handler)) validateStep(handler, params, index);
    return { index, action, description, params, status: 'pending' };
  }

  private newJournal(plan: Plan): TransactionJournal {
    const id = this.ids.uuid();
    if (!isUuid(id))
      throw new AwmError('AWM-INT-001', { details: { reason: 'invalid-generated-id' } });
    const now = this.clock.now().toISOString();
    return {
      schemaVersion: 1,
      id,
      operation: plan.operation,
      status: 'planned',
      createdAt: now,
      updatedAt: now,
      ...(plan.backupId === undefined ? {} : { backupId: plan.backupId }),
      ownerPid: this.pid,
      steps: plan.steps,
    };
  }

  // ----------------------------------------------------------------------------------------------
  // Execution and rollback
  // ----------------------------------------------------------------------------------------------

  private async execute(planned: TransactionJournal): Promise<TransactionJournal> {
    let journal: TransactionJournal;
    try {
      // Intent first: the step in flight is on disk before it executes.
      journal = await this.persist(withStepStatus({ ...planned, status: 'running' }, 0, 'started'));
    } catch (error) {
      return this.abort(planned, undefined, error);
    }
    for (const step of planned.steps) {
      const outcome = await this.executeStep(journal, step);
      if (!outcome.ok) return this.abort(outcome.journal, outcome.failedIndex, outcome.error);
      journal = outcome.journal;
    }
    try {
      const committed = await this.persist({ ...journal, status: 'committed' });
      this.logger.info('Transaction committed', {
        journalId: committed.id,
        operation: committed.operation,
        steps: committed.steps.length,
      });
      return committed;
    } catch (error) {
      // Without a durable commit record the operation must not count as done.
      return this.abort(journal, undefined, error);
    }
  }

  private async executeStep(journal: TransactionJournal, step: JournalStep): Promise<StepOutcome> {
    try {
      await this.requireHandler(step.action).execute(step.params);
    } catch (error) {
      return { ok: false, journal, failedIndex: step.index, error };
    }
    const done = withStepStatus(journal, step.index, 'done');
    try {
      // One atomic write: this step is done and the next one is about to start.
      return {
        ok: true,
        journal: await this.persist(withStepStatus(done, step.index + 1, 'started')),
      };
    } catch (error) {
      // The step did happen: it stays 'done' in memory so that it is undone as well.
      return { ok: false, journal: done, failedIndex: undefined, error };
    }
  }

  /** Rolls back after a failure and always throws (the step's error, or AWM-TX-002). */
  private async abort(
    journal: TransactionJournal,
    failedIndex: number | undefined,
    error: unknown,
  ): Promise<never> {
    const cause = toAwmError(error);
    this.logger.warn('Transaction failed; rolling back', {
      journalId: journal.id,
      operation: journal.operation,
      step: failedIndex,
      code: cause.code,
    });
    const aborted = await this.persistQuietly(markAborted(journal, failedIndex, cause));
    const result = await this.undoExecutedSteps(aborted);
    if (result.failures.length > 0) throw rollbackFailed(result, cause);
    throw cause;
  }

  /**
   * Undoes, in reverse order, every step that may have had an effect ('done' and 'started'); every undo
   * is attempted and persisted (best effort). A step whose undo fails keeps its status, so the journal
   * ends 'failed' and a later rollback tries again.
   */
  private async undoExecutedSteps(journal: TransactionJournal): Promise<UndoResult> {
    let current = journal;
    const failures: UndoFailure[] = [];
    for (const step of [...journal.steps].reverse()) {
      const context = undoContextOf(step);
      if (context === undefined) continue;
      const failure = await this.undoStep(journal.id, step, context);
      if (failure === undefined) {
        current = await this.persistQuietly(withStepStatus(current, step.index, 'undone'));
      } else {
        failures.push(failure);
      }
    }
    const status: JournalStatus = failures.length > 0 ? 'failed' : 'rolled-back';
    current = await this.persistQuietly({ ...current, status });
    this.logger.info('Transaction rollback finished', {
      journalId: current.id,
      status,
      failedUndos: failures.length,
    });
    return { journal: current, failures };
  }

  private async undoStep(
    journalId: string,
    step: JournalStep,
    context: UndoContext,
  ): Promise<UndoFailure | undefined> {
    try {
      await this.requireHandler(step.action).undo(step.params, context);
      return undefined;
    } catch (error) {
      const mapped = toAwmError(error);
      this.logger.error('Undo of a transaction step failed', mapped, {
        journalId,
        step: step.index,
        action: step.action,
      });
      return { index: step.index, error: mapped };
    }
  }

  private requireHandler(action: string): StepHandler {
    const handler = this.handlers.get(action);
    if (handler === undefined) throw invalid('action', 'unknown-action');
    return handler;
  }

  // ----------------------------------------------------------------------------------------------
  // Ownership
  // ----------------------------------------------------------------------------------------------

  /** Interrupted and abandoned, or left 'failed' by a rollback (manual recovery pending). */
  private needsAttention(journal: TransactionJournal): boolean {
    if (journal.status === 'failed') return !this.active.has(journal.id);
    return INCOMPLETE_STATUSES.has(journal.status) && this.isAbandoned(journal);
  }

  /** Nobody works on this journal: not active here, owner dead or this process, or stale. */
  private isAbandoned(journal: TransactionJournal): boolean {
    if (this.active.has(journal.id)) return false;
    if (journal.ownerPid === this.pid || !this.isPidAlive(journal.ownerPid)) return true;
    return this.clock.now().getTime() - Date.parse(journal.updatedAt) >= this.staleAfterMs;
  }

  private assertNotHeldElsewhere(journal: TransactionJournal): void {
    const busy = this.active.has(journal.id)
      ? 'journal-active'
      : INCOMPLETE_STATUSES.has(journal.status) && !this.isAbandoned(journal)
        ? 'owner-alive'
        : undefined;
    if (busy !== undefined) {
      throw new AwmError('AWM-CONC-003', { details: { reason: busy, journalId: journal.id } });
    }
  }

  // ----------------------------------------------------------------------------------------------
  // Journal files
  // ----------------------------------------------------------------------------------------------

  private journalPath(id: string): string {
    return path.join(this.journalsPath, `${id}.json`);
  }

  private async persist(journal: TransactionJournal): Promise<TransactionJournal> {
    const next = { ...journal, updatedAt: this.clock.now().toISOString() };
    await this.fs.writeTextAtomic(this.journalPath(next.id), serialize(next), {
      mode: JOURNAL_FILE_MODE,
    });
    return next;
  }

  /** Rollback keeps going when the journal cannot be written; the next recovery repeats idempotent undos. */
  private async persistQuietly(journal: TransactionJournal): Promise<TransactionJournal> {
    try {
      return await this.persist(journal);
    } catch (error) {
      this.logger.error('Could not persist a transaction journal; continuing in memory', error, {
        journalId: journal.id,
      });
      return journal;
    }
  }

  private async readJournal(id: string): Promise<TransactionJournal> {
    const text = await this.fs.readText(this.journalPath(id), { maxBytes: MAX_JOURNAL_BYTES });
    const journal = parseJournal(text, id);
    if (journal === undefined) {
      throw new AwmError('AWM-TX-002', { details: { reason: 'journal-invalid', journalId: id } });
    }
    return journal;
  }

  private async readAllJournals(): Promise<TransactionJournal[]> {
    const journals: TransactionJournal[] = [];
    for (const id of await this.listJournalIds()) {
      try {
        journals.push(await this.readJournal(id));
      } catch (error) {
        this.logger.warn('Skipping an unreadable transaction journal', {
          journalId: id,
          code: toAwmError(error).code,
        });
      }
    }
    return journals;
  }

  private async listJournalIds(): Promise<string[]> {
    try {
      const entries = await this.fs.readdir(this.journalsPath);
      return entries
        .filter((entry) => entry.type === 'file')
        .map((entry) => JOURNAL_FILE.exec(entry.name)?.[1])
        .filter((id): id is string => id !== undefined);
    } catch (error) {
      if (isAwmError(error) && error.code === 'AWM-FS-001') return [];
      throw error;
    }
  }
}

// ------------------------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------------------------

function invalid(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

function invalidStep(field: string, reason: string, step: number): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason, step } });
}

function requirePositiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw invalid(field, 'not-a-positive-integer');
  return value;
}

function requireIdentifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value))
    throw invalid(field, 'invalid-identifier');
  return value;
}

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !isUuid(value)) throw invalid(field, 'not-a-uuid');
  return value;
}

/** Journal ids are UUIDs: checked before any path is built, so "../x" never reaches the disk. */
function requireJournalId(value: unknown): string {
  return requireUuid(value, 'journalId');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireStringRecord(value: unknown, step: number): Record<string, string> {
  if (!isRecord(value)) throw invalidStep('params', 'not-an-object', step);
  const copy: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') throw invalidStep('params', 'non-string-value', step);
    copy[key] = entry;
  }
  return copy;
}

function canValidate(handler: StepHandler): handler is ValidatingStepHandler {
  return typeof (handler as Partial<ValidatingStepHandler>).validate === 'function';
}

/** Re-raises a validation failure with the step index added to its details. */
function validateStep(
  handler: ValidatingStepHandler,
  params: Readonly<Record<string, string>>,
  step: number,
): void {
  try {
    handler.validate(params);
  } catch (error) {
    const mapped = toAwmError(error, 'AWM-VAL-001');
    throw new AwmError(mapped.code, { cause: error, details: { ...mapped.details, step } });
  }
}

function withStepStatus(
  journal: TransactionJournal,
  index: number,
  status: JournalStep['status'],
): TransactionJournal {
  return {
    ...journal,
    steps: journal.steps.map((step) => (step.index === index ? { ...step, status } : step)),
  };
}

/**
 * The failed step becomes 'failed' when it left nothing behind and stays 'started' (possibly executed,
 * undone with an identity check) when its error says that something could not be cleaned up.
 */
function markAborted(
  journal: TransactionJournal,
  failedIndex: number | undefined,
  cause: AwmError,
): TransactionJournal {
  const failedStatus: JournalStep['status'] = leftResidue(cause) ? 'started' : 'failed';
  return {
    ...journal,
    status: 'rolling-back',
    errorCode: cause.code,
    steps: journal.steps.map((step) => {
      if (step.index === failedIndex) return { ...step, status: failedStatus };
      return step.status === 'pending' ? { ...step, status: 'skipped' } : step;
    }),
  };
}

/** How much is known about a step that must be undone; undefined for steps that had no effect. */
function undoContextOf(step: JournalStep): UndoContext | undefined {
  if (step.status === 'done') return { executed: 'completed' };
  return step.status === 'started' ? { executed: 'interrupted' } : undefined;
}

/**
 * Journals of versions that did not record 'started': in a 'running' journal without a started step the
 * first pending step is the one that was in flight when the process died. It is marked 'started' so that
 * it is undone (with an identity check) like any other step that may have had an effect.
 */
function withStepInFlightStarted(journal: TransactionJournal): TransactionJournal {
  if (journal.status !== 'running' || journal.steps.some((step) => step.status === 'started')) {
    return journal;
  }
  const inFlight = journal.steps.find((step) => step.status === 'pending');
  return inFlight === undefined ? journal : withStepStatus(journal, inFlight.index, 'started');
}

function rollbackFailed(result: UndoResult, stepError: AwmError | undefined): AwmError {
  const first = result.failures[0];
  return new AwmError('AWM-TX-002', {
    cause: stepError ?? first?.error,
    details: {
      journalId: result.journal.id,
      failedUndos: result.failures.length,
      firstFailedStep: first?.index,
      undoErrorCode: first?.error.code,
      stepErrorCode: stepError?.code,
    },
  });
}

function serialize(journal: TransactionJournal): string {
  return `${JSON.stringify(journal, null, 2)}\n`;
}

function newestFirst(a: TransactionJournal, b: TransactionJournal): number {
  const byTime = Date.parse(b.createdAt) - Date.parse(a.createdAt);
  if (byTime !== 0) return byTime;
  return Number(b.id > a.id) - Number(b.id < a.id);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === 'string');
}

function parseStep(value: unknown, position: number): JournalStep | undefined {
  if (!isRecord(value) || value.index !== position) return undefined;
  const { action, description, params, status } = value;
  if (typeof action !== 'string' || typeof description !== 'string') return undefined;
  if (!isStringRecord(params) || !isOneOf(status, STEP_STATUSES)) return undefined;
  return { index: position, action, description, params, status };
}

function parseSteps(value: unknown): JournalStep[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const steps: JournalStep[] = [];
  for (const [position, entry] of (value as readonly unknown[]).entries()) {
    const step = parseStep(entry, position);
    if (step === undefined) return undefined;
    steps.push(step);
  }
  return steps;
}

function optionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

/** Strict schema check of a journal file; undefined when anything is off (it is then skipped). */
function parseJournal(text: string, id: string): TransactionJournal | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value.schemaVersion !== 1 || value.id !== id) return undefined;
  const { operation, status, createdAt, updatedAt, ownerPid, backupId, errorCode } = value;
  const steps = parseSteps(value.steps);
  if (typeof operation !== 'string' || !isOneOf(status, JOURNAL_STATUSES)) return undefined;
  if (!isTimestamp(createdAt) || !isTimestamp(updatedAt) || steps === undefined) return undefined;
  if (typeof ownerPid !== 'number' || !Number.isSafeInteger(ownerPid) || ownerPid < 1)
    return undefined;
  if (!optionalString(backupId) || !optionalString(errorCode)) return undefined;
  return {
    schemaVersion: 1,
    id,
    operation,
    status,
    createdAt,
    updatedAt,
    ...(backupId === undefined ? {} : { backupId }),
    ownerPid,
    steps,
    ...(errorCode === undefined ? {} : { errorCode }),
  };
}
