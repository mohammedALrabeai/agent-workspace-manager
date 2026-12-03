/**
 * Path traversal: ids, step params, quarantine labels/names and manifest entries must never let a caller
 * (or a tampered file in the data folder) reach outside the intended directories. Every refusal happens
 * before the file system is touched.
 */
import { createHash } from 'node:crypto';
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
  exists,
  expectAwmError,
  FaultyFileSystem,
  memoryLogger,
  readFile,
  sequentialIds,
  testClock,
  useTempDir,
  uuidOf,
  writeFile,
} from '../../unit/modules/recovery/recovery-test-support';

const tmp = useTempDir('awm-traversal-');

const HOSTILE_IDS = [
  '../../etc/passwd',
  '..\\..\\windows\\system32',
  `${uuidOf(1)}/../../outside`,
  `${uuidOf(1)}\\..\\outside`,
  `../${uuidOf(1)}`,
  '/absolute/path',
  'C:\\absolute',
  '',
  `${uuidOf(1)}\0`,
  '..',
];

function services(faulty: FaultyFileSystem): {
  backups: FileBackupService;
  manager: JournalTransactionManager;
  quarantine: Quarantine;
  dataRoot: string;
} {
  const dataRoot = path.join(tmp(), 'data');
  const logger = memoryLogger().logger;
  const quarantine = new Quarantine({
    fs: faulty,
    clock: testClock(),
    ids: sequentialIds(),
    dataRoot,
    logger,
  });
  return {
    dataRoot,
    quarantine,
    backups: new FileBackupService({
      fs: faulty,
      clock: testClock(),
      ids: sequentialIds(),
      dataRoot,
      logger,
    }),
    manager: new JournalTransactionManager({
      fs: faulty,
      clock: testClock(),
      ids: sequentialIds(),
      dataRoot,
      logger,
      handlers: createBuiltInStepHandlers({ fs: faulty, quarantine, logger }),
    }),
  };
}

describe('hostile ids', () => {
  it.each(HOSTILE_IDS)(
    'backup and journal APIs refuse %j without touching the disk',
    async (id) => {
      const faulty = new FaultyFileSystem(new NodeFileSystem());
      const { backups, manager } = services(faulty);
      await expectAwmError(backups.get(id), 'AWM-VAL-001');
      await expectAwmError(backups.verify(id), 'AWM-VAL-001');
      await expectAwmError(backups.restore(id), 'AWM-VAL-001');
      await expectAwmError(manager.rollback(id), 'AWM-VAL-001');
      await expectAwmError(manager.markResolved(id), 'AWM-VAL-001');
      expect(faulty.calls).toEqual([]);
    },
  );
});

describe('hostile step params', () => {
  const outside = (...parts: string[]): string =>
    path.join(path.parse(process.cwd()).root, 'tmp', ...parts);
  const traversal = (base: string): string => `${base}${path.sep}..${path.sep}..${path.sep}etc`;

  it.each([
    [STEP_ACTIONS.mkdir, { path: traversal(outside('a')) }],
    [STEP_ACTIONS.mkdir, { path: '../relative' }],
    [STEP_ACTIONS.move, { from: outside('a'), to: traversal(outside('b')) }],
    [STEP_ACTIONS.copyFile, { from: traversal(outside('a')), to: outside('b') }],
    [STEP_ACTIONS.copyDir, { from: outside('a'), to: 'relative/b' }],
    [STEP_ACTIONS.createLink, { target: traversal(outside('t')), link: outside('l') }],
    [STEP_ACTIONS.removeLink, { link: outside('l'), target: traversal(outside('t')) }],
    [STEP_ACTIONS.quarantine, { path: outside('p'), quarantineName: '../../../escape' }],
    [STEP_ACTIONS.quarantine, { path: outside('p'), quarantineName: 'a/b' }],
    [STEP_ACTIONS.quarantine, { path: outside('p'), quarantineName: '.meta' }],
  ])(
    '%s with %j is refused before any step runs or any journal is written',
    async (action, params) => {
      const faulty = new FaultyFileSystem(new NodeFileSystem());
      const { manager, dataRoot } = services(faulty);
      const victim = path.join(tmp(), 'victim');
      const error = await expectAwmError(
        manager.run({
          operation: 'test.traversal',
          steps: [
            {
              action: STEP_ACTIONS.mkdir,
              description: 'harmless first step',
              params: { path: victim },
            },
            { action, description: 'hostile', params },
          ],
        }),
        'AWM-VAL-001',
      );
      expect(error.details.step).toBe(1);
      expect(exists(victim)).toBe(false);
      expect(exists(path.join(dataRoot, 'journals'))).toBe(false);
      expect(faulty.calls).toEqual([]);
    },
  );
});

