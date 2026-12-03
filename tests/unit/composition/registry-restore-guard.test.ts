/**
 * Restoring the registry file from a backup goes through the registry's own protection (data-safety
 * review F7): it holds the registry lock, the store sees the restored document at once, and a file
 * that belongs to a newer version of the extension is never replaced.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { registryRestoreGuard } from '../../../src/composition/registry-restore-guard';
import { AwmError } from '../../../src/core/errors';
import { NodeFileLock } from '../../../src/infrastructure/fs/file-lock';
import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import { FileRegistryStore } from '../../../src/infrastructure/storage/registry-store';
import { FileBackupService } from '../../../src/modules/backup/backup-service';
import {
  memoryLogger,
  sequentialIds,
  testClock,
  useTempDir,
} from '../modules/recovery/recovery-test-support';
import { fullRegistry } from '../infrastructure/storage/storage-test-support';

const tmp = useTempDir('awm-registry-restore-');
const stores: FileRegistryStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.dispose();
});

function setup() {
  const dataRoot = path.join(tmp(), 'data');
  const fsPort = new NodeFileSystem();
  const clock = testClock();
  const registry = new FileRegistryStore({
    fs: fsPort,
    lock: new NodeFileLock(),
    clock,
    dataRoot,
    logger: memoryLogger().logger,
    pollIntervalMs: 60_000,
  });
  stores.push(registry);
  const backup = new FileBackupService({
    fs: fsPort,
    clock,
    ids: sequentialIds(),
    dataRoot,
    logger: memoryLogger().logger,
    restoreGuards: [registryRestoreGuard(registry, process.platform)],
  });
  return { dataRoot, registry, backup };
}

function writeRegistry(file: string, content: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

describe('registryRestoreGuard', () => {
  it('covers the registry file only', () => {
    const { registry, dataRoot } = setup();
    const guard = registryRestoreGuard(registry, process.platform);
    expect(guard.covers(registry.filePath)).toBe(true);
    expect(guard.covers(path.join(dataRoot, 'other.json'))).toBe(false);
  });

  it('restores the registry under the lock and the store serves the restored document', async () => {
    const { registry, backup } = setup();
    writeRegistry(registry.filePath, fullRegistry());
    const accounts = (await registry.read()).accounts.length;
    const manifest = await backup.create({
      kind: 'manual',
      operation: 'manual',
      description: 'Before cleanup',
      paths: [registry.filePath],
    });
    await registry.update((document) => ({ ...document, accounts: [] }));
    expect((await registry.read()).accounts).toEqual([]);

    const changes: number[] = [];
    registry.onDidChange((document) => changes.push(document.accounts.length));
    const report = await backup.restore(manifest.id);

    expect(report.restoredFiles).toBe(1);
    expect(report.quarantined).toHaveLength(1);
    expect((await registry.read()).accounts).toHaveLength(accounts);
    expect(changes).toEqual([accounts]);
  });

  it('never replaces a registry file that belongs to a newer version of the extension', async () => {
    const { registry, backup } = setup();
    writeRegistry(registry.filePath, fullRegistry());
    await registry.read();
    const manifest = await backup.create({
      kind: 'manual',
      operation: 'manual',
      description: 'Old version',
      paths: [registry.filePath],
    });
    const newer = JSON.stringify({ schemaVersion: 2, revision: 9, future: true });
    writeRegistry(registry.filePath, newer);
    await registry.checkForChanges();
    expect(registry.readOnly).toBe(true);

    const error: unknown = await backup.restore(manifest.id).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AwmError);
    expect((error as AwmError).code).toBe('AWM-CFG-004');
    expect(fs.readFileSync(registry.filePath, 'utf8')).toBe(newer);
  });
});
