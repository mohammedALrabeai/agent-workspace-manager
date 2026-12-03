import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { BackupManifest } from '../../../../src/domain/transactions';
import { NodeFileSystem } from '../../../../src/infrastructure/fs/node-file-system';
import type { FileSystem } from '../../../../src/infrastructure/fs/types';
import {
  FileBackupService,
  MARKERLESS_BACKUP_GRACE_MS,
  RESTORE_STAGING_DIRECTORY,
} from '../../../../src/modules/backup/backup-service';
import type { BackupRequest, RestoreGuard } from '../../../../src/modules/backup/types';
import {
  exists,
  expectAwmError,
  FaultyFileSystem,
  isSymlink,
  isWindowsHost,
  linkDirectory,
  listTree,
  memoryLogger,
  pathEndsWith,
  readFile,
  sequentialIds,
  testClock,
  useTempDir,
  uuidOf,
  writeFile,
  type TestClock,
} from '../recovery/recovery-test-support';

const tmp = useTempDir('awm-restore-');
const posixIt = it.skipIf(isWindowsHost);
const OWN_PID = 5151;
const LIVE_PID = 6161;
const DEAD_PID = 7171;
const DAY = 24 * 60 * 60 * 1000;

interface Setup {
  readonly service: FileBackupService;
  readonly dataRoot: string;
  readonly work: string;
  readonly clock: TestClock;
  readonly log: ReturnType<typeof memoryLogger>;
}

function setup(fsys: FileSystem = new NodeFileSystem(), staleMs?: number): Setup {
  const dataRoot = path.join(tmp(), 'data');
  const work = path.join(tmp(), 'work');
  fs.mkdirSync(work, { recursive: true });
  const clock = testClock();
  const log = memoryLogger();
  const service = new FileBackupService({
    fs: fsys,
    clock,
    ids: sequentialIds(),
    dataRoot,
    logger: log.logger,
    pid: OWN_PID,
    isPidAlive: (pid) => pid === LIVE_PID || pid === OWN_PID,
    ...(staleMs === undefined ? {} : { incompleteStaleAfterMs: staleMs }),
  });
  return { service, dataRoot, work, clock, log };
}

function request(paths: readonly string[], extra: Partial<BackupRequest> = {}): BackupRequest {
  return { kind: 'manual', operation: 'manual', description: 'Before change', paths, ...extra };
}

interface Tree {
  readonly root: string;
  readonly a: string;
  readonly nested: string;
  readonly empty: string;
  readonly target: string;
  readonly link: string;
}

/** root/{a.txt, sub/b.txt, empty/, link -> <work>/target} */
function makeTree(work: string): Tree {
  const root = path.join(work, 'root');
  const target = path.join(work, 'target');
  writeFile(path.join(target, 't.txt'), 'target');
  const tree: Tree = {
    root,
    a: path.join(root, 'a.txt'),
    nested: path.join(root, 'sub', 'b.txt'),
    empty: path.join(root, 'empty'),
    target,
    link: path.join(root, 'link'),
  };
  writeFile(tree.a, 'A-original');
  writeFile(tree.nested, 'B-original');
  fs.mkdirSync(tree.empty);
  linkDirectory(target, tree.link);
  return tree;
}

function restoreQuarantine(dataRoot: string, backupId: string): string {
  return path.join(dataRoot, 'quarantine', `restore-${backupId}`);
}

function quarantinedNames(dir: string): string[] {
  return exists(dir) ? fs.readdirSync(dir).filter((name) => name !== '.meta') : [];
}

async function backupTree(
  s: Setup,
  extra: Partial<BackupRequest> = {},
): Promise<[Tree, BackupManifest]> {
  const tree = makeTree(s.work);
  return [tree, await s.service.create(request([tree.root], extra))];
}

