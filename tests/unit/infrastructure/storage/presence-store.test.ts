import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import { NodeFileSystem } from '../../../../src/infrastructure/fs';
import {
  FilePresenceStore,
  PRESENCE_STALE_AFTER_MS,
  type WindowPresence,
} from '../../../../src/infrastructure/storage';
import { fixedClock, type FakeClock } from '../../../support/fakes';
import {
  T0,
  catchAwmError,
  errnoError,
  expectAwmError,
  isWindowsHost,
  memoryLog,
  useTempDir,
  type TestLog,
} from './storage-test-support';

const posixIt = it.skipIf(isWindowsHost);
const tmp = useTempDir('awm-presence-');

const OWN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const THIRD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const LIVE_PIDS = [1000, 2000, 3000];
const DEAD_PID = 4242;

/** Window ids that try to address files outside the windows directory or are not uuids. */
const HOSTILE_WINDOW_IDS = [
  '',
  '..',
  '../registry',
  '../../outside',
  'a/b',
  'a\\b',
  `${OWN}/../../registry`,
  `../${OWN}`,
  `${OWN}.json`,
  `${OWN}\u0000`,
  `${OWN}\n`,
  ` ${OWN}`,
  'C:\\Windows\\System32',
  '/etc/passwd',
];

interface Harness {
  readonly store: FilePresenceStore;
  readonly fs: NodeFileSystem;
  readonly clock: FakeClock;
  readonly log: TestLog;
  readonly dataRoot: string;
  readonly dir: string;
}

interface HarnessOptions {
  /** Use the store's default liveness probe instead of the LIVE_PIDS fake. */
  readonly defaultProbe?: boolean;
}

function harness(options: HarnessOptions = {}): Harness {
  const dataRoot = path.join(tmp(), 'data');
  const fsPort = new NodeFileSystem();
  const clock = fixedClock(T0);
  const log = memoryLog();
  const store = new FilePresenceStore({
    fs: fsPort,
    clock,
    dataRoot,
    logger: log.logger,
    windowId: OWN,
    ...(options.defaultProbe === true
      ? {}
      : { isProcessAlive: (pid: number) => LIVE_PIDS.includes(pid) }),
  });
  return { store, fs: fsPort, clock, log, dataRoot, dir: path.join(dataRoot, 'windows') };
}

function record(
  windowId: string,
  pid: number,
  extra: Partial<WindowPresence> = {},
): WindowPresence {
  return { windowId, pid, appliedTargets: ['terminal-env'], updatedAt: T0, ...extra };
}

/** Writes a record file the way another window would, bypassing the store under test. */
function writeRecord(dir: string, name: string, content: unknown): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, name),
    typeof content === 'string' ? content : JSON.stringify(content),
  );
}

function readRecordFile(dir: string, windowId: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(dir, `${windowId}.json`), 'utf8'));
}

