/**
 * Transactions with the built-in step handlers on the real file system (NodeFileSystem): success,
 * rollback after a failing step, crash recovery from the journal alone, and failed rollbacks.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { TransactionJournal } from '../../../../src/domain/transactions';
import { NodeFileSystem } from '../../../../src/infrastructure/fs/node-file-system';
import {
  createBuiltInStepHandlers,
  JournalTransactionManager,
  Quarantine,
  STEP_ACTIONS,
  type StepHandler,
  type TransactionRequest,
} from '../../../../src/modules/recovery';
import {
  createFakeClaudeConfig,
  exists,
  expectAwmError,
  FaultyFileSystem,
  isSymlink,
  listTree,
  memoryLogger,
  readFile,
  sequentialIds,
  SESSION_ID,
  testClock,
  useTempDir,
  uuidOf,
  type FakeClaudeConfig,
} from '../../../unit/modules/recovery/recovery-test-support';

const tmp = useTempDir('awm-tx-it-');
const CRASHED_PID = 880_001;
const RESTARTED_PID = 880_002;

interface Instance {
  readonly manager: JournalTransactionManager;
  readonly quarantine: Quarantine;
}

/** One "extension host": its own manager instance and pid, sharing the data root on disk. */
function instance(pid: number, extra: readonly StepHandler[] = [], idStart = 1): Instance {
  const fsys = new NodeFileSystem();
  const log = memoryLogger();
  const dataRoot = path.join(tmp(), 'awm-data');
  const ids = sequentialIds(idStart);
  const quarantine = new Quarantine({
    fs: fsys,
    clock: testClock(),
    ids,
    dataRoot,
    logger: log.logger,
  });
  const manager = new JournalTransactionManager({
    fs: fsys,
    clock: testClock(),
    ids,
    dataRoot,
    logger: log.logger,
    pid,
    isPidAlive: (candidate) => candidate === RESTARTED_PID,
    handlers: [
      ...createBuiltInStepHandlers({ fs: fsys, quarantine, logger: log.logger }),
      ...extra,
    ],
  });
  return { manager, quarantine };
}

interface Plan {
  readonly config: FakeClaudeConfig;
  readonly target: string;
  readonly request: TransactionRequest;
}

/** A session import into a second account plus a few structural changes. */
function importPlan(): Plan {
  const config = createFakeClaudeConfig(tmp());
  const target = path.join(tmp(), 'target-account');
  const project = path.join(target, 'projects', 'imported');
  fs.mkdirSync(path.join(target, 'projects'), { recursive: true });
  const request: TransactionRequest = {
    operation: 'session.import',
    steps: [
      {
        action: STEP_ACTIONS.mkdir,
        description: 'Create project folder',
        params: { path: project },
      },
      {
        action: STEP_ACTIONS.copyFile,
        description: 'Copy transcript',
        params: { from: config.sessionFile, to: path.join(project, `${SESSION_ID}.jsonl`) },
      },
      {
        action: STEP_ACTIONS.copyDir,
        description: 'Copy subagents',
        params: {
          from: path.join(config.projectDir, SESSION_ID),
          to: path.join(project, SESSION_ID),
        },
      },
      {
        action: STEP_ACTIONS.move,
        description: 'Move memory aside',
        params: { from: path.join(config.configDir, 'memory'), to: path.join(target, 'memory') },
      },
      {
        action: STEP_ACTIONS.removeLink,
        description: 'Remove the shared link',
        params: { link: config.outsideLink, target: config.outsideDir },
      },
      {
        action: STEP_ACTIONS.createLink,
        description: 'Link the shared folder into the target',
        params: { target: config.outsideDir, link: path.join(target, 'shared') },
      },
      {
        action: STEP_ACTIONS.quarantine,
        description: 'Retire the old settings',
        params: { path: config.settingsFile, quarantineName: 'settings-retired' },
      },
    ],
  };
  return { config, target, request };
}

