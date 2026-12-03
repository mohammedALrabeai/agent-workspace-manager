import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { JournalStep, TransactionJournal } from '../../../../src/domain/transactions';
import { NodeFileSystem } from '../../../../src/infrastructure/fs/node-file-system';
import type { FileSystem } from '../../../../src/infrastructure/fs/types';
import {
  DEFAULT_JOURNAL_STALE_MS,
  JournalTransactionManager,
  type ValidatingStepHandler,
} from '../../../../src/modules/recovery/transaction-manager';
import {
  withResidue,
  type StepHandler,
  type TransactionRequest,
} from '../../../../src/modules/recovery/types';
import type { IdGenerator } from '../../../../src/shared/clock';
import {
  expectAwmError,
  FaultyFileSystem,
  isWindowsHost,
  memoryLogger,
  readFile,
  scriptedIds,
  sequentialIds,
  testClock,
  useTempDir,
  uuidOf,
  writeFile,
  type TestClock,
} from './recovery-test-support';

const tmp = useTempDir('awm-tx-');
const posixIt = it.skipIf(isWindowsHost);
const OWN_PID = 4242;
const DEAD_PID = 999_001;
const LIVE_PID = 999_002;
const ACTION = 'test.step';

interface Options {
  readonly fs?: FileSystem;
  readonly pid?: number;
  readonly alive?: readonly number[];
  readonly staleAfterMs?: number;
  readonly ids?: IdGenerator;
  readonly clock?: TestClock;
  readonly handlers?: readonly StepHandler[];
  readonly events?: string[];
}

interface Setup {
  readonly manager: JournalTransactionManager;
  readonly dataRoot: string;
  readonly events: string[];
  readonly clock: TestClock;
  readonly log: ReturnType<typeof memoryLogger>;
}

function setup(options: Options = {}): Setup {
  const dataRoot = path.join(tmp(), 'data');
  const events = options.events ?? [];
  const clock = options.clock ?? testClock();
  const log = memoryLogger();
  const alive = new Set(options.alive ?? [LIVE_PID]);
  const manager = new JournalTransactionManager({
    fs: options.fs ?? new NodeFileSystem(),
    clock,
    ids: options.ids ?? sequentialIds(),
    dataRoot,
    logger: log.logger,
    pid: options.pid ?? OWN_PID,
    isPidAlive: (pid) => alive.has(pid),
    ...(options.staleAfterMs === undefined ? {} : { staleAfterMs: options.staleAfterMs }),
    handlers: options.handlers ?? [recorder(events)],
  });
  return { manager, dataRoot, events, clock, log };
}

/** Records execute/undo calls; params steer failures. */
function recorder(events: string[], action = ACTION): ValidatingStepHandler {
  return {
    action,
    validate: (params) => {
      if (params.invalid === 'awm') {
        throw new AwmError('AWM-VAL-001', { details: { field: 'invalid', reason: 'test' } });
      }
      if (params.invalid === 'raw') throw new Error('raw validation failure');
    },
    execute: async (params) => {
      events.push(`exec:${params.id}`);
      if (params.failExecute === 'awm')
        throw new AwmError('AWM-FS-003', { details: { reason: 't' } });
      if (params.failExecute === 'raw') throw new Error('raw failure');
    },
    undo: async (params) => {
      events.push(`undo:${params.id}`);
      if (params.failUndo === 'yes') throw new AwmError('AWM-FS-010', { details: { reason: 't' } });
    },
  };
}

/** Records how each undo was called: "<id>:<completed|interrupted>". */
function contextRecorder(contexts: string[], action = ACTION): StepHandler {
  return {
    action,
    execute: async () => undefined,
    undo: async (params, context) => {
      contexts.push(`${params.id}:${context?.executed ?? 'none'}`);
    },
  };
}

function step(id: string, extra: Record<string, string> = {}): TransactionRequest['steps'][number] {
  return { action: ACTION, description: `step ${id}`, params: { id, ...extra } };
}

function journalPath(dataRoot: string, id: string): string {
  return path.join(dataRoot, 'journals', `${id}.json`);
}

function readJournalFile(dataRoot: string, id: string): TransactionJournal {
  return JSON.parse(readFile(journalPath(dataRoot, id))) as TransactionJournal;
}

const T0 = '2026-12-02T12:00:00.000Z';

function journal(id: string, overrides: Partial<TransactionJournal> = {}): TransactionJournal {
  return {
    schemaVersion: 1,
    id,
    operation: 'test.op',
    status: 'running',
    createdAt: T0,
    updatedAt: T0,
    ownerPid: DEAD_PID,
    steps: [],
    ...overrides,
  };
}