describe('FilePresenceStore.publish', () => {
  it("writes this window's record stamped with the heartbeat time of the clock", async () => {
    const { store, clock, dir } = harness();
    clock.advance(1_234);
    await store.publish(
      record(OWN, 1000, {
        workspaceKey: '/awm-fixtures/repos/app',
        selectedAccountId: ACCOUNT,
        appliedTargets: ['terminal-env', 'panel'],
        updatedAt: '2000-01-01T00:00:00.000Z',
      }),
    );
    expect(fs.readdirSync(dir)).toEqual([`${OWN}.json`]);
    expect(readRecordFile(dir, OWN)).toStrictEqual({
      windowId: OWN,
      pid: 1000,
      workspaceKey: '/awm-fixtures/repos/app',
      selectedAccountId: ACCOUNT,
      appliedTargets: ['terminal-env', 'panel'],
      updatedAt: '2026-12-02T12:00:01.234Z',
    });
  });

  posixIt('creates the directory with mode 0o700 and the record with mode 0o600', async () => {
    const { store, dir } = harness();
    await store.publish(record(OWN, 1000));
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(dir, `${OWN}.json`)).mode & 0o777).toBe(0o600);
  });

  it('normalizes upper-case ids and drops fields that are not part of a presence record', async () => {
    const { store, dir } = harness();
    const upper = {
      ...record(OWN.toUpperCase(), 1000, { selectedAccountId: ACCOUNT.toUpperCase() }),
      secret: 'not persisted',
    };
    await store.publish(upper);
    expect(fs.readdirSync(dir)).toEqual([`${OWN}.json`]);
    expect(readRecordFile(dir, OWN)).toStrictEqual({
      windowId: OWN,
      pid: 1000,
      selectedAccountId: ACCOUNT,
      appliedTargets: ['terminal-env'],
      updatedAt: T0,
    });
  });

  it('replaces the previous heartbeat atomically', async () => {
    const { store, clock, dir } = harness();
    await store.publish(record(OWN, 1000));
    clock.advance(30_000);
    await store.publish(record(OWN, 1000, { appliedTargets: [] }));
    expect(fs.readdirSync(dir)).toEqual([`${OWN}.json`]);
    expect(readRecordFile(dir, OWN)).toMatchObject({
      appliedTargets: [],
      updatedAt: '2026-12-02T12:00:30.000Z',
    });
  });

  it('refuses to publish a record for another window', async () => {
    const { store, dir } = harness();
    const error = await expectAwmError(store.publish(record(OTHER, 1000)), 'AWM-VAL-001');
    expect(error.details).toStrictEqual({ field: 'windowId', reason: 'not-this-window' });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it.each([
    ['windowId', { windowId: '../escape' }, 'not-a-uuid'],
    ['pid', { pid: 0 }, 'not-a-pid'],
    ['pid', { pid: -1 }, 'not-a-pid'],
    ['pid', { pid: 1.5 }, 'not-a-pid'],
    ['pid', { pid: 2 ** 31 }, 'not-a-pid'],
    ['pid', { pid: '1000' }, 'not-a-pid'],
    ['workspaceKey', { workspaceKey: '' }, 'not-a-non-empty-string'],
    ['workspaceKey', { workspaceKey: 5 }, 'not-a-non-empty-string'],
    ['selectedAccountId', { selectedAccountId: 'work' }, 'not-a-uuid'],
    ['appliedTargets', { appliedTargets: 'terminal-env' }, 'not-a-list-of-non-empty-strings'],
    ['appliedTargets', { appliedTargets: [''] }, 'not-a-list-of-non-empty-strings'],
    ['appliedTargets', { appliedTargets: [1] }, 'not-a-list-of-non-empty-strings'],
  ])('rejects an invalid %s (%j)', async (field, change, reason) => {
    const { store, dir } = harness();
    const invalid = { ...record(OWN, 1000), ...change } as unknown as WindowPresence;
    const error = await expectAwmError(store.publish(invalid), 'AWM-VAL-001');
    expect(error.details).toStrictEqual({ field, reason });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('rejects something that is not a record at all', async () => {
    const { store } = harness();
    const error = await expectAwmError(
      store.publish(null as unknown as WindowPresence),
      'AWM-VAL-001',
    );
    // The spread of null is an empty object, so the first missing field is reported.
    expect(error.details).toStrictEqual({ field: 'windowId', reason: 'not-a-uuid' });
  });
});

describe('FilePresenceStore.others', () => {
  it('returns the live records of the other windows and leaves this window out', async () => {
    const { store, dir } = harness();
    await store.publish(record(OWN, 1000));
    writeRecord(dir, `${THIRD}.json`, record(THIRD, 3000));
    writeRecord(dir, `${OTHER}.json`, record(OTHER, 2000, { workspaceKey: '/awm-fixtures/a' }));
    expect(await store.others()).toStrictEqual([
      record(OTHER, 2000, { workspaceKey: '/awm-fixtures/a' }),
      record(THIRD, 3000),
    ]);
  });

  it('returns nothing before any window has published', async () => {
    const { store, dataRoot } = harness();
    expect(await store.others()).toEqual([]);
    expect(fs.existsSync(dataRoot)).toBe(false);
  });

  it('leaves out a record whose process is gone but keeps the file while its heartbeat is recent', async () => {
    const { store, dir } = harness();
    writeRecord(dir, `${OTHER}.json`, record(OTHER, DEAD_PID));
    expect(await store.others()).toEqual([]);
    expect(fs.existsSync(path.join(dir, `${OTHER}.json`))).toBe(true);
  });

  it('leaves out a record with an expired heartbeat but keeps the file while its process lives', async () => {
    const { store, clock, dir } = harness();
    writeRecord(dir, `${OTHER}.json`, record(OTHER, 2000));
    clock.advance(PRESENCE_STALE_AFTER_MS + 1);
    expect(await store.others()).toEqual([]);
    expect(fs.existsSync(path.join(dir, `${OTHER}.json`))).toBe(true);
  });

  it('still counts a heartbeat of exactly the limit as live', async () => {
    const { store, clock, dir } = harness();
    writeRecord(dir, `${OTHER}.json`, record(OTHER, 2000));
    clock.advance(PRESENCE_STALE_AFTER_MS);
    expect(await store.others()).toStrictEqual([record(OTHER, 2000)]);
  });

  // Regression: a heartbeat from the future (clock set back, forged record) never expired, so with a
  // dead pid it was never collected and with a recycled pid it stayed "live" until that date.
  it('treats a heartbeat dated further ahead than the limit as expired', async () => {
    const { store, dir } = harness();
    const ahead = new Date(Date.parse(T0) + PRESENCE_STALE_AFTER_MS + 1).toISOString();
    writeRecord(dir, `${OTHER}.json`, record(OTHER, 2000, { updatedAt: ahead }));
    writeRecord(dir, `${THIRD}.json`, record(THIRD, DEAD_PID, { updatedAt: ahead }));
    expect(await store.others()).toEqual([]);
    // Stale on both counts (process gone, heartbeat not credible): collected as garbage.
    expect(fs.readdirSync(dir)).toEqual([`${OTHER}.json`]);
  });

  it('still counts a heartbeat exactly the limit ahead as live', async () => {
    const { store, dir } = harness();
    const ahead = new Date(Date.parse(T0) + PRESENCE_STALE_AFTER_MS).toISOString();
    writeRecord(dir, `${OTHER}.json`, record(OTHER, 2000, { updatedAt: ahead }));
    expect(await store.others()).toStrictEqual([record(OTHER, 2000, { updatedAt: ahead })]);
  });

  it('judges heartbeats written with a time zone offset by their instant', async () => {
    const { store, clock, dir } = harness();
    writeRecord(
      dir,
      `${OTHER}.json`,
      record(OTHER, 2000, { updatedAt: '2026-12-02T14:00:00+02:00' }),
    );
    clock.advance(PRESENCE_STALE_AFTER_MS + 1);
    expect(await store.others()).toEqual([]);
  });

  it('deletes a record whose process is gone and whose heartbeat expired, and nothing else', async () => {
    const { store, clock, dir } = harness();
    await store.publish(record(OWN, 1000));
    writeRecord(dir, `${OTHER}.json`, record(OTHER, DEAD_PID));
    writeRecord(dir, `${THIRD}.json`, record(THIRD, 3000));
    clock.advance(PRESENCE_STALE_AFTER_MS + 1);
    expect(await store.others()).toEqual([]);
    expect(fs.readdirSync(dir).sort()).toEqual([`${OWN}.json`, `${THIRD}.json`]);
  });

  it.each([
    [new AwmError('AWM-PERM-001'), 'AWM-PERM-001'],
    [new Error('remove broke'), 'unexpected'],
  ])('keeps going when an abandoned record cannot be deleted (%s)', async (failure, code) => {
    const { store, fs: fsPort, clock, dir, log } = harness();
    writeRecord(dir, `${OTHER}.json`, record(OTHER, DEAD_PID));
    clock.advance(PRESENCE_STALE_AFTER_MS + 1);
    const removeOwned = vi.spyOn(fsPort, 'removeOwned').mockRejectedValue(failure);
    expect(await store.others()).toEqual([]);
    expect(removeOwned).toHaveBeenCalledWith(path.join(dir, `${OTHER}.json`), { roots: [dir] });
    expect(log.lines('debug')).toContain(
      `[awm:presence] Could not remove an abandoned window presence record {code=${code}}`,
    );
    expect(fs.existsSync(path.join(dir, `${OTHER}.json`))).toBe(true);
  });

  it('uses the signal-0 probe by default: ESRCH means gone, EPERM means alive', async () => {
    const { store, dir } = harness({ defaultProbe: true });
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === 5001) throw errnoError('ESRCH');
      if (pid === 5002) throw errnoError('EPERM');
      return true;
    });
    writeRecord(dir, `${OTHER}.json`, record(OTHER, 5001));
    writeRecord(dir, `${THIRD}.json`, record(THIRD, 5002));
    expect(await store.others()).toStrictEqual([record(THIRD, 5002)]);
    expect(kill).toHaveBeenCalledWith(5001, 0);
    expect(kill).toHaveBeenCalledWith(5002, 0);
  });

  it('ignores files that are not usable presence records', async () => {
    const { store, dir, log } = harness();
    const ids = Array.from({ length: 8 }, (_, n) => `dddddddd-dddd-4ddd-8ddd-00000000000${n}`);
    const idAt = (index: number): string => ids[index] ?? '';
    writeRecord(dir, `${OTHER}.json`, record(OTHER, 2000));
    writeRecord(dir, `${idAt(0)}.json`, 'not json');
    writeRecord(dir, `${idAt(1)}.json`, { ...record(idAt(1), 2000), pid: 'x' });
    writeRecord(dir, `${idAt(2)}.json`, record(THIRD, 2000));
    writeRecord(
      dir,
      `${idAt(3)}.json`,
      record(idAt(3), 2000, { appliedTargets: ['x'.repeat(70_000)] }),
    );
    writeRecord(dir, `${idAt(4).toUpperCase()}.json`, record(idAt(4), 2000));
    writeRecord(dir, `${idAt(5)}.txt`, record(idAt(5), 2000));
    writeRecord(dir, `${idAt(6)}.json`, '[1, 2]');
    writeRecord(dir, `${idAt(7)}.json`, record(idAt(7), 2000, { updatedAt: 'yesterday' }));
    writeRecord(dir, 'notes.json', record(THIRD, 2000));
    fs.mkdirSync(path.join(dir, `${THIRD}.json`));
    expect(await store.others()).toStrictEqual([record(OTHER, 2000)]);
    const reasons = log.lines('debug').join('\n');
    for (const reason of [
      'json-syntax',
      'not-a-pid',
      'window-id-mismatch',
      'too-large',
      'not-an-object',
      'not-an-iso-timestamp',
    ]) {
      expect(reasons).toContain(`{reason=${reason}}`);
    }
    expect(log.lines('debug')).toHaveLength(6);
  });

  posixIt('never follows a record file that is a symbolic link', async () => {
    const { store, fs: fsPort, dir, dataRoot } = harness();
    writeRecord(dataRoot, 'elsewhere.json', record(OTHER, 2000));
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(path.join(dataRoot, 'elsewhere.json'), path.join(dir, `${OTHER}.json`));
    const readRange = vi.spyOn(fsPort, 'readRange');
    expect(await store.others()).toEqual([]);
    expect(readRange).not.toHaveBeenCalled();
  });

  // The listing already skips links, so the test above never reaches the read; this one does.
  posixIt('refuses to follow a record that became a link after it was listed', async () => {
    const { store, fs: fsPort, dir, dataRoot, log } = harness();
    writeRecord(dataRoot, 'elsewhere.json', record(OTHER, 2000));
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(path.join(dataRoot, 'elsewhere.json'), path.join(dir, `${OTHER}.json`));
    // The listing still shows the regular file that was there a moment earlier.
    vi.spyOn(fsPort, 'readdir').mockResolvedValueOnce([{ name: `${OTHER}.json`, type: 'file' }]);
    expect(await store.others()).toEqual([]);
    expect(log.lines('debug')).toEqual([
      '[awm:presence] Ignoring an unusable window presence record {reason=AWM-FS-005}',
    ]);
  });

  it('ignores a record that disappears or becomes unreadable while being read', async () => {
    const { store, fs: fsPort, dir, log } = harness();
    writeRecord(dir, `${OTHER}.json`, record(OTHER, 2000));
    writeRecord(dir, `${THIRD}.json`, record(THIRD, 3000));
    vi.spyOn(fsPort, 'readRange')
      .mockRejectedValueOnce(new AwmError('AWM-FS-001'))
      .mockRejectedValueOnce(new Error('unexpected'));
    expect(await store.others()).toEqual([]);
    const reasons = log.lines('debug').join('\n');
    expect(reasons).toContain('{reason=AWM-FS-001}');
    expect(reasons).toContain('{reason=unreadable}');
  });

  it('propagates a failure to list the directory', async () => {
    const { store, fs: fsPort } = harness();
    vi.spyOn(fsPort, 'readdir').mockRejectedValueOnce(new AwmError('AWM-PERM-001'));
    await expectAwmError(store.others(), 'AWM-PERM-001');
  });
});

