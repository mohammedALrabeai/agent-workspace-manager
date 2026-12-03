/**
 * Fault injection: a defect in the schema validator (anything other than its documented AWM-CFG-004
 * errors) must surface unchanged. It must never be mistaken for a corrupt file - which would be renamed
 * aside - nor for an invalid update.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NodeFileLock, NodeFileSystem } from '../../../../src/infrastructure/fs';
import type * as SchemaModule from '../../../../src/infrastructure/storage/registry-schema';
import { validateRegistry } from '../../../../src/infrastructure/storage/registry-schema';
import {
  FileRegistryStore,
  REGISTRY_FILE_NAME,
} from '../../../../src/infrastructure/storage/registry-store';
import { fixedClock } from '../../../support/fakes';
import { IDS, T0, fullRegistry, makeAccount, memoryLog, useTempDir } from './storage-test-support';

vi.mock('../../../../src/infrastructure/storage/registry-schema', async (importOriginal) => {
  const actual = await importOriginal<typeof SchemaModule>();
  return { ...actual, validateRegistry: vi.fn(actual.validateRegistry) };
});

const tmp = useTempDir('awm-registry-fault-');
const defect = new TypeError('validator defect');
let store: FileRegistryStore;
let dataRoot: string;
let file: string;

beforeEach(() => {
  dataRoot = path.join(tmp(), 'data');
  file = path.join(dataRoot, REGISTRY_FILE_NAME);
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(fullRegistry()));
  store = new FileRegistryStore({
    fs: new NodeFileSystem(),
    lock: new NodeFileLock(),
    clock: fixedClock(T0),
    dataRoot,
    logger: memoryLog().logger,
    pollIntervalMs: 60_000,
  });
});

afterEach(() => {
  store.dispose();
});

async function actualValidator(): Promise<typeof validateRegistry> {
  const actual = await vi.importActual<typeof SchemaModule>(
    '../../../../src/infrastructure/storage/registry-schema',
  );
  return actual.validateRegistry;
}

describe('FileRegistryStore with a defective validator', () => {
  it('propagates the defect while loading and leaves the file where it is', async () => {
    vi.mocked(validateRegistry).mockImplementationOnce(() => {
      throw defect;
    });
    await expect(store.read()).rejects.toBe(defect);
    expect(fs.readdirSync(dataRoot)).toEqual([REGISTRY_FILE_NAME]);
    expect(store.lastLoadError).toBeUndefined();
    expect((await store.read()).revision).toBe(7);
  });

  it('propagates the defect while validating an update and writes nothing', async () => {
    const before = fs.readFileSync(file, 'utf8');
    vi.mocked(validateRegistry)
      .mockImplementationOnce(await actualValidator())
      .mockImplementationOnce(() => {
        throw defect;
      });
    await expect(
      store.update((document) => ({
        ...document,
        accounts: [...document.accounts, makeAccount(IDS.unknownAccount, 'Third')],
      })),
    ).rejects.toBe(defect);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(fs.readdirSync(dataRoot)).toEqual([REGISTRY_FILE_NAME]);
  });
});
