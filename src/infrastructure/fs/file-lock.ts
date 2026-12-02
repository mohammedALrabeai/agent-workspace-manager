/**
 * Cross-process advisory lock based on an exclusively created lock file (implements {@link FileLock}).
 *
 * Protocol:
 *  1. Acquire: create `<lockPath>` with O_CREAT|O_EXCL ('wx', mode 0o600) holding the JSON
 *     `{ pid, token, createdAt }`. Missing parent directories are created with mode 0o700.
 *  2. While another lock exists it is inspected. It is stale when its pid is not alive (signal-0 probe:
 *     ESRCH = dead, EPERM = alive but owned by another user) or when it is older than `staleMs`.
 *     Unparsable content (e.g. a contender between create and write) is aged by the file's mtime.
 *  3. A stale lock is taken over by atomically renaming it aside to a unique name - only one contender
 *     can win that rename - and creation is retried at once. The moved file is checked again: if a live
 *     lock replaced the stale one in between, it is put back with an exclusive copy that never
 *     overwrites a lock created in the meantime.
 *  4. Otherwise wait with a capped exponential backoff until `timeoutMs` (AWM-CONC-002).
 *  5. Release (in `finally`) removes the lock only while it still holds this acquisition's token, using
 *     the same move-aside-and-verify step. Release never throws: a leftover lock simply becomes stale.
 *
 * On Windows, EPERM/EBUSY while creating, reading or moving a lock file mean "being deleted / held by a
 * scanner" and are retried instead of failing.
 *
 * Limitations: the lock is advisory and not re-entrant (a nested withLock on the same path waits for
 * itself and times out). `fn` must complete within `staleMs`, otherwise a contender may legitimately
 * take the lock over. A process that crashes between the move-aside and the unlink leaves a harmless
 * `<lockPath>.<uuid>.aside` file behind.
 */
import { constants as fsConstants } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { AwmError, toAwmError } from '../../core/errors';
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

  /** True when no lock is left (released meanwhile, or stale and moved away here). */
  private async clearIfStale(lockPath: string, staleMs: number): Promise<boolean> {
    const snapshot = await this.readSnapshot(lockPath);
    if (snapshot.state === 'missing') return true;
    if (snapshot.state === 'busy' || !this.isStale(snapshot, staleMs)) return false;
    return (await this.removeIf(lockPath, (moved) => this.isStale(moved, staleMs))) === 'removed';
  }

  private isStale(lock: PresentLock, staleMs: number): boolean {
    const createdMs = lock.record === undefined ? lock.mtimeMs : Date.parse(lock.record.createdAt);
    if (this.now() - createdMs > staleMs) return true;
    return lock.record !== undefined && !this.isAlive(lock.record.pid);
  }

  /**
   * Moves the lock aside (atomic: only one contender wins) and deletes it only when `shouldRemove`
   * holds for the file that was actually moved; otherwise the lock is put back.
   */
  private async removeIf(
    lockPath: string,
    shouldRemove: (lock: PresentLock) => boolean,
  ): Promise<RemovalOutcome> {
    const aside = `${lockPath}.${this.ids.uuid()}.aside`;
    try {
      await fsp.rename(lockPath, aside);
    } catch (error) {
      if (errnoOf(error) === 'ENOENT') return 'removed';
      if (this.isWindowsContention(error)) return 'busy';
      throw toAwmError(error, 'AWM-FS-003');
    }
    try {
      const moved = await this.readSnapshot(aside);
      if (moved.state === 'present' && shouldRemove(moved)) return 'removed';
      await restoreLock(aside, lockPath);
      return 'kept';
    } finally {
      await removeQuietly(aside);
    }
  }

  /** Removes the lock only while it still holds `token`; never throws. */
  private async release(lockPath: string, token: string): Promise<void> {
    const isOurs = (lock: PresentLock): boolean => lock.record?.token === token;
    try {
      for (let attempt = 1; ; attempt += 1) {
        if ((await this.releaseOnce(lockPath, isOurs)) !== 'busy' || attempt >= RELEASE_ATTEMPTS)
          return;
        await this.sleep(retryDelayMs(attempt));
      }
    } catch {
      // Best effort by design: a lock that cannot be removed becomes stale and is taken over.
    }
  }

  private async releaseOnce(
    lockPath: string,
    isOurs: (lock: PresentLock) => boolean,
  ): Promise<RemovalOutcome> {
    const current = await this.readSnapshot(lockPath);
    if (current.state === 'busy') return 'busy';
    if (current.state === 'missing') return 'removed';
    // Taken over by someone else (we exceeded staleMs): that lock is not ours to remove.
    if (!isOurs(current)) return 'kept';
    return this.removeIf(lockPath, isOurs);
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

/** Puts a live lock back; COPYFILE_EXCL never overwrites a lock that was created in the meantime. */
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

function errnoOf(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined;
}