function failingStep(): StepHandler {
  return {
    action: 'test.fail',
    execute: () => Promise.reject(new AwmError('AWM-FS-003', { details: { reason: 'injected' } })),
    undo: () => Promise.resolve(),
  };
}

/** Never settles: the "process" stops in the middle of this step. */
function hangingStep(): StepHandler {
  return {
    action: 'test.hang',
    execute: () => new Promise<void>(() => undefined),
    undo: () => Promise.resolve(),
  };
}

async function waitForJournal(
  dataRoot: string,
  id: string,
  predicate: (j: TransactionJournal) => boolean,
): Promise<void> {
  const file = path.join(dataRoot, 'journals', `${id}.json`);
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (exists(file) && predicate(JSON.parse(readFile(file)) as TransactionJournal)) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('journal never reached the expected state');
}

describe('transactions with the built-in handlers', () => {
  it('commits a multi-step operation', async () => {
    const { config, target, request } = importPlan();
    const { manager, quarantine } = instance(RESTARTED_PID);

    const journal = await manager.run(request);

    expect(journal.status).toBe('committed');
    expect(readFile(path.join(target, 'projects', 'imported', `${SESSION_ID}.jsonl`))).toBe(
      readFile(config.sessionFile),
    );
    expect(
      readFile(path.join(target, 'projects', 'imported', SESSION_ID, 'subagents', 'agent-1.jsonl')),
    ).toContain('sub');
    expect(readFile(path.join(target, 'memory', 'notes.md'))).toContain('remember this');
    expect(exists(config.outsideLink)).toBe(false);
    expect(isSymlink(path.join(target, 'shared'))).toBe(true);
    expect(exists(config.settingsFile)).toBe(false);
    expect(readFile(quarantine.locate('transactions', 'settings-retired'))).toBe(
      '{"theme":"dark"}\n',
    );
  });

  it('restores the original state when a later step fails', async () => {
    const { config, target, request } = importPlan();
    const { manager, quarantine } = instance(RESTARTED_PID, [failingStep()]);
    const before = { config: listTree(config.configDir), target: listTree(target) };

    await expectAwmError(
      manager.run({
        ...request,
        steps: [...request.steps, { action: 'test.fail', description: 'boom', params: {} }],
      }),
      'AWM-FS-003',
    );

    expect(listTree(config.configDir)).toEqual(before.config);
    expect(listTree(target)).toEqual(before.target);
    expect(isSymlink(config.outsideLink)).toBe(true);
    expect(readFile(config.settingsFile)).toBe('{"theme":"dark"}\n');
    // The copies were moved aside, never deleted.
    const rollback = path.join(quarantine.rootPath, 'rollback');
    expect(fs.readdirSync(rollback).filter((n) => n !== '.meta')).toHaveLength(2);
    const [journal] = await manager.list(1);
    expect(journal?.status).toBe('rolled-back');
    expect(journal?.steps.map((s) => s.status)).toEqual([
      ...request.steps.map(() => 'undone'),
      'failed',
    ]);
  });

  it('recovers after a crash: a restarted process finds the journal and rolls it back', async () => {
    const { config, target, request } = importPlan();
    const before = { config: listTree(config.configDir), target: listTree(target) };
    const crashed = instance(CRASHED_PID, [hangingStep()]);
    const dataRoot = path.join(tmp(), 'awm-data');

    void crashed.manager.run({
      ...request,
      steps: [...request.steps, { action: 'test.hang', description: 'hang', params: {} }],
    });
    await waitForJournal(
      dataRoot,
      uuidOf(1),
      (j) => j.steps.filter((s) => s.status === 'done').length === request.steps.length,
    );

    const restarted = instance(RESTARTED_PID, [hangingStep()], 100);
    const incomplete = await restarted.manager.findIncomplete();
    expect(incomplete.map((j) => j.id)).toEqual([uuidOf(1)]);
    expect(incomplete[0]?.ownerPid).toBe(CRASHED_PID);

    const result = await restarted.manager.rollback(uuidOf(1));

    expect(result.status).toBe('rolled-back');
    expect(result.ownerPid).toBe(RESTARTED_PID);
    // The hanging step was 'started' on disk: recovery undoes it too (it may have had an effect).
    expect(result.steps.at(-1)?.status).toBe('undone');
    expect(listTree(config.configDir)).toEqual(before.config);
    expect(listTree(target)).toEqual(before.target);
    expect(await restarted.manager.findIncomplete()).toEqual([]);

    // Idempotent: a second recovery (e.g. another window) changes nothing.
    expect(await restarted.manager.rollback(uuidOf(1))).toEqual(result);
    expect(listTree(config.configDir)).toEqual(before.config);
  });

  it('finishes a rollback that was itself interrupted, re-running undos safely', async () => {
    const { config, target, request } = importPlan();
    const before = { config: listTree(config.configDir), target: listTree(target) };
    const first = instance(CRASHED_PID);
    const committed = await first.manager.run(request);
    // Simulate a crash in the middle of a rollback: some undos ran, the journal says rolling-back.
    for (const index of [6, 5, 4]) {
      const step = committed.steps[index];
      if (step === undefined) throw new Error('missing step');
      const handler = createBuiltInStepHandlers({
        fs: new NodeFileSystem(),
        quarantine: first.quarantine,
        logger: memoryLogger().logger,
      }).find((h) => h.action === step.action);
      await handler?.undo(step.params);
    }
    const journalFile = path.join(tmp(), 'awm-data', 'journals', `${committed.id}.json`);
    fs.writeFileSync(
      journalFile,
      JSON.stringify({
        ...committed,
        status: 'rolling-back',
        steps: committed.steps.map((s) => (s.index === 6 ? { ...s, status: 'undone' } : s)),
      }),
    );

    const restarted = instance(RESTARTED_PID, [], 200);
    expect((await restarted.manager.findIncomplete()).map((j) => j.id)).toEqual([committed.id]);
    const result = await restarted.manager.rollback(committed.id);

    expect(result.status).toBe('rolled-back');
    expect(listTree(config.configDir)).toEqual(before.config);
    expect(listTree(target)).toEqual(before.target);
  });

  it('marks the journal failed with AWM-TX-002 when an undo meets a conflict, and lets the user resolve it', async () => {
    const config = createFakeClaudeConfig(tmp());
    const { manager } = instance(RESTARTED_PID, [failingStep()]);
    const moved = path.join(tmp(), 'moved-memory');
    const conflict: StepHandler = {
      action: 'test.recreate-original',
      // Something recreates the original folder after the move, so the move cannot be undone.
      execute: async () => {
        fs.mkdirSync(path.join(config.configDir, 'memory'));
      },
      undo: () => Promise.resolve(),
    };
    manager.registerHandler(conflict);

    const error = await expectAwmError(
      manager.run({
        operation: 'test.conflict',
        steps: [
          {
            action: STEP_ACTIONS.move,
            description: 'move',
            params: { from: path.join(config.configDir, 'memory'), to: moved },
          },
          { action: 'test.recreate-original', description: 'recreate', params: {} },
          { action: 'test.fail', description: 'fail', params: {} },
        ],
      }),
      'AWM-TX-002',
    );

    expect(error.details).toMatchObject({
      failedUndos: 1,
      firstFailedStep: 0,
      undoErrorCode: 'AWM-FS-010',
    });
    expect(readFile(path.join(moved, 'notes.md'))).toContain('remember this'); // nothing was lost
    const [journal] = await manager.list(1);
    expect(journal?.status).toBe('failed');
    // F8: a failed rollback stays listed (and its backup protected) until the user resolves it.
    expect((await manager.findIncomplete()).map((j) => j.id)).toEqual([journal?.id]);
    expect((await manager.markResolved(journal?.id ?? '')).status).toBe('resolved');
    expect(await manager.findIncomplete()).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------
// Crash windows (F1), identity-checked undo (F6) and journals of older versions
// ------------------------------------------------------------------------------------------------

interface CopyCase {
  readonly config: FakeClaudeConfig;
  readonly project: string;
  readonly to: string;
  readonly temp: string;
  readonly request: TransactionRequest;
}

/** One journaled copy of a transcript into an existing, empty project folder of another account. */
function copyCase(): CopyCase {
  const config = createFakeClaudeConfig(tmp());
  const project = path.join(tmp(), 'target-account', 'projects', 'imported');
  fs.mkdirSync(project, { recursive: true });
  const to = path.join(project, `${SESSION_ID}.jsonl`);
  const temp = path.join(project, `.${SESSION_ID}.jsonl.${uuidOf(900)}.awm-tmp`);
  const sha256 = createHash('sha256').update(fs.readFileSync(config.sessionFile)).digest('hex');
  const request: TransactionRequest = {
    operation: 'session.import',
    steps: [
      {
        action: STEP_ACTIONS.copyFile,
        description: 'Copy transcript',
        params: { from: config.sessionFile, to, temp, sha256 },
      },
    ],
  };
  return { config, project, to, temp, request };
}

interface Crashing extends Instance {
  readonly fsys: FaultyFileSystem;
}

/** The "extension host" that dies: its file system can be stopped at any call. */
function crashingInstance(): Crashing {
  const fsys = new FaultyFileSystem(new NodeFileSystem());
  const log = memoryLogger();
  const dataRoot = path.join(tmp(), 'awm-data');
  const ids = sequentialIds(1);
  const quarantine = new Quarantine({
    fs: fsys,
    clock: testClock(),
    ids,
    dataRoot,
    logger: log.logger,
  });
  const manager = new JournalTransactionManager({
    fs: fsys,
    clock: testClock(),
    ids,
    dataRoot,
    logger: log.logger,
    pid: CRASHED_PID,
    isPidAlive: () => false,
    handlers: createBuiltInStepHandlers({ fs: fsys, quarantine, logger: log.logger }),
  });
  return { manager, quarantine, fsys };
}

/** Starts `request` and resolves when the process "dies" at the first matching fs call. */
function dieAt(
  crashing: Crashing,
  request: TransactionRequest,
  method: Parameters<FaultyFileSystem['onCall']>[0],
  when: (args: readonly unknown[]) => boolean,
  before?: (args: readonly unknown[]) => void,
): Promise<void> {
  return new Promise<void>((reached) => {
    crashing.fsys.onCall(
      method,
      (args) => {
        before?.(args);
        reached();
        return new Promise<void>(() => undefined);
      },
      { when },
    );
    void crashing.manager.run(request);
  });
}

function journalOnDisk(id: string): TransactionJournal {
  return JSON.parse(
    readFile(path.join(tmp(), 'awm-data', 'journals', `${id}.json`)),
  ) as TransactionJournal;
}

function writeJournalFile(journal: TransactionJournal): void {
  const file = path.join(tmp(), 'awm-data', 'journals', `${journal.id}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(journal, null, 2));
}

function quarantined(label: string): string[] {
  const dir = path.join(tmp(), 'awm-data', 'quarantine', label);
  return exists(dir) ? fs.readdirSync(dir).filter((name) => name !== '.meta') : [];
}

/** True when a journal file's text records step 0 as done (the write that follows the step). */
function recordsFirstStepDone(args: readonly unknown[]): boolean {
  if (typeof args[1] !== 'string' || !String(args[0]).includes(`${path.sep}journals${path.sep}`)) {
    return false;
  }
  return (JSON.parse(args[1]) as TransactionJournal).steps[0]?.status === 'done';
}

describe('a process that dies in a copy step (F1)', () => {
  it('between the journal write and the step: nothing was touched and the journal is rolled back', async () => {
    const { project, to, request } = copyCase();
    const crashing = crashingInstance();
    // The first thing the step does is to check that the destination is free.
    await dieAt(crashing, request, 'lstat', (args) => args[0] === to);
    expect(journalOnDisk(uuidOf(1)).steps[0]?.status).toBe('started');

    const restarted = instance(RESTARTED_PID, [], 200);
    const result = await restarted.manager.rollback(uuidOf(1));

    expect(result.status).toBe('rolled-back');
    expect(result.steps[0]?.status).toBe('undone');
    expect(fs.readdirSync(project)).toEqual([]);
    expect(quarantined('rollback')).toEqual([]);
  });

  it('inside the step, after a partial write: only a temporary file exists and recovery moves it to the quarantine', async () => {
    const { project, to, temp, request } = copyCase();
    const crashing = crashingInstance();
    await dieAt(
      crashing,
      request,
      'copyFile',
      () => true,
      (args) => {
        // What a killed copy leaves behind: half a line, under the name the step was given.
        expect(args[1]).toBe(temp);
        fs.writeFileSync(temp, '{"type":"user","mess');
      },
    );
    // Claude Code never lists it as a conversation: the final name does not exist.
    expect(fs.readdirSync(project)).toEqual([path.basename(temp)]);
    expect(exists(to)).toBe(false);

    const restarted = instance(RESTARTED_PID, [], 200);
    expect((await restarted.manager.findIncomplete()).map((j) => j.id)).toEqual([uuidOf(1)]);
    const result = await restarted.manager.rollback(uuidOf(1));

    expect(result.status).toBe('rolled-back');
    expect(fs.readdirSync(project)).toEqual([]);
    const [item] = quarantined('rollback');
    expect(readFile(path.join(tmp(), 'awm-data', 'quarantine', 'rollback', item ?? ''))).toBe(
      '{"type":"user","mess',
    );
    // Idempotent: a second recovery changes nothing.
    expect(await restarted.manager.rollback(uuidOf(1))).toEqual(result);
    expect(quarantined('rollback')).toHaveLength(1);
  });

  it('between the step and its "done" record: the published copy is recognized by its hash and moved to the quarantine', async () => {
    const { config, project, to, request } = copyCase();
    const crashing = crashingInstance();
    await dieAt(crashing, request, 'writeTextAtomic', recordsFirstStepDone);
    expect(readFile(to)).toBe(readFile(config.sessionFile));
    expect(journalOnDisk(uuidOf(1)).steps[0]?.status).toBe('started');

    const restarted = instance(RESTARTED_PID, [], 200);
    const result = await restarted.manager.rollback(uuidOf(1));

    expect(result.status).toBe('rolled-back');
    expect(fs.readdirSync(project)).toEqual([]);
    expect(quarantined('rollback')).toHaveLength(1);
  });

  it("ends 'failed' and keeps the file when the published copy was changed before recovery (F6)", async () => {
    const { project, to, request } = copyCase();
    const crashing = crashingInstance();
    await dieAt(crashing, request, 'writeTextAtomic', recordsFirstStepDone);
    // The target account continued the conversation before the user ran the recovery.
    fs.appendFileSync(to, '{"type":"user","message":"new work"}\n');

    const restarted = instance(RESTARTED_PID, [], 200);
    const error = await expectAwmError(restarted.manager.rollback(uuidOf(1)), 'AWM-TX-002');

    expect(error.details).toMatchObject({ failedUndos: 1, undoErrorCode: 'AWM-FS-010' });
    expect(readFile(to)).toContain('new work');
    expect(fs.readdirSync(project)).toEqual([path.basename(to)]);
    expect(quarantined('rollback')).toEqual([]);
    expect(journalOnDisk(uuidOf(1)).status).toBe('failed');
    expect((await restarted.manager.findIncomplete()).map((j) => j.id)).toEqual([uuidOf(1)]);
  });

  it('leaves a file alone that someone else put under the final name while the copy was unfinished', async () => {
    const { project, to, temp, request } = copyCase();
    const crashing = crashingInstance();
    await dieAt(
      crashing,
      request,
      'copyFile',
      () => true,
      () => fs.writeFileSync(temp, 'partial'),
    );
    fs.writeFileSync(to, 'written by Claude Code itself');

    const restarted = instance(RESTARTED_PID, [], 200);
    const result = await restarted.manager.rollback(uuidOf(1));

    expect(result.status).toBe('rolled-back');
    expect(fs.readdirSync(project)).toEqual([path.basename(to)]);
    expect(readFile(to)).toBe('written by Claude Code itself');
    expect(quarantined('rollback')).toHaveLength(1);
  });
});

describe('journals of versions that did not record started steps', () => {
  /** A journal as the previous version left it when it died while copying the transcript in place. */
  function interruptedLegacyJournal(
    copy: CopyCase,
    status: 'pending' | 'done',
  ): TransactionJournal {
    const at = '2026-12-02T12:00:00.000Z';
    return {
      schemaVersion: 1,
      id: uuidOf(77),
      operation: 'session.import',
      status: 'running',
      createdAt: at,
      updatedAt: at,
      ownerPid: CRASHED_PID,
      steps: [
        {
          index: 0,
          action: STEP_ACTIONS.copyFile,
          description: 'Copy transcript',
          params: { from: copy.config.sessionFile, to: copy.to },
          status,
        },
        {
          index: 1,
          action: STEP_ACTIONS.mkdir,
          description: 'Create the session folder',
          params: { path: path.join(copy.project, SESSION_ID) },
          status: 'pending',
        },
      ],
    };
  }

  it('recovers the partial transcript the old in-place copy left under the final name (R1)', async () => {
    const copy = copyCase();
    const source = readFile(copy.config.sessionFile);
    fs.writeFileSync(copy.to, source.slice(0, 17)); // a killed copy: a prefix of the source
    writeJournalFile(interruptedLegacyJournal(copy, 'pending'));

    const restarted = instance(RESTARTED_PID, [], 200);
    const result = await restarted.manager.rollback(uuidOf(77));

    expect(result.status).toBe('rolled-back');
    expect(result.steps.map((s) => s.status)).toEqual(['undone', 'pending']);
    expect(fs.readdirSync(copy.project)).toEqual([]);
    const [item] = quarantined('rollback');
    expect(readFile(path.join(tmp(), 'awm-data', 'quarantine', 'rollback', item ?? ''))).toBe(
      source.slice(0, 17),
    );
  });

  it('recovers the complete copy whose "done" was never journaled (R1b)', async () => {
    const copy = copyCase();
    fs.copyFileSync(copy.config.sessionFile, copy.to);
    writeJournalFile(interruptedLegacyJournal(copy, 'pending'));

    const result = await instance(RESTARTED_PID, [], 200).manager.rollback(uuidOf(77));

    expect(result.status).toBe('rolled-back');
    expect(fs.readdirSync(copy.project)).toEqual([]);
    expect(quarantined('rollback')).toHaveLength(1);
  });

  it("ends 'failed' when the file under the final name is not made of the source (cannot be shown to be the step's)", async () => {
    const copy = copyCase();
    fs.writeFileSync(copy.to, 'something else entirely');
    writeJournalFile(interruptedLegacyJournal(copy, 'pending'));

    const restarted = instance(RESTARTED_PID, [], 200);
    await expectAwmError(restarted.manager.rollback(uuidOf(77)), 'AWM-TX-002');

    expect(readFile(copy.to)).toBe('something else entirely');
    expect(quarantined('rollback')).toEqual([]);
    expect(journalOnDisk(uuidOf(77)).status).toBe('failed');
  });

  it('keeps a completed copy that was continued afterwards and quarantines an untouched one (R2)', async () => {
    const copy = copyCase();
    fs.copyFileSync(copy.config.sessionFile, copy.to);
    fs.appendFileSync(copy.to, '{"type":"user","message":"new work in the target"}\n');
    writeJournalFile(interruptedLegacyJournal(copy, 'done'));
    const restarted = instance(RESTARTED_PID, [], 200);

    await expectAwmError(restarted.manager.rollback(uuidOf(77)), 'AWM-TX-002');
    expect(readFile(copy.to)).toContain('new work in the target');
    expect(quarantined('rollback')).toEqual([]);

    // Once the file is the step's copy again, the retry succeeds.
    fs.copyFileSync(copy.config.sessionFile, copy.to);
    const retried = await restarted.manager.rollback(uuidOf(77));
    expect(retried.status).toBe('rolled-back');
    expect(exists(copy.to)).toBe(false);
    expect(quarantined('rollback')).toHaveLength(1);
  });
});

describe('an interrupted archive of an account folder (fs.quarantine)', () => {
  function archiveCase(): { folder: string; request: TransactionRequest } {
    const folder = path.join(tmp(), 'accounts', 'client-9');
    fs.mkdirSync(path.join(folder, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'projects', 'keep.jsonl'), 'conversation');
    return {
      folder,
      request: {
        operation: 'account.archive',
        steps: [
          {
            action: STEP_ACTIONS.quarantine,
            description: 'Archive the folder of a removed account',
            params: { path: folder, quarantineName: 'client-9-archived' },
          },
        ],
      },
    };
  }

  it('moves the folder back when the process died after the move but before the "done" record', async () => {
    const { folder, request } = archiveCase();
    const crashing = crashingInstance();
    await dieAt(crashing, request, 'writeTextAtomic', recordsFirstStepDone);
    expect(exists(folder)).toBe(false);
    expect(quarantined('transactions')).toEqual(['client-9-archived']);

    const restarted = instance(RESTARTED_PID, [], 200);
    const result = await restarted.manager.rollback(uuidOf(1));

    expect(result.status).toBe('rolled-back');
    expect(readFile(path.join(folder, 'projects', 'keep.jsonl'))).toBe('conversation');
    expect(quarantined('transactions')).toEqual([]);
  });

  it('finds the folder still in place when the process died before the move, and clears the leftover record', async () => {
    const { folder, request } = archiveCase();
    const crashing = crashingInstance();
    await dieAt(crashing, request, 'rename', (args) => args[0] === folder);
    const record = path.join(
      tmp(),
      'awm-data',
      'quarantine',
      'transactions',
      '.meta',
      'client-9-archived.json',
    );
    expect(exists(record)).toBe(true);

    const restarted = instance(RESTARTED_PID, [], 200);
    const result = await restarted.manager.rollback(uuidOf(1));

    expect(result.status).toBe('rolled-back');
    expect(readFile(path.join(folder, 'projects', 'keep.jsonl'))).toBe('conversation');
    expect(exists(record)).toBe(false);
  });

  it("ends 'failed' when the original path was taken meanwhile: both folders stay", async () => {
    const { folder, request } = archiveCase();
    const crashing = crashingInstance();
    await dieAt(crashing, request, 'writeTextAtomic', recordsFirstStepDone);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'new.txt'), 'created after the archive');

    const restarted = instance(RESTARTED_PID, [], 200);
    const error = await expectAwmError(restarted.manager.rollback(uuidOf(1)), 'AWM-TX-002');

    expect(error.details.undoErrorCode).toBe('AWM-FS-010');
    expect(readFile(path.join(folder, 'new.txt'))).toBe('created after the archive');
    expect(quarantined('transactions')).toEqual(['client-9-archived']);
    expect(journalOnDisk(uuidOf(1)).status).toBe('failed');
  });
});