function journalStep(index: number, status: JournalStep['status'], id = `s${index}`): JournalStep {
  return { index, action: ACTION, description: `step ${index}`, params: { id }, status };
}

function writeJournal(dataRoot: string, value: unknown, id: string): void {
  writeFile(journalPath(dataRoot, id), JSON.stringify(value, null, 2));
}

/** Fails the n-th matching call (1-based). */
function nth(n: number): () => boolean {
  let count = 0;
  return () => {
    count += 1;
    return count === n;
  };
}

describe('construction and registration', () => {
  it('validates its dependencies', () => {
    const base = {
      fs: new NodeFileSystem(),
      clock: testClock(),
      ids: sequentialIds(),
      logger: memoryLogger().logger,
    };
    expect(() => new JournalTransactionManager({ ...base, dataRoot: 'rel' })).toThrow(AwmError);
    expect(() => new JournalTransactionManager({ ...base, dataRoot: tmp(), pid: 0 })).toThrow(
      AwmError,
    );
    expect(
      () => new JournalTransactionManager({ ...base, dataRoot: tmp(), staleAfterMs: 0 }),
    ).toThrow(AwmError);
    const manager = new JournalTransactionManager({ ...base, dataRoot: tmp() });
    expect(manager.journalsPath).toBe(path.join(tmp(), 'journals'));
    expect(DEFAULT_JOURNAL_STALE_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('refuses invalid, incomplete and duplicate handlers', () => {
    const { manager } = setup();
    expect(() => manager.registerHandler(recorder([]))).toThrow(/Input is not valid/);
    expect(() => manager.registerHandler(recorder([], 'has space'))).toThrow(AwmError);
    expect(() => manager.registerHandler(recorder([], ''))).toThrow(AwmError);
    const incomplete = { action: 'x.y', execute: async () => undefined } as unknown as StepHandler;
    expect(() => manager.registerHandler(incomplete)).toThrow(AwmError);
  });
});

describe('run', () => {
  it('commits, persists the journal (0600 on POSIX) and returns it', async () => {
    const { manager, dataRoot, events } = setup();
    const backupId = uuidOf(99);
    const result = await manager.run({
      operation: 'history.share',
      backupId,
      steps: [step('a'), step('b')],
    });

    expect(events).toEqual(['exec:a', 'exec:b']);
    expect(result).toMatchObject({
      schemaVersion: 1,
      id: uuidOf(1),
      operation: 'history.share',
      status: 'committed',
      ownerPid: OWN_PID,
      backupId,
    });
    expect(result.steps.map((s) => s.status)).toEqual(['done', 'done']);
    expect(readJournalFile(dataRoot, result.id)).toEqual(result);
    if (!isWindowsHost)
      expect(fs.statSync(journalPath(dataRoot, result.id)).mode & 0o777).toBe(0o600);
  });

  it('writes the journal as planned, then running, and marks every step started before it executes', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const seen: string[] = [];
    const dataRoot = path.join(tmp(), 'data');
    const observer: StepHandler = {
      action: ACTION,
      execute: async (params) => {
        const onDisk = JSON.parse(readFile(journalPath(dataRoot, uuidOf(1)))) as TransactionJournal;
        seen.push(`${params.id}:${onDisk.status}:${onDisk.steps.map((s) => s.status).join(',')}`);
      },
      undo: async () => undefined,
    };
    const { manager } = setup({ fs: faulty, handlers: [observer] });
    await manager.run({ operation: 'op', steps: [step('a'), step('b')] });

    // F1: the step in flight is 'started' ON DISK while it executes (write-ahead intent).
    expect(seen).toEqual(['a:running:started,pending', 'b:running:done,started']);
    const [first] = faulty.callsTo('writeTextAtomic');
    expect((JSON.parse(String(first?.[1])) as TransactionJournal).status).toBe('planned');
    expect(first?.[2]).toMatchObject({ exclusive: true, mode: 0o600 });
  });

  it('commits an empty transaction', async () => {
    const { manager } = setup();
    const result = await manager.run({ operation: 'noop', steps: [] });
    expect(result.status).toBe('committed');
    expect(result.steps).toEqual([]);
    expect(result).not.toHaveProperty('backupId');
  });

  it('rejects unknown actions and invalid params before anything executes or is written', async () => {
    const { manager, dataRoot, events } = setup();
    const unknown = await expectAwmError(
      manager.run({
        operation: 'op',
        steps: [step('a'), { action: 'fs.nope', description: 'x', params: {} }],
      }),
      'AWM-VAL-001',
    );
    expect(unknown.details).toMatchObject({ reason: 'unknown-action', step: 1 });
    const badParams = await expectAwmError(
      manager.run({ operation: 'op', steps: [step('a'), step('b', { invalid: 'awm' })] }),
      'AWM-VAL-001',
    );
    expect(badParams.details).toMatchObject({ field: 'invalid', step: 1 });
    const raw = await expectAwmError(
      manager.run({ operation: 'op', steps: [step('a', { invalid: 'raw' })] }),
      'AWM-VAL-001',
    );
    expect(raw.details.step).toBe(0);
    expect(events).toEqual([]);
    expect(fs.existsSync(path.join(dataRoot, 'journals'))).toBe(false);
  });

  it.each<[string, unknown]>([
    ['request', null],
    ['operation', { operation: '', steps: [] }],
    ['operation', { operation: '../escape', steps: [] }],
    ['backupId', { operation: 'op', backupId: 'not-a-uuid', steps: [] }],
    ['steps', { operation: 'op', steps: 'nope' }],
    ['step', { operation: 'op', steps: [null] }],
    ['action', { operation: 'op', steps: [{ action: 7, description: 'x', params: {} }] }],
    [
      'description',
      { operation: 'op', steps: [{ action: ACTION, description: 7, params: { id: 'a' } }] },
    ],
    [
      'description',
      {
        operation: 'op',
        steps: [{ action: ACTION, description: 'x'.repeat(1001), params: { id: 'a' } }],
      },
    ],
    ['params', { operation: 'op', steps: [{ action: ACTION, description: 'x', params: null }] }],
    [
      'params',
      { operation: 'op', steps: [{ action: ACTION, description: 'x', params: { id: 1 } }] },
    ],
  ])('rejects an invalid %s', async (field, request) => {
    const { manager, events } = setup();
    const error = await expectAwmError(manager.run(request as TransactionRequest), 'AWM-VAL-001');
    expect(error.details.field).toBe(field);
    expect(events).toEqual([]);
  });

  it('fails with AWM-INT-001 when the id generator misbehaves', async () => {
    const { manager } = setup({ ids: scriptedIds('not-a-uuid') });
    await expectAwmError(manager.run({ operation: 'op', steps: [step('a')] }), 'AWM-INT-001');
  });

  it('undoes completed steps in reverse order and rethrows the step error', async () => {
    const { manager, dataRoot, events } = setup();
    const error = await expectAwmError(
      manager.run({
        operation: 'op',
        steps: [step('a'), step('b'), step('c'), step('d', { failExecute: 'awm' }), step('e')],
      }),
      'AWM-FS-003',
    );
    expect(error.details.reason).toBe('t');
    expect(events).toEqual(['exec:a', 'exec:b', 'exec:c', 'exec:d', 'undo:c', 'undo:b', 'undo:a']);
    const onDisk = readJournalFile(dataRoot, uuidOf(1));
    expect(onDisk.status).toBe('rolled-back');
    expect(onDisk.errorCode).toBe('AWM-FS-003');
    expect(onDisk.steps.map((s) => s.status)).toEqual([
      'undone',
      'undone',
      'undone',
      'failed',
      'skipped',
    ]);
  });

  it("marks a step that failed cleanly as 'failed' and does not undo it", async () => {
    const { manager, dataRoot, events } = setup();
    await expectAwmError(
      manager.run({ operation: 'op', steps: [step('a'), step('b', { failExecute: 'awm' })] }),
      'AWM-FS-003',
    );
    expect(events).toEqual(['exec:a', 'exec:b', 'undo:a']);
    const onDisk = readJournalFile(dataRoot, uuidOf(1));
    expect(onDisk.status).toBe('rolled-back');
    expect(onDisk.steps.map((s) => s.status)).toEqual(['undone', 'failed']);
  });

  it("keeps a failed step that left something behind as 'started', undoes it and ends 'failed' when that fails", async () => {
    const events: string[] = [];
    const leaky: StepHandler = {
      action: ACTION,
      execute: async (params) => {
        events.push(`exec:${params.id}`);
        if (params.leak === 'yes') throw withResidue(new AwmError('AWM-FS-003'));
      },
      undo: async (params, context) => {
        events.push(`undo:${params.id}:${context?.executed ?? 'none'}`);
        if (params.leak === 'yes') throw new AwmError('AWM-FS-003', { details: { reason: 't' } });
      },
    };
    const { manager, dataRoot } = setup({ handlers: [leaky] });
    const error = await expectAwmError(
      manager.run({ operation: 'op', steps: [step('a'), step('b', { leak: 'yes' }), step('c')] }),
      'AWM-TX-002',
    );
    expect(error.details).toMatchObject({ failedUndos: 1, firstFailedStep: 1 });
    expect(events).toEqual(['exec:a', 'exec:b', 'undo:b:interrupted', 'undo:a:completed']);
    const onDisk = readJournalFile(dataRoot, uuidOf(1));
    // F4: a journal whose failed step could not be cleaned up is never called rolled back.
    expect(onDisk.status).toBe('failed');
    expect(onDisk.steps.map((s) => s.status)).toEqual(['undone', 'started', 'skipped']);
  });

  it('maps a non-AwmError step failure to AWM-INT-001', async () => {
    const { manager, dataRoot } = setup();
    await expectAwmError(
      manager.run({ operation: 'op', steps: [step('a', { failExecute: 'raw' })] }),
      'AWM-INT-001',
    );
    expect(readJournalFile(dataRoot, uuidOf(1)).errorCode).toBe('AWM-INT-001');
  });

  it('marks the journal failed and throws AWM-TX-002 when an undo fails (all undos still run)', async () => {
    const { manager, dataRoot, events, log } = setup();
    const error = await expectAwmError(
      manager.run({
        operation: 'op',
        steps: [
          step('a'),
          step('b', { failUndo: 'yes' }),
          step('c'),
          step('d', { failExecute: 'awm' }),
        ],
      }),
      'AWM-TX-002',
    );
    expect(events).toEqual(['exec:a', 'exec:b', 'exec:c', 'exec:d', 'undo:c', 'undo:b', 'undo:a']);
    expect(error.details).toMatchObject({
      journalId: uuidOf(1),
      failedUndos: 1,
      firstFailedStep: 1,
      undoErrorCode: 'AWM-FS-010',
      stepErrorCode: 'AWM-FS-003',
    });
    expect((error.cause as AwmError).code).toBe('AWM-FS-003');
    const onDisk = readJournalFile(dataRoot, uuidOf(1));
    expect(onDisk.status).toBe('failed');
    expect(onDisk.steps.map((s) => s.status)).toEqual(['undone', 'done', 'undone', 'failed']);
    expect(log.text()).toContain('Undo of a transaction step failed');
  });

  it('rolls back a step whose completion could not be journaled', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    // writes: 1 planned, 2 running, 3 after step a, 4 after step b
    faulty.failOn('writeTextAtomic', new AwmError('AWM-FS-003'), { when: nth(4) });
    const { manager, dataRoot, events } = setup({ fs: faulty });
    await expectAwmError(
      manager.run({ operation: 'op', steps: [step('a'), step('b'), step('c')] }),
      'AWM-FS-003',
    );
    expect(events).toEqual(['exec:a', 'exec:b', 'undo:b', 'undo:a']);
    const onDisk = readJournalFile(dataRoot, uuidOf(1));
    expect(onDisk.status).toBe('rolled-back');
    expect(onDisk.steps.map((s) => s.status)).toEqual(['undone', 'undone', 'skipped']);
  });

  it('executes nothing when the running state cannot be journaled', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    faulty.failOn('writeTextAtomic', new AwmError('AWM-FS-003'), { when: nth(2) });
    const { manager, dataRoot, events } = setup({ fs: faulty });
    await expectAwmError(manager.run({ operation: 'op', steps: [step('a')] }), 'AWM-FS-003');
    expect(events).toEqual([]);
    expect(readJournalFile(dataRoot, uuidOf(1)).status).toBe('rolled-back');
  });

  it('rolls everything back when the commit record cannot be written', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    faulty.failOn('writeTextAtomic', new AwmError('AWM-FS-003'), { when: nth(4) });
    const { manager, dataRoot, events } = setup({ fs: faulty });
    await expectAwmError(manager.run({ operation: 'op', steps: [step('a')] }), 'AWM-FS-003');
    expect(events).toEqual(['exec:a', 'undo:a']);
    expect(readJournalFile(dataRoot, uuidOf(1)).status).toBe('rolled-back');
  });

  it('keeps undoing when the journal cannot be written during rollback; recovery finishes later', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const events: string[] = [];
    const { manager, dataRoot, log } = setup({ fs: faulty, events });
    let writes = 0;
    faulty.failOn('writeTextAtomic', new AwmError('AWM-FS-003'), {
      when: () => {
        writes += 1;
        return writes >= 4;
      },
      times: Number.POSITIVE_INFINITY,
    });

    await expectAwmError(
      manager.run({ operation: 'op', steps: [step('a'), step('b', { failExecute: 'awm' })] }),
      'AWM-FS-003',
    );
    expect(events).toEqual(['exec:a', 'exec:b', 'undo:a']);
    expect(log.text()).toContain('Could not persist a transaction journal');
    expect(readJournalFile(dataRoot, uuidOf(1)).status).toBe('running');

    faulty.clearFaults();
    const incomplete = await manager.findIncomplete();
    expect(incomplete.map((j) => j.id)).toEqual([uuidOf(1)]);
    const recovered = await manager.rollback(uuidOf(1));
    expect(recovered.status).toBe('rolled-back');
    // On disk step b is still 'started' (its clean failure could not be journaled): recovery cannot know
    // that it left nothing behind and undoes it as well.
    expect(events).toEqual(['exec:a', 'exec:b', 'undo:a', 'undo:b', 'undo:a']);
  });

  it('does not create the journal when the initial write fails', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    faulty.failOn('writeTextAtomic', new AwmError('AWM-FS-003'));
    const { manager, events } = setup({ fs: faulty });
    await expectAwmError(manager.run({ operation: 'op', steps: [step('a')] }), 'AWM-FS-003');
    expect(events).toEqual([]);
  });
});

