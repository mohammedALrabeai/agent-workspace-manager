/**
 * Integration: the file-system infrastructure (through its public index) driving realistic flows on a
 * real temp directory that mimics an extension data root and two isolated account config dirs.
 * Nothing here touches the home folder or a real Claude configuration directory.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  NodeFileLock,
  NodeFileSystem,
  type FileSystem,
  type OwnedRoots,
} from '../../../../src/infrastructure/fs';
import { isSensitiveRelativePath } from '../../../../src/shared/sensitive-files';
import {
  expectAwmError,
  readFile,
  useTempDir,
  writeFile,
} from '../../../unit/infrastructure/fs/fs-test-support';

const fsPort: FileSystem = new NodeFileSystem();
const tmp = useTempDir('awm-int-fs-');

let dataRoot: string;
let accountA: string;
let accountB: string;
let owned: OwnedRoots;

beforeEach(() => {
  dataRoot = path.join(tmp(), 'data-root');
  accountA = path.join(tmp(), 'accounts', 'work');
  accountB = path.join(tmp(), 'accounts', 'personal');
  owned = { roots: [path.join(dataRoot, 'backups'), path.join(dataRoot, 'shared')] };
  writeFile(
    path.join(accountA, 'projects', '-repo-app', 'aaaa.jsonl'),
    '{"type":"user","message":"hi"}\n',
  );
  writeFile(
    path.join(accountA, 'projects', '-repo-app', 'bbbb.jsonl'),
    '{"type":"user","message":"yo"}\n',
  );
  writeFile(path.join(accountA, 'settings.json'), '{"theme":"dark"}');
  writeFile(path.join(accountA, '.credentials.json'), '{"accessToken":"fake-test-value"}'); // secret-scan:allow (synthetic credential file proving exclusion)
  fs.mkdirSync(path.join(accountB, 'projects'), { recursive: true });
});

describe('backup round trip', () => {
  it('snapshots a config dir without sensitive files, verifies it, restores a file and prunes the backup', async () => {
    const backup = path.join(dataRoot, 'backups', '2026-12-02T10-00-00-000Z', 'files');
    const report = await fsPort.copyDir(accountA, backup, {
      filter: (relativePath) => !isSensitiveRelativePath(relativePath),
    });
    expect(report).toMatchObject({ filesCopied: 3, skipped: [] });
    expect(await fsPort.exists(path.join(backup, '.credentials.json'))).toBe(false);
    for (const rel of [
      'projects/-repo-app/aaaa.jsonl',
      'projects/-repo-app/bbbb.jsonl',
      'settings.json',
    ]) {
      expect(await fsPort.sha256File(path.join(backup, ...rel.split('/')))).toBe(
        await fsPort.sha256File(path.join(accountA, ...rel.split('/'))),
      );
    }

    await fsPort.writeTextAtomic(path.join(accountA, 'settings.json'), '{"theme":"broken"}');
    await fsPort.copyFile(
      path.join(backup, 'settings.json'),
      path.join(accountA, 'settings.json'),
      true,
    );
    expect(await fsPort.readText(path.join(accountA, 'settings.json'))).toBe('{"theme":"dark"}');

    await fsPort.removeOwned(path.dirname(backup), owned);
    expect(fs.readdirSync(path.join(dataRoot, 'backups'))).toEqual([]);
    expect(readFile(path.join(accountA, '.credentials.json'))).toContain('fake-test-value');
  });

  it('refuses to prune anything that is not inside the backups root', async () => {
    await expectAwmError(fsPort.removeOwned(accountA, owned), 'AWM-FS-004');
    await expectAwmError(fsPort.removeOwned(path.join(dataRoot, 'backups'), owned), 'AWM-FS-004');
    expect(fs.readdirSync(path.join(accountA, 'projects', '-repo-app'))).toHaveLength(2);
  });
});

describe('per-project history sharing lifecycle', () => {
  it('moves a project into a shared store, links both accounts to it and unlinks without data loss', async () => {
    const store = path.join(dataRoot, 'shared', 'store-1', '-repo-app');
    const projectA = path.join(accountA, 'projects', '-repo-app');
    const projectB = path.join(accountB, 'projects', '-repo-app');

    await fsPort.mkdirp(path.dirname(store));
    await fsPort.rename(projectA, store);
    const kindA = await fsPort.createDirectoryLink(store, projectA);
    const kindB = await fsPort.createDirectoryLink(store, projectB);
    expect(kindA).toBe(kindB);
    expect((await fsPort.lstat(projectA))?.type).toBe('symlink');
    expect(await fsPort.readLink(projectB)).toBe(store);
    expect(await fsPort.realpath(projectB)).toBe(store);

    // A session written by account B through its link lands in the shared store.
    await fsPort.writeTextAtomic(
      path.join(projectB, 'cccc.jsonl'),
      '{"type":"user","message":"from B"}\n',
    );
    expect((await fsPort.readdir(store)).map((entry) => entry.name)).toEqual([
      'aaaa.jsonl',
      'bbbb.jsonl',
      'cccc.jsonl',
    ]);
    expect(
      (await fsPort.readdir(path.join(accountA, 'projects'))).map((entry) => entry.type),
    ).toEqual(['symlink']);

    // Stop sharing: remove both links, move the store back to account A.
    await fsPort.removeLink(projectB);
    await fsPort.removeLink(projectA);
    await fsPort.rename(store, projectA);
    expect(fs.readdirSync(projectA).sort()).toEqual(['aaaa.jsonl', 'bbbb.jsonl', 'cccc.jsonl']);
    expect(await fsPort.exists(projectB)).toBe(false);
    expect(await fsPort.readRange(path.join(projectA, 'cccc.jsonl'), 0, 15)).toEqual(
      Buffer.from('{"type":"user",'),
    );
  });
});

describe('registry updates under the cross-process lock', () => {
  it('keeps every concurrent update of a JSON document', async () => {
    const registry = path.join(dataRoot, 'registry.json');
    const lockPath = path.join(dataRoot, 'registry.lock');
    await fsPort.writeTextAtomic(
      registry,
      JSON.stringify({ revision: 0, accounts: [] as string[] }),
    );

    const windows = Array.from({ length: 12 }, (_unused, index) => ({
      id: `window-${index}`,
      lock: new NodeFileLock(),
    }));
    await Promise.all(
      windows.map(({ id, lock }) =>
        lock.withLock(lockPath, async () => {
          const doc = JSON.parse(await fsPort.readText(registry)) as {
            revision: number;
            accounts: string[];
          };
          await fsPort.writeTextAtomic(
            registry,
            JSON.stringify({ revision: doc.revision + 1, accounts: [...doc.accounts, id] }),
          );
        }),
      ),
    );

    const final = JSON.parse(await fsPort.readText(registry)) as {
      revision: number;
      accounts: string[];
    };
    expect(final.revision).toBe(12);
    expect([...final.accounts].sort()).toEqual(windows.map(({ id }) => id).sort());
    expect(fs.readdirSync(dataRoot).sort()).toEqual(['registry.json']);
  });
});
