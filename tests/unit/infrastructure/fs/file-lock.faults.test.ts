/**
 * Fault injection for NodeFileLock: Windows contention codes, write/read failures and races that cannot
 * be produced deterministically on a local temp volume. `node:fs/promises` is mocked with pass-through
 * functions that delegate to the real implementation unless a test injects a failure.
 */
import * as fs from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Clock } from '../../../../src/shared/clock';
import { NodeFileLock, type LockRecord } from '../../../../src/infrastructure/fs/file-lock';
import {
  errnoError,
  expectAwmError,
  failCloseAfterClosing,
  useTempDir,
  writeFile,
} from './fs-test-support';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    mkdir: vi.fn(actual.mkdir),
    open: vi.fn(actual.open),
    rename: vi.fn(actual.rename),
    unlink: vi.fn(actual.unlink),
  };
});

const actualFs = await vi.importActual<typeof FsPromises>('node:fs/promises');
const tmp = useTempDir('awm-lock-faults-');
const DEAD_PID = 999_999;

afterEach(() => {
  vi.resetAllMocks();
});

class FakeTime {
  nowMs = Date.now();
  readonly sleeps: number[] = [];
  readonly clock: Clock = { now: () => new Date(this.nowMs) };
  readonly sleep = async (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    this.nowMs += ms;
  };
}

function lockFor(
  time: FakeTime,
  platform: NodeJS.Platform,
  isProcessAlive = (pid: number) => pid !== DEAD_PID,
) {
  return new NodeFileLock({ platform, clock: time.clock, sleep: time.sleep, isProcessAlive });
}

function record(pid: number, token: string, time: FakeTime): LockRecord {
  return { pid, token, createdAt: new Date(time.nowMs).toISOString() };
}

function writeLock(lockPath: string, value: LockRecord): void {
  writeFile(lockPath, JSON.stringify(value));
}

function readLock(lockPath: string): unknown {
  return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
}

/** Fails `open(lockPath, 'r')` with `code`; every other open reaches the real file system. */
function failLockReads(lockPath: string, code: string): void {
  vi.mocked(fsp.open).mockImplementation(async (file, flags, mode) =>
    String(file) === lockPath && flags === 'r'
      ? Promise.reject(errnoError(code))
      : actualFs.open(file, flags, mode),
  );
}

/** Fails the first read of a file that was moved aside ("<file>.<uuid>.aside") with `code`. */
function failFirstAsideRead(code: string): void {
  let failed = false;
  vi.mocked(fsp.open).mockImplementation(async (file, flags, mode) => {
    if (!failed && String(file).endsWith('.aside') && flags === 'r') {
      failed = true;
      throw errnoError(code);
    }
    return actualFs.open(file, flags, mode);
  });
}

function isoAgo(time: FakeTime, ms: number): string {
  return new Date(time.nowMs - ms).toISOString();
}

