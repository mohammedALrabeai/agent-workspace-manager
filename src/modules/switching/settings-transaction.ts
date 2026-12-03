/**
 * Generic transaction for VS Code settings (AGENTS.md rule 6; ADR-0004, ADR-0010):
 *
 *   capture()  deep copies of the current values (the caller computes the new values from them)
 *   commit()   recheck -> backup -> [beforeWrite] -> write -> read back
 *                                    any failure -> rollback (captured values written back + verified)
 *                                                -> [afterRollback]
 *
 *  - Only the User/Profile ('global') scope is ever written: the extension never writes workspace or
 *    folder settings, so nothing personal ends up in `.vscode/` (ARCHITECTURE.md §5).
 *  - commit() refuses to start when a value changed since it was captured (the user, or another window
 *    of the same profile): the backup would not describe what is overwritten (AWM-CFG-008).
 *  - The backup (settings snapshot entries) is created before anything is written; when it fails nothing
 *    is written (AWM-BAK-001 from the backup service).
 *  - Unchanged values are not written. Every written value is read back and compared structurally.
 *  - A rolled-back change fails with AWM-CFG-008; a rollback that could not restore every captured value
 *    fails with AWM-TX-002. Both carry the backup id in their details for manual recovery.
 */
import type { SettingsPort } from '../../adapters/vscode/ports';
import { AwmError, isAwmError, toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { BackupKind, SettingsSnapshotEntry } from '../../domain/transactions';
import type { BackupService } from '../backup/types';

/** A setting value captured from the User/Profile scope. */
export interface CapturedSetting {
  /** Full key, e.g. "claudeCode.environmentVariables". */
  readonly key: string;
  /** Deep copy of the User/Profile value; undefined when the setting is not set there. */
  readonly value: unknown;
}

export interface SettingWrite {
  readonly captured: CapturedSetting;
  /** New value; undefined removes the setting from the User/Profile scope. */
  readonly value: unknown;
}

export interface SettingsCommitRequest {
  /** Backup operation id, e.g. "settings.apply". */
  readonly operation: string;
  /** English, display-safe description stored in the backup manifest. */
  readonly description: string;
  readonly writes: readonly SettingWrite[];
  /** Backup kind (default 'automatic'). */
  readonly backupKind?: BackupKind;
  /**
   * Runs after the backup and before the first write, only when at least one value changes (e.g. to
   * record an intent marker naming the backup). Throwing aborts the commit with nothing written.
   */
  readonly beforeWrite?: (backupId: string) => Promise<void>;
  /** Runs after a rollback (whether or not it restored everything), e.g. to revert an intent marker. */
  readonly afterRollback?: () => Promise<void>;
}

export interface SettingsCommitResult {
  readonly backupId: string;
  /** Keys whose value was written; unchanged values are skipped. */
  readonly changed: readonly string[];
}

export interface SettingsTransactionDeps {
  readonly settingsPort: SettingsPort;
  readonly backup: BackupService;
  readonly logger: Logger;
}

/** "section.key" with at least two dot-separated identifier segments. */
const SETTING_KEY = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/;

function invalid(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * True for values that survive a JSON round trip unchanged: null, booleans, finite numbers, strings,
 * arrays of such values and plain objects of such values (object properties may be undefined: JSON
 * leaves them out).
 */
export function isJsonValue(value: unknown): boolean {
  return isJsonNode(value, new Set());
}

function isJsonNode(value: unknown, ancestors: Set<object>): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (ancestors.has(value)) return false;
  if (!Array.isArray(value) && !isPlainObject(value)) return false;
  ancestors.add(value);
  const ok = Array.isArray(value)
    ? value.every((item: unknown) => isJsonNode(item, ancestors))
    : Object.values(value).every((item) => item === undefined || isJsonNode(item, ancestors));
  ancestors.delete(value);
  return ok;
}

/** Deep copy of a JSON value; undefined stays undefined. */
export function cloneJson<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function definedKeys(value: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(value).filter((key) => value[key] !== undefined);
}

/**
 * Structural equality of JSON values: arrays element by element (order matters), objects by their
 * defined properties (order does not matter, undefined properties count as absent).
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item: unknown, index) => jsonEqual(item, b[index]))
    );
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = definedKeys(a);
  return (
    keys.length === definedKeys(b).length &&
    keys.every((key) => b[key] !== undefined && jsonEqual(a[key], b[key]))
  );
}

/** Backup entry for a captured User/Profile value ("claudeCode.environmentVariables" -> section + key). */
export function settingsSnapshotEntry(captured: CapturedSetting): SettingsSnapshotEntry {
  const dot = captured.key.indexOf('.');
  return {
    section: captured.key.slice(0, dot),
    key: captured.key.slice(dot + 1),
    scope: 'global',
    value: captured.value,
  };
}

function requireSettingKey(key: unknown): string {
  if (typeof key !== 'string' || !SETTING_KEY.test(key)) throw invalid('setting', 'invalid-key');
  return key;
}

export class SettingsTransaction {
  private readonly logger: Logger;

  constructor(private readonly deps: SettingsTransactionDeps) {
    this.logger = deps.logger.child('settings-transaction');
  }

  /**
   * Deep copies of the current User/Profile values. A value that is not plain JSON cannot be backed up
   * faithfully and is reported as AWM-CFG-008 (it is never overwritten).
   */
  capture(keys: readonly string[]): readonly CapturedSetting[] {
    return keys.map((key) => this.captureOne(key));
  }

  captureOne(key: string): CapturedSetting {
    const value = this.read(requireSettingKey(key));
    if (value !== undefined && !isJsonValue(value)) {
      throw new AwmError('AWM-CFG-008', { details: { reason: 'malformed-setting', setting: key } });
    }
    return Object.freeze({ key, value: cloneJson(value) });
  }

  async commit(request: SettingsCommitRequest): Promise<SettingsCommitResult> {
    const writes = this.validate(request);
    this.requireUnchangedSinceCapture(writes);
    const manifest = await this.deps.backup.create({
      kind: request.backupKind ?? 'automatic',
      operation: request.operation,
      description: request.description,
      paths: [],
      settings: writes.map((write) => settingsSnapshotEntry(write.captured)),
    });
    // Checked again right before writing: the backup must describe what gets overwritten.
    this.requireUnchangedSinceCapture(writes);
    const changes = writes.filter((write) => !jsonEqual(write.value, write.captured.value));
    if (changes.length === 0) {
      this.logger.debug('Settings already had the requested values', {
        operation: request.operation,
      });
      return { backupId: manifest.id, changed: [] };
    }
    await this.prepare(request, manifest.id);
    const written: SettingWrite[] = [];
    const failure = await this.writeAll(changes, written, manifest.id);
    if (failure !== undefined) {
      return this.rollback(written, manifest.id, failure, request.afterRollback);
    }
    const changed = changes.map((write) => write.captured.key);
    this.logger.info('Settings changed', {
      operation: request.operation,
      backupId: manifest.id,
      settings: changed.join(','),
    });
    return { backupId: manifest.id, changed };
  }

  private read(key: string): unknown {
    return this.deps.settingsPort.inspect<unknown>(key).globalValue;
  }

  private validate(request: SettingsCommitRequest): readonly SettingWrite[] {
    const writes: readonly SettingWrite[] = request.writes;
    if (writes.length === 0) throw invalid('writes', 'empty');
    const keys = new Set<string>();
    for (const write of writes) {
      const key = requireSettingKey(write.captured.key);
      if (keys.has(key)) throw invalid('writes', 'duplicate-setting');
      keys.add(key);
      if (write.value !== undefined && !isJsonValue(write.value)) {
        throw invalid('writes', 'not-json');
      }
    }
    return writes;
  }

  /** Nothing is backed up or written when a captured value was changed meanwhile. */
  private requireUnchangedSinceCapture(writes: readonly SettingWrite[]): void {
    for (const write of writes) {
      if (!jsonEqual(this.read(write.captured.key), write.captured.value)) {
        throw new AwmError('AWM-CFG-008', {
          details: { reason: 'changed-concurrently', setting: write.captured.key },
        });
      }
    }
  }

  private async prepare(request: SettingsCommitRequest, backupId: string): Promise<void> {
    if (request.beforeWrite === undefined) return;
    try {
      await request.beforeWrite(backupId);
    } catch (error) {
      throw isAwmError(error)
        ? error
        : new AwmError('AWM-CFG-008', {
            cause: error,
            details: { reason: 'prepare-failed', backupId },
          });
    }
  }

  /** Writes in order, then reads every written value back; returns the first failure. */
  private async writeAll(
    changes: readonly SettingWrite[],
    written: SettingWrite[],
    backupId: string,
  ): Promise<AwmError | undefined> {
    for (const write of changes) {
      // Recorded before the write: a failed write may still have changed the value.
      written.push(write);
      try {
        await this.deps.settingsPort.update(write.captured.key, cloneJson(write.value), 'global');
      } catch (error) {
        return new AwmError('AWM-CFG-008', {
          cause: error,
          details: {
            reason: 'write-failed',
            setting: write.captured.key,
            backupId,
            code: toAwmError(error).code,
          },
        });
      }
    }
    for (const write of written) {
      if (!jsonEqual(this.read(write.captured.key), write.value)) {
        return new AwmError('AWM-CFG-008', {
          details: { reason: 'read-back-mismatch', setting: write.captured.key, backupId },
        });
      }
    }
    return undefined;
  }

  private async rollback(
    written: readonly SettingWrite[],
    backupId: string,
    failure: AwmError,
    afterRollback: (() => Promise<void>) | undefined,
  ): Promise<never> {
    const unrestored: string[] = [];
    for (const write of [...written].reverse()) {
      if (!(await this.restore(write.captured))) unrestored.push(write.captured.key);
    }
    if (afterRollback !== undefined) {
      try {
        await afterRollback();
      } catch (error) {
        this.logger.error('A step after the settings rollback failed', error, { backupId });
      }
    }
    if (unrestored.length > 0) {
      this.logger.error('Settings could not be restored after a failed change', failure, {
        backupId,
        settings: unrestored.join(','),
      });
      throw new AwmError('AWM-TX-002', {
        cause: failure,
        details: { reason: 'settings-rollback-failed', backupId, settings: unrestored.join(',') },
      });
    }
    this.logger.warn('A settings change failed and was rolled back', {
      backupId,
      reason: String(failure.details.reason),
    });
    throw failure;
  }

  /** Writes the captured value back unless it is still in place; true when it is in place afterwards. */
  private async restore(captured: CapturedSetting): Promise<boolean> {
    try {
      if (jsonEqual(this.read(captured.key), captured.value)) return true;
      await this.deps.settingsPort.update(captured.key, cloneJson(captured.value), 'global');
      return jsonEqual(this.read(captured.key), captured.value);
    } catch (error) {
      this.logger.warn('A setting could not be written back', {
        setting: captured.key,
        code: toAwmError(error).code,
      });
      return false;
    }
  }
}
