/**
 * Credential material (shared/sensitive-files) must never be read, copied, listed, restored or logged by
 * the backup and recovery modules - whatever the caller asks for and wherever it sits in the tree.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import { FileBackupService } from '../../../src/modules/backup';
import {
  createBuiltInStepHandlers,
  JournalTransactionManager,
  Quarantine,
  STEP_ACTIONS,
} from '../../../src/modules/recovery';
import {
  allFileContents,
  createFakeClaudeConfig,
  CREDENTIALS_MARKER,
  exists,
  expectAwmError,
  FaultyFileSystem,
  GLOBAL_CONFIG_MARKER,
  listTree,
  memoryLogger,
  NESTED_SECRET_MARKER,
  sequentialIds,
  testClock,
  useTempDir,
  writeFile,
} from '../../unit/modules/recovery/recovery-test-support';

const tmp = useTempDir('awm-sensitive-');
const SECRET = 'MARKER-SENSITIVE-CONTENT';

/** Names that must never be backed up (exact names, fragments, any case, any depth). */
const SENSITIVE_NAMES = [
  '.credentials.json',
  'credentials.json',
  '.claude.json',
  '.claude.json.lock',
  '.claude.json.backup.1733000000',
  '.env',
  '.Credentials.JSON',
  'MyOAuthState.txt',
  'access-token.txt',
  'login.keychain-db',
  'client_secret.json',
];

describe('backups never contain credential material', () => {
  it('excludes sensitive files and folders at every depth, by name and fragment, case-insensitively', async () => {
    const config = createFakeClaudeConfig(tmp());
    for (const [index, name] of SENSITIVE_NAMES.entries()) {
      writeFile(path.join(config.configDir, 'projects', `p${index}`, name), SECRET);
    }
    writeFile(path.join(config.configDir, 'deep', 'oauth-store', 'innocent.txt'), SECRET);
    const log = memoryLogger();
    const dataRoot = path.join(tmp(), 'data');
    const backups = new FileBackupService({
      fs: new NodeFileSystem(),
      clock: testClock(),
      ids: sequentialIds(),
      dataRoot,
      logger: log.logger,
    });

    const manifest = await backups.create({
      kind: 'automatic',
      operation: 'history.share',
      description: 'Pre-operation',
      paths: [config.configDir, config.credentialsFile, config.globalConfigFile],
    });

    const folder = path.join(dataRoot, 'backups', manifest.id);
    const names = listTree(folder).join('\n').toLowerCase();
    const contents = allFileContents(folder);
    for (const marker of [SECRET, CREDENTIALS_MARKER, GLOBAL_CONFIG_MARKER, NESTED_SECRET_MARKER]) {
      expect(contents).not.toContain(marker);
      expect(log.text()).not.toContain(marker);
    }
    for (const fragment of [
      'credential',
      'oauth',
      'token',
      'keychain',
      'secret',
      '.claude.json',
      '.env',
    ]) {
      expect(names).not.toContain(fragment);
    }
    const excluded =
      SENSITIVE_NAMES.length + 1 /* oauth-store */ + 4 /* fake config */ + 2; /* requested */
    expect(manifest.description).toBe(`Pre-operation (${excluded} sensitive items excluded)`);
    expect(log.text()).not.toContain(tmp());
  });

  it('never records a link whose target names credential material', async () => {
    const work = path.join(tmp(), 'work');
    const vault = path.join(tmp(), 'secrets-vault');
    fs.mkdirSync(vault, { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    fs.symlinkSync(
      vault,
      path.join(work, 'innocent-name'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    writeFile(path.join(work, 'ok.txt'), 'ok');
    const dataRoot = path.join(tmp(), 'data');
    const backups = new FileBackupService({
      fs: new NodeFileSystem(),
      clock: testClock(),
      ids: sequentialIds(),
      dataRoot,
      logger: memoryLogger().logger,
    });
    const manifest = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'm',
      paths: [work],
    });
    expect(manifest.links).toEqual([]);
    expect(
      fs.readFileSync(path.join(dataRoot, 'backups', manifest.id, 'manifest.json'), 'utf8'),
    ).not.toContain('secrets-vault');
  });

  it('refuses to restore credential material planted in a manifest', async () => {
    const work = path.join(tmp(), 'work');
    const file = path.join(work, 'notes.txt');
    writeFile(file, SECRET);
    const dataRoot = path.join(tmp(), 'data');
    const backups = new FileBackupService({
      fs: new NodeFileSystem(),
      clock: testClock(),
      ids: sequentialIds(),
      dataRoot,
      logger: memoryLogger().logger,
    });
    const manifest = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'm',
      paths: [file],
    });
    const planted = path.join(work, '.credentials.json');
    const plantedLink = path.join(work, 'link-to-vault');
    const manifestPath = path.join(dataRoot, 'backups', manifest.id, 'manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        ...manifest,
        files: manifest.files.map((f) => ({ ...f, originalPath: planted })),
        links: [
          { originalPath: plantedLink, target: path.join(work, 'oauth'), linkType: 'symlink' },
        ],
      }),
    );
    fs.mkdirSync(path.join(work, 'oauth'));

    const report = await backups.restore(manifest.id);

    expect(report.skipped).toEqual([planted, plantedLink]);
    expect(report.restoredFiles + report.restoredLinks).toBe(0);
    expect(exists(planted)).toBe(false);
    expect(exists(plantedLink)).toBe(false);
  });
});

describe('transaction steps never copy credential material', () => {
  function steps(): { manager: JournalTransactionManager; faulty: FaultyFileSystem } {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const logger = memoryLogger().logger;
    const dataRoot = path.join(tmp(), 'data');
    const quarantine = new Quarantine({
      fs: faulty,
      clock: testClock(),
      ids: sequentialIds(),
      dataRoot,
      logger,
    });
    const manager = new JournalTransactionManager({
      fs: faulty,
      clock: testClock(),
      ids: sequentialIds(),
      dataRoot,
      logger,
      handlers: createBuiltInStepHandlers({ fs: faulty, quarantine, logger }),
    });
    return { manager, faulty };
  }

  it.each(SENSITIVE_NAMES)('refuses to copy %s', async (name) => {
    const { manager, faulty } = steps();
    const source = path.join(tmp(), 'cfg', name);
    writeFile(source, SECRET);
    await expectAwmError(
      manager.run({
        operation: 'session.import',
        steps: [
          {
            action: STEP_ACTIONS.copyFile,
            description: 'copy',
            params: { from: source, to: path.join(tmp(), 'x') },
          },
        ],
      }),
      'AWM-VAL-001',
    );
    expect(faulty.callsTo('copyFile')).toEqual([]);
    expect(exists(path.join(tmp(), 'x'))).toBe(false);
  });

  it('skips nested credential material when copying a session folder', async () => {
    const { manager } = steps();
    const from = path.join(tmp(), 'session');
    writeFile(path.join(from, 'subagents', 'a.jsonl'), 'a');
    for (const name of SENSITIVE_NAMES) writeFile(path.join(from, 'tool-results', name), SECRET);
    writeFile(path.join(from, 'oauth', 'deep.txt'), SECRET);
    const to = path.join(tmp(), 'copy');

    await manager.run({
      operation: 'session.import',
      steps: [{ action: STEP_ACTIONS.copyDir, description: 'copy', params: { from, to } }],
    });

    expect(listTree(to)).toEqual(['subagents/', 'subagents/a.jsonl', 'tool-results/']);
    expect(allFileContents(to)).not.toContain(SECRET);
  });
});
