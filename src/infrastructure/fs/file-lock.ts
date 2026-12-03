/**
 * Cross-process advisory lock based on an exclusively created lock file (implements {@link FileLock}).
 *
 * Protocol:
 *  1. Acquire: create `<lockPath>` with O_CREAT|O_EXCL ('wx', mode 0o600) holding the JSON
 *     `{ pid, token, createdAt }`. Missing parent directories are created with mode 0o700.
 *  2. While another lock exists it is inspected. It is stale when its pid is not alive (signal-0 probe:
 *     ESRCH = dead, EPERM = alive but owned by another user) or when it is older than `staleMs`.
 *     Unparsable content (e.g. a contender between create and write) is aged by the file's mtime.
 *  3. Stale locks are removed by one contender at a time: the holder of the takeover guard
 *     `<lockPath>.takeover`, which is created and released exactly like a lock. Holding the guard, the
 *     contender inspects the lock again and, if it is still stale, renames it aside to a unique name,
 *     checks the moved file and deletes it; creation is then retried at once. Nobody else removes a stale
 *     lock while the guard is held and nobody can create a lock while the stale one is in place, so the
 *     file moved aside is the stale lock itself. A live lock is never moved: moving it would let a third
 *     contender in, and putting it back after its owner had released it would leave a lock that nobody
 *     releases. A guard left by a crashed contender is stale by the same rules and is removed the same
 *     way (without a guard of its own).
 *  4. Otherwise wait with a capped exponential backoff until `timeoutMs` (AWM-CONC-002).
 *  5. Release (in `finally`) removes the lock only while it still holds this acquisition's token, using
 *     the same move-aside-and-verify step. Release never throws: a leftover lock simply becomes stale.
 * A moved file that is not positively identified as removable - it does not qualify, is busy or cannot be
 * read back - is put back with an exclusive copy, which never overwrites a lock created in the meantime.
 *
 * On Windows, EPERM/EBUSY while creating, reading or moving a lock file mean "being deleted / held by a
 * scanner" and are retried instead of failing.
 *
 * Limitations: the lock is advisory and not re-entrant (a nested withLock on the same path waits for
 * itself and times out). `fn` must complete within `staleMs`: such a lock may legitimately be taken over,
 * and if its owner releases it at the very moment of the takeover, the successor's lock can be moved and
 * put back too late. A process that crashes between the move-aside and the unlink leaves a harmless
 * `<file>.<uuid>.aside` file behind; one that crashes while holding the takeover guard delays takeovers
 * until the guard is judged stale (at once when its pid is gone, otherwise after `staleMs`).
 */
import { constants as fsConstants } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { AwmError, errnoOf, toAwmError } from '../../core/errors';
import { randomIds, systemClock, type Clock, type IdGenerator } from '../../shared/clock';
import type { FileLock } from '../storage/types';

export const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
export const DEFAULT_LOCK_STALE_MS = 30_000;

const LOCK_FILE_MODE = 0o600;
const LOCK_DIRECTORY_MODE = 0o700;
const MIN_RETRY_DELAY_MS = 5;
const MAX_RETRY_DELAY_MS = 100;
const RELEASE_ATTEMPTS = 5;
/** Lock files are tiny; anything larger is not one of ours and is treated as unparsable. */
const MAX_LOCK_FILE_BYTES = 4096;
/** process.kill only accepts 32-bit signed pids. */
const MAX_PID = 0x7fffffff;
/** Suffix of the guard file that serializes stale-lock takeovers (see the protocol above). */
const TAKEOVER_GUARD_SUFFIX = '.takeover';

/** JSON content of a lock file. */
export interface LockRecord {
  readonly pid: number;
  /** Unique per acquisition: release only removes a lock that still holds its own token. */
  readonly token: string;
  /** ISO-8601 creation time, used for age-based staleness. */
  readonly createdAt: string;
}

export interface NodeFileLockOptions {
  /** Platform whose rules apply (default: the host). Injected so the Windows branches are testable. */
  readonly platform?: NodeJS.Platform;
  /** PID written into lock files (default: process.pid). */
  readonly pid?: number;
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
  /** Liveness probe for lock owners (default: {@link isProcessAlive}). */
  readonly isProcessAlive?: (pid: number) => boolean;
  /** Waits between attempts (default: a timer). */
  readonly sleep?: (ms: number) => Promise<void>;
}

interface PresentLock {
  readonly state: 'present';
  /** Undefined when the content is not a valid lock record (partially written, corrupt, foreign). */
  readonly record: LockRecord | undefined;
  readonly mtimeMs: number;
}

type LockSnapshot = { readonly state: 'missing' } | { readonly state: 'busy' } | PresentLock;

/** 'removed': no lock is left at the path; 'kept': a lock remains; 'busy': retry later (Windows). */
type RemovalOutcome = 'removed' | 'kept' | 'busy';