describe('restore', () => {
  it('recreates deleted files, directories (including empty ones) and links', async () => {
    const s = setup();
    const [tree, manifest] = await backupTree(s);
    fs.rmSync(tree.root, { recursive: true });

    const report = await s.service.restore(manifest.id);

    expect(report).toEqual({
      restoredFiles: 2,
      restoredLinks: 1,
      quarantined: [],
      skipped: [],
      settings: [],
    });
    expect(readFile(tree.a)).toBe('A-original');
    expect(readFile(tree.nested)).toBe('B-original');
    expect(fs.statSync(tree.empty).isDirectory()).toBe(true);
    expect(isSymlink(tree.link)).toBe(true);
    expect(readFile(path.join(tree.link, 't.txt'))).toBe('target');
  });

  it('leaves identical entries alone and returns the settings untouched', async () => {
    const s = setup();
    const settings = [
      {
        section: 'claudeCode',
        key: 'environmentVariables',
        scope: 'workspace' as const,
        value: { a: 1 },
      },
    ];
    const [, manifest] = await backupTree(s, { settings });
    const report = await s.service.restore(manifest.id);
    expect(report).toEqual({
      restoredFiles: 0,
      restoredLinks: 0,
      quarantined: [],
      skipped: [],
      settings,
    });
  });

  it('moves differing current files into the quarantine instead of overwriting them', async () => {
    const s = setup();
    const [tree, manifest] = await backupTree(s);
    writeFile(tree.a, 'A-changed-by-the-user');

    const report = await s.service.restore(manifest.id);

    expect(readFile(tree.a)).toBe('A-original');
    expect(report.restoredFiles).toBe(1);
    expect(report.quarantined).toHaveLength(1);
    const [moved] = report.quarantined;
    expect(path.dirname(moved ?? '')).toBe(restoreQuarantine(s.dataRoot, manifest.id));
    expect(readFile(moved ?? '')).toBe('A-changed-by-the-user');
  });

  it('overwrites regular files in place when preserveCurrent is false and skips other occupants', async () => {
    const s = setup();
    const [tree, manifest] = await backupTree(s);
    writeFile(tree.a, 'A-changed');
    fs.rmSync(tree.nested);
    fs.mkdirSync(tree.nested);
    writeFile(path.join(tree.nested, 'user.txt'), 'user data');

    const report = await s.service.restore(manifest.id, { preserveCurrent: false });

    expect(readFile(tree.a)).toBe('A-original');
    expect(readFile(path.join(tree.nested, 'user.txt'))).toBe('user data');
    expect(report).toMatchObject({ restoredFiles: 1, quarantined: [], skipped: [tree.nested] });
    expect(quarantinedNames(restoreQuarantine(s.dataRoot, manifest.id))).toEqual([]);
  });

  it('quarantines a directory that took the place of a file, and a file that took the place of a directory', async () => {
    const s = setup();
    const [tree, manifest] = await backupTree(s);
    fs.rmSync(tree.a);
    writeFile(path.join(tree.a, 'inside.txt'), 'dir where a file was');
    fs.rmSync(path.dirname(tree.nested), { recursive: true });
    writeFile(path.dirname(tree.nested), 'file where a dir was');

    const report = await s.service.restore(manifest.id);

    expect(readFile(tree.a)).toBe('A-original');
    expect(readFile(tree.nested)).toBe('B-original');
    expect(report.quarantined).toHaveLength(2);
    const contents = report.quarantined.map((q) =>
      fs.statSync(q).isDirectory() ? readFile(path.join(q, 'inside.txt')) : readFile(q),
    );
    expect(contents.sort()).toEqual(['dir where a file was', 'file where a dir was']);
  });

  it('never writes through a link that replaced a recorded directory', async () => {
    const s = setup();
    const [tree, manifest] = await backupTree(s);
    const outside = path.join(s.work, 'outside');
    fs.mkdirSync(path.join(outside, 'sub'), { recursive: true });
    fs.rmSync(path.dirname(tree.nested), { recursive: true });
    linkDirectory(path.join(outside, 'sub'), path.dirname(tree.nested));

    const kept = await s.service.restore(manifest.id, { preserveCurrent: false });
    expect(kept.skipped).toEqual([path.dirname(tree.nested), tree.nested]);
    expect(listTree(outside)).toEqual(['sub/']);

    const report = await s.service.restore(manifest.id);
    expect(fs.lstatSync(path.dirname(tree.nested)).isDirectory()).toBe(true);
    expect(readFile(tree.nested)).toBe('B-original');
    expect(listTree(outside)).toEqual(['sub/']);
    expect(report.quarantined).toHaveLength(1);
    expect(isSymlink(report.quarantined[0] ?? '')).toBe(true);
  });

  it('never creates (or quarantines) recorded subdirectories through a link that replaced their recorded parent', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const s = setup(faulty);
    const root = path.join(s.work, 'root');
    const sub = path.join(root, 'sub');
    writeFile(path.join(sub, 'deeper', 'c.txt'), 'C-original');
    fs.mkdirSync(path.join(sub, 'empty-child'));
    fs.mkdirSync(path.join(sub, 'occupied'));
    const manifest = await s.service.create(request([root]));
    // The user (or another tool) replaced the recorded folder "sub" by a link to an outside folder.
    const outside = path.join(s.work, 'outside');
    writeFile(path.join(outside, 'occupied'), 'outside file with a recorded directory name');
    fs.rmSync(sub, { recursive: true });
    linkDirectory(outside, sub);

    const kept = await s.service.restore(manifest.id, { preserveCurrent: false });

    expect(listTree(outside)).toEqual(['occupied']);
    expect(kept.skipped).toEqual(
      expect.arrayContaining([
        sub,
        path.join(sub, 'deeper'),
        path.join(sub, 'empty-child'),
        path.join(sub, 'deeper', 'c.txt'),
      ]),
    );

    // Same when the link cannot be moved aside (e.g. another volume): nothing is moved out of, or
    // created in, the folder behind the link.
    faulty.failOn('rename', new AwmError('AWM-FS-003', { details: { reason: 'cross-device' } }), {
      when: (args) => args[0] === sub,
    });
    const report = await s.service.restore(manifest.id);

    expect(listTree(outside)).toEqual(['occupied']);
    expect(readFile(path.join(outside, 'occupied'))).toBe(
      'outside file with a recorded directory name',
    );
    expect(report.quarantined).toEqual([]);
    expect(isSymlink(sub)).toBe(true);
  });

  it('restores only the requested paths but recreates their recorded parents', async () => {
    const s = setup();
    const [tree, manifest] = await backupTree(s);
    fs.rmSync(tree.root, { recursive: true });

    const report = await s.service.restore(manifest.id, { onlyPaths: [tree.nested] });

    expect(report.restoredFiles).toBe(1);
    expect(readFile(tree.nested)).toBe('B-original');
    expect(exists(tree.a)).toBe(false);
    expect(exists(tree.empty)).toBe(false);
    expect(exists(tree.link)).toBe(false);
  });

  it('recreates the missing parent of a requested single file', async () => {
    const s = setup();
    const file = path.join(s.work, 'cfg', 'settings.json');
    writeFile(file, '{"a":1}');
    const manifest = await s.service.create(request([file]));
    fs.rmSync(path.dirname(file), { recursive: true });
    expect(await s.service.restore(manifest.id)).toMatchObject({ restoredFiles: 1, skipped: [] });
    expect(readFile(file)).toBe('{"a":1}');
  });

  it('still restores files when a recorded directory could not be created in the first pass', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const s = setup(faulty);
    const [tree, manifest] = await backupTree(s);
    fs.rmSync(path.dirname(tree.nested), { recursive: true });
    faulty.failOn('mkdirp', new AwmError('AWM-PERM-001'), { when: pathEndsWith('root/sub') });

    const report = await s.service.restore(manifest.id);

    expect(report.skipped).toEqual([path.dirname(tree.nested)]);
    expect(readFile(tree.nested)).toBe('B-original');
  });

  it('validates the options', async () => {
    const s = setup();
    const [, manifest] = await backupTree(s);
    await expectAwmError(s.service.restore(manifest.id, null as never), 'AWM-VAL-001');
    await expectAwmError(
      s.service.restore(manifest.id, { preserveCurrent: 'yes' as never }),
      'AWM-VAL-001',
    );
    await expectAwmError(
      s.service.restore(manifest.id, { onlyPaths: 'x' as never }),
      'AWM-VAL-001',
    );
    await expectAwmError(
      s.service.restore(manifest.id, { onlyPaths: ['relative'] }),
      'AWM-VAL-001',
    );
    await expectAwmError(s.service.restore('not-an-id'), 'AWM-VAL-001');
  });

  it('refuses a tampered backup before touching anything', async () => {
    const s = setup();
    const [tree, manifest] = await backupTree(s);
    writeFile(tree.a, 'A-current');
    fs.writeFileSync(
      path.join(s.dataRoot, 'backups', manifest.id, 'files', '0', 'root', 'a.txt'),
      'evil',
    );

    const error = await expectAwmError(s.service.restore(manifest.id), 'AWM-BAK-002');

    expect(error.details).toMatchObject({ missing: 0, mismatched: 1 });
    expect(readFile(tree.a)).toBe('A-current');
    expect(exists(path.join(s.dataRoot, 'quarantine'))).toBe(false);
  });

  it('restores links: keeps a matching one, replaces a retargeted one, skips a missing target', async () => {
    const s = setup();
    const [tree, manifest] = await backupTree(s);
    const elsewhere = path.join(s.work, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.unlinkSync(tree.link);
    linkDirectory(elsewhere, tree.link);

    const report = await s.service.restore(manifest.id);
    expect(report.restoredLinks).toBe(1);
    expect(fs.realpathSync(tree.link)).toBe(fs.realpathSync(tree.target));
    expect(report.quarantined).toHaveLength(1);

    const again = await s.service.restore(manifest.id);
    expect(again).toMatchObject({ restoredLinks: 0, quarantined: [], skipped: [] });

    fs.unlinkSync(tree.link);
    fs.rmSync(tree.target, { recursive: true });
    const missingTarget = await s.service.restore(manifest.id);
    expect(missingTarget.skipped).toEqual([tree.link]);
    expect(exists(tree.link)).toBe(false);
  });

  it('replaces a file that took the place of a link, or skips it when preserveCurrent is false', async () => {
    const s = setup();
    const [tree, manifest] = await backupTree(s);
    fs.unlinkSync(tree.link);
    writeFile(tree.link, 'a file now');

    const skipped = await s.service.restore(manifest.id, { preserveCurrent: false });
    expect(skipped.skipped).toEqual([tree.link]);
    expect(readFile(tree.link)).toBe('a file now');

    const report = await s.service.restore(manifest.id);
    expect(isSymlink(tree.link)).toBe(true);
    expect(readFile(report.quarantined[0] ?? '')).toBe('a file now');
  });

  posixIt('compares relative link targets by location', async () => {
    const s = setup();
    const root = path.join(s.work, 'rel');
    fs.mkdirSync(path.join(root, 'real'), { recursive: true });
    fs.symlinkSync('real', path.join(root, 'alias'), 'dir');
    const manifest = await s.service.create(request([root]));
    fs.unlinkSync(path.join(root, 'alias'));
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'alias'), 'dir');
    expect(await s.service.restore(manifest.id)).toMatchObject({
      restoredLinks: 0,
      quarantined: [],
    });
    fs.unlinkSync(path.join(root, 'alias'));
    const report = await s.service.restore(manifest.id);
    expect(report.restoredLinks).toBe(1);
    expect(fs.realpathSync(path.join(root, 'alias'))).toBe(
      fs.realpathSync(path.join(root, 'real')),
    );
  });

  it('skips (and never overwrites) an entry whose current version cannot be quarantined', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const s = setup(faulty);
    const [tree, manifest] = await backupTree(s);
    writeFile(tree.a, 'A-current');
    faulty.failOn('rename', new AwmError('AWM-FS-003', { details: { reason: 'cross-device' } }));

    const report = await s.service.restore(manifest.id);

    expect(report.skipped).toEqual([tree.a]);
    expect(readFile(tree.a)).toBe('A-current');
    expect(s.log.text()).toContain('Could not restore a backup entry; it was skipped');
  });

  it('stages the backup content first: the current file is never away while content is copied', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const s = setup(faulty);
    const [tree, manifest] = await backupTree(s);
    writeFile(tree.a, 'A-current');
    const duringCopy: Array<string | undefined> = [];
    faulty.onCall('copyFile', () => {
      duringCopy.push(exists(tree.a) ? readFile(tree.a) : undefined);
    });

    const report = await s.service.restore(manifest.id);

    expect(duringCopy).toEqual(['A-current']);
    expect(readFile(tree.a)).toBe('A-original');
    expect(report.restoredFiles).toBe(1);
    expect(report.quarantined).toHaveLength(1);
    expect(fs.readdirSync(path.join(s.dataRoot, RESTORE_STAGING_DIRECTORY))).toEqual([]);
    expect(fs.readdirSync(path.dirname(tree.a)).filter((name) => name.includes('restore'))).toEqual(
      [],
    );
  });

  it('removes its staged copy when the current version cannot be moved aside', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const s = setup(faulty);
    const [tree, manifest] = await backupTree(s);
    writeFile(tree.a, 'A-current');
    faulty.failOn('rename', new AwmError('AWM-FS-003', { details: { reason: 'cross-device' } }));

    const report = await s.service.restore(manifest.id);

    expect(report.skipped).toEqual([tree.a]);
    expect(readFile(tree.a)).toBe('A-current');
    expect(fs.readdirSync(path.join(s.dataRoot, RESTORE_STAGING_DIRECTORY))).toEqual([]);
  });

  it('runs the restore under the guard of a covered file, and not at all when the guard refuses', async () => {
    const calls: string[] = [];
    let refuse = false;
    const guardFor = (covered: () => string): RestoreGuard => ({
      covers: (originalPath) => originalPath === covered(),
      run: async (action) => {
        if (refuse) throw new AwmError('AWM-CFG-004', { details: { reason: 'newer-schema' } });
        calls.push('enter');
        try {
          return await action();
        } finally {
          calls.push('leave');
        }
      },
    });
    let guarded = '';
    const dataRoot = path.join(tmp(), 'data');
    const work = path.join(tmp(), 'work');
    fs.mkdirSync(work, { recursive: true });
    const service = new FileBackupService({
      fs: new NodeFileSystem(),
      clock: testClock(),
      ids: sequentialIds(),
      dataRoot,
      logger: memoryLogger().logger,
      restoreGuards: [
        guardFor(() => guarded),
        guardFor(() => path.join(work, 'never-in-a-backup')),
      ],
    });
    const file = path.join(work, 'guarded.txt');
    const other = path.join(work, 'other.txt');
    writeFile(file, 'original');
    writeFile(other, 'other-original');
    const manifest = await service.create(request([file, other]));
    guarded = file;
    writeFile(file, 'changed');
    writeFile(other, 'other-changed');

    // Only the other file is selected: no guard is involved.
    await service.restore(manifest.id, { onlyPaths: [other] });
    expect(calls).toEqual([]);
    expect(readFile(other)).toBe('other-original');

    refuse = true;
    writeFile(other, 'other-changed-again');
    await expectAwmError(service.restore(manifest.id), 'AWM-CFG-004');
    expect(readFile(file)).toBe('changed');
    expect(readFile(other)).toBe('other-changed-again');

    refuse = false;
    const report = await service.restore(manifest.id);
    expect(calls).toEqual(['enter', 'leave']);
    expect(report.restoredFiles).toBe(2);
    expect(readFile(file)).toBe('original');
  });

  it('refuses entries that point into the extension folders', async () => {
    const s = setup();
    const [, manifest] = await backupTree(s);
    const intoBackups = path.join(s.dataRoot, 'backups', uuidOf(99), 'manifest.json');
    const intoQuarantine = path.join(s.dataRoot, 'quarantine', 'x', 'y');
    const file = path.join(s.dataRoot, 'backups', manifest.id, 'manifest.json');
    const raw = JSON.parse(readFile(file)) as Record<string, unknown>;
    const files = raw.files as Array<Record<string, unknown>>;
    raw.files = files.map((entry, index) =>
      index === 0 ? { ...entry, originalPath: intoBackups } : entry,
    );
    raw.directories = [...(raw.directories as string[]), path.dirname(intoQuarantine)];
    fs.writeFileSync(file, JSON.stringify(raw));

    const report = await s.service.restore(manifest.id);

    expect(report.skipped).toEqual(
      expect.arrayContaining([intoBackups, path.dirname(intoQuarantine)]),
    );
    expect(exists(intoBackups)).toBe(false);
    expect(exists(path.dirname(intoQuarantine))).toBe(false);
  });

  it('applies the case rules of the platform to onlyPaths', async () => {
    const win = setup();
    const tree = makeTree(win.work);
    const insensitive = new FileBackupService({
      fs: new NodeFileSystem(),
      clock: testClock(),
      ids: sequentialIds(10),
      dataRoot: path.join(tmp(), 'data-win'),
      logger: memoryLogger().logger,
      platform: 'win32',
    });
    const manifest = await insensitive.create(request([tree.root]));
    fs.rmSync(tree.a);
    const upper = path.join(path.dirname(tree.a), 'A.TXT');
    const report = await insensitive.restore(manifest.id, { onlyPaths: [upper] });
    expect(report.restoredFiles).toBe(1);
    expect(readFile(tree.a)).toBe('A-original');
  });
});

