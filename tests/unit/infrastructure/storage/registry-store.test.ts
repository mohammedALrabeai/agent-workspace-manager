import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { AccountRecord } from '../../../../src/domain/account';
import {
  emptyRegistry,
  type RegistryDocument,
  type RegistryMutation,
} from '../../../../src/domain/registry';
import { NodeFileLock, NodeFileSystem } from '../../../../src/infrastructure/fs';
import {
  FileRegistryStore,
  REGISTRY_FILE_NAME,
  type FileLock,
} from '../../../../src/infrastructure/storage';
import { fixedClock, type FakeClock } from '../../../support/fakes';
import {
  IDS,
  T0,
  catchAwmError,
  errnoError,
  expectAwmError,
  fullRegistry,
  isWindowsHost,
  makeAccount,
  memoryLog,
  sleep,
  useTempDir,
  uuidFor,
  waitFor,
  type TestLog,
} from './storage-test-support';

const posixIt = it.skipIf(isWindowsHost);
const tmp = useTempDir('awm-registry-');
const openStores: FileRegistryStore[] = [];

afterEach(() => {
  for (const store of openStores.splice(0)) store.dispose();
});

interface Harness {
  readonly store: FileRegistryStore;
  readonly fs: NodeFileSystem;
  readonly clock: FakeClock;
  readonly log: TestLog;
  readonly dataRoot: string;
  readonly file: string;
  readonly events: RegistryDocument[];
}

interface HarnessOptions {
  readonly lock?: FileLock;
  readonly platform?: NodeJS.Platform;
  readonly pollIntervalMs?: number;
}

/** A store on a real temp data root; the poll interval is long unless a test needs polling. */
function harness(options: HarnessOptions = {}): Harness {
  const dataRoot = path.join(tmp(), 'data');
  const fsPort = new NodeFileSystem();
  const clock = fixedClock(T0);
  const log = memoryLog();
  const store = new FileRegistryStore({
    fs: fsPort,
    lock: options.lock ?? new NodeFileLock(),
    clock,
    dataRoot,
    logger: log.logger,
    pollIntervalMs: options.pollIntervalMs ?? 60_000,
    ...(options.platform === undefined ? {} : { platform: options.platform }),
  });
  openStores.push(store);
  const events: RegistryDocument[] = [];
  store.onDidChange((document) => events.push(document));
  return {
    store,
    fs: fsPort,
    clock,
    log,
    dataRoot,
    file: path.join(dataRoot, REGISTRY_FILE_NAME),
    events,
  };
}

function writeRaw(file: string, content: string | object): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function filesIn(dir: string): string[] {
  return fs.readdirSync(dir).sort();
}

function addAccount(id: string, label: string): RegistryMutation {
  return (document) => ({ ...document, accounts: [...document.accounts, makeAccount(id, label)] });
}

/** The document an external writer (another window) would have produced. */
function externalDocument(revision: number, accounts: AccountRecord[]): RegistryDocument {
  return { ...emptyRegistry(T0), revision, accounts };
}