describe('acquisition faults', () => {
  it('retries at once when the lock disappears between attempts', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    vi.mocked(fsp.open).mockRejectedValueOnce(errnoError('EEXIST'));
    expect(await lockFor(time, 'linux').withLock(lockPath, async () => 'ok')).toBe('ok');
    expect(time.sleeps).toEqual([]);
  });

  it.each(['EPERM', 'EBUSY'])(
    'treats %s on create as contention under Windows rules',
    async (code) => {
      const time = new FakeTime();
      const lockPath = path.join(tmp(), 'a.lock');
      vi.mocked(fsp.open).mockRejectedValueOnce(errnoError(code));
      expect(await lockFor(time, 'win32').withLock(lockPath, async () => 'ok')).toBe('ok');
      expect(fs.existsSync(lockPath)).toBe(false);
    },
  );

  it('fails fast on EPERM under POSIX rules', async () => {
    const time = new FakeTime();
    let called = false;
    vi.mocked(fsp.open).mockRejectedValueOnce(errnoError('EPERM'));
    await expectAwmError(
      lockFor(time, 'linux').withLock(path.join(tmp(), 'a.lock'), async () => {
        called = true;
      }),
      'AWM-PERM-001',
    );
    expect(called).toBe(false);
  });

  it('maps a failure to create the lock directory', async () => {
    vi.mocked(fsp.mkdir).mockRejectedValueOnce(errnoError('EACCES'));
    await expectAwmError(
      new NodeFileLock().withLock(path.join(tmp(), 'd', 'a.lock'), async () => 'x'),
      'AWM-PERM-001',
    );
  });

  it('removes its own partially written lock when writing it fails', async () => {
    const lockPath = path.join(tmp(), 'a.lock');
    vi.mocked(fsp.open).mockImplementationOnce(async (file, flags, mode) => {
      const handle = await actualFs.open(file, flags, mode);
      vi.spyOn(handle, 'writeFile').mockRejectedValueOnce(errnoError('ENOSPC'));
      return handle;
    });
    const error = await expectAwmError(
      new NodeFileLock().withLock(lockPath, async () => 'x'),
      'AWM-FS-003',
    );
    expect(error.details.errno).toBe('ENOSPC');
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('reports the original write error even when closing the lock handle also fails', async () => {
    const lockPath = path.join(tmp(), 'a.lock');
    vi.mocked(fsp.open).mockImplementationOnce(async (file, flags, mode) => {
      const handle = await actualFs.open(file, flags, mode);
      vi.spyOn(handle, 'writeFile').mockRejectedValueOnce(errnoError('ENOSPC'));
      failCloseAfterClosing(handle, 'EIO');
      return handle;
    });
    const error = await expectAwmError(
      new NodeFileLock().withLock(lockPath, async () => 'x'),
      'AWM-FS-003',
    );
    expect(error.details.errno).toBe('ENOSPC');
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('maps errors that carry no errno code to AWM-FS-003', async () => {
    vi.mocked(fsp.open).mockRejectedValueOnce(new Error('opaque failure'));
    const error = await expectAwmError(
      new NodeFileLock().withLock(path.join(tmp(), 'a.lock'), async () => 'x'),
      'AWM-FS-003',
    );
    expect(error.details).toEqual({});
  });

  it('ignores a failure to close the lock file after reading it', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(DEAD_PID, 'crashed', time));
    vi.mocked(fsp.open)
      .mockImplementationOnce((file, flags, mode) => actualFs.open(file, flags, mode)) // 'wx' attempt: EEXIST
      .mockImplementationOnce(async (file, flags, mode) => {
        const handle = await actualFs.open(file, flags, mode);
        failCloseAfterClosing(handle, 'EIO');
        return handle;
      });
    expect(await lockFor(time, 'linux').withLock(lockPath, async () => 'ok')).toBe('ok');
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('waits while the lock cannot be read under Windows rules', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(DEAD_PID, 'dead-but-unreadable', time));
    const probe = vi.fn(() => false);
    failLockReads(lockPath, 'EBUSY');
    await expectAwmError(
      lockFor(time, 'win32', probe).withLock(lockPath, async () => 'x', { timeoutMs: 40 }),
      'AWM-CONC-002',
    );
    expect(probe).not.toHaveBeenCalled();
    expect(fs.existsSync(lockPath)).toBe(true);
  });

  it('propagates unexpected errors while reading the lock', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(777, 'live', time));
    failLockReads(lockPath, 'EACCES');
    await expectAwmError(
      lockFor(time, 'linux').withLock(lockPath, async () => 'x'),
      'AWM-PERM-001',
    );
  });

  it('propagates a failing read of the lock content', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(777, 'live', time));
    vi.mocked(fsp.open)
      .mockImplementationOnce((file, flags, mode) => actualFs.open(file, flags, mode)) // 'wx' attempt
      .mockImplementationOnce(async (file, flags, mode) => {
        const handle = await actualFs.open(file, flags, mode);
        vi.spyOn(handle, 'readFile').mockRejectedValueOnce(errnoError('EIO'));
        return handle;
      });
    const error = await expectAwmError(
      lockFor(time, 'linux').withLock(lockPath, async () => 'x'),
      'AWM-FS-002',
    );
    expect(error.details.errno).toBe('EIO');
  });
});

