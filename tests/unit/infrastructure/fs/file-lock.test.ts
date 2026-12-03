import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { Clock, IdGenerator } from '../../../../src/shared/clock';
import {
  NodeFileLock,
  isProcessAlive,
  parseLockRecord,
  type LockRecord,
} from '../../../../src/infrastructure/fs/file-lock';
import { expectAwmError, isWindowsHost, modeOf, useTempDir, writeFile } from './fs-test-support';

const posixIt = it.skipIf(isWindowsHost);
const tmp = useTempDir('awm-lock-');

/** Deterministic time: sleeping advances the clock instantly and is recorded. */
class FakeTime {
  nowMs = Date.now();
  readonly sleeps: number[] = [];
  readonly clock: Clock = { now: () => new Date(this.nowMs) };
  readonly sleep = async (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    this.nowMs += ms;
  };
}

function sequentialIds(prefix: string): IdGenerator {
  let next = 0;
  return { uuid: () => `${prefix}-${++next}` };
}

function writeLock(lockPath: string, record: LockRecord): void {
  writeFile(lockPath, JSON.stringify(record));
}

function readLock(lockPath: string): unknown {
  return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
}

function leftovers(dir: string): string[] {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.aside'));
}

describe('NodeFileLock', () => {
  it('runs fn while holding a lock file with pid, token and createdAt, then removes it', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'locks', 'registry.lock');
    const lock = new NodeFileLock({ pid: 4242, ids: sequentialIds('token'), clock: time.clock });
    const seen: unknown[] = [];
    const result = await lock.withLock(lockPath, async () => {
      seen.push(readLock(lockPath));
      return 'done';
    });
    expect(result).toBe('done');
    expect(seen).toEqual([
      { pid: 4242, token: 'token-1', createdAt: new Date(time.nowMs).toISOString() },
    ]);
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(fs.readdirSync(path.join(tmp(), 'locks'))).toEqual([]);
  });

  posixIt('creates the lock directory with 0o700 and the lock file with 0o600', async () => {
    const lockPath = path.join(tmp(), 'private', 'a.lock');
    await new NodeFileLock().withLock(lockPath, async () => {
      expect(modeOf(path.join(tmp(), 'private'))).toBe(0o700);
      expect(modeOf(lockPath)).toBe(0o600);
    });
  });

  it('releases the lock and rethrows when fn fails', async () => {
    const lockPath = path.join(tmp(), 'a.lock');
    const failure = new Error('boom');
    await expect(new NodeFileLock().withLock(lockPath, () => Promise.reject(failure))).rejects.toBe(
      failure,
    );
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('serializes concurrent callers across instances', async () => {
    const lockPath = path.join(tmp(), 'shared.lock');
    const shared = new NodeFileLock();
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];
    const work = (id: number) => async (): Promise<number> => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(id);
      active -= 1;
      return id;
    };
    const results = await Promise.all(
      Array.from({ length: 8 }, (_unused, id) =>
        (id % 2 === 0 ? shared : new NodeFileLock()).withLock(lockPath, work(id)),
      ),
    );
    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(maxActive).toBe(1);
    expect([...order].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('times out with AWM-CONC-002 using a capped backoff and leaves a live lock untouched', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    const live: LockRecord = {
      pid: 777,
      token: 'owner',
      createdAt: new Date(time.nowMs).toISOString(),
    };
    writeLock(lockPath, live);
    const lock = new NodeFileLock({
      clock: time.clock,
      sleep: time.sleep,
      isProcessAlive: () => true,
    });
    let called = false;
    const error = await expectAwmError(
      lock.withLock(
        lockPath,
        async () => {
          called = true;
        },
        { timeoutMs: 200 },
      ),
      'AWM-CONC-002',
    );
    expect(error.details.timeoutMs).toBe(200);
    expect(called).toBe(false);
    expect(time.sleeps).toEqual([5, 10, 20, 40, 80, 45]);
    expect(readLock(lockPath)).toEqual(live);
  });

  it('takes over a lock whose owner process is dead', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, {
      pid: 999_999,
      token: 'crashed',
      createdAt: new Date(time.nowMs).toISOString(),
    });
    const lock = new NodeFileLock({
      pid: 1234,
      ids: sequentialIds('mine'),
      clock: time.clock,
      sleep: time.sleep,
      isProcessAlive: (pid) => pid !== 999_999,
    });
    const holder = await lock.withLock(lockPath, async () => readLock(lockPath));
    expect(holder).toMatchObject({ pid: 1234, token: 'mine-1' });
    expect(time.sleeps).toEqual([]);
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('takes over a lock older than staleMs even when its owner is alive', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, {
      pid: 777,
      token: 'old',
      createdAt: new Date(time.nowMs - 31_000).toISOString(),
    });
    const lock = new NodeFileLock({
      clock: time.clock,
      sleep: time.sleep,
      isProcessAlive: () => true,
    });
    expect(await lock.withLock(lockPath, async () => 'acquired')).toBe('acquired');
    expect(time.sleeps).toEqual([]);
  });

  it('honours a custom staleMs', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    const record: LockRecord = {
      pid: 777,
      token: 'recent',
      createdAt: new Date(time.nowMs - 2_000).toISOString(),
    };
    writeLock(lockPath, record);
    const lock = new NodeFileLock({
      clock: time.clock,
      sleep: time.sleep,
      isProcessAlive: () => true,
    });
    await expectAwmError(
      lock.withLock(lockPath, async () => 'x', { staleMs: 5_000, timeoutMs: 50 }),
      'AWM-CONC-002',
    );
    expect(readLock(lockPath)).toEqual(record);
    expect(await lock.withLock(lockPath, async () => 'x', { staleMs: 1_000, timeoutMs: 50 })).toBe(
      'x',
    );
  });

  it.each([
    ['garbage', 'not json at all'],
    ['empty (creator between create and write)', ''],
    [
      'oversized',
      JSON.stringify({ pid: 1, token: 'x'.repeat(5000), createdAt: new Date().toISOString() }),
    ],
  ])('judges %s lock content by the file age', async (_label, content) => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeFile(lockPath, content);
    const lock = new NodeFileLock({
      clock: time.clock,
      sleep: time.sleep,
      isProcessAlive: () => false,
    });
    await expectAwmError(
      lock.withLock(lockPath, async () => 'x', { timeoutMs: 30 }),
      'AWM-CONC-002',
    );
    const old = new Date(time.nowMs - 60_000);
    fs.utimesSync(lockPath, old, old);
    expect(await lock.withLock(lockPath, async () => 'x', { timeoutMs: 30 })).toBe('x');
  });

  it('does not release a lock that no longer holds its token', async () => {
    const lockPath = path.join(tmp(), 'a.lock');
    const intruder: LockRecord = {
      pid: 555,
      token: 'intruder',
      createdAt: new Date().toISOString(),
    };
    await new NodeFileLock().withLock(lockPath, async () => {
      writeLock(lockPath, intruder);
    });
    expect(readLock(lockPath)).toEqual(intruder);
    expect(leftovers(tmp())).toEqual([]);
  });

  it('never throws from release', async () => {
    const lockPath = path.join(tmp(), 'a.lock');
    const lock = new NodeFileLock();
    const replacedByDirectory = await lock.withLock(lockPath, async () => {
      fs.unlinkSync(lockPath);
      fs.mkdirSync(lockPath);
      return 'value';
    });
    expect(replacedByDirectory).toBe('value');
    expect(fs.statSync(lockPath).isDirectory()).toBe(true);
    fs.rmdirSync(lockPath);
    const removed = await lock.withLock(lockPath, async () => {
      fs.unlinkSync(lockPath);
      return 'gone';
    });
    expect(removed).toBe('gone');
  });

  it('never moves a live lock that replaced the stale one during the takeover', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    const deadPid = 999_999;
    const fresh: LockRecord = {
      pid: 777,
      token: 'fresh',
      createdAt: new Date(time.nowMs).toISOString(),
    };
    writeLock(lockPath, {
      pid: deadPid,
      token: 'stale',
      createdAt: new Date(time.nowMs).toISOString(),
    });
    let swapped = false;
    let freshIdentity: number | undefined;
    const lock = new NodeFileLock({
      clock: time.clock,
      sleep: time.sleep,
      isProcessAlive: (pid) => {
        if (pid === deadPid && !swapped) {
          // Another contender replaced the stale lock between our inspection and our takeover.
          swapped = true;
          fs.unlinkSync(lockPath);
          writeLock(lockPath, fresh);
          freshIdentity = fs.statSync(lockPath).ino;
        }
        return pid !== deadPid;
      },
    });
    await expectAwmError(
      lock.withLock(lockPath, async () => 'stolen', { timeoutMs: 100 }),
      'AWM-CONC-002',
    );
    expect(swapped).toBe(true);
    expect(readLock(lockPath)).toEqual(fresh);
    // The very same file: it was never moved aside (and copied back), not even for a moment.
    expect(fs.statSync(lockPath).ino).toBe(freshIdentity);
    expect(fs.readdirSync(tmp())).toEqual(['a.lock']);
  });

  it('validates its arguments with AWM-VAL-001', async () => {
    const lock = new NodeFileLock();
    let called = false;
    const fn = async (): Promise<void> => {
      called = true;
    };
    await expectAwmError(lock.withLock('relative.lock', fn), 'AWM-VAL-001');
    await expectAwmError(
      lock.withLock(path.join(tmp(), 'a.lock'), fn, { timeoutMs: -1 }),
      'AWM-VAL-001',
    );
    await expectAwmError(
      lock.withLock(path.join(tmp(), 'a.lock'), fn, { staleMs: Number.NaN }),
      'AWM-VAL-001',
    );
    expect(called).toBe(false);
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('fails fast (not with a timeout) when the lock directory cannot be created', async () => {
    writeFile(path.join(tmp(), 'blocker'), 'file');
    let called = false;
    await expectAwmError(
      new NodeFileLock().withLock(path.join(tmp(), 'blocker', 'a.lock'), async () => {
        called = true;
      }),
      'AWM-FS-010',
    );
    expect(called).toBe(false);
  });
});