describe('FileRegistryStore.read', () => {
  it('serves an empty registry for a missing file without creating anything, and caches it', async () => {
    const { store, dataRoot } = harness();
    const first = await store.read();
    expect(first).toStrictEqual(emptyRegistry(T0));
    expect(await store.read()).toBe(first);
    expect(fs.existsSync(dataRoot)).toBe(false);
  });

  it('loads a valid file and keeps serving the cached copy until a change is detected', async () => {
    const { store, file } = harness();
    writeRaw(file, fullRegistry());
    const first = await store.read();
    expect(first).toStrictEqual(fullRegistry());
    writeRaw(file, externalDocument(8, []));
    expect(await store.read()).toBe(first);
    await store.checkForChanges();
    expect((await store.read()).revision).toBe(8);
  });

  it('shares one load between concurrent first reads', async () => {
    const { store, fs: fsPort, file } = harness();
    writeRaw(file, fullRegistry());
    const readText = vi.spyOn(fsPort, 'readText');
    const [a, b, c] = await Promise.all([store.read(), store.read(), store.read()]);
    expect(readText).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it('hands out deeply frozen documents', async () => {
    const { store, file } = harness();
    writeRaw(file, fullRegistry());
    const document = await store.read();
    expect(() =>
      (document.accounts as AccountRecord[]).push(makeAccount(IDS.unknownAccount, 'X')),
    ).toThrow(TypeError);
    expect(() => {
      (document.preferences as { defaultAccountId?: string }).defaultAccountId = IDS.personal;
    }).toThrow(TypeError);
    expect(() => {
      (document.accounts[0]?.configDir as { path: string }).path = '/elsewhere';
    }).toThrow(TypeError);
  });

  it('accepts a file that starts with a UTF-8 byte order mark', async () => {
    const { store, file } = harness();
    writeRaw(file, `\uFEFF${JSON.stringify(fullRegistry())}`);
    expect((await store.read()).revision).toBe(7);
    expect(store.lastLoadError).toBeUndefined();
  });

  it.each([
    ['AWM-PERM-001', 'a permission error'],
    ['AWM-FS-008', 'an oversized file'],
  ] as const)('propagates %s (%s) without touching the file', async (code, _description) => {
    const { store, fs: fsPort, file, dataRoot } = harness();
    writeRaw(file, 'not json at all');
    vi.spyOn(fsPort, 'readText').mockRejectedValueOnce(new AwmError(code));
    await expectAwmError(store.read(), code);
    expect(filesIn(dataRoot)).toEqual([REGISTRY_FILE_NAME]);
    expect(fs.readFileSync(file, 'utf8')).toBe('not json at all');
    expect(store.lastLoadError).toBeUndefined();
  });

  it('retries the load after a failed read', async () => {
    const { store, fs: fsPort, file } = harness();
    writeRaw(file, fullRegistry());
    vi.spyOn(fsPort, 'readText').mockRejectedValueOnce(new AwmError('AWM-PERM-001'));
    await expectAwmError(store.read(), 'AWM-PERM-001');
    expect((await store.read()).revision).toBe(7);
  });

  it('treats a file removed between stat and read as missing', async () => {
    const { store, fs: fsPort, file } = harness();
    writeRaw(file, fullRegistry());
    vi.spyOn(fsPort, 'readText').mockRejectedValueOnce(new AwmError('AWM-FS-001'));
    expect(await store.read()).toStrictEqual(emptyRegistry(T0));
  });

  it('exposes the registry file path', () => {
    const { store, file } = harness();
    expect(store.filePath).toBe(file);
  });
});

describe('FileRegistryStore.update', () => {
  it('writes the mutation with revision + 1 and updatedAt from the clock, then caches it', async () => {
    const { store, clock, file } = harness();
    clock.advance(5_000);
    const saved = await store.update(addAccount(IDS.work, 'Work'));
    expect(saved.revision).toBe(1);
    expect(saved.updatedAt).toBe('2026-12-02T12:00:05.000Z');
    expect(saved.accounts.map((account) => account.label)).toEqual(['Work']);
    expect(readJson(file)).toStrictEqual(saved);
    expect(fs.readFileSync(file, 'utf8').endsWith('}\n')).toBe(true);
    expect(await store.read()).toBe(saved);
  });

  posixIt('creates the data root with mode 0o700 and the file with mode 0o600', async () => {
    const { store, file, dataRoot } = harness();
    await store.update(addAccount(IDS.work, 'Work'));
    expect(fs.statSync(dataRoot).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  posixIt('removes group and other permissions from an existing data root', async () => {
    const { store, dataRoot } = harness();
    fs.mkdirSync(dataRoot, { mode: 0o755 });
    fs.chmodSync(dataRoot, 0o755);
    await store.update(addAccount(IDS.work, 'Work'));
    expect(fs.statSync(dataRoot).mode & 0o777).toBe(0o700);
  });

  it('never changes data root permissions on Windows', async () => {
    const { store, fs: fsPort, dataRoot } = harness({ platform: 'win32' });
    fs.mkdirSync(dataRoot, { mode: 0o755 });
    const chmod = vi.spyOn(fsPort, 'chmod');
    const stat = vi.spyOn(fsPort, 'stat');
    await store.update(addAccount(IDS.work, 'Work'));
    expect(chmod).not.toHaveBeenCalled();
    expect(stat.mock.calls.map(([target]) => target)).not.toContain(dataRoot);
  });

  it('fires onDidChange once per write and not for the initial load', async () => {
    const { store, events } = harness();
    const saved = await store.update(addAccount(IDS.work, 'Work'));
    expect(events).toEqual([saved]);
  });

  it('re-reads the file under the lock, so changes made elsewhere are never lost', async () => {
    const { store, file, events } = harness();
    await store.read();
    writeRaw(file, externalDocument(5, [makeAccount(IDS.work, 'Work')]));
    const saved = await store.update(addAccount(IDS.personal, 'Personal'));
    expect(saved.revision).toBe(6);
    expect(saved.accounts.map((account) => account.id)).toEqual([IDS.work, IDS.personal]);
    // First the change found on disk, then this update.
    expect(events.map((document) => document.revision)).toEqual([5, 6]);
  });

  it('holds the registry lock while it re-reads, mutates and writes', async () => {
    const inner = new NodeFileLock();
    const lockPaths: string[] = [];
    let held = false;
    const lock: FileLock = {
      withLock: async (lockPath, fn, options) => {
        lockPaths.push(lockPath);
        return inner.withLock(
          lockPath,
          async () => {
            held = true;
            try {
              return await fn();
            } finally {
              held = false;
            }
          },
          options,
        );
      },
    };
    const { store, dataRoot } = harness({ lock });
    let heldDuringMutation = false;
    await store.update((document) => {
      heldDuringMutation = held;
      return addAccount(IDS.work, 'Work')(document);
    });
    expect(heldDuringMutation).toBe(true);
    expect(lockPaths).toEqual([path.join(dataRoot, 'registry.lock')]);
    expect(filesIn(dataRoot)).toEqual([REGISTRY_FILE_NAME]);
  });

  it.each([
    ['returns the same document', (document: RegistryDocument) => document],
    [
      'returns an equal copy',
      (document: RegistryDocument) => JSON.parse(JSON.stringify(document)) as RegistryDocument,
    ],
    [
      'only touches revision and updatedAt',
      (document: RegistryDocument) => ({
        ...document,
        revision: 40,
        updatedAt: '2030-01-01T00:00:00.000Z',
      }),
    ],
  ])('skips the write when the mutation %s', async (_name, mutation) => {
    const { store, file, events } = harness();
    const saved = await store.update(addAccount(IDS.work, 'Work'));
    const before = fs.readFileSync(file, 'utf8');
    const mtimeBefore = fs.statSync(file).mtimeMs;
    events.length = 0;
    const result = await store.update(mutation);
    expect(result).toBe(saved);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(fs.statSync(file).mtimeMs).toBe(mtimeBefore);
    expect(events).toEqual([]);
  });

  it('does not create a file for a no-op update of a missing registry', async () => {
    const { store, dataRoot } = harness();
    const result = await store.update((document) => document);
    expect(result.revision).toBe(0);
    expect(filesIn(dataRoot)).toEqual([]);
  });

  it('manages revision, updatedAt and schemaVersion itself', async () => {
    const { store } = harness();
    const saved = await store.update((document) => ({
      ...addAccount(IDS.work, 'Work')(document),
      revision: 99,
      updatedAt: '2030-01-01T00:00:00.000Z',
      schemaVersion: 2 as unknown as 1,
    }));
    expect(saved).toMatchObject({ schemaVersion: 1, revision: 1, updatedAt: T0 });
  });

  it('leaves the file untouched and the lock released when the mutation throws', async () => {
    const { store, file, dataRoot, events } = harness();
    const saved = await store.update(addAccount(IDS.work, 'Work'));
    const before = fs.readFileSync(file, 'utf8');
    const mtimeBefore = fs.statSync(file).mtimeMs;
    events.length = 0;
    const failure = new Error('mutation failed');
    await expect(
      store.update(() => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(fs.statSync(file).mtimeMs).toBe(mtimeBefore);
    expect(filesIn(dataRoot)).toEqual([REGISTRY_FILE_NAME]);
    expect(events).toEqual([]);
    expect(await store.read()).toBe(saved);
    expect((await store.update(addAccount(IDS.personal, 'Personal'))).revision).toBe(2);
  });

  it('rejects an invalid mutation result with AWM-VAL-001 and writes nothing', async () => {
    const { store, file } = harness();
    await store.update(addAccount(IDS.work, 'Work'));
    const before = fs.readFileSync(file, 'utf8');
    const error = await expectAwmError(
      store.update(addAccount(IDS.personal, 'x'.repeat(49))),
      'AWM-VAL-001',
    );
    expect(error.details).toMatchObject({
      reason: 'invalid-registry-update',
      field: 'accounts[1].label',
      problem: 'too-long',
    });
    expect(error.cause).toBeInstanceOf(AwmError);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it.each([
    ['undefined', undefined],
    ['a string', 'registry'],
  ])('rejects a mutation that returns %s', async (_name, value) => {
    const { store, dataRoot } = harness();
    const error = await expectAwmError(
      store.update(() => value as unknown as RegistryDocument),
      'AWM-VAL-001',
    );
    expect(error.details).toMatchObject({ field: 'accounts', problem: 'missing' });
    expect(fs.existsSync(path.join(dataRoot, REGISTRY_FILE_NAME))).toBe(false);
  });

  it('drops unknown fields from the written file and logs the warning once', async () => {
    const { store, file, log } = harness();
    const mutation: RegistryMutation = (document) =>
      ({ ...addAccount(IDS.work, 'Work')(document), scratch: 'x' }) as RegistryDocument;
    await store.update(mutation);
    expect(readJson(file)).not.toHaveProperty('scratch');
    await store.update(addAccount(IDS.personal, 'Personal'));
    const warnings = log.lines('warn').filter((line) => line.includes('scratch'));
    expect(warnings).toEqual([
      '[awm:registry] Registry validation warning {warning=scratch: unknown field dropped}',
    ]);
  });

  it('runs concurrent updates of one instance one after another', async () => {
    const { store } = harness();
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => store.update(addAccount(uuidFor(n), `Account ${n}`))),
    );
    expect(results.map((document) => document.revision)).toEqual([1, 2, 3, 4, 5]);
    expect(results[4]?.accounts.map((account) => account.label)).toEqual([
      'Account 1',
      'Account 2',
      'Account 3',
      'Account 4',
      'Account 5',
    ]);
  });

  it.each([
    ['fails with an AwmError', () => Promise.reject(new AwmError('AWM-PERM-001')), 'AWM-PERM-001'],
    ['fails unexpectedly', () => Promise.reject(new Error('stat broke')), 'unexpected'],
    ['reports no file', () => Promise.resolve(undefined), undefined],
  ])(
    'resolves when the stat after writing %s, and re-reads the file at the next check',
    async (_name, statAfterWrite, loggedCode) => {
      const { store, fs: fsPort, file, log, events } = harness();
      let written = false;
      const write = fsPort.writeTextAtomic.bind(fsPort);
      vi.spyOn(fsPort, 'writeTextAtomic').mockImplementation(async (...args) => {
        await write(...args);
        written = true;
      });
      const stat = fsPort.stat.bind(fsPort);
      vi.spyOn(fsPort, 'stat').mockImplementation(async (target) => {
        if (!written || target !== file) return stat(target);
        written = false;
        return statAfterWrite();
      });
      const saved = await store.update(addAccount(IDS.work, 'Work'));
      expect(saved.revision).toBe(1);
      const debug = log.lines('debug');
      expect(debug).toEqual(
        loggedCode === undefined
          ? []
          : [
              `[awm:registry] Could not stat the registry file after writing it {code=${loggedCode}}`,
            ],
      );
      const readText = vi.spyOn(fsPort, 'readText');
      events.length = 0;
      await store.checkForChanges();
      expect(readText).toHaveBeenCalledTimes(1);
      expect(events).toEqual([]);
      expect(await store.read()).toBe(saved);
    },
  );

  it('propagates a failed write and keeps the previous state', async () => {
    const { store, fs: fsPort, file } = harness();
    const saved = await store.update(addAccount(IDS.work, 'Work'));
    vi.spyOn(fsPort, 'writeTextAtomic').mockRejectedValueOnce(new AwmError('AWM-FS-003'));
    await expectAwmError(store.update(addAccount(IDS.personal, 'Personal')), 'AWM-FS-003');
    expect(await store.read()).toBe(saved);
    expect((readJson(file) as RegistryDocument).revision).toBe(1);
  });

  // Regression: the revision and updatedAt written were never validated, so the store could write a
  // file that every window then took for a corrupt registry, moved aside and replaced by an empty one.
  it.each([
    [
      'the revision would pass the largest safe integer',
      { ...emptyRegistry(T0), revision: Number.MAX_SAFE_INTEGER },
      undefined,
      'revision',
      'not-a-non-negative-integer',
    ],
    [
      'the clock is beyond the year 9999',
      fullRegistry(),
      '+010000-01-01T00:00:00.000Z',
      'updatedAt',
      'not-an-iso-timestamp',
    ],
  ])(
    'refuses to write a document it could not read back when %s',
    async (_name, initial, clockAt, field, problem) => {
      const { store, clock, file, dataRoot, events } = harness();
      writeRaw(file, initial);
      const before = fs.readFileSync(file, 'utf8');
      await store.read();
      if (clockAt !== undefined) clock.set(clockAt);
      const error = await expectAwmError(
        store.update(addAccount(IDS.unknownAccount, 'Third')),
        'AWM-VAL-001',
      );
      expect(error.details).toMatchObject({ reason: 'invalid-registry-update', field, problem });
      expect(fs.readFileSync(file, 'utf8')).toBe(before);
      expect(filesIn(dataRoot)).toEqual([REGISTRY_FILE_NAME]);
      expect(events).toEqual([]);
    },
  );
});

describe('FileRegistryStore: optimistic revision check', () => {
  /**
   * A lock that does not exclude the other writer, as after a takeover of a lock judged stale (its
   * holder slept past staleMs, or runs in another pid namespace where its pid looks dead).
   */
  const bypassedLock: FileLock = { withLock: async (_lockPath, fn) => fn() };

  /**
   * Makes `writer` complete an update right after `reader` read the registry file, so `reader` goes on
   * with content that is already outdated. `rounds`: how many of the reader's reads are followed by a
   * write ('every' read when the file must keep changing). Returns the writer's saved documents.
   */
  function writeAfterReads(
    reader: Harness,
    writer: Harness,
    rounds: number | 'every',
  ): RegistryDocument[] {
    const written: RegistryDocument[] = [];
    const readText = reader.fs.readText.bind(reader.fs);
    const interfere = async (...args: Parameters<NodeFileSystem['readText']>): Promise<string> => {
      const text = await readText(...args);
      const n = written.length + 1;
      written.push(await writer.store.update(addAccount(uuidFor(n), `Other ${n}`)));
      return text;
    };
    const spy = vi.spyOn(reader.fs, 'readText');
    if (rounds === 'every') spy.mockImplementation(interfere);
    else for (let round = 0; round < rounds; round += 1) spy.mockImplementationOnce(interfere);
    return written;
  }

  const setDefault: RegistryMutation = (document) => ({
    ...document,
    preferences: { defaultAccountId: IDS.work },
  });

  it('applies the mutation again when the file changed meanwhile, so no change is lost', async () => {
    const a = harness({ lock: bypassedLock });
    const b = harness({ lock: bypassedLock });
    await a.store.update(addAccount(IDS.work, 'Work'));
    const written = writeAfterReads(a, b, 1);
    let applied = 0;
    const saved = await a.store.update((document) => {
      applied += 1;
      return setDefault(document);
    });
    expect(written.map((document) => document.revision)).toEqual([2]);
    expect(applied).toBe(2);
    expect(saved.revision).toBe(3);
    expect(saved.accounts.map((account) => account.id)).toEqual([IDS.work, uuidFor(1)]);
    expect(saved.preferences).toStrictEqual({ defaultAccountId: IDS.work });
    expect(readJson(a.file)).toStrictEqual(saved);
    // Both the change found on disk and the own write were announced, in order.
    expect(a.events.map((document) => document.revision)).toEqual([1, 2, 3]);
  });

  it('gives up with AWM-CONC-001 when the file changes under every attempt, writing nothing', async () => {
    const a = harness({ lock: bypassedLock });
    const b = harness({ lock: bypassedLock });
    await a.store.update(addAccount(IDS.work, 'Work'));
    const written = writeAfterReads(a, b, 'every');
    const error = await expectAwmError(a.store.update(setDefault), 'AWM-CONC-001');
    expect(error.details.reason).toBe('changed-during-update');
    expect(written.length).toBeGreaterThan(1);
    const onDisk = readJson(a.file) as RegistryDocument;
    expect(onDisk).toStrictEqual(written.at(-1));
    expect(onDisk.preferences).toStrictEqual({});
  });

  it('never overwrites a newer-schema file that replaced the registry meanwhile', async () => {
    const a = harness({ lock: bypassedLock });
    await a.store.update(addAccount(IDS.work, 'Work'));
    const newer = JSON.stringify({ schemaVersion: 2, revision: 9 });
    const readText = a.fs.readText.bind(a.fs);
    vi.spyOn(a.fs, 'readText').mockImplementationOnce(async (...args) => {
      const text = await readText(...args);
      writeRaw(a.file, newer); // a newer extension version, in another window
      return text;
    });
    const error = await expectAwmError(a.store.update(setDefault), 'AWM-CFG-004');
    expect(error.details.reason).toBe('newer-schema');
    expect(fs.readFileSync(a.file, 'utf8')).toBe(newer);
    expect(a.store.readOnly).toBe(true);
  });
});

describe('FileRegistryStore: corrupt files', () => {
  const PRESERVED = 'registry.corrupt-2026-12-02T12-00-00-000Z.json';

  it('preserves corrupt JSON under a timestamped name and continues with an empty registry', async () => {
    const { store, file, dataRoot, log } = harness();
    writeRaw(file, '{"schemaVersion": 1, "accounts": [');
    expect(await store.read()).toStrictEqual(emptyRegistry(T0));
    expect(filesIn(dataRoot)).toEqual([PRESERVED]);
    expect(fs.readFileSync(path.join(dataRoot, PRESERVED), 'utf8')).toBe(
      '{"schemaVersion": 1, "accounts": [',
    );
    expect(store.lastLoadError?.code).toBe('AWM-CFG-004');
    expect(store.lastLoadError?.details).toStrictEqual({
      reason: 'invalid',
      problem: 'json-syntax',
      preservedAs: PRESERVED,
    });
    expect(store.readOnly).toBe(false);
    expect(log.lines('error')).toEqual([
      `[awm:registry] Registry file was corrupt or invalid; it was preserved and an empty registry is used [AWM-CFG-004] Local registry is corrupted or has an unsupported schema. {reason=invalid, problem=json-syntax, preservedAs=${PRESERVED}}`,
    ]);
    const saved = await store.update(addAccount(IDS.work, 'Work'));
    expect(saved.revision).toBe(1);
    expect(filesIn(dataRoot)).toEqual([PRESERVED, REGISTRY_FILE_NAME]);
    expect(store.lastLoadError?.details.preservedAs).toBe(PRESERVED);
  });

  it('preserves a document with invalid content and names the offending field', async () => {
    const { store, file, dataRoot } = harness();
    const invalid = {
      ...fullRegistry(),
      accounts: [{ ...fullRegistry().accounts[0], color: 42 }],
    };
    writeRaw(file, invalid);
    expect((await store.read()).accounts).toEqual([]);
    expect(filesIn(dataRoot)).toEqual([PRESERVED]);
    expect(readJson(path.join(dataRoot, PRESERVED))).toStrictEqual(invalid);
    expect(store.lastLoadError?.details).toMatchObject({
      reason: 'invalid',
      field: 'accounts[0].color',
      problem: 'not-a-string',
      preservedAs: PRESERVED,
    });
  });

  it('moves a document aside when unknown content comes together with real damage', async () => {
    const { store, file, dataRoot } = harness();
    writeRaw(file, {
      ...fullRegistry(),
      futureField: true,
      accounts: [{ ...fullRegistry().accounts[0], color: 'pink', label: 42 }],
    });
    expect((await store.read()).accounts).toEqual([]);
    expect(store.readOnly).toBe(false);
    expect(filesIn(dataRoot)).toEqual([PRESERVED]);
    expect(store.lastLoadError?.details).toMatchObject({ reason: 'invalid' });
  });

  it('preserves a corrupt file found by update() and applies the mutation to an empty registry', async () => {
    const { store, file, dataRoot } = harness();
    await store.read();
    writeRaw(file, '[]');
    const saved = await store.update(addAccount(IDS.work, 'Work'));
    expect(saved.revision).toBe(1);
    expect(saved.accounts).toHaveLength(1);
    expect(filesIn(dataRoot)).toEqual([PRESERVED, REGISTRY_FILE_NAME]);
    expect(fs.readFileSync(path.join(dataRoot, PRESERVED), 'utf8')).toBe('[]');
    expect(store.lastLoadError?.details).toMatchObject({
      field: '(document)',
      problem: 'not-an-object',
    });
  });

  it('picks the next free name when a copy with the same timestamp exists', async () => {
    const { store, file, dataRoot } = harness();
    writeRaw(path.join(dataRoot, PRESERVED), 'earlier corrupt copy');
    writeRaw(file, 'later corrupt content');
    await store.read();
    const second = 'registry.corrupt-2026-12-02T12-00-00-000Z-2.json';
    expect(filesIn(dataRoot)).toEqual([second, PRESERVED]);
    expect(fs.readFileSync(path.join(dataRoot, PRESERVED), 'utf8')).toBe('earlier corrupt copy');
    expect(fs.readFileSync(path.join(dataRoot, second), 'utf8')).toBe('later corrupt content');
    expect(store.lastLoadError?.details.preservedAs).toBe(second);
  });

  it('does not move a file that another window repaired before the lock was taken', async () => {
    const inner = new NodeFileLock();
    let file = '';
    const lock: FileLock = {
      withLock: async (lockPath, fn, options) => {
        writeRaw(file, fullRegistry());
        return inner.withLock(lockPath, fn, options);
      },
    };
    const h = harness({ lock });
    file = h.file;
    writeRaw(file, 'corrupt');
    expect((await h.store.read()).revision).toBe(7);
    expect(filesIn(h.dataRoot)).toEqual([REGISTRY_FILE_NAME]);
    expect(h.store.lastLoadError).toBeUndefined();
  });

  it('never overwrites a corrupt file that cannot be renamed aside', async () => {
    const { store, fs: fsPort, file, dataRoot } = harness();
    writeRaw(file, 'corrupt');
    vi.spyOn(fsPort, 'rename').mockRejectedValue(new AwmError('AWM-PERM-001'));
    await expectAwmError(store.read(), 'AWM-PERM-001');
    await expectAwmError(store.update(addAccount(IDS.work, 'Work')), 'AWM-PERM-001');
    expect(filesIn(dataRoot)).toEqual([REGISTRY_FILE_NAME]);
    expect(fs.readFileSync(file, 'utf8')).toBe('corrupt');
  });

  it('propagates an unexpected rename failure unchanged and keeps the corrupt file', async () => {
    const { store, fs: fsPort, file } = harness();
    writeRaw(file, 'corrupt');
    const failure = new Error('rename broke');
    vi.spyOn(fsPort, 'rename').mockRejectedValueOnce(failure);
    await expect(store.read()).rejects.toBe(failure);
    expect(fs.readFileSync(file, 'utf8')).toBe('corrupt');
    expect(store.lastLoadError).toBeUndefined();
  });

  it('treats a corrupt file that disappeared before it could be moved as missing', async () => {
    const { store, fs: fsPort, file } = harness();
    writeRaw(file, 'corrupt');
    vi.spyOn(fsPort, 'rename').mockRejectedValueOnce(new AwmError('AWM-FS-001'));
    expect(await store.read()).toStrictEqual(emptyRegistry(T0));
    expect(store.lastLoadError).toBeUndefined();
  });

  it('gives up when every name for the corrupt copy is taken', async () => {
    const { store, fs: fsPort, file } = harness();
    writeRaw(file, 'corrupt');
    const rename = vi.spyOn(fsPort, 'rename').mockRejectedValue(new AwmError('AWM-FS-010'));
    const error = await expectAwmError(store.read(), 'AWM-FS-010');
    expect(error.details.reason).toBe('corrupt-copy-names-exhausted');
    expect(rename).toHaveBeenCalledTimes(20);
    expect(fs.readFileSync(file, 'utf8')).toBe('corrupt');
  });
});

describe('FileRegistryStore: newer schema', () => {
  const NEWER = JSON.stringify({ schemaVersion: 2, revision: 3, everything: 'different' });

  it('switches to read-only mode, serves an empty registry and never writes', async () => {
    const { store, file, dataRoot, log } = harness();
    writeRaw(file, NEWER);
    expect(await store.read()).toStrictEqual(emptyRegistry(T0));
    expect(store.readOnly).toBe(true);
    expect(store.lastLoadError?.details).toStrictEqual({
      reason: 'newer-schema',
      schemaVersion: 2,
      supportedSchemaVersion: 1,
    });
    let called = false;
    const error = await expectAwmError(
      store.update((document) => {
        called = true;
        return document;
      }),
      'AWM-CFG-004',
    );
    expect(error.details.reason).toBe('newer-schema');
    expect(called).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(NEWER);
    expect(filesIn(dataRoot)).toEqual([REGISTRY_FILE_NAME]);
    expect(log.lines('warn')).toEqual([
      '[awm:registry] Registry file was written by a newer version; the registry is read-only until the extension is updated {schemaVersion=2, unknownContent=false}',
    ]);
  });

  describe('content of a newer build under the current schema version', () => {
    const withUnknownField = () => ({
      ...fullRegistry(),
      accounts: [{ ...fullRegistry().accounts[0], futureFlag: true }],
    });
    const withUnknownEnumValue = () => ({
      ...fullRegistry(),
      accounts: [{ ...fullRegistry().accounts[0], color: 'pink' }],
    });

    it.each([
      ['an unknown field', withUnknownField, { unknownFields: 1, unknownValues: 0 }],
      ['an unknown enum value', withUnknownEnumValue, { unknownFields: 0, unknownValues: 1 }],
    ])(
      'is read-only for %s: nothing is stripped, moved aside or written',
      async (_name, build, counts) => {
        const { store, file, dataRoot } = harness();
        const stored = build();
        writeRaw(file, stored);
        const before = fs.readFileSync(file, 'utf8');
        expect(await store.read()).toStrictEqual(emptyRegistry(T0));
        expect(store.readOnly).toBe(true);
        expect(store.lastLoadError?.details).toMatchObject({
          reason: 'newer-schema',
          unknownContent: true,
          schemaVersion: 1,
          ...counts,
        });
        const error = await expectAwmError(
          store.update(addAccount(IDS.work, 'Work')),
          'AWM-CFG-004',
        );
        expect(error.details.reason).toBe('newer-schema');
        expect(fs.readFileSync(file, 'utf8')).toBe(before);
        expect(filesIn(dataRoot)).toEqual([REGISTRY_FILE_NAME]);
      },
    );

    it('works again once the file holds only known content', async () => {
      const { store, file } = harness();
      writeRaw(file, withUnknownField());
      await store.read();
      writeRaw(file, fullRegistry());
      await store.checkForChanges();
      expect(store.readOnly).toBe(false);
      expect(store.lastLoadError).toBeUndefined();
      expect((await store.read()).accounts).toHaveLength(fullRegistry().accounts.length);
    });

    it('never names a value of the file in the reported problem', async () => {
      const { store, file } = harness();
      writeRaw(file, withUnknownEnumValue());
      await store.read();
      expect(JSON.stringify(store.lastLoadError?.details)).not.toContain('pink');
      expect(store.lastLoadError?.details.field).toBe('accounts[0].color');
    });
  });

  it('leaves read-only mode when the file holds a supported schema again', async () => {
    const { store, file, events } = harness();
    writeRaw(file, NEWER);
    await store.read();
    writeRaw(file, fullRegistry());
    await store.checkForChanges();
    expect(store.readOnly).toBe(false);
    expect(store.lastLoadError).toBeUndefined();
    expect(events.map((document) => document.revision)).toEqual([7]);
    expect((await store.update(addAccount(IDS.unknownAccount, 'Third'))).revision).toBe(8);
  });

  it('keeps reporting a corrupt file that replaced a newer-schema file', async () => {
    const { store, file } = harness();
    writeRaw(file, NEWER);
    await store.read();
    writeRaw(file, 'corrupt');
    await store.checkForChanges();
    expect(store.readOnly).toBe(false);
    expect(store.lastLoadError?.details).toMatchObject({
      reason: 'invalid',
      problem: 'json-syntax',
    });
  });
});

describe('FileRegistryStore.replaceExclusively', () => {
  const NEWER = JSON.stringify({ schemaVersion: 2, revision: 3, everything: 'different' });

  it('re-reads the file after the action and reports the replaced document', async () => {
    const { store, file, events } = harness();
    await store.update(addAccount(IDS.work, 'Work'));
    events.length = 0;
    const result = await store.replaceExclusively(() => {
      fs.rmSync(file);
      writeRaw(file, fullRegistry());
      return Promise.resolve('replaced');
    });
    expect(result).toBe('replaced');
    expect((await store.read()).accounts).toHaveLength(fullRegistry().accounts.length);
    expect(events).toHaveLength(1);
  });

  it('keeps every writer out until the action has finished', async () => {
    const { store, file, dataRoot } = harness();
    await store.update(addAccount(IDS.work, 'Work'));
    const other = new FileRegistryStore({
      fs: new NodeFileSystem(),
      lock: new NodeFileLock(),
      clock: fixedClock(T0),
      dataRoot,
      logger: memoryLog().logger,
      pollIntervalMs: 60_000,
    });
    openStores.push(other);
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const replacing = store.replaceExclusively(async () => {
      fs.rmSync(file); // the gap a restore opens: the file is away
      order.push('gap');
      await gate;
      writeRaw(file, fullRegistry());
      order.push('replaced');
    });
    // Another window writes while the file is away: it must wait for the lock, not create a new file.
    const writing = other
      .update(addAccount('99999999-9999-4999-8999-999999999999', 'Another window'))
      .then((saved) => {
        order.push('other-write');
        return saved;
      });
    // Wait until the gap is open (no fixed delay: the lock may take a while on a busy machine), then
    // give the other writer ample time to act if it were not held back.
    await vi.waitFor(() => expect(order).toEqual(['gap']), { timeout: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(order).toEqual(['gap']);
    expect(fs.existsSync(file)).toBe(false);
    release();
    await replacing;
    const saved = await writing;
    expect(order).toEqual(['gap', 'replaced', 'other-write']);
    // The other window's change was applied on top of the restored document, not on an empty one.
    expect(saved.accounts).toHaveLength(fullRegistry().accounts.length + 1);
  });

  it('refuses while the file belongs to a newer version and never runs the action', async () => {
    const { store, file } = harness();
    writeRaw(file, NEWER);
    let ran = false;
    const error = await expectAwmError(
      store.replaceExclusively(() => {
        ran = true;
        return Promise.resolve();
      }),
      'AWM-CFG-004',
    );
    expect(error.details.reason).toBe('newer-schema');
    expect(ran).toBe(false);
    expect(store.readOnly).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(NEWER);
  });

  it('allows replacing a damaged file and reloads even when the action fails', async () => {
    const { store, file } = harness();
    writeRaw(file, '{not json');
    await expect(
      store.replaceExclusively(() => {
        fs.rmSync(file);
        writeRaw(file, fullRegistry());
        return Promise.reject(new Error('later step failed'));
      }),
    ).rejects.toThrow('later step failed');
    expect((await store.read()).accounts).toHaveLength(fullRegistry().accounts.length);
  });
});

describe('FileRegistryStore: change detection', () => {
  it('re-reads only when the stat signature changed', async () => {
    const { store, fs: fsPort, file } = harness();
    writeRaw(file, fullRegistry());
    await store.read();
    const readText = vi.spyOn(fsPort, 'readText');
    await store.checkForChanges();
    expect(readText).not.toHaveBeenCalled();
    writeRaw(file, externalDocument(9, []));
    await store.checkForChanges();
    expect(readText).toHaveBeenCalledTimes(1);
  });

  it('fires for a change made elsewhere but not for a touch that keeps the content', async () => {
    const { store, file, events } = harness();
    writeRaw(file, fullRegistry());
    await store.read();
    const later = new Date(Date.now() + 10_000);
    fs.utimesSync(file, later, later);
    await store.checkForChanges();
    expect(events).toEqual([]);
    writeRaw(file, externalDocument(8, [makeAccount(IDS.work, 'Work')]));
    await store.checkForChanges();
    expect(events.map((document) => document.revision)).toEqual([8]);
    expect(events[0]?.accounts.map((account) => account.label)).toEqual(['Work']);
  });

  it('fires with an empty registry when the file is deleted', async () => {
    const { store, file, events } = harness();
    writeRaw(file, fullRegistry());
    await store.read();
    fs.unlinkSync(file);
    await store.checkForChanges();
    expect(events).toEqual([emptyRegistry(T0)]);
  });

  it('loads the registry on a first check without firing', async () => {
    const { store, file, events } = harness();
    writeRaw(file, fullRegistry());
    await store.checkForChanges();
    expect(events).toEqual([]);
    expect((await store.read()).revision).toBe(7);
  });

  it('logs each distinct set of validation warnings once', async () => {
    const { store, file, log } = harness();
    const dangling = { ...fullRegistry(), preferences: { defaultAccountId: IDS.unknownAccount } };
    writeRaw(file, dangling);
    await store.read();
    writeRaw(file, { ...dangling, revision: 8 });
    await store.checkForChanges();
    expect(log.lines('warn')).toEqual([
      '[awm:registry] Registry validation warning {warning=preferences.defaultAccountId: references an unknown account}',
    ]);
  });

  it('caps the number of logged warnings', async () => {
    const { store, file, log } = harness();
    const bindings = Array.from({ length: 25 }, (_, index) => ({
      ...fullRegistry().bindings[1],
      id: uuidFor(index + 1),
      workspaceKey: `/awm-fixtures/repos/${index}`,
      accountId: IDS.unknownAccount,
    }));
    writeRaw(file, { ...fullRegistry(), bindings });
    await store.read();
    const lines = log.lines('warn');
    expect(lines).toHaveLength(21);
    expect(lines[20]).toBe(
      '[awm:registry] Further registry validation warnings were not logged {count=5}',
    );
  });

  it('polls every 2000 ms unless configured otherwise', () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const store = new FileRegistryStore({
      fs: new NodeFileSystem(),
      lock: new NodeFileLock(),
      clock: fixedClock(T0),
      dataRoot: tmp(),
      logger: memoryLog().logger,
    });
    openStores.push(store);
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(setTimeoutSpy.mock.calls[0]?.[1]).toBe(2_000);
  });

  it("polls on an unref'd timer, fires for external changes and stops after dispose", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const { store, file, events } = harness({ pollIntervalMs: 15 });
    const pollTimers = setTimeoutSpy.mock.results
      .filter((_, index) => setTimeoutSpy.mock.calls[index]?.[1] === 15)
      .map((result) => result.value as NodeJS.Timeout);
    expect(pollTimers).toHaveLength(1);
    expect(pollTimers[0]?.hasRef()).toBe(false);
    await store.read();
    writeRaw(file, externalDocument(4, []));
    await waitFor(() => events.length === 1);
    expect(events[0]?.revision).toBe(4);
    store.dispose();
    writeRaw(file, externalDocument(5, []));
    await sleep(120);
    expect(events).toHaveLength(1);
  });

  // The test above passes as long as either half of dispose() works; these check each half on its own.
  it('stops polling when disposed while waiting for the next round', async () => {
    const { store, fs: fsPort } = harness({ pollIntervalMs: 10 });
    const stat = vi.spyOn(fsPort, 'stat');
    store.dispose();
    await sleep(80);
    expect(stat).not.toHaveBeenCalled();
  });

  it('fires no more events once disposed, not even for an explicit check', async () => {
    const { store, file, events } = harness();
    writeRaw(file, fullRegistry());
    await store.read();
    store.dispose();
    writeRaw(file, externalDocument(8, []));
    await store.checkForChanges();
    expect((await store.read()).revision).toBe(8);
    expect(events).toEqual([]);
  });

  it('detects a replacement that kept the size and the modification time (new inode)', async () => {
    const { store, file, events } = harness();
    const stamp = new Date('2026-01-01T00:00:00.000Z');
    writeRaw(file, fullRegistry());
    fs.utimesSync(file, stamp, stamp);
    await store.read();
    const temp = `${file}.replacement`;
    writeRaw(temp, { ...fullRegistry(), revision: 8 }); // same length: 7 -> 8
    fs.utimesSync(temp, stamp, stamp);
    expect(fs.statSync(temp).size).toBe(fs.statSync(file).size);
    fs.renameSync(temp, file);
    expect(fs.statSync(file).mtimeMs).toBe(stamp.getTime());
    await store.checkForChanges();
    expect(events.map((document) => document.revision)).toEqual([8]);
  });

  it('does not re-arm the timer when disposed while a poll is running', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const { store, fs: fsPort } = harness({ pollIntervalMs: 10 });
    await store.read();
    let release: () => void = () => undefined;
    const stat = fsPort.stat.bind(fsPort);
    const statSpy = vi.spyOn(fsPort, 'stat').mockImplementation(async (target) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return stat(target);
    });
    await waitFor(() => statSpy.mock.calls.length === 1);
    store.dispose();
    release();
    await sleep(60);
    expect(statSpy).toHaveBeenCalledTimes(1);
    expect(setTimeoutSpy.mock.calls.filter(([, ms]) => ms === 10)).toHaveLength(1);
  });

  it('logs a failing poll once per error code and recovers', async () => {
    const { store, fs: fsPort, log } = harness({ pollIntervalMs: 5 });
    await store.read();
    const stat = vi.spyOn(fsPort, 'stat').mockRejectedValue(new AwmError('AWM-PERM-001'));
    await waitFor(() => stat.mock.calls.length >= 4);
    stat.mockRejectedValue(errnoError('EIO'));
    const callsBefore = stat.mock.calls.length;
    await waitFor(() => stat.mock.calls.length >= callsBefore + 3);
    stat.mockRestore();
    await sleep(30);
    const failures = log.lines('error').filter((line) => line.includes('Could not check'));
    expect(failures).toEqual([
      '[awm:registry] Could not check the registry file for changes [AWM-PERM-001] Permission denied.',
      '[awm:registry] Could not check the registry file for changes Error (EIO): EIO: simulated',
    ]);
  });
});

describe('FileRegistryStore construction', () => {
  const base = () => ({
    fs: new NodeFileSystem(),
    lock: new NodeFileLock(),
    clock: fixedClock(T0),
    logger: memoryLog().logger,
  });

  it.each(['relative/data', '', 'data\u0000root'])('rejects the data root %j', (dataRoot) => {
    const error = catchAwmError(
      () => new FileRegistryStore({ ...base(), dataRoot }),
      'AWM-VAL-001',
    );
    expect(error.details).toStrictEqual({ field: 'dataRoot', reason: 'not-absolute' });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])(
    'rejects the poll interval %d',
    (pollIntervalMs) => {
      const error = catchAwmError(
        () => new FileRegistryStore({ ...base(), dataRoot: tmp(), pollIntervalMs }),
        'AWM-VAL-001',
      );
      expect(error.details).toStrictEqual({ field: 'pollIntervalMs', reason: 'out-of-range' });
    },
  );
});