describe('findIncomplete', () => {
  it('lists abandoned non-terminal journals and failed rollbacks, newest first', async () => {
    const { manager, dataRoot, clock } = setup({ staleAfterMs: 60_000 });
    const at = (minutes: number): string =>
      new Date(Date.parse(T0) + minutes * 60_000).toISOString();
    const fixtures: TransactionJournal[] = [
      journal(uuidOf(11), { status: 'running', ownerPid: DEAD_PID, createdAt: at(1) }),
      journal(uuidOf(12), { status: 'planned', ownerPid: DEAD_PID, createdAt: at(2) }),
      journal(uuidOf(13), { status: 'rolling-back', ownerPid: DEAD_PID, createdAt: at(3) }),
      journal(uuidOf(14), { status: 'running', ownerPid: OWN_PID, createdAt: at(4) }),
      journal(uuidOf(15), {
        status: 'running',
        ownerPid: LIVE_PID,
        createdAt: at(5),
        updatedAt: at(5),
      }),
      journal(uuidOf(16), {
        status: 'running',
        ownerPid: LIVE_PID,
        createdAt: at(0),
        updatedAt: at(0),
      }),
      journal(uuidOf(17), { status: 'committed', ownerPid: DEAD_PID }),
      journal(uuidOf(18), { status: 'rolled-back', ownerPid: DEAD_PID }),
      journal(uuidOf(19), { status: 'failed', ownerPid: DEAD_PID }),
    ];
    for (const j of fixtures) writeJournal(dataRoot, j, j.id);
    clock.set(at(5));

    const found = await manager.findIncomplete();

    // F8: a 'failed' journal (19) needs manual recovery and stays listed until it is resolved.
    expect(found.map((j) => j.id)).toEqual([
      uuidOf(14),
      uuidOf(13),
      uuidOf(12),
      uuidOf(11),
      uuidOf(19),
      uuidOf(16),
    ]);
    await manager.markResolved(uuidOf(19));
    expect((await manager.findIncomplete()).map((j) => j.id)).not.toContain(uuidOf(19));
  });

  it('returns nothing without a journals folder and skips unreadable or foreign files', async () => {
    const { manager, dataRoot, log } = setup();
    expect(await manager.findIncomplete()).toEqual([]);
    writeJournal(dataRoot, journal(uuidOf(21)), uuidOf(21));
    writeFile(journalPath(dataRoot, uuidOf(22)), '{not json');
    writeFile(path.join(dataRoot, 'journals', 'notes.txt'), 'x');
    fs.mkdirSync(path.join(dataRoot, 'journals', `${uuidOf(23)}.json`));
    const found = await manager.findIncomplete();
    expect(found.map((j) => j.id)).toEqual([uuidOf(21)]);
    expect(log.text()).toContain('Skipping an unreadable transaction journal');
  });

  it('propagates listing errors other than a missing folder', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    faulty.failOn('readdir', new AwmError('AWM-PERM-001'));
    const { manager } = setup({ fs: faulty });
    await expectAwmError(manager.findIncomplete(), 'AWM-PERM-001');
  });

  it('never reports a transaction that is running in this process', async () => {
    const seen: string[][] = [];
    const holder: { manager?: JournalTransactionManager } = {};
    const probe: StepHandler = {
      action: ACTION,
      execute: async () => {
        const found = await holder.manager?.findIncomplete();
        seen.push((found ?? []).map((j) => j.id));
      },
      undo: async () => undefined,
    };
    const { manager } = setup({ handlers: [probe] });
    holder.manager = manager;
    await manager.run({ operation: 'op', steps: [step('a')] });
    expect(seen).toEqual([[]]);
  });
});