describe('takeover faults', () => {
  it('waits and retries when moving a stale lock aside is busy under Windows rules', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(DEAD_PID, 'crashed', time));
    vi.mocked(fsp.rename).mockRejectedValueOnce(errnoError('EBUSY'));
    expect(await lockFor(time, 'win32').withLock(lockPath, async () => 'ok')).toBe('ok');
    expect(time.sleeps).toEqual([5]);
  });

  it('treats a stale lock that vanished before the move as released', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(DEAD_PID, 'crashed', time));
    vi.mocked(fsp.rename).mockImplementationOnce(async (from) => {
      await actualFs.unlink(from);
      throw errnoError('ENOENT');
    });
    expect(await lockFor(time, 'linux').withLock(lockPath, async () => 'ok')).toBe('ok');
    expect(time.sleeps).toEqual([]);
  });

  it('tolerates a moved-aside lock file that cannot be deleted', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(DEAD_PID, 'crashed', time));
    vi.mocked(fsp.unlink).mockRejectedValueOnce(errnoError('EBUSY'));
    expect(await lockFor(time, 'linux').withLock(lockPath, async () => 'ok')).toBe('ok');
    const leftovers = fs.readdirSync(tmp());
    expect(leftovers).toHaveLength(1);
    expect(leftovers[0]).toMatch(/^a\.lock\..+\.aside$/);
  });

  it('fails on unexpected errors while moving a stale lock aside', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(DEAD_PID, 'crashed', time));
    vi.mocked(fsp.rename).mockRejectedValueOnce(errnoError('EACCES'));
    await expectAwmError(
      lockFor(time, 'linux').withLock(lockPath, async () => 'x'),
      'AWM-PERM-001',
    );
    expect(readLock(lockPath)).toMatchObject({ token: 'crashed' });
  });

  it('never overwrites a lock created while a moved live lock was aside', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    const successor = record(777, 'successor', time);
    const newest = record(888, 'newest', time);
    // Older than staleMs although its owner is alive: taking it over is legitimate...
    writeLock(lockPath, { ...record(777, 'slow', time), createdAt: isoAgo(time, 60_000) });
    vi.mocked(fsp.rename).mockImplementationOnce(async (from, to) => {
      writeLock(lockPath, successor); // ...but the slow owner released it and a successor took it
      await actualFs.rename(from, to);
      writeLock(lockPath, newest); // and a third contender created a lock while it was moved aside
    });
    await expectAwmError(
      lockFor(time, 'linux', () => true).withLock(lockPath, async () => 'x', { timeoutMs: 30 }),
      'AWM-CONC-002',
    );
    expect(readLock(lockPath)).toEqual(newest);
    expect(fs.readdirSync(tmp())).toEqual(['a.lock']);
  });

  it('puts a moved lock back when it cannot be read back', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    const successor = record(777, 'successor', time);
    writeLock(lockPath, { ...record(777, 'slow', time), createdAt: isoAgo(time, 60_000) });
    vi.mocked(fsp.rename).mockImplementationOnce(async (from, to) => {
      writeLock(lockPath, successor); // a live successor is what actually gets moved
      await actualFs.rename(from, to);
    });
    failFirstAsideRead('EMFILE');
    const error = await expectAwmError(
      lockFor(time, 'linux', () => true).withLock(lockPath, async () => 'x', { timeoutMs: 30 }),
      'AWM-FS-002',
    );
    expect(error.details.errno).toBe('EMFILE');
    expect(readLock(lockPath)).toEqual(successor);
    expect(fs.readdirSync(tmp())).toEqual(['a.lock']);
  });

  it('treats a moved file that vanished before it could be read as removed', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(DEAD_PID, 'crashed', time));
    failFirstAsideRead('ENOENT');
    expect(await lockFor(time, 'linux').withLock(lockPath, async () => 'ok')).toBe('ok');
    expect(time.sleeps).toEqual([]);
  });
});

