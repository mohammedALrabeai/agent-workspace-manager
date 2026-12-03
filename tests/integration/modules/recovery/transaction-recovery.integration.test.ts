/**
 * Transactions with the built-in step handlers on the real file system (NodeFileSystem): success,
 * rollback after a failing step, crash recovery from the journal alone, and failed rollbacks.
 */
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
    expect(result.steps.at(-1)?.status).toBe('pending');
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
    expect(await manager.findIncomplete()).toEqual([]);
    expect((await manager.markResolved(journal?.id ?? '')).status).toBe('resolved');
  });
});