describe('hostile quarantine labels and locations', () => {
  it('never places or restores anything outside the quarantine root', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const { quarantine } = services(faulty);
    const file = path.join(tmp(), 'file.txt');
    writeFile(file, 'x');
    for (const label of ['../..', '../outside', 'a/../../b', '.meta', 'NUL']) {
      await expectAwmError(quarantine.moveIn(file, label), 'AWM-VAL-001');
      await expectAwmError(quarantine.moveInAs(file, 'transactions', label), 'AWM-VAL-001');
    }
    const victim = path.join(tmp(), 'victim.txt');
    writeFile(victim, 'victim');
    await expectAwmError(
      quarantine.moveBack({
        originalPath: path.join(tmp(), 'stolen.txt'),
        quarantinedPath: victim,
      }),
      'AWM-VAL-001',
    );
    expect(readFile(file)).toBe('x');
    expect(readFile(victim)).toBe('victim');
    expect(exists(path.join(tmp(), 'stolen.txt'))).toBe(false);
  });
});

describe('tampered manifests', () => {
  it('refuses a relativePath that escapes the backup folder, even with a matching hash', async () => {
    const { backups, dataRoot } = services(new FaultyFileSystem(new NodeFileSystem()));
    const source = path.join(tmp(), 'work', 'settings.json');
    writeFile(source, '{}');
    const manifest = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'm',
      paths: [source],
    });
    const secret = path.join(tmp(), 'outside-secret.txt');
    writeFile(secret, 'attacker wants this copied');
    const target = path.join(tmp(), 'work', 'exfiltrated.txt');
    const manifestPath = path.join(dataRoot, 'backups', manifest.id, 'manifest.json');
    const relative = path
      .relative(path.join(dataRoot, 'backups', manifest.id, 'files'), secret)
      .split(path.sep)
      .join('/');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        ...manifest,
        files: [
          {
            relativePath: relative,
            originalPath: target,
            sha256: createHash('sha256').update('attacker wants this copied').digest('hex'),
            sizeBytes: 'attacker wants this copied'.length,
          },
        ],
      }),
    );

    await expectAwmError(backups.get(manifest.id), 'AWM-BAK-002');
    expect((await backups.verify(manifest.id)).manifestValid).toBe(false);
    await expectAwmError(backups.restore(manifest.id), 'AWM-BAK-002');
    expect(exists(target)).toBe(false);
  });

  it('refuses entries that would write into the backups or quarantine folders', async () => {
    const { backups, dataRoot } = services(new FaultyFileSystem(new NodeFileSystem()));
    const first = path.join(tmp(), 'work', 'a.txt');
    writeFile(first, 'a');
    const victimBackup = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'v',
      paths: [first],
    });
    const attacker = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'a',
      paths: [first],
    });
    const victimManifest = path.join(dataRoot, 'backups', victimBackup.id, 'manifest.json');
    const attackerManifest = path.join(dataRoot, 'backups', attacker.id, 'manifest.json');
    fs.writeFileSync(
      attackerManifest,
      JSON.stringify({
        ...attacker,
        files: attacker.files.map((f) => ({ ...f, originalPath: victimManifest })),
        directories: [path.join(dataRoot, 'quarantine', 'planted')],
      }),
    );
    fs.rmSync(victimManifest);

    const report = await backups.restore(attacker.id, { preserveCurrent: false });

    expect(report.skipped).toEqual([victimManifest, path.join(dataRoot, 'quarantine', 'planted')]);
    expect(exists(victimManifest)).toBe(false);
    expect(exists(path.join(dataRoot, 'quarantine', 'planted'))).toBe(false);
    await expectAwmError(backups.get(victimBackup.id), 'AWM-BAK-003');
  });
});