describe('rollback', () => {
  it('undoes the done steps and the started step of an abandoned journal, claims it and keeps pending steps', async () => {
    const contexts: string[] = [];
    const { manager, dataRoot, events } = setup({ handlers: [contextRecorder(contexts)] });
    writeJournal(
      dataRoot,
      journal(uuidOf(31), {
        steps: [
          journalStep(0, 'done'),
          journalStep(1, 'done'),
          journalStep(2, 'started'),
          journalStep(3, 'pending'),
        ],
      }),
      uuidOf(31),
    );

    const result = await manager.rollback(uuidOf(31));

    // F1: the step that was in flight may have had an effect: it is undone first, as 'interrupted'.
    expect(contexts).toEqual(['s2:interrupted', 's1:completed', 's0:completed']);
    expect(events).toEqual([]);
    expect(result.status).toBe('rolled-back');
    expect(result.ownerPid).toBe(OWN_PID);
    expect(result.steps.map((s) => s.status)).toEqual(['undone', 'undone', 'undone', 'pending']);
    expect(readJournalFile(dataRoot, uuidOf(31))).toEqual(result);

    const again = await manager.rollback(uuidOf(31));
    expect(again).toEqual(result);
    expect(contexts).toHaveLength(3);
  });

  it('treats the first pending step of a running journal without a started step as the one in flight (journals of older versions)', async () => {
    const contexts: string[] = [];
    const { manager, dataRoot } = setup({ handlers: [contextRecorder(contexts)] });
    writeJournal(
      dataRoot,
      journal(uuidOf(51), {
        steps: [journalStep(0, 'done'), journalStep(1, 'pending'), journalStep(2, 'pending')],
      }),
      uuidOf(51),
    );
    const result = await manager.rollback(uuidOf(51));
    expect(contexts).toEqual(['s1:interrupted', 's0:completed']);
    expect(result.status).toBe('rolled-back');
    expect(result.steps.map((s) => s.status)).toEqual(['undone', 'undone', 'pending']);
  });

  it('undoes nothing of a journal that never left the planned state', async () => {
    const contexts: string[] = [];
    const { manager, dataRoot } = setup({ handlers: [contextRecorder(contexts)] });
    writeJournal(
      dataRoot,
      journal(uuidOf(52), {
        status: 'planned',
        steps: [journalStep(0, 'pending'), journalStep(1, 'pending')],
      }),
      uuidOf(52),
    );
    const result = await manager.rollback(uuidOf(52));
    expect(contexts).toEqual([]);
    expect(result.status).toBe('rolled-back');
    expect(result.steps.map((s) => s.status)).toEqual(['pending', 'pending']);
  });

  it("ends 'failed', never 'rolled-back', when the step in flight cannot be undone", async () => {
    const { manager, dataRoot } = setup();
    writeJournal(
      dataRoot,
      journal(uuidOf(53), {
        steps: [
          journalStep(0, 'done'),
          { ...journalStep(1, 'started'), params: { id: 's1', failUndo: 'yes' } },
        ],
      }),
      uuidOf(53),
    );
    const error = await expectAwmError(manager.rollback(uuidOf(53)), 'AWM-TX-002');
    expect(error.details).toMatchObject({ failedUndos: 1, firstFailedStep: 1 });
    const onDisk = readJournalFile(dataRoot, uuidOf(53));
    expect(onDisk.status).toBe('failed');
    expect(onDisk.steps.map((s) => s.status)).toEqual(['undone', 'started']);
    expect((await manager.findIncomplete()).map((j) => j.id)).toEqual([uuidOf(53)]);
  });

  it('refuses to roll back a journal the user marked as resolved', async () => {
    const { manager, dataRoot, events } = setup();
    writeJournal(
      dataRoot,
      journal(uuidOf(54), { status: 'resolved', steps: [journalStep(0, 'done')] }),
      uuidOf(54),
    );
    const error = await expectAwmError(manager.rollback(uuidOf(54)), 'AWM-VAL-001');
    expect(error.details.reason).toBe('journal-resolved');
    expect(events).toEqual([]);
  });

  it('refuses committed journals and journals another live process is working on', async () => {
    const { manager, dataRoot, events } = setup();
    writeJournal(dataRoot, journal(uuidOf(32), { status: 'committed' }), uuidOf(32));
    writeJournal(
      dataRoot,
      journal(uuidOf(33), { ownerPid: LIVE_PID, steps: [journalStep(0, 'done')] }),
      uuidOf(33),
    );
    const committed = await expectAwmError(manager.rollback(uuidOf(32)), 'AWM-VAL-001');
    expect(committed.details.reason).toBe('journal-committed');
    const busy = await expectAwmError(manager.rollback(uuidOf(33)), 'AWM-CONC-003');
    expect(busy.details.reason).toBe('owner-alive');
    expect(events).toEqual([]);
  });

  it('refuses to roll back a journal that is active in this process', async () => {
    const outcome: string[] = [];
    const holder: { manager?: JournalTransactionManager } = {};
    const probe: StepHandler = {
      action: ACTION,
      execute: async () => {
        try {
          await holder.manager?.rollback(uuidOf(1));
        } catch (error) {
          outcome.push(`${(error as AwmError).code}:${String((error as AwmError).details.reason)}`);
        }
        try {
          await holder.manager?.markResolved(uuidOf(1));
        } catch (error) {
          outcome.push(`${(error as AwmError).code}:${String((error as AwmError).details.reason)}`);
        }
      },
      undo: async () => undefined,
    };
    const { manager } = setup({ handlers: [probe] });
    holder.manager = manager;
    await manager.run({ operation: 'op', steps: [step('a')] });
    expect(outcome).toEqual(['AWM-CONC-003:journal-active', 'AWM-CONC-003:journal-active']);
  });

  it('reports AWM-TX-002 when an undo fails and allows a retry later', async () => {
    const { manager, dataRoot, events } = setup();
    writeJournal(
      dataRoot,
      journal(uuidOf(34), {
        steps: [
          journalStep(0, 'done'),
          { ...journalStep(1, 'done'), params: { id: 's1', failUndo: 'yes' } },
        ],
      }),
      uuidOf(34),
    );
    const error = await expectAwmError(manager.rollback(uuidOf(34)), 'AWM-TX-002');
    expect(error.details).toMatchObject({
      failedUndos: 1,
      firstFailedStep: 1,
      undoErrorCode: 'AWM-FS-010',
    });
    expect(error.details.stepErrorCode).toBeUndefined();
    const failed = readJournalFile(dataRoot, uuidOf(34));
    expect(failed.status).toBe('failed');
    expect(failed.steps.map((s) => s.status)).toEqual(['undone', 'done']);

    writeJournal(
      dataRoot,
      { ...failed, steps: [failed.steps[0], journalStep(1, 'done')] },
      uuidOf(34),
    );
    const retried = await manager.rollback(uuidOf(34));
    expect(retried.status).toBe('rolled-back');
    expect(events).toEqual(['undo:s1', 'undo:s0', 'undo:s1']);
  });

  it('fails the undo of an action that has no handler in this process', async () => {
    const { manager, dataRoot } = setup();
    writeJournal(
      dataRoot,
      journal(uuidOf(35), { steps: [{ ...journalStep(0, 'done'), action: 'fs.unknown' }] }),
      uuidOf(35),
    );
    const error = await expectAwmError(manager.rollback(uuidOf(35)), 'AWM-TX-002');
    expect(error.details.undoErrorCode).toBe('AWM-VAL-001');
  });

  it('validates ids before touching the disk and reports missing or corrupt journals', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const { manager, dataRoot } = setup({ fs: faulty });
    for (const id of ['../../etc/passwd', 'not-a-uuid', `${uuidOf(1)}/../x`, '']) {
      await expectAwmError(manager.rollback(id), 'AWM-VAL-001');
      await expectAwmError(manager.markResolved(id), 'AWM-VAL-001');
    }
    expect(faulty.calls).toEqual([]);
    await expectAwmError(manager.rollback(uuidOf(36)), 'AWM-FS-001');
    writeFile(journalPath(dataRoot, uuidOf(37)), '[]');
    const corrupt = await expectAwmError(manager.rollback(uuidOf(37)), 'AWM-TX-002');
    expect(corrupt.details.reason).toBe('journal-invalid');
  });

  it('does not undo anything when the claim cannot be persisted', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const { manager, dataRoot, events } = setup({ fs: faulty });
    writeJournal(dataRoot, journal(uuidOf(38), { steps: [journalStep(0, 'done')] }), uuidOf(38));
    faulty.failOn('writeTextAtomic', new AwmError('AWM-FS-003'));
    await expectAwmError(manager.rollback(uuidOf(38)), 'AWM-FS-003');
    expect(events).toEqual([]);
  });
});

