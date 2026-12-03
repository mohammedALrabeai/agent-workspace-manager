import { beforeEach, describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import { createLogger, MemoryLogSink } from '../../../../src/core/logger';
import {
  cloneJson,
  isJsonValue,
  jsonEqual,
  settingsSnapshotEntry,
  SettingsTransaction,
} from '../../../../src/modules/switching';
import { FakeSettingsPort } from '../../../support/fakes';
import { FaultySettingsPort, MemoryBackupService } from './support/switching-harness';

const KEY = 'claudeCode.environmentVariables';
const OTHER = 'terminal.integrated.env.linux';

let port: FaultySettingsPort;
let backup: MemoryBackupService;
let sink: MemoryLogSink;
let tx: SettingsTransaction;

beforeEach(() => {
  port = new FaultySettingsPort();
  backup = new MemoryBackupService();
  sink = new MemoryLogSink();
  tx = new SettingsTransaction({ settingsPort: port, backup, logger: createLogger(sink) });
});

async function rejection(promise: Promise<unknown>): Promise<AwmError> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AwmError);
  return error as AwmError;
}

describe('JSON helpers', () => {
  it.each([
    [null, true],
    ['text', true],
    [true, true],
    [42, true],
    [Number.NaN, false],
    [Number.POSITIVE_INFINITY, false],
    [undefined, false],
    [[1, 'two', null, { a: [false] }], true],
    [[1, undefined], false],
    [{ a: 1, b: undefined }, true],
    [{ f: () => 1 }, false],
    [new Date(0), false],
    [Object.create(null) as object, true],
    [10n, false],
    [Symbol('s'), false],
  ])('isJsonValue(%o) is %s', (value, expected) => {
    expect(isJsonValue(value)).toBe(expected);
  });

  it('rejects cycles but accepts the same object twice side by side', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(isJsonValue(cyclic)).toBe(false);
    const shared = { x: 1 };
    expect(isJsonValue([shared, shared])).toBe(true);
  });

  it('compares structurally: order matters in arrays, not in objects; undefined properties are absent', () => {
    expect(jsonEqual([{ name: 'A', value: '1' }], [{ value: '1', name: 'A' }])).toBe(true);
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual([1], [1, 2])).toBe(false);
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(jsonEqual({ a: 1 }, { a: 1, c: 2 })).toBe(false);
    expect(jsonEqual({ a: 1 }, { b: 1 })).toBe(false);
    expect(jsonEqual({ a: null }, { a: undefined })).toBe(false);
    expect(jsonEqual(undefined, null)).toBe(false);
    expect(jsonEqual(undefined, undefined)).toBe(true);
    expect(jsonEqual([], {})).toBe(false);
    expect(jsonEqual({}, [])).toBe(false);
    expect(jsonEqual('1', 1)).toBe(false);
  });

  it('cloneJson returns an independent copy and keeps undefined', () => {
    const original = { list: [{ name: 'A' }] };
    const copy = cloneJson(original);
    copy.list[0]!.name = 'B';
    expect(original.list[0]!.name).toBe('A');
    expect(cloneJson(undefined)).toBeUndefined();
  });

  it('settingsSnapshotEntry splits the key at the first dot and records the global scope', () => {
    expect(settingsSnapshotEntry({ key: OTHER, value: { A: '1' } })).toEqual({
      section: 'terminal',
      key: 'integrated.env.linux',
      scope: 'global',
      value: { A: '1' },
    });
  });
});