describe('concurrent takeovers', () => {
  it('never moves a live lock that replaced the stale one, so a released lock is never resurrected', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(DEAD_PID, 'crashed', time));
    const winner = record(process.pid, 'winner', time);
    let winnerHoldsLock = false;
    let winnerReleased = false;
    // While this contender judges the dead lock, another contender takes it over and holds it...
    const probe = (pid: number): boolean => {
      if (pid === DEAD_PID && !winnerHoldsLock) {
        winnerHoldsLock = true;
        fs.unlinkSync(lockPath);
        writeLock(lockPath, winner);
      }
      return pid !== DEAD_PID;
    };
    // ...and releases it (removes it if it still holds its token) at the next rename of any contender.
    vi.mocked(fsp.rename).mockImplementation(async (from, to) => {
      await actualFs.rename(from, to);
      if (winnerHoldsLock && !winnerReleased) {
        winnerReleased = true;
        if (fs.existsSync(lockPath) && (readLock(lockPath) as LockRecord).token === winner.token) {
          fs.unlinkSync(lockPath);
        }
      }
    });
    const result = await lockFor(time, 'linux', probe).withLock(lockPath, async () => 'acquired', {
      timeoutMs: 1_000,
    });
    expect(result).toBe('acquired');
    expect(winnerReleased).toBe(true);
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('leaves the takeover to the contender holding the guard', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(DEAD_PID, 'crashed', time));
    const guard = record(777, 'other-taker', time);
    writeLock(`${lockPath}.takeover`, guard);
    await expectAwmError(
      lockFor(time, 'linux').withLock(lockPath, async () => 'x', { timeoutMs: 30 }),
      'AWM-CONC-002',
    );
    expect(readLock(lockPath)).toMatchObject({ token: 'crashed' });
    expect(readLock(`${lockPath}.takeover`)).toEqual(guard);
  });

  it('waits and retries when the takeover guard is released before it can be inspected', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(DEAD_PID, 'crashed', time));
    let guardBusy = true;
    vi.mocked(fsp.open).mockImplementation(async (file, flags, mode) => {
      if (guardBusy && String(file) === `${lockPath}.takeover` && flags === 'wx') {
        guardBusy = false; // another contender held the guard and released it right away
        throw errnoError('EEXIST');
      }
      return actualFs.open(file, flags, mode);
    });
    expect(await lockFor(time, 'linux').withLock(lockPath, async () => 'ok')).toBe('ok');
    expect(time.sleeps).toEqual([5]);
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('clears a takeover guard left by a crashed contender and then takes the lock over', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    writeLock(lockPath, record(DEAD_PID, 'crashed', time));
    writeLock(`${lockPath}.takeover`, record(DEAD_PID, 'crashed-taker', time));
    expect(await lockFor(time, 'linux').withLock(lockPath, async () => 'ok')).toBe('ok');
    expect(time.sleeps).toEqual([5]);
    expect(fs.readdirSync(tmp())).toEqual([]);
  });
});

describe('release faults', () => {
  it('retries a busy release under Windows rules', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    await lockFor(time, 'win32').withLock(lockPath, async () => {
      vi.mocked(fsp.open)
        .mockRejectedValueOnce(errnoError('EBUSY'))
        .mockRejectedValueOnce(errnoError('EBUSY'));
    });
    expect(time.sleeps).toEqual([10, 20]);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('retries when moving the lock aside on release is busy', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    await lockFor(time, 'win32').withLock(lockPath, async () => {
      vi.mocked(fsp.rename).mockRejectedValueOnce(errnoError('EBUSY'));
    });
    expect(time.sleeps).toEqual([10]);
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('retries when the moved lock cannot be read back yet under Windows rules', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    await lockFor(time, 'win32').withLock(lockPath, async () => {
      failFirstAsideRead('EBUSY');
    });
    expect(time.sleeps).toEqual([10]);
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('gives up after bounded attempts without throwing', async () => {
    const time = new FakeTime();
    const lockPath = path.join(tmp(), 'a.lock');
    const result = await lockFor(time, 'win32').withLock(lockPath, async () => {
      failLockReads(lockPath, 'EBUSY');
      return 'value';
    });
    expect(result).toBe('value');
    expect(time.sleeps).toEqual([10, 20, 40, 80]);
    expect(fs.existsSync(lockPath)).toBe(true); // left behind: it becomes stale for other contenders
  });
});