describe('markResolved', () => {
  it('ends an abandoned journal without touching files and hides it from recovery', async () => {
    const { manager, dataRoot, events } = setup();
    writeJournal(dataRoot, journal(uuidOf(41), { steps: [journalStep(0, 'done')] }), uuidOf(41));
    writeJournal(
      dataRoot,
      journal(uuidOf(42), { status: 'rolling-back', errorCode: 'AWM-FS-003' }),
      uuidOf(42),
    );

    const resolved = await manager.markResolved(uuidOf(41));
    const kept = await manager.markResolved(uuidOf(42));

    expect(resolved).toMatchObject({ status: 'resolved' });
    expect(resolved.steps.map((s) => s.status)).toEqual(['done']);
    expect(kept.errorCode).toBe('AWM-FS-003');
    expect(events).toEqual([]);
    expect(await manager.findIncomplete()).toEqual([]);
    const again = await manager.markResolved(uuidOf(41));
    expect(again).toEqual(resolved);
  });

  it('refuses journals a live process still owns', async () => {
    const { manager, dataRoot } = setup();
    writeJournal(dataRoot, journal(uuidOf(43), { ownerPid: LIVE_PID }), uuidOf(43));
    await expectAwmError(manager.markResolved(uuidOf(43)), 'AWM-CONC-003');
  });
});