describe('FilePresenceStore.withdraw', () => {
  it("removes this window's record and is idempotent", async () => {
    const { store, fs: fsPort, dir } = harness();
    await store.publish(record(OWN, 1000));
    const removeOwned = vi.spyOn(fsPort, 'removeOwned');
    await store.withdraw(OWN);
    expect(fs.readdirSync(dir)).toEqual([]);
    await store.withdraw(OWN);
    expect(removeOwned).toHaveBeenCalledWith(path.join(dir, `${OWN}.json`), { roots: [dir] });
  });

  // Regression: withdraw() removed any window's record; like publish(), it must stick to its own.
  it("refuses to remove another window's record", async () => {
    const { store, fs: fsPort, dir } = harness();
    writeRecord(dir, `${OTHER}.json`, record(OTHER, 2000));
    const removeOwned = vi.spyOn(fsPort, 'removeOwned');
    const error = await expectAwmError(store.withdraw(OTHER), 'AWM-VAL-001');
    expect(error.details).toStrictEqual({ field: 'windowId', reason: 'not-this-window' });
    expect(removeOwned).not.toHaveBeenCalled();
    expect(fs.readdirSync(dir)).toEqual([`${OTHER}.json`]);
    expect(await store.others()).toStrictEqual([record(OTHER, 2000)]);
  });

  it('accepts an upper-case spelling of the id', async () => {
    const { store, dir } = harness();
    await store.publish(record(OWN, 1000));
    await store.withdraw(OWN.toUpperCase());
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.each(HOSTILE_WINDOW_IDS)(
    'refuses the window id %j before touching the file system',
    async (windowId) => {
      const { store, fs: fsPort, dataRoot, dir } = harness();
      await store.publish(record(OWN, 1000));
      fs.writeFileSync(path.join(dataRoot, 'registry.json'), '{}');
      const removeOwned = vi.spyOn(fsPort, 'removeOwned');
      const error = await expectAwmError(store.withdraw(windowId), 'AWM-VAL-001');
      expect(error.details).toStrictEqual({ field: 'windowId', reason: 'not-a-uuid' });
      expect(removeOwned).not.toHaveBeenCalled();
      expect(fs.readdirSync(dataRoot).sort()).toEqual(['registry.json', 'windows']);
      expect(fs.readdirSync(dir)).toEqual([`${OWN}.json`]);
    },
  );
});

describe('FilePresenceStore construction', () => {
  const base = () => ({
    fs: new NodeFileSystem(),
    clock: fixedClock(T0),
    logger: memoryLog().logger,
  });

  it.each(HOSTILE_WINDOW_IDS)('refuses the window id %j', (windowId) => {
    const error = catchAwmError(
      () => new FilePresenceStore({ ...base(), dataRoot: tmp(), windowId }),
      'AWM-VAL-001',
    );
    expect(error.details).toStrictEqual({ field: 'windowId', reason: 'not-a-uuid' });
  });

  it.each(['relative/data', '', 'data\u0000root'])('refuses the data root %j', (dataRoot) => {
    const error = catchAwmError(
      () => new FilePresenceStore({ ...base(), dataRoot, windowId: OWN }),
      'AWM-VAL-001',
    );
    expect(error.details).toStrictEqual({ field: 'dataRoot', reason: 'not-absolute' });
  });

  it('keeps its records in the windows directory of the data root', () => {
    const dataRoot = tmp();
    const store = new FilePresenceStore({ ...base(), dataRoot, windowId: OWN });
    expect(store.directory).toBe(path.join(dataRoot, 'windows'));
  });
});
