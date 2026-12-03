/**
 * File-backed window presence store (ADR-0003), implementing {@link PresenceStore}.
 *
 * Each window publishes a heartbeat record to `<dataRoot>/windows/<windowId>.json` (mode 0o600,
 * replaced atomically; a missing directory is created with mode 0o700). publish() stamps updatedAt with
 * the injected clock, so a re-published record never looks stale. Window ids must be uuids and are
 * validated before they are used in a path: no id can address a file outside the windows directory.
 *
 * others() reads the records of the other windows. Files that are not regular files named
 * `<lower-case uuid>.json`, oversized, unreadable, malformed or whose content names another window are
 * ignored. A record is stale when its process is gone (signal-0 probe: ESRCH = gone, EPERM = alive but
 * owned by another user) or its heartbeat has expired: older than PRESENCE_STALE_AFTER_MS by the
 * injected clock, or dated further than that into the future (written before the clock was set back,
 * or forged), which no live window can produce for long because every heartbeat is re-stamped.
 * Stale records are left out; a record that is stale on both counts (process gone AND heartbeat
 * expired) can never become live again and is deleted as garbage (best effort, owned directory only).
 * withdraw() removes this window's own record (other ids are refused, as in publish()) through
 * FileSystem.removeOwned, confined to the windows directory.
 */
import * as path from 'node:path';

