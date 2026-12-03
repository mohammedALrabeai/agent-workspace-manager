/**
 * Security / integrity of the cross-process lock that guards the shared registry: concurrent writers
 * are serialized (no lost updates), a crashed holder cannot block everyone forever, a live holder is
 * never robbed of its lock, and waiting is bounded.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { NodeFileLock, type LockRecord } from '../../../src/infrastructure/fs/file-lock';
import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import {
  expectAwmError,
  useTempDir,
  writeFile,
} from '../../unit/infrastructure/fs/fs-test-support';

const nfs = new NodeFileSystem();
const tmp = useTempDir('awm-sec-lock-');
/** Cannot be a live process on any platform: above every pid_max and not a multiple of 4 (Windows). */
const IMPOSSIBLE_PID = 2_147_483_646;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Read-modify-write with a yield in the middle: loses updates unless callers are serialized. */
async function increment(counterFile: string): Promise<void> {
  const current = Number(await nfs.readText(counterFile));
  await pause(2);
  await nfs.writeTextAtomic(counterFile, String(current + 1));
}

describe('lock serialization', () => {
  it('control: the same workload without the lock loses updates', async () => {
    const counter = path.join(tmp(), 'counter.txt');
    await nfs.writeTextAtomic(counter, '0');
    await Promise.all(Array.from({ length: 10 }, () => increment(counter)));
    expect(Number(await nfs.readText(counter))).toBeLessThan(10);
  });

  it('serializes concurrent callers from independent lock instances (no lost update)', async () => {
    const counter = path.join(tmp(), 'counter.txt');
    const lockPath = path.join(tmp(), 'counter.lock');
    await nfs.writeTextAtomic(counter, '0');
    await Promise.all(
      Array.from({ length: 10 }, () =>
        new NodeFileLock().withLock(lockPath, () => increment(counter)),
      ),
    );
    expect(Number(await nfs.readText(counter))).toBe(10);
    expect(fs.existsSync(lockPath)).toBe(false);
  });
});

describe('stale locks', () => {
  it('takes over a lock left by a dead process (real liveness probe)', async () => {
    const lockPath = path.join(tmp(), 'registry.lock');
    const crashed: LockRecord = {
      pid: IMPOSSIBLE_PID,
      token: 'crashed',
      createdAt: new Date().toISOString(),
    };
    writeFile(lockPath, JSON.stringify(crashed));
    const startedAt = Date.now();
    const holder = await new NodeFileLock().withLock(
      lockPath,
      async () => JSON.parse(fs.readFileSync(lockPath, 'utf8')) as LockRecord,
      { timeoutMs: 2_000 },
    );
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(holder.pid).toBe(process.pid);
    expect(holder.token).not.toBe('crashed');
    expect(fs.readdirSync(tmp())).toEqual([]);
  });

  it('lets many contenders take over the same dead lock without double holders or resurrected locks', async () => {
    // Regression: racing takeovers used to move the winner's live lock aside and copy it back after the
    // winner had released it, leaving a "phantom" lock that made every other caller time out (about a
    // quarter of these rounds failed). A 1 ms retry delay keeps the contenders tightly interleaved.
    const lockPath = path.join(tmp(), 'registry.lock');
    const quickRetry = (): Promise<void> => pause(1);
    for (let round = 0; round < 30; round += 1) {
      const crashed: LockRecord = {
        pid: IMPOSSIBLE_PID,
        token: `crashed-${round}`,
        createdAt: new Date().toISOString(),
      };
      writeFile(lockPath, JSON.stringify(crashed));
      let active = 0;
      let maxActive = 0;
      let entered = 0;
      const outcomes = await Promise.allSettled(
        Array.from({ length: 10 }, () =>
          new NodeFileLock({ sleep: quickRetry }).withLock(
            lockPath,
            async () => {
              active += 1;
              entered += 1;
              maxActive = Math.max(maxActive, active);
              await new Promise((resolve) => setImmediate(resolve));
              active -= 1;
            },
            { timeoutMs: 3_000 },
          ),
        ),
      );
      expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toEqual([]);
      expect(entered).toBe(10);
      expect(maxActive).toBe(1);
      expect(fs.readdirSync(tmp())).toEqual([]);
    }
  });

  it('does not take over a fresh lock of a live process and times out with AWM-CONC-002', async () => {
    const lockPath = path.join(tmp(), 'registry.lock');
    const live: LockRecord = {
      pid: process.pid,
      token: 'live-holder',
      createdAt: new Date().toISOString(),
    };
    writeFile(lockPath, JSON.stringify(live));
    let entered = false;
    const startedAt = Date.now();
    await expectAwmError(
      new NodeFileLock().withLock(
        lockPath,
        async () => {
          entered = true;
        },
        { timeoutMs: 150 },
      ),
      'AWM-CONC-002',
    );
    expect(entered).toBe(false);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(140);
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf8'))).toEqual(live);
  });

  it('never releases a lock that another holder took over', async () => {
    const lockPath = path.join(tmp(), 'registry.lock');
    const successor: LockRecord = {
      pid: process.pid,
      token: 'successor',
      createdAt: new Date().toISOString(),
    };
    await new NodeFileLock().withLock(lockPath, async () => {
      // Simulates a takeover after this holder exceeded staleMs.
      writeFile(lockPath, JSON.stringify(successor));
    });
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf8'))).toEqual(successor);
  });
});