describe('capture', () => {
  it('returns deep copies of the User/Profile values', () => {
    const value = [{ name: 'A', value: '1' }];
    port.set(KEY, { globalValue: value, workspaceValue: [{ name: 'W', value: 'x' }] });
    const [captured] = tx.capture([KEY, OTHER]);
    expect(captured).toEqual({ key: KEY, value });
    value[0]!.value = 'changed';
    expect(captured!.value).toEqual([{ name: 'A', value: '1' }]);
    expect(tx.captureOne(OTHER)).toEqual({ key: OTHER, value: undefined });
  });

  it.each(['', 'nodot', '.leading', 'trailing.', 'a..b', 'a b.c', 'a/b.c'])(
    'refuses the key %j (AWM-VAL-001)',
    (key) => {
      expect(() => tx.captureOne(key)).toThrow(AwmError);
    },
  );

  it('refuses a value that is not plain JSON (AWM-CFG-008)', () => {
    port.set(KEY, { globalValue: { when: new Date(0) } });
    let error: unknown;
    try {
      tx.captureOne(KEY);
    } catch (e) {
      error = e;
    }
    expect(error).toMatchObject({ code: 'AWM-CFG-008', details: { reason: 'malformed-setting' } });
  });
});

describe('commit', () => {
  it('backs up the captured values, writes only changed ones, reads them back', async () => {
    port.set(KEY, { globalValue: [{ name: 'A', value: '1' }] });
    port.set(OTHER, { globalValue: { KEEP: 'x' } });
    const [panel, terminal] = tx.capture([KEY, OTHER]);
    const result = await tx.commit({
      operation: 'settings.apply',
      description: 'test change',
      writes: [
        { captured: panel!, value: [{ name: 'A', value: '2' }] },
        { captured: terminal!, value: { KEEP: 'x' } },
      ],
    });
    expect(result.changed).toEqual([KEY]);
    expect(backup.manifests.has(result.backupId)).toBe(true);
    expect(backup.requests).toHaveLength(1);
    expect(backup.requests[0]).toMatchObject({
      kind: 'automatic',
      operation: 'settings.apply',
      paths: [],
      settings: [
        {
          section: 'claudeCode',
          key: 'environmentVariables',
          scope: 'global',
          value: [{ name: 'A', value: '1' }],
        },
        { section: 'terminal', key: 'integrated.env.linux', scope: 'global', value: { KEEP: 'x' } },
      ],
    });
    expect(port.writes).toEqual([
      { key: KEY, value: [{ name: 'A', value: '2' }], scope: 'global' },
    ]);
    expect(port.inspect(KEY).globalValue).toEqual([{ name: 'A', value: '2' }]);
  });

  it('removes a setting when the new value is undefined and honours the backup kind', async () => {
    port.set(KEY, { globalValue: [] });
    const captured = tx.captureOne(KEY);
    await tx.commit({
      operation: 'manual',
      description: 'remove',
      backupKind: 'manual',
      writes: [{ captured, value: undefined }],
    });
    expect(backup.requests[0]?.kind).toBe('manual');
    expect(port.inspect(KEY).globalValue).toBeUndefined();
  });

  it('skips the write and beforeWrite when nothing changes, but still returns a backup', async () => {
    port.set(KEY, { globalValue: [{ name: 'A', value: '1' }] });
    const captured = tx.captureOne(KEY);
    let prepared = false;
    const result = await tx.commit({
      operation: 'settings.apply',
      description: 'noop',
      writes: [{ captured, value: [{ value: '1', name: 'A' }] }],
      beforeWrite: async () => {
        prepared = true;
      },
    });
    expect(result.changed).toEqual([]);
    expect(backup.manifests.has(result.backupId)).toBe(true);
    expect(prepared).toBe(false);
    expect(port.writes).toEqual([]);
  });

  it('calls beforeWrite with the backup id before the first write', async () => {
    const captured = tx.captureOne(KEY);
    const order: string[] = [];
    port.onDidChange(() => order.push('write'));
    const result = await tx.commit({
      operation: 'settings.apply',
      description: 'ordered',
      writes: [{ captured, value: [{ name: 'A', value: '1' }] }],
      beforeWrite: async (backupId) => {
        order.push(`prepare:${backupId}`);
      },
    });
    expect(order).toEqual([`prepare:${result.backupId}`, 'write']);
  });

  it('aborts with nothing written when beforeWrite fails (AwmError kept, others mapped)', async () => {
    const captured = tx.captureOne(KEY);
    const mapped = await rejection(
      tx.commit({
        operation: 'settings.apply',
        description: 'x',
        writes: [{ captured, value: [] }],
        beforeWrite: () => Promise.reject(new Error('memento down')),
      }),
    );
    expect(mapped).toMatchObject({ code: 'AWM-CFG-008', details: { reason: 'prepare-failed' } });
    const kept = await rejection(
      tx.commit({
        operation: 'settings.apply',
        description: 'x',
        writes: [{ captured, value: [] }],
        beforeWrite: () => Promise.reject(new AwmError('AWM-PERM-001')),
      }),
    );
    expect(kept.code).toBe('AWM-PERM-001');
    expect(port.writes).toEqual([]);
  });

  it('does not write anything when the backup fails', async () => {
    const captured = tx.captureOne(KEY);
    backup.failNext = new AwmError('AWM-BAK-001');
    const error = await rejection(
      tx.commit({
        operation: 'settings.apply',
        description: 'x',
        writes: [{ captured, value: [] }],
      }),
    );
    expect(error.code).toBe('AWM-BAK-001');
    expect(port.writes).toEqual([]);
  });

  it('refuses to start when the value changed after capture (nothing backed up or written)', async () => {
    port.set(KEY, { globalValue: [{ name: 'A', value: '1' }] });
    const captured = tx.captureOne(KEY);
    port.set(KEY, { globalValue: [{ name: 'A', value: 'changed elsewhere' }] });
    const error = await rejection(
      tx.commit({
        operation: 'settings.apply',
        description: 'x',
        writes: [{ captured, value: [] }],
      }),
    );
    expect(error).toMatchObject({
      code: 'AWM-CFG-008',
      details: { reason: 'changed-concurrently', setting: KEY },
    });
    expect(backup.requests).toEqual([]);
    expect(port.writes).toEqual([]);
  });

  it('refuses to write when the value changed while the backup was being written', async () => {
    const captured = tx.captureOne(KEY);
    backup.onCreate = () => port.set(KEY, { globalValue: [{ name: 'X', value: 'y' }] });
    const error = await rejection(
      tx.commit({
        operation: 'settings.apply',
        description: 'x',
        writes: [{ captured, value: [] }],
      }),
    );
    expect(error.details.reason).toBe('changed-concurrently');
    expect(port.writes).toEqual([]);
    expect(port.inspect(KEY).globalValue).toEqual([{ name: 'X', value: 'y' }]);
  });

  it('validates the request before any backup', async () => {
    const captured = tx.captureOne(KEY);
    const cases = [
      { writes: [] },
      {
        writes: [
          { captured, value: [] },
          { captured, value: [] },
        ],
      },
      { writes: [{ captured: { key: 'bad', value: undefined }, value: [] }] },
      { writes: [{ captured, value: { when: new Date(0) } }] },
    ];
    for (const request of cases) {
      const error = await rejection(
        tx.commit({ operation: 'settings.apply', description: 'x', ...request }),
      );
      expect(error.code).toBe('AWM-VAL-001');
    }
    expect(backup.requests).toEqual([]);
  });

  describe('rollback', () => {
    it('maps a failed write to AWM-CFG-008 with the backup id; the value is untouched', async () => {
      port.set(KEY, { globalValue: [{ name: 'A', value: '1' }] });
      const captured = tx.captureOne(KEY);
      port.failWrites = true;
      let rolledBack = 0;
      const error = await rejection(
        tx.commit({
          operation: 'settings.apply',
          description: 'x',
          writes: [{ captured, value: [] }],
          afterRollback: async () => {
            rolledBack++;
          },
        }),
      );
      expect(error).toMatchObject({
        code: 'AWM-CFG-008',
        details: { reason: 'write-failed', setting: KEY },
      });
      expect(error.details.backupId).toBe([...backup.manifests.keys()][0]);
      expect(port.inspect(KEY).globalValue).toEqual([{ name: 'A', value: '1' }]);
      expect(rolledBack).toBe(1);
    });

    it('writes the previous value back after a read-back mismatch', async () => {
      port.set(KEY, { globalValue: [{ name: 'A', value: '1' }] });
      const captured = tx.captureOne(KEY);
      port.faults.push({ kind: 'store', value: [{ name: 'A', value: 'mangled' }] });
      const error = await rejection(
        tx.commit({
          operation: 'settings.apply',
          description: 'x',
          writes: [{ captured, value: [] }],
        }),
      );
      expect(error).toMatchObject({
        code: 'AWM-CFG-008',
        details: { reason: 'read-back-mismatch' },
      });
      expect(port.writes.map((write) => write.value)).toEqual([
        [{ name: 'A', value: 'mangled' }],
        [{ name: 'A', value: '1' }],
      ]);
      expect(port.inspect(KEY).globalValue).toEqual([{ name: 'A', value: '1' }]);
    });

    it('restores every written setting in reverse order when a later write fails', async () => {
      port.set(KEY, { globalValue: [{ name: 'A', value: '1' }] });
      port.set(OTHER, { globalValue: { KEEP: 'x' } });
      const [panel, terminal] = tx.capture([KEY, OTHER]);
      port.faults.push({ kind: 'store', value: [] }, { kind: 'throw' });
      const error = await rejection(
        tx.commit({
          operation: 'settings.apply',
          description: 'x',
          writes: [
            { captured: panel!, value: [] },
            { captured: terminal!, value: {} },
          ],
        }),
      );
      expect(error.details).toMatchObject({ reason: 'write-failed', setting: OTHER });
      expect(port.inspect(KEY).globalValue).toEqual([{ name: 'A', value: '1' }]);
      expect(port.inspect(OTHER).globalValue).toEqual({ KEEP: 'x' });
    });

    it('reports AWM-TX-002 when the previous value cannot be written back', async () => {
      port.set(KEY, { globalValue: [{ name: 'A', value: '1' }] });
      const captured = tx.captureOne(KEY);
      port.faults.push({ kind: 'store', value: ['mangled'] }, { kind: 'throw' });
      const error = await rejection(
        tx.commit({
          operation: 'settings.apply',
          description: 'x',
          writes: [{ captured, value: [] }],
        }),
      );
      expect(error).toMatchObject({
        code: 'AWM-TX-002',
        details: { reason: 'settings-rollback-failed', settings: KEY },
      });
      expect(error.cause).toMatchObject({ code: 'AWM-CFG-008' });
      expect(sink.lines.some((line) => line.level === 'error')).toBe(true);
    });

    it('reports AWM-TX-002 when the written-back value does not read back', async () => {
      port.set(KEY, { globalValue: [{ name: 'A', value: '1' }] });
      const captured = tx.captureOne(KEY);
      port.faults.push({ kind: 'store', value: ['mangled'] }, { kind: 'store', value: ['still'] });
      const error = await rejection(
        tx.commit({
          operation: 'settings.apply',
          description: 'x',
          writes: [{ captured, value: [] }],
        }),
      );
      expect(error.code).toBe('AWM-TX-002');
    });

    it('logs (and survives) a failing afterRollback step', async () => {
      const captured = tx.captureOne(KEY);
      port.failWrites = true;
      const error = await rejection(
        tx.commit({
          operation: 'settings.apply',
          description: 'x',
          writes: [{ captured, value: [] }],
          afterRollback: () => Promise.reject(new Error('marker store down')),
        }),
      );
      expect(error.code).toBe('AWM-CFG-008');
      expect(sink.lines.map((line) => line.line).join('\n')).toContain(
        'A step after the settings rollback failed',
      );
    });
  });

  it('never writes outside the User/Profile scope', async () => {
    const plain = new FakeSettingsPort();
    const local = new SettingsTransaction({
      settingsPort: plain,
      backup,
      logger: createLogger(sink),
    });
    plain.set(KEY, { workspaceValue: [{ name: 'W', value: 'x' }] });
    const captured = local.captureOne(KEY);
    expect(captured.value).toBeUndefined();
    await local.commit({
      operation: 'settings.apply',
      description: 'x',
      writes: [{ captured, value: [] }],
    });
    expect(plain.writes.every((write) => write.scope === 'global')).toBe(true);
    expect(plain.inspect(KEY).workspaceValue).toEqual([{ name: 'W', value: 'x' }]);
  });
});