import { AwmError, isAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import { isUuid, type Clock } from '../../shared/clock';
import { isProcessAlive } from '../fs';
import type { DirEntry, FileSystem } from '../fs/types';
import { isIsoTimestamp } from './registry-schema';
import type { PresenceStore, WindowPresence } from './types';

/** A heartbeat older than this marks a record as stale. */
export const PRESENCE_STALE_AFTER_MS = 120_000;
export const WINDOWS_DIRECTORY_NAME = 'windows';

const RECORD_FILE_MODE = 0o600;
/** Presence records are tiny; anything larger is not one of ours. */
const MAX_RECORD_BYTES = 64 * 1024;
/** process.kill only accepts 32-bit signed pids. */
const MAX_PID = 0x7fffffff;
const RECORD_FILE_SUFFIX = '.json';

export interface FilePresenceStoreDeps {
  readonly fs: FileSystem;
  readonly clock: Clock;
  /** Absolute path of the extension's data root. */
  readonly dataRoot: string;
  readonly logger: Logger;
  /** Id (uuid) of the window this store publishes for; others() leaves its record out. */
  readonly windowId: string;
  /** Liveness probe for record owners (default: the signal-0 probe of the fs package). */
  readonly isProcessAlive?: (pid: number) => boolean;
}

type RecordCheck =
  | { readonly ok: true; readonly presence: WindowPresence }
  | { readonly ok: false; readonly field: string; readonly problem: string };

/** 'abandoned': stale on both counts; such a record can never become live again. */
type Freshness = 'live' | 'stale' | 'abandoned';

export class FilePresenceStore implements PresenceStore {
  /** Absolute path of the directory holding one record per window. */
  readonly directory: string;
  private readonly windowId: string;
  private readonly logger: Logger;
  private readonly isAlive: (pid: number) => boolean;

  constructor(private readonly deps: FilePresenceStoreDeps) {
    this.directory = path.join(requireAbsolutePath(deps.dataRoot), WINDOWS_DIRECTORY_NAME);
    this.windowId = requireWindowId(deps.windowId);
    this.logger = deps.logger.child('presence');
    this.isAlive = deps.isProcessAlive ?? isProcessAlive;
  }

  async publish(presence: WindowPresence): Promise<void> {
    const record = this.ownRecord(presence);
    const file = this.recordPath(record.windowId);
    await this.deps.fs.writeTextAtomic(file, `${JSON.stringify(record)}\n`, {
      mode: RECORD_FILE_MODE,
    });
  }

  async others(): Promise<readonly WindowPresence[]> {
    const ids = await this.otherRecordIds();
    const records = await Promise.all(ids.map((id) => this.readRecord(id)));
    const nowMs = this.deps.clock.now().getTime();
    const live: WindowPresence[] = [];
    for (const record of records) {
      if (record === undefined) continue;
      const freshness = this.freshnessOf(record, nowMs);
      if (freshness === 'live') live.push(record);
      else if (freshness === 'abandoned') await this.removeAbandoned(record.windowId);
    }
    return live;
  }

  /** Removes this window's record; another window's id is refused before any file is touched. */
  async withdraw(windowId: string): Promise<void> {
    const id = this.requireOwnId(requireWindowId(windowId));
    await this.deps.fs.removeOwned(this.recordPath(id), { roots: [this.directory] });
  }

  /** Validates this window's record and stamps the heartbeat time. */
  private ownRecord(presence: WindowPresence): WindowPresence {
    const checked = checkPresence({ ...presence, updatedAt: this.deps.clock.now().toISOString() });
    if (!checked.ok) {
      throw new AwmError('AWM-VAL-001', {
        details: { field: checked.field, reason: checked.problem },
      });
    }
    this.requireOwnId(checked.presence.windowId);
    return checked.presence;
  }

  /** `id` (a validated, lower-case uuid) when it is this window's; AWM-VAL-001 otherwise. */
  private requireOwnId(id: string): string {
    if (id !== this.windowId) {
      throw new AwmError('AWM-VAL-001', {
        details: { field: 'windowId', reason: 'not-this-window' },
      });
    }
    return id;
  }

  /** Ids of the other windows that have a record file (an absent directory means none). */
  private async otherRecordIds(): Promise<string[]> {
    let entries: readonly DirEntry[];
    try {
      entries = await this.deps.fs.readdir(this.directory);
    } catch (error) {
      if (isAwmError(error) && error.code === 'AWM-FS-001') return [];
      throw error;
    }
    return entries.flatMap((entry) => {
      const id = recordIdOf(entry);
      return id === undefined || id === this.windowId ? [] : [id];
    });
  }

  /** The record of window `id`; undefined when it cannot be used. */
  private async readRecord(id: string): Promise<WindowPresence | undefined> {
    let bytes: Buffer;
    try {
      bytes = await this.deps.fs.readRange(this.recordPath(id), 0, MAX_RECORD_BYTES + 1, {
        noFollow: true,
      });
    } catch (error) {
      return this.ignoreRecord(isAwmError(error) ? error.code : 'unreadable');
    }
    if (bytes.length > MAX_RECORD_BYTES) return this.ignoreRecord('too-large');
    const parsed = parseJson(bytes.toString('utf8'));
    if (!parsed.ok) return this.ignoreRecord('json-syntax');
    const checked = checkPresence(parsed.value);
    if (!checked.ok) return this.ignoreRecord(checked.problem);
    if (checked.presence.windowId !== id) return this.ignoreRecord('window-id-mismatch');
    return checked.presence;
  }

  private ignoreRecord(reason: string): undefined {
    this.logger.debug('Ignoring an unusable window presence record', { reason });
    return undefined;
  }

  private freshnessOf(record: WindowPresence, nowMs: number): Freshness {
    // Expired when too old, and when dated too far ahead: otherwise such a record would never expire.
    const expired = Math.abs(nowMs - Date.parse(record.updatedAt)) > PRESENCE_STALE_AFTER_MS;
    const alive = this.isAlive(record.pid);
    if (alive && !expired) return 'live';
    return alive || !expired ? 'stale' : 'abandoned';
  }

  /** Deletes an abandoned record; failures only mean it is tried again next time. */
  private async removeAbandoned(id: string): Promise<void> {
    try {
      await this.deps.fs.removeOwned(this.recordPath(id), { roots: [this.directory] });
    } catch (error) {
      this.logger.debug('Could not remove an abandoned window presence record', {
        code: isAwmError(error) ? error.code : 'unexpected',
      });
    }
  }

  /** Path of a record; `id` must already be a validated, lower-case uuid. */
  private recordPath(id: string): string {
    return path.join(this.directory, `${id}${RECORD_FILE_SUFFIX}`);
  }
}

/** The window id of a record file: regular files named `<lower-case uuid>.json` only. */
function recordIdOf(entry: DirEntry): string | undefined {
  if (entry.type !== 'file' || !entry.name.endsWith(RECORD_FILE_SUFFIX)) return undefined;
  const id = entry.name.slice(0, -RECORD_FILE_SUFFIX.length);
  return isUuid(id) && id === id.toLowerCase() ? id : undefined;
}

/** Validates a presence record (own or read from disk) and returns a normalized copy. */
function checkPresence(raw: unknown): RecordCheck {
  if (!isRecord(raw)) return rejected('record', 'not-an-object');
  const { windowId, pid, workspaceKey, selectedAccountId, appliedTargets, updatedAt } = raw;
  if (!isUuidText(windowId)) return rejected('windowId', 'not-a-uuid');
  if (!isPid(pid)) return rejected('pid', 'not-a-pid');
  if (!isOptional(workspaceKey, isNonEmptyText))
    return rejected('workspaceKey', 'not-a-non-empty-string');
  if (!isOptional(selectedAccountId, isUuidText))
    return rejected('selectedAccountId', 'not-a-uuid');
  if (!isTextList(appliedTargets))
    return rejected('appliedTargets', 'not-a-list-of-non-empty-strings');
  if (!isTimestampText(updatedAt)) return rejected('updatedAt', 'not-an-iso-timestamp');
  const presence: WindowPresence = {
    windowId: windowId.toLowerCase(),
    pid,
    ...(workspaceKey === undefined ? {} : { workspaceKey }),
    ...(selectedAccountId === undefined
      ? {}
      : { selectedAccountId: selectedAccountId.toLowerCase() }),
    appliedTargets: [...appliedTargets],
    updatedAt,
  };
  return { ok: true, presence };
}

function rejected(field: string, problem: string): RecordCheck {
  return { ok: false, field, problem };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUuidText(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0');
}

function isTimestampText(value: unknown): value is string {
  return typeof value === 'string' && isIsoTimestamp(value);
}

function isTextList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(isNonEmptyText);
}

function isPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_PID;
}

function isOptional<T>(
  value: unknown,
  guard: (value: unknown) => value is T,
): value is T | undefined {
  return value === undefined || guard(value);
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

/** Refuses anything but a uuid (no separators, "..", drive letters or NULs) and lower-cases it. */
function requireWindowId(value: string): string {
  if (typeof value !== 'string' || !isUuid(value)) {
    throw new AwmError('AWM-VAL-001', { details: { field: 'windowId', reason: 'not-a-uuid' } });
  }
  return value.toLowerCase();
}

function requireAbsolutePath(value: string): string {
  if (typeof value !== 'string' || value.includes('\0') || !path.isAbsolute(value)) {
    throw new AwmError('AWM-VAL-001', { details: { field: 'dataRoot', reason: 'not-absolute' } });
  }
  return path.resolve(value);
}
