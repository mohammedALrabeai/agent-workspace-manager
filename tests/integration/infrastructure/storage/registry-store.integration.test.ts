/**
 * Integration: two FileRegistryStore instances ("windows") sharing one real data root under
 * os.tmpdir(), each with its own NodeFileSystem and NodeFileLock, exactly as two VS Code windows would.
 * Nothing here touches the home folder or a real Claude configuration directory.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { RegistryDocument, RegistryMutation } from '../../../../src/domain/registry';
import { NodeFileLock, NodeFileSystem } from '../../../../src/infrastructure/fs';
import {
  FileRegistryStore,
  REGISTRY_FILE_NAME,
  REGISTRY_LOCK_FILE_NAME,
} from '../../../../src/infrastructure/storage';
import { fixedClock } from '../../../support/fakes';
import {
  T0,
  expectAwmError,
  makeAccount,
  memoryLog,
  useTempDir,
  uuidFor,
  waitFor,
} from '../../../unit/infrastructure/storage/storage-test-support';

const tmp = useTempDir('awm-int-registry-');
const openWindows: FileRegistryStore[] = [];

afterEach(() => {
  for (const window of openWindows.splice(0)) window.dispose();
});

function openWindow(dataRoot: string, pollIntervalMs = 60_000): FileRegistryStore {
  const store = new FileRegistryStore({
    fs: new NodeFileSystem(),
    lock: new NodeFileLock(),
    clock: fixedClock(T0),
    dataRoot,
    logger: memoryLog().logger,
    pollIntervalMs,
  });
  openWindows.push(store);
  return store;
}

/** Read-modify-write: appends account number <current count + 1>, so a lost update is visible. */
function increment(window: string): RegistryMutation {
  return (document) => {
    const next = document.accounts.length + 1;
    return {
      ...document,
      accounts: [...document.accounts, makeAccount(uuidFor(next), `n${next} by ${window}`)],
    };
  };
}

function isStrictlyIncreasing(values: readonly number[]): boolean {
  return values.every((value, index) => index === 0 || value > (values[index - 1] ?? value));
}

function changes(store: FileRegistryStore): RegistryDocument[] {
  const seen: RegistryDocument[] = [];
  store.onDidChange((document) => seen.push(document));
  return seen;
}

describe('FileRegistryStore across windows', () => {
  it('loses no update when two windows apply 20 interleaved increments', async () => {
    const dataRoot = path.join(tmp(), 'data');
    const a = openWindow(dataRoot);
    const b = openWindow(dataRoot);
    const pending = Array.from({ length: 20 }, (_, index) => {
      const window = index % 2 === 0 ? 'a' : 'b';
      const store = window === 'a' ? a : b;
      return store.update(increment(window)).then((document) => ({ window, document }));
    });
    const results = await Promise.all(pending);

    const revisions = results.map((result) => result.document.revision);
    expect([...revisions].sort((x, y) => x - y)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    for (const { document } of results) expect(document.accounts).toHaveLength(document.revision);
    for (const window of ['a', 'b']) {
      const own = results
        .filter((result) => result.window === window)
        .map((r) => r.document.revision);
      expect(own).toHaveLength(10);
      expect(isStrictlyIncreasing(own)).toBe(true);
    }

    const onDisk = JSON.parse(
      fs.readFileSync(path.join(dataRoot, REGISTRY_FILE_NAME), 'utf8'),
    ) as RegistryDocument;
    expect(onDisk.revision).toBe(20);
    expect(onDisk.accounts.map((account) => account.label.split(' ')[0])).toEqual(
      Array.from({ length: 20 }, (_, i) => `n${i + 1}`),
    );
    expect(fs.readdirSync(dataRoot)).toEqual([REGISTRY_FILE_NAME]);

    await a.checkForChanges();
    await b.checkForChanges();
    expect(await a.read()).toStrictEqual(onDisk);
    expect(await b.read()).toStrictEqual(onDisk);
  });

  it('propagates changes between windows by polling', async () => {
    const dataRoot = path.join(tmp(), 'data');
    const a = openWindow(dataRoot, 20);
    const b = openWindow(dataRoot, 20);
    const seenByA = changes(a);
    const seenByB = changes(b);
    await a.read();
    await b.read();

    const first = await a.update(increment('a'));
    await waitFor(() => seenByB.length === 1);
    expect(seenByB[0]).toStrictEqual(first);

    const second = await b.update(increment('b'));
    await waitFor(() => seenByA.length === 2);
    expect(seenByA.map((document) => document.revision)).toEqual([1, 2]);
    expect(seenByA[1]).toStrictEqual(second);
    expect((await a.read()).accounts.map((account) => account.label)).toEqual([
      'n1 by a',
      'n2 by b',
    ]);
  });

  it('preserves a corrupt file exactly once when two windows meet it at the same time', async () => {
    const dataRoot = path.join(tmp(), 'data');
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(path.join(dataRoot, REGISTRY_FILE_NAME), '{"schemaVersion":1,');
    const a = openWindow(dataRoot);
    const b = openWindow(dataRoot);

    const [fromA, fromB] = await Promise.all([a.read(), b.read()]);
    expect(fromA.accounts).toEqual([]);
    expect(fromB.accounts).toEqual([]);
    const copies = fs.readdirSync(dataRoot);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatch(/^registry\.corrupt-2026-12-02T12-00-00-000Z\.json$/);
    expect(fs.readFileSync(path.join(dataRoot, copies[0] ?? ''), 'utf8')).toBe(
      '{"schemaVersion":1,',
    );
    expect([a, b].filter((window) => window.lastLoadError !== undefined)).toHaveLength(1);

    const saved = await a.update(increment('a'));
    const seenByB = changes(b);
    await b.checkForChanges();
    expect(seenByB).toEqual([saved]);
  });

  it('keeps every window read-only on a newer schema and never modifies the file', async () => {
    const dataRoot = path.join(tmp(), 'data');
    const newer = JSON.stringify({ schemaVersion: 3, revision: 12 });
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(path.join(dataRoot, REGISTRY_FILE_NAME), newer);
    const a = openWindow(dataRoot);
    const b = openWindow(dataRoot);
    await Promise.all([a.read(), b.read()]);
    expect([a.readOnly, b.readOnly]).toEqual([true, true]);

    await expectAwmError(a.update(increment('a')), 'AWM-CFG-004');
    await expectAwmError(b.update(increment('b')), 'AWM-CFG-004');
    expect(fs.readFileSync(path.join(dataRoot, REGISTRY_FILE_NAME), 'utf8')).toBe(newer);
    expect(fs.readdirSync(dataRoot)).toEqual([REGISTRY_FILE_NAME]);
    expect(fs.existsSync(path.join(dataRoot, REGISTRY_LOCK_FILE_NAME))).toBe(false);
  });
});