describe('isProcessAlive', () => {
  it('reports the current process as alive', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31, Number.MAX_SAFE_INTEGER + 2])(
    'rejects invalid pid %s',
    (pid) => {
      expect(isProcessAlive(pid)).toBe(false);
    },
  );

  it('reports a pid that cannot exist as dead (ESRCH)', () => {
    expect(isProcessAlive(2_147_483_646)).toBe(false);
  });

  posixIt('treats EPERM (process of another user) as alive', () => {
    expect(isProcessAlive(1)).toBe(true);
  });
});

describe('parseLockRecord', () => {
  const valid = { pid: 12, token: 'abc', createdAt: '2026-12-02T10:00:00.000Z' };

  it('accepts a complete record', () => {
    expect(parseLockRecord(JSON.stringify(valid))).toEqual(valid);
  });

  it.each([
    ['invalid JSON', '{"pid":'],
    ['null', 'null'],
    ['a number', '42'],
    ['zero pid', JSON.stringify({ ...valid, pid: 0 })],
    ['fractional pid', JSON.stringify({ ...valid, pid: 1.5 })],
    ['string pid', JSON.stringify({ ...valid, pid: '12' })],
    ['empty token', JSON.stringify({ ...valid, token: '' })],
    ['missing token', JSON.stringify({ pid: 12, createdAt: valid.createdAt })],
    ['invalid date', JSON.stringify({ ...valid, createdAt: 'yesterday' })],
    ['non-string date', JSON.stringify({ ...valid, createdAt: 5 })],
  ])('rejects %s', (_label, text) => {
    expect(parseLockRecord(text)).toBeUndefined();
  });
});