/**
 * True when a process with this pid exists. Signal 0 performs only the existence/permission check:
 * ESRCH means no such process; EPERM means it exists but belongs to another user (alive).
 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > MAX_PID) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errnoOf(error) !== 'ESRCH';
  }
}

export class NodeFileLock implements FileLock {
  private readonly isWindows: boolean;
  private readonly pid: number;
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly isAlive: (pid: number) => boolean;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: NodeFileLockOptions = {}) {
    this.isWindows = (options.platform ?? process.platform) === 'win32';
    this.pid = options.pid ?? process.pid;
    this.clock = options.clock ?? systemClock;
    this.ids = options.ids ?? randomIds;
    this.isAlive = options.isProcessAlive ?? isProcessAlive;
    this.sleep = options.sleep ?? ((ms) => delay(ms));
  }

  async withLock<T>(
    lockPath: string,
    fn: () => Promise<T>,
    options: { timeoutMs?: number; staleMs?: number } = {},
  ): Promise<T> {
    const target = requireAbsolutePath(lockPath);
    const timeoutMs = requireDuration(options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS);
    const staleMs = requireDuration(options.staleMs ?? DEFAULT_LOCK_STALE_MS);
    const token = await this.acquire(target, timeoutMs, staleMs);
    try {
      return await fn();
    } finally {
      await this.release(target, token);
    }
  }

  private async acquire(lockPath: string, timeoutMs: number, staleMs: number): Promise<string> {
    const token = this.ids.uuid();
    try {
      await fsp.mkdir(path.dirname(lockPath), { recursive: true, mode: LOCK_DIRECTORY_MODE });
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
    const deadline = this.now() + timeoutMs;
    for (let attempt = 0; ; attempt += 1) {
      if (await this.tryCreate(lockPath, token)) return token;
      if ((await this.clearIfStale(lockPath, staleMs)) && (await this.tryCreate(lockPath, token)))
        return token;
      const remaining = deadline - this.now();
      if (remaining <= 0) throw new AwmError('AWM-CONC-002', { details: { timeoutMs } });
      await this.sleep(Math.min(retryDelayMs(attempt), remaining));
    }
  }

  /** Creates the lock file exclusively; false while another lock (or one being deleted) is in the way. */
  private async tryCreate(lockPath: string, token: string): Promise<boolean> {
    let handle: fsp.FileHandle;
    try {
      handle = await fsp.open(lockPath, 'wx', LOCK_FILE_MODE);
    } catch (error) {
      if (errnoOf(error) === 'EEXIST' || this.isWindowsContention(error)) return false;
      throw toAwmError(error, 'AWM-FS-003');
    }
    try {
      const record: LockRecord = {
        pid: this.pid,
        token,
        createdAt: this.clock.now().toISOString(),
      };
      await handle.writeFile(JSON.stringify(record), 'utf8');
      await handle.close();
      return true;
    } catch (error) {
      await handle.close().catch(() => undefined);
      await removeQuietly(lockPath); // our own, partially written lock
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  /** True when no lock is left (released meanwhile, or stale and removed here). */
  private async clearIfStale(lockPath: string, staleMs: number): Promise<boolean> {
    const snapshot = await this.readSnapshot(lockPath);
    if (snapshot.state === 'missing') return true;
    if (snapshot.state === 'busy' || !this.isStale(snapshot, staleMs)) return false;
    return this.takeOver(lockPath, staleMs);
  }

  /**
   * Removes a stale lock while holding the takeover guard; true when no lock is left. When another
   * contender holds the guard, only a guard it left behind by crashing is cleared, and the caller waits.
   */
  private async takeOver(lockPath: string, staleMs: number): Promise<boolean> {
    const guardPath = `${lockPath}${TAKEOVER_GUARD_SUFFIX}`;
    const guardToken = this.ids.uuid();
    if (!(await this.tryCreate(guardPath, guardToken))) {
      await this.removeIfStale(guardPath, staleMs);
      return false;
    }
    try {
      // Inspected again under the guard: a lock that is still stale now is the file the rename moves.
      return await this.removeIfStale(lockPath, staleMs);
    } finally {
      await this.release(guardPath, guardToken);
    }
  }

  /** Moves `file` aside and deletes it when it is stale; true when nothing is left at the path. */
  private async removeIfStale(file: string, staleMs: number): Promise<boolean> {
    const current = await this.readSnapshot(file);
    if (current.state === 'missing') return true;
    if (current.state === 'busy' || !this.isStale(current, staleMs)) return false;
    return (await this.removeIf(file, (moved) => this.isStale(moved, staleMs))) === 'removed';
  }

  private isStale(lock: PresentLock, staleMs: number): boolean {
    const createdMs = lock.record === undefined ? lock.mtimeMs : Date.parse(lock.record.createdAt);
    if (this.now() - createdMs > staleMs) return true;
    return lock.record !== undefined && !this.isAlive(lock.record.pid);
  }

  /**
   * Moves `file` aside (atomic: only one contender wins) and deletes it only when `shouldRemove` holds
   * for the file that was actually moved. Anything else - a file that does not qualify, is busy or cannot
   * be read back - is put back before the outcome (or the read error) is reported.
   */
  private async removeIf(
    file: string,
    shouldRemove: (lock: PresentLock) => boolean,
  ): Promise<RemovalOutcome> {
    const aside = `${file}.${this.ids.uuid()}.aside`;
    try {
      await fsp.rename(file, aside);
    } catch (error) {
      if (errnoOf(error) === 'ENOENT') return 'removed';
      if (this.isWindowsContention(error)) return 'busy';
      throw toAwmError(error, 'AWM-FS-003');
    }
    let outcome: RemovalOutcome = 'kept';
    try {
      const moved = await this.readSnapshot(aside);
      if (moved.state === 'busy') outcome = 'busy';
      else if (moved.state === 'missing' || shouldRemove(moved)) outcome = 'removed';
      return outcome;
    } finally {
      if (outcome !== 'removed') await restoreLock(aside, file);
      await removeQuietly(aside);
    }
  }

  /** Removes the lock (or guard) only while it still holds `token`; never throws. */
  private async release(file: string, token: string): Promise<void> {
    const isOurs = (lock: PresentLock): boolean => lock.record?.token === token;
    try {
      for (let attempt = 1; ; attempt += 1) {
        if ((await this.releaseOnce(file, isOurs)) !== 'busy' || attempt >= RELEASE_ATTEMPTS)
          return;
        await this.sleep(retryDelayMs(attempt));
      }
    } catch {
      // Best effort by design: a lock that cannot be removed becomes stale and is taken over.
    }
  }

  private async releaseOnce(
    file: string,
    isOurs: (lock: PresentLock) => boolean,
  ): Promise<RemovalOutcome> {
    const current = await this.readSnapshot(file);
    if (current.state === 'busy') return 'busy';
    if (current.state === 'missing') return 'removed';
    // Taken over by someone else (we exceeded staleMs): that lock is not ours to remove.
    if (!isOurs(current)) return 'kept';
    return this.removeIf(file, isOurs);
  }

  private async readSnapshot(file: string): Promise<LockSnapshot> {
    let handle: fsp.FileHandle;
    try {
      handle = await fsp.open(file, 'r');
    } catch (error) {
      if (errnoOf(error) === 'ENOENT') return { state: 'missing' };
      if (this.isWindowsContention(error)) return { state: 'busy' };
      throw toAwmError(error, 'AWM-FS-002');
    }
    try {
      const info = await handle.stat();
      const record =
        info.size <= MAX_LOCK_FILE_BYTES
          ? parseLockRecord(await handle.readFile('utf8'))
          : undefined;
      return { state: 'present', record, mtimeMs: info.mtimeMs };
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-002');
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  private isWindowsContention(error: unknown): boolean {
    const code = errnoOf(error);
    return this.isWindows && (code === 'EPERM' || code === 'EBUSY');
  }

  private now(): number {
    return this.clock.now().getTime();
  }
}

/** Parses lock content; undefined for anything that is not a complete, valid record. */
export function parseLockRecord(text: string): LockRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const { pid, token, createdAt } = value as Record<string, unknown>;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (typeof token !== 'string' || token.length === 0) return undefined;
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) return undefined;
  return { pid, token, createdAt };
}

/** Puts a moved lock back; COPYFILE_EXCL never overwrites a lock that was created in the meantime. */
async function restoreLock(aside: string, lockPath: string): Promise<void> {
  // EEXIST (a newer lock won) and any other failure mean the moved lock's owner has lost the lock;
  // nothing safer can be done, and its release will notice that the file no longer holds its token.
  await fsp.copyFile(aside, lockPath, fsConstants.COPYFILE_EXCL).catch(() => undefined);
}

async function removeQuietly(file: string): Promise<void> {
  await fsp.unlink(file).catch(() => undefined);
}

function retryDelayMs(attempt: number): number {
  return Math.min(MAX_RETRY_DELAY_MS, MIN_RETRY_DELAY_MS * 2 ** attempt);
}

function requireAbsolutePath(value: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.includes('\0') ||
    !path.isAbsolute(value)
  ) {
    throw new AwmError('AWM-VAL-001', { details: { reason: 'path-not-absolute' } });
  }
  return path.resolve(value);
}

function requireDuration(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new AwmError('AWM-VAL-001', { details: { reason: 'invalid-duration' } });
  }
  return value;
}