describe('list', () => {
  it('returns valid journals newest first and honours the limit', async () => {
    const { manager, dataRoot } = setup();
    writeJournal(
      dataRoot,
      journal(uuidOf(51), { createdAt: '2026-01-01T00:00:00.000Z' }),
      uuidOf(51),
    );
    writeJournal(
      dataRoot,
      journal(uuidOf(52), { createdAt: '2026-03-01T00:00:00.000Z' }),
      uuidOf(52),
    );
    writeJournal(
      dataRoot,
      journal(uuidOf(53), { createdAt: '2026-03-01T00:00:00.000Z' }),
      uuidOf(53),
    );
    expect((await manager.list()).map((j) => j.id)).toEqual([uuidOf(53), uuidOf(52), uuidOf(51)]);
    expect((await manager.list(2)).map((j) => j.id)).toEqual([uuidOf(53), uuidOf(52)]);
    await expectAwmError(manager.list(0), 'AWM-VAL-001');
    await expectAwmError(manager.list(1.5), 'AWM-VAL-001');
  });

  const valid = (): Record<string, unknown> =>
    journal(uuidOf(60), {
      steps: [journalStep(0, 'done')],
      backupId: uuidOf(5),
      errorCode: 'AWM-FS-003',
    }) as unknown as Record<string, unknown>;
  const mutations: Array<[string, (j: Record<string, unknown>) => unknown]> = [
    ['schema version', (j) => ({ ...j, schemaVersion: 2 })],
    ['id mismatch', (j) => ({ ...j, id: uuidOf(61) })],
    ['operation', (j) => ({ ...j, operation: 5 })],
    ['status', (j) => ({ ...j, status: 'weird' })],
    ['createdAt', (j) => ({ ...j, createdAt: 'yesterday' })],
    ['updatedAt', (j) => ({ ...j, updatedAt: 5 })],
    ['ownerPid', (j) => ({ ...j, ownerPid: 0 })],
    ['ownerPid type', (j) => ({ ...j, ownerPid: '12' })],
    ['backupId', (j) => ({ ...j, backupId: 5 })],
    ['errorCode', (j) => ({ ...j, errorCode: false })],
    ['steps', (j) => ({ ...j, steps: {} })],
    ['step index', (j) => ({ ...j, steps: [{ ...journalStep(0, 'done'), index: 3 }] })],
    ['step action', (j) => ({ ...j, steps: [{ ...journalStep(0, 'done'), action: 1 }] })],
    ['step params', (j) => ({ ...j, steps: [{ ...journalStep(0, 'done'), params: { a: 1 } }] })],
    ['step status', (j) => ({ ...j, steps: [{ ...journalStep(0, 'done'), status: 'maybe' }] })],
    ['step shape', (j) => ({ ...j, steps: ['x'] })],
    ['array', () => []],
  ];

  it.each(mutations)('skips a journal with an invalid %s', async (_name, mutate) => {
    const { manager, dataRoot } = setup();
    writeJournal(dataRoot, valid(), uuidOf(60));
    writeJournal(
      dataRoot,
      mutate(journal(uuidOf(62)) as unknown as Record<string, unknown>),
      uuidOf(62),
    );
    const listed = await manager.list();
    expect(listed.map((j) => j.id)).toEqual([uuidOf(60)]);
    expect(listed[0]).toMatchObject({ backupId: uuidOf(5), errorCode: 'AWM-FS-003' });
  });
});

posixIt('journal files are private to the user', async () => {
  const { manager, dataRoot } = setup();
  const result = await manager.run({ operation: 'op', steps: [step('a')] });
  expect(fs.statSync(path.join(dataRoot, 'journals')).mode & 0o777).toBe(0o700);
  expect(fs.statSync(journalPath(dataRoot, result.id)).mode & 0o777).toBe(0o600);
});