describe('applyRetention', () => {
  async function automatic(s: Setup, count: number, stepMs: number): Promise<BackupManifest[]> {
    const file = path.join(s.work, 'f.txt');
    writeFile(file, 'f');
    const created: BackupManifest[] = [];
    for (let i = 0; i < count; i += 1) {
      created.push(
        await s.service.create(request([file], { kind: 'automatic', operation: 'settings.apply' })),
      );
      s.clock.advance(stepMs);
    }
    return created;
  }

  it('keeps the newest automatic backups and never removes manual ones', async () => {
    const s = setup();
    const file = path.join(s.work, 'f.txt');
    writeFile(file, 'f');
    const manualOld = await s.service.create(request([file]));
    s.clock.advance(1000);
    const auto = await automatic(s, 4, 1000);

    const removed = await s.service.applyRetention({ maxAutomaticBackups: 2, maxAgeDays: 0 });

    expect([...removed].sort()).toEqual([auto[0]?.id, auto[1]?.id].sort());
    expect((await s.service.list()).map((b) => b.id)).toEqual([
      auto[3]?.id,
      auto[2]?.id,
      manualOld.id,
    ]);
    expect(await s.service.applyRetention({ maxAutomaticBackups: 2, maxAgeDays: 0 })).toEqual([]);
  });

  it('never removes protected backups (referenced by incomplete journals)', async () => {
    const s = setup();
    const auto = await automatic(s, 4, 1000);
    const protectedId = auto[0]?.id ?? '';

    const removed = await s.service.applyRetention({
      maxAutomaticBackups: 1,
      maxAgeDays: 0,
      protectedBackupIds: [protectedId],
    });

    expect([...removed].sort()).toEqual([auto[1]?.id, auto[2]?.id].sort());
    expect((await s.service.list()).map((b) => b.id)).toContain(protectedId);
    await expect(
      s.service.applyRetention({
        maxAutomaticBackups: 1,
        maxAgeDays: 0,
        protectedBackupIds: [42 as unknown as string],
      }),
    ).rejects.toMatchObject({ code: 'AWM-VAL-001' });
  });

  it('removes automatic backups older than maxAgeDays only', async () => {
    const s = setup();
    const file = path.join(s.work, 'f.txt');
    writeFile(file, 'f');
    const manual = await s.service.create(request([file]));
    const automaticRequest = request([file], { kind: 'automatic', operation: 'settings.apply' });
    const old = await s.service.create(automaticRequest);
    s.clock.advance(10 * DAY);
    const recent = await s.service.create(automaticRequest);
    s.clock.advance(DAY);

    const removed = await s.service.applyRetention({ maxAutomaticBackups: 10, maxAgeDays: 7 });

    expect(removed).toEqual([old.id]);
    expect((await s.service.list()).map((b) => b.id).sort()).toEqual([manual.id, recent.id].sort());
    expect(await s.service.applyRetention({ maxAutomaticBackups: 10, maxAgeDays: 0 })).toEqual([]);
  });

  it('removes abandoned incomplete backups but keeps live ones and corrupt ones', async () => {
    const s = setup(new NodeFileSystem(), 60 * 60 * 1000);
    const root = path.join(s.dataRoot, 'backups');
    const folder = (n: number): string => path.join(root, uuidOf(n));
    const marker = (n: number, value: unknown): void =>
      writeFile(
        path.join(folder(n), 'in-progress.json'),
        typeof value === 'string' ? value : JSON.stringify(value),
      );
    const now = '2026-12-02T12:00:00.000Z';
    const old = '2026-12-02T10:00:00.000Z';
    fs.mkdirSync(folder(201), { recursive: true }); // no marker, older than the grace period
    fs.utimesSync(
      folder(201),
      new Date('2020-01-01T00:00:00.000Z'),
      new Date('2020-01-01T00:00:00.000Z'),
    );
    fs.mkdirSync(folder(303), { recursive: true }); // no marker yet: its owner may just have created it
    marker(202, { pid: DEAD_PID, startedAt: now });
    marker(203, { pid: OWN_PID, startedAt: now }); // this process, but not active here
    marker(204, { pid: LIVE_PID, startedAt: old }); // stale
    marker(205, '{garbage');
    marker(206, { pid: 0, startedAt: now });
    marker(207, { pid: LIVE_PID, startedAt: 'not a date' });
    marker(208, { pid: String(LIVE_PID), startedAt: now });
    marker(209, [LIVE_PID]);
    marker(301, { pid: LIVE_PID, startedAt: now }); // another live process is writing it
    writeFile(path.join(folder(302), 'manifest.json'), '{corrupt'); // kept: kind unknown

    const removed = await s.service.applyRetention({ maxAutomaticBackups: 1, maxAgeDays: 0 });

    expect([...removed].sort()).toEqual([201, 202, 203, 204, 205, 206, 207, 208, 209].map(uuidOf));
    expect(fs.readdirSync(root).sort()).toEqual([uuidOf(301), uuidOf(302), uuidOf(303)]);
  });

  it('keeps a marker-less backup folder until the grace period has passed', async () => {
    const s = setup(new NodeFileSystem());
    const young = path.join(s.dataRoot, 'backups', uuidOf(401));
    fs.mkdirSync(young, { recursive: true });
    const at = (msBeforeNow: number): Date => new Date(s.clock.now().getTime() - msBeforeNow);
    fs.utimesSync(
      young,
      at(MARKERLESS_BACKUP_GRACE_MS - 1000),
      at(MARKERLESS_BACKUP_GRACE_MS - 1000),
    );
    expect(await s.service.applyRetention({ maxAutomaticBackups: 1, maxAgeDays: 0 })).toEqual([]);
    fs.utimesSync(young, at(MARKERLESS_BACKUP_GRACE_MS), at(MARKERLESS_BACKUP_GRACE_MS));
    expect(await s.service.applyRetention({ maxAutomaticBackups: 1, maxAgeDays: 0 })).toEqual([
      uuidOf(401),
    ]);
  });

  it('looks at an abandoned folder again right before removing it', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const s = setup(faulty);
    const root = path.join(s.dataRoot, 'backups');
    const first = path.join(root, uuidOf(501));
    const second = path.join(root, uuidOf(502));
    for (const folder of [first, second]) {
      fs.mkdirSync(folder, { recursive: true });
      fs.utimesSync(
        folder,
        new Date('2020-01-01T00:00:00.000Z'),
        new Date('2020-01-01T00:00:00.000Z'),
      );
    }
    // While the first folder is being removed, the owner of the second one writes its marker.
    let claimed = false;
    faulty.onCall('removeOwned', async () => {
      if (claimed) return;
      claimed = true;
      const survivor = fs.existsSync(first) ? second : first;
      writeFile(
        path.join(survivor, 'in-progress.json'),
        JSON.stringify({ pid: LIVE_PID, startedAt: s.clock.now().toISOString() }),
      );
    });
    const removed = await s.service.applyRetention({ maxAutomaticBackups: 1, maxAgeDays: 0 });
    expect(removed).toHaveLength(1);
    expect(fs.readdirSync(root)).toHaveLength(1);
    expect(fs.existsSync(path.join(root, fs.readdirSync(root)[0] ?? '', 'in-progress.json'))).toBe(
      true,
    );
  });

  it('never removes a backup this instance is still writing', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const s = setup(faulty);
    writeFile(path.join(s.work, 'f.txt'), 'f');
    let during: readonly string[] | undefined;
    faulty.onCall('copyFile', async () => {
      during = await s.service.applyRetention({ maxAutomaticBackups: 1, maxAgeDays: 0 });
    });
    const manifest = await s.service.create(request([path.join(s.work, 'f.txt')]));
    expect(during).toEqual([]);
    expect((await s.service.list()).map((b) => b.id)).toEqual([manifest.id]);
  });

  it('logs removal failures and keeps going', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const s = setup(faulty);
    const auto = await automatic(s, 3, 1000);
    faulty.failOn('removeOwned', new AwmError('AWM-PERM-001'), {
      when: pathEndsWith(auto[0]?.id ?? ''),
    });
    const removed = await s.service.applyRetention({ maxAutomaticBackups: 1, maxAgeDays: 0 });
    expect(removed).toEqual([auto[1]?.id]);
    expect(s.log.text()).toContain('Could not remove a backup during retention');
  });

  it.each([
    null,
    { maxAutomaticBackups: 0, maxAgeDays: 0 },
    { maxAutomaticBackups: 1.5, maxAgeDays: 0 },
    { maxAutomaticBackups: 3, maxAgeDays: -1 },
    { maxAutomaticBackups: 3, maxAgeDays: 0.5 },
  ])('rejects the policy %j', async (policy) => {
    const s = setup();
    await expectAwmError(s.service.applyRetention(policy as never), 'AWM-VAL-001');
  });

  it('does nothing when there is no backups folder yet', async () => {
    const s = setup();
    expect(await s.service.applyRetention({ maxAutomaticBackups: 1, maxAgeDays: 1 })).toEqual([]);
  });
});
