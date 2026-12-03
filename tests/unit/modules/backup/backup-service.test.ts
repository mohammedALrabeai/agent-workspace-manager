import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { BackupManifest } from '../../../../src/domain/transactions';
import { NodeFileSystem } from '../../../../src/infrastructure/fs/node-file-system';
import type { FileSystem } from '../../../../src/infrastructure/fs/types';
import {
  DEFAULT_INCOMPLETE_BACKUP_STALE_MS,
  DEFAULT_MAX_BACKUP_BYTES,
  FileBackupService,
} from '../../../../src/modules/backup/backup-service';
import type { BackupRequest } from '../../../../src/modules/backup/types';
import type { IdGenerator } from '../../../../src/shared/clock';
import {
  exists,
  expectAwmError,
  FaultyFileSystem,
  isWindowsHost,
  linkDirectory,
  listTree,
  memoryLogger,
  pathEndsWith,
  readFile,
  scriptedIds,
  sequentialIds,
  testClock,
  useTempDir,
  uuidOf,
  writeFile,
  type TestClock,
} from '../recovery/recovery-test-support';

const tmp = useTempDir('awm-backup-');
const posixIt = it.skipIf(isWindowsHost);
const OWN_PID = 5151;
const LIVE_PID = 6161;

interface Options {
  readonly fs?: FileSystem;
  readonly ids?: IdGenerator;
  readonly clock?: TestClock;
  readonly platform?: NodeJS.Platform;
  readonly staleMs?: number;
}

interface Setup {
  readonly service: FileBackupService;
  readonly dataRoot: string;
  readonly work: string;
  readonly clock: TestClock;
  readonly log: ReturnType<typeof memoryLogger>;
}

function setup(options: Options = {}): Setup {
  const dataRoot = path.join(tmp(), 'data');
  const work = path.join(tmp(), 'work');
  fs.mkdirSync(work, { recursive: true });
  const clock = options.clock ?? testClock();
  const log = memoryLogger();
  const service = new FileBackupService({
    fs: options.fs ?? new NodeFileSystem(),
    clock,
    ids: options.ids ?? sequentialIds(),
    dataRoot,
    logger: log.logger,
    pid: OWN_PID,
    isPidAlive: (pid) => pid === LIVE_PID || pid === OWN_PID,
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.staleMs ? { incompleteStaleAfterMs: options.staleMs } : {}),
  });
  return { service, dataRoot, work, clock, log };
}

function request(paths: readonly string[], extra: Partial<BackupRequest> = {}): BackupRequest {
  return { kind: 'manual', operation: 'manual', description: 'Test backup', paths, ...extra };
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function backupFolders(dataRoot: string): string[] {
  const root = path.join(dataRoot, 'backups');
  return exists(root) ? fs.readdirSync(root).sort() : [];
}

function manifestFile(dataRoot: string, id: string): string {
  return path.join(dataRoot, 'backups', id, 'manifest.json');
}

function rewriteManifest(
  dataRoot: string,
  id: string,
  mutate: (m: Record<string, unknown>) => unknown,
): void {
  const file = manifestFile(dataRoot, id);
  const manifest = JSON.parse(readFile(file)) as Record<string, unknown>;
  fs.writeFileSync(file, JSON.stringify(mutate(manifest)));
}

describe('construction', () => {
  it('validates dependencies and exposes the backups root', () => {
    const base = {
      fs: new NodeFileSystem(),
      clock: testClock(),
      ids: sequentialIds(),
      logger: memoryLogger().logger,
    };
    expect(() => new FileBackupService({ ...base, dataRoot: 'relative' })).toThrow(AwmError);
    expect(() => new FileBackupService({ ...base, dataRoot: tmp(), pid: -1 })).toThrow(AwmError);
    expect(
      () => new FileBackupService({ ...base, dataRoot: tmp(), incompleteStaleAfterMs: 0 }),
    ).toThrow(AwmError);
    expect(new FileBackupService({ ...base, dataRoot: tmp() }).rootPath).toBe(
      path.join(tmp(), 'backups'),
    );
    expect(DEFAULT_MAX_BACKUP_BYTES).toBe(2 * 1024 * 1024 * 1024);
    expect(DEFAULT_INCOMPLETE_BACKUP_STALE_MS).toBe(24 * 60 * 60 * 1000);
  });
});

describe('create', () => {
  it('copies a directory tree, hashes every file and writes the manifest last', async () => {
    const { service, dataRoot, work } = setup();
    const root = path.join(work, 'config');
    writeFile(path.join(root, 'a.txt'), 'alpha');
    writeFile(path.join(root, 'nested', 'b.txt'), 'beta');
    fs.mkdirSync(path.join(root, 'empty'));

    const manifest = await service.create(
      request([root], {
        kind: 'automatic',
        operation: 'history.share',
        transactionId: uuidOf(77),
        settings: [
          {
            section: 'claudeCode',
            key: 'environmentVariables',
            scope: 'global',
            value: [{ name: 'X', value: '1' }],
          },
        ],
      }),
    );

    expect(manifest).toMatchObject({
      schemaVersion: 1,
      id: uuidOf(1),
      kind: 'automatic',
      operation: 'history.share',
      createdAt: '2026-12-02T12:00:00.000Z',
      description: 'Test backup',
      transactionId: uuidOf(77),
      links: [],
    });
    expect(manifest.files).toEqual([
      {
        relativePath: '0/config/a.txt',
        originalPath: path.join(root, 'a.txt'),
        sha256: sha256('alpha'),
        sizeBytes: 5,
        mode: expect.any(Number),
      },
      {
        relativePath: '0/config/nested/b.txt',
        originalPath: path.join(root, 'nested', 'b.txt'),
        sha256: sha256('beta'),
        sizeBytes: 4,
        mode: expect.any(Number),
      },
    ]);
    expect(manifest.directories).toEqual([
      root,
      path.join(root, 'empty'),
      path.join(root, 'nested'),
    ]);
    expect(manifest.settings[0]?.value).toEqual([{ name: 'X', value: '1' }]);
    const folder = path.join(dataRoot, 'backups', uuidOf(1));
    expect(listTree(folder)).toEqual([
      'files/',
      'files/0/',
      'files/0/config/',
      'files/0/config/a.txt',
      'files/0/config/nested/',
      'files/0/config/nested/b.txt',
      'manifest.json',
    ]);
    expect(JSON.parse(readFile(manifestFile(dataRoot, uuidOf(1))))).toEqual(manifest);
    expect(await service.get(manifest.id)).toEqual(manifest);
  });

  it('falls back to lexical paths when nothing can be canonicalized', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const { service, work } = setup({ fs: faulty });
    writeFile(path.join(work, 'a.txt'), 'a');
    faulty.failOn('realpath', new AwmError('AWM-PERM-001'), { times: Number.POSITIVE_INFINITY });
    const manifest = await service.create(request([path.join(work, 'a.txt')]));
    expect(manifest.files.map((f) => f.relativePath)).toEqual(['0/a.txt']);
    expect(faulty.callsTo('realpath').length).toBeGreaterThan(2);
  });

  posixIt('uses private folders and keeps file modes', async () => {
    const { service, dataRoot, work } = setup();
    const file = path.join(work, 'dir', 'shared.txt');
    writeFile(file, 'x');
    fs.chmodSync(file, 0o640);
    const manifest = await service.create(request([path.dirname(file)]));
    const folder = path.join(dataRoot, 'backups', manifest.id);
    for (const dir of [
      path.join(dataRoot, 'backups'),
      folder,
      path.join(folder, 'files'),
      path.join(folder, 'files', '0', 'dir'),
    ]) {
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    }
    expect(fs.statSync(path.join(folder, 'files', '0', 'dir', 'shared.txt')).mode & 0o777).toBe(
      0o640,
    );
    expect(fs.statSync(manifestFile(dataRoot, manifest.id)).mode & 0o777).toBe(0o600);
    expect(manifest.files[0]?.mode).toBe(0o640);
  });

  it('backs up single files and skips requested paths that do not exist', async () => {
    const { service, work, log } = setup();
    const file = path.join(work, 'settings.json');
    writeFile(file, '{}');
    const manifest = await service.create(request([file, path.join(work, 'missing')]));
    expect(manifest.files.map((f) => f.relativePath)).toEqual(['0/settings.json']);
    expect(manifest.directories).toEqual([]);
    expect(log.text()).toContain('does not exist');
  });

  it('records links (requested or nested) with their raw target and never follows them', async () => {
    const { service, dataRoot, work } = setup();
    const outside = path.join(work, 'outside');
    writeFile(path.join(outside, 'secret.txt'), 'outside content');
    const root = path.join(work, 'root');
    writeFile(path.join(root, 'keep.txt'), 'keep');
    linkDirectory(outside, path.join(root, 'nested-link'));
    const requestedLink = path.join(work, 'requested-link');
    linkDirectory(outside, requestedLink);

    const manifest = await service.create(request([root, requestedLink]));

    expect(manifest.links.map((l) => [l.originalPath, l.linkType])).toEqual([
      [path.join(root, 'nested-link'), 'symlink'],
      [requestedLink, 'symlink'],
    ]);
    for (const link of manifest.links) {
      expect(path.resolve(path.dirname(link.originalPath), link.target)).toBe(outside);
    }
    expect(manifest.files.map((f) => f.relativePath)).toEqual(['0/root/keep.txt']);
    expect(listTree(path.join(dataRoot, 'backups', manifest.id, 'files')).join('\n')).not.toContain(
      'secret',
    );
  });

  posixIt('records relative link targets verbatim', async () => {
    const { service, work } = setup();
    const root = path.join(work, 'root');
    fs.mkdirSync(path.join(root, 'real'), { recursive: true });
    fs.symlinkSync('real', path.join(root, 'alias'), 'dir');
    const manifest = await service.create(request([root]));
    expect(manifest.links).toEqual([
      { originalPath: path.join(root, 'alias'), target: 'real', linkType: 'symlink' },
    ]);
  });

  it('skips entries that are neither files, directories nor links', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const { service, work, log } = setup({ fs: faulty });
    const root = path.join(work, 'root');
    writeFile(path.join(root, 'a.txt'), 'a');
    const real = faulty.readdir.bind(faulty);
    faulty.readdir = async (p: string) => [
      ...(await real(p)),
      { name: 'socket', type: 'other' as const },
    ];
    const manifest = await service.create(request([root]));
    expect(manifest.files.map((f) => f.relativePath)).toEqual(['0/root/a.txt']);
    expect(log.text()).toContain('not a regular file or link');
  });

  it('handles entries that change between listing and copying', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const { service, work } = setup({ fs: faulty });
    const root = path.join(work, 'root');
    writeFile(path.join(root, 'becomes-link.txt'), 'x');
    writeFile(path.join(root, 'vanishes.txt'), 'y');
    writeFile(path.join(root, 'becomes-dir.txt'), 'z');
    const target = path.join(work, 'target');
    fs.mkdirSync(target);
    faulty.onCall(
      'lstat',
      () => {
        fs.rmSync(path.join(root, 'becomes-link.txt'));
        linkDirectory(target, path.join(root, 'becomes-link.txt'));
      },
      { when: pathEndsWith('root/becomes-link.txt') },
    );
    faulty.onCall('lstat', () => fs.rmSync(path.join(root, 'vanishes.txt')), {
      when: pathEndsWith('root/vanishes.txt'),
    });
    faulty.onCall(
      'lstat',
      () => {
        fs.rmSync(path.join(root, 'becomes-dir.txt'));
        fs.mkdirSync(path.join(root, 'becomes-dir.txt'));
      },
      { when: pathEndsWith('root/becomes-dir.txt') },
    );

    const manifest = await service.create(request([root]));

    expect(manifest.files).toEqual([]);
    expect(manifest.links.map((l) => l.originalPath)).toEqual([
      path.join(root, 'becomes-link.txt'),
    ]);
  });

  it('excludes sensitive names on every segment and records only their number', async () => {
    const { service, dataRoot, work } = setup();
    const root = path.join(work, 'config');
    writeFile(path.join(root, 'ok.txt'), 'ok');
    writeFile(path.join(root, '.credentials.json'), 'never');
    writeFile(path.join(root, 'oauth', 'inner.txt'), 'never');
    writeFile(path.join(root, 'projects', 'p', 'token-cache.json'), 'never');
    const direct = path.join(work, '.claude.json');
    writeFile(direct, 'never');

    const manifest = await service.create(request([root, direct]));

    expect(manifest.description).toBe('Test backup (4 sensitive items excluded)');
    expect(manifest.files.map((f) => f.relativePath)).toEqual(['0/config/ok.txt']);
    const serialized = readFile(manifestFile(dataRoot, manifest.id));
    for (const name of ['.credentials.json', 'oauth', 'token-cache', '.claude.json']) {
      expect(serialized).not.toContain(name);
    }
  });

  it('uses the singular in the exclusion note', async () => {
    const { service, work } = setup();
    writeFile(path.join(work, 'd', '.env'), 'X=1');
    writeFile(path.join(work, 'd', 'a.txt'), 'a');
    const manifest = await service.create(request([path.join(work, 'd')]));
    expect(manifest.description).toBe('Test backup (1 sensitive item excluded)');
  });

  it.each<[string, (work: string) => unknown]>([
    ['request', () => null],
    ['kind', (w) => request([w], { kind: 'weekly' as never })],
    ['operation', (w) => request([w], { operation: 'two words' })],
    ['description', (w) => request([w], { description: 7 as never })],
    ['description', (w) => request([w], { description: 'x'.repeat(1001) })],
    ['paths', () => ({ ...request([]), paths: 'nope' })],
    ['paths', () => request(['relative/path'])],
    ['paths', (w) => request([`${w}${path.sep}..${path.sep}x`])],
    ['paths', (w) => request([path.parse(w).root])],
    ['transactionId', (w) => request([w], { transactionId: 'nope' })],
    ['maxTotalBytes', (w) => request([w], { maxTotalBytes: 0 })],
    ['maxTotalBytes', (w) => request([w], { maxTotalBytes: 1.5 })],
    ['settings', (w) => request([w], { settings: 'nope' as never })],
    [
      'settings',
      (w) =>
        request([w], { settings: [{ section: 's', key: 'k', scope: 'user' as never, value: 1 }] }),
    ],
    [
      'settings',
      (w) => request([w], { settings: [{ section: 's', key: 'k', scope: 'global', value: 10n }] }),
    ],
  ])('rejects an invalid %s before writing anything', async (field, build) => {
    const { service, dataRoot, work } = setup();
    const error = await expectAwmError(service.create(build(work) as BackupRequest), 'AWM-VAL-001');
    expect(error.details.field).toBe(field);
    expect(backupFolders(dataRoot)).toEqual([]);
  });

  it('refuses paths that overlap the backups folder or the quarantine, including through links', async () => {
    const { service, dataRoot, work } = setup();
    fs.mkdirSync(path.join(dataRoot, 'backups'), { recursive: true });
    linkDirectory(dataRoot, path.join(work, 'alias'));
    const quarantined = path.join(dataRoot, 'quarantine', 'x.txt');
    writeFile(quarantined, 'q');
    for (const [requested, reason] of [
      [dataRoot, 'overlaps-backups-root'],
      [path.join(dataRoot, 'backups'), 'overlaps-backups-root'],
      [path.join(dataRoot, 'backups', 'x'), 'overlaps-backups-root'],
      [path.join(work, 'alias', 'backups', 'y'), 'overlaps-backups-root'],
      [quarantined, 'overlaps-quarantine-root'],
      [path.join(work, 'alias', 'quarantine'), 'overlaps-quarantine-root'],
    ] as const) {
      const error = await expectAwmError(service.create(request([requested])), 'AWM-VAL-001');
      expect(error.details.reason).toBe(reason);
    }
    expect(backupFolders(dataRoot)).toEqual([]);
    const registry = path.join(dataRoot, 'registry.json');
    writeFile(registry, '{}');
    await expect(service.create(request([registry]))).resolves.toMatchObject({ id: uuidOf(1) });
  });

  it('aborts above maxTotalBytes and removes the partial backup', async () => {
    const { service, dataRoot, work } = setup();
    writeFile(path.join(work, 'd', 'a.txt'), '12345');
    writeFile(path.join(work, 'd', 'b.txt'), '1234567890');
    const error = await expectAwmError(
      service.create(request([path.join(work, 'd')], { maxTotalBytes: 12 })),
      'AWM-BAK-001',
    );
    expect(error.details).toMatchObject({ reason: 'size-limit', maxTotalBytes: 12 });
    expect(backupFolders(dataRoot)).toEqual([]);
  });

  it('notices a file that grew while it was copied', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const { service, dataRoot, work } = setup({ fs: faulty });
    const file = path.join(work, 'growing.log');
    writeFile(file, '12345');
    faulty.onCall('copyFile', () => fs.appendFileSync(file, '67890'));
    const error = await expectAwmError(
      service.create(request([file], { maxTotalBytes: 8 })),
      'AWM-BAK-001',
    );
    expect(error.details.reason).toBe('size-limit');
    expect(backupFolders(dataRoot)).toEqual([]);
  });

  it.each<[string, (faulty: FaultyFileSystem) => void, string]>([
    ['copy', (f) => f.failOn('copyFile', new AwmError('AWM-PERM-001')), 'AWM-PERM-001'],
    [
      'manifest write',
      (f) =>
        f.failOn('writeTextAtomic', new AwmError('AWM-FS-003'), {
          when: pathEndsWith('manifest.json'),
        }),
      'AWM-FS-003',
    ],
    [
      'marker write',
      (f) =>
        f.failOn('writeTextAtomic', new AwmError('AWM-FS-003'), {
          when: pathEndsWith('in-progress.json'),
        }),
      'AWM-FS-003',
    ],
    ['root creation', (f) => f.failOn('mkdirp', new AwmError('AWM-PERM-001')), 'AWM-PERM-001'],
    ['hashing', (f) => f.failOn('sha256File', new Error('io error')), 'AWM-INT-001'],
  ])(
    'wraps a %s failure in AWM-BAK-001 and leaves no partial backup',
    async (_name, inject, code) => {
      const faulty = new FaultyFileSystem(new NodeFileSystem());
      const { service, dataRoot, work } = setup({ fs: faulty });
      writeFile(path.join(work, 'd', 'a.txt'), 'a');
      inject(faulty);
      const error = await expectAwmError(
        service.create(request([path.join(work, 'd')])),
        'AWM-BAK-001',
      );
      expect(error.details).toMatchObject({ reason: 'snapshot-failed', code });
      const leftovers = backupFolders(dataRoot);
      expect(leftovers).toEqual([]);
    },
  );

  it('reports a copy that disappeared before it could be hashed', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const { service, dataRoot, work } = setup({ fs: faulty });
    writeFile(path.join(work, 'd', 'a.txt'), 'a');
    faulty.onCall('lstat', (args) => fs.rmSync(String(args[0])), {
      when: (args) => String(args[0]).includes(`${path.sep}files${path.sep}`),
    });
    const error = await expectAwmError(
      service.create(request([path.join(work, 'd')])),
      'AWM-BAK-001',
    );
    expect(error.details.code).toBe('AWM-FS-003');
    expect(backupFolders(dataRoot)).toEqual([]);
  });

  it('logs when the partial backup cannot be removed (retention removes it later)', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const { service, dataRoot, work, log } = setup({ fs: faulty });
    writeFile(path.join(work, 'd', 'a.txt'), 'a');
    faulty.failOn('copyFile', new AwmError('AWM-PERM-001'));
    faulty.failOn('removeOwned', new AwmError('AWM-FS-003'));
    await expectAwmError(service.create(request([path.join(work, 'd')])), 'AWM-BAK-001');
    expect(log.text()).toContain('Could not remove a partial backup');
    expect(backupFolders(dataRoot)).toEqual([uuidOf(1)]);
    expect(await service.list()).toEqual([]);
    expect(await service.applyRetention({ maxAutomaticBackups: 5, maxAgeDays: 0 })).toEqual([
      uuidOf(1),
    ]);
  });

  it('never reuses an existing backup folder', async () => {
    const { service, dataRoot, work } = setup({ ids: scriptedIds(uuidOf(9)) });
    writeFile(path.join(work, 'a.txt'), 'a');
    const first = await service.create(request([path.join(work, 'a.txt')]));
    const error = await expectAwmError(
      service.create(request([path.join(work, 'a.txt')])),
      'AWM-BAK-001',
    );
    expect(error.details.reason).toBe('id-collision');
    expect(JSON.parse(readFile(manifestFile(dataRoot, first.id)))).toEqual(first);
  });

  it('reports a misbehaving id generator', async () => {
    const { service, work } = setup({ ids: scriptedIds('../../escape') });
    writeFile(path.join(work, 'a.txt'), 'a');
    const error = await expectAwmError(
      service.create(request([path.join(work, 'a.txt')])),
      'AWM-BAK-001',
    );
    expect(error.details.code).toBe('AWM-INT-001');
  });

  it('keeps a complete backup when only the in-progress marker cannot be removed', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const { service, work, log } = setup({ fs: faulty });
    writeFile(path.join(work, 'a.txt'), 'a');
    faulty.failOn('removeOwned', new AwmError('AWM-FS-003'), {
      when: pathEndsWith('in-progress.json'),
    });
    const manifest = await service.create(request([path.join(work, 'a.txt')]));
    expect(log.text()).toContain('Could not remove the in-progress marker');
    expect((await service.list()).map((s) => s.id)).toEqual([manifest.id]);
    expect(await service.applyRetention({ maxAutomaticBackups: 5, maxAgeDays: 0 })).toEqual([]);
  });
});

describe('list / get / verify', () => {
  async function twoBackups(s: Setup): Promise<[BackupManifest, BackupManifest]> {
    writeFile(path.join(s.work, 'a.txt'), 'aaa');
    writeFile(path.join(s.work, 'b.txt'), 'bb');
    const first = await s.service.create(
      request([path.join(s.work, 'a.txt'), path.join(s.work, 'b.txt')]),
    );
    s.clock.advance(60_000);
    const second = await s.service.create(
      request([path.join(s.work, 'a.txt')], { kind: 'automatic', operation: 'settings.apply' }),
    );
    return [first, second];
  }

  it('lists complete backups newest first with their totals', async () => {
    const s = setup();
    expect(await s.service.list()).toEqual([]);
    const [first, second] = await twoBackups(s);
    fs.mkdirSync(path.join(s.dataRoot, 'backups', uuidOf(50)));
    fs.mkdirSync(path.join(s.dataRoot, 'backups', 'not-a-backup'));
    writeFile(path.join(s.dataRoot, 'backups', 'stray.txt'), 'x');
    expect(await s.service.list()).toEqual([
      {
        id: second.id,
        kind: 'automatic',
        operation: 'settings.apply',
        description: 'Test backup',
        createdAt: '2026-12-02T12:01:00.000Z',
        fileCount: 1,
        totalBytes: 3,
      },
      {
        id: first.id,
        kind: 'manual',
        operation: 'manual',
        description: 'Test backup',
        createdAt: '2026-12-02T12:00:00.000Z',
        fileCount: 2,
        totalBytes: 5,
      },
    ]);
  });

  it('orders backups created at the same instant by id', async () => {
    const s = setup();
    writeFile(path.join(s.work, 'a.txt'), 'a');
    await s.service.create(request([path.join(s.work, 'a.txt')]));
    await s.service.create(request([path.join(s.work, 'a.txt')]));
    expect((await s.service.list()).map((b) => b.id)).toEqual([uuidOf(2), uuidOf(1)]);
  });

  it('propagates listing errors other than a missing folder', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const { service } = setup({ fs: faulty });
    faulty.failOn('readdir', new AwmError('AWM-PERM-001'));
    await expectAwmError(service.list(), 'AWM-PERM-001');
  });

  it('gets a manifest and maps every failure to a precise code', async () => {
    const s = setup();
    const [first] = await twoBackups(s);
    expect(await s.service.get(first.id)).toEqual(first);
    await expectAwmError(s.service.get('../x'), 'AWM-VAL-001');
    await expectAwmError(s.service.get(uuidOf(404)), 'AWM-BAK-003');
    fs.mkdirSync(path.join(s.dataRoot, 'backups', uuidOf(405)));
    await expectAwmError(s.service.get(uuidOf(405)), 'AWM-BAK-003');
    writeFile(path.join(s.dataRoot, 'backups', uuidOf(406)), 'a file, not a folder');
    await expectAwmError(s.service.get(uuidOf(406)), 'AWM-BAK-002');
    fs.mkdirSync(path.join(s.dataRoot, 'backups', uuidOf(407), 'manifest.json'), {
      recursive: true,
    });
    await expectAwmError(s.service.get(uuidOf(407)), 'AWM-BAK-002');
    fs.writeFileSync(manifestFile(s.dataRoot, first.id), '{broken');
    await expectAwmError(s.service.get(first.id), 'AWM-BAK-002');
  });

  it('treats an unreadable manifest as corrupt and logs it', async () => {
    const faulty = new FaultyFileSystem(new NodeFileSystem());
    const s = setup({ fs: faulty });
    const [first] = await twoBackups(s);
    faulty.failOn('readText', new AwmError('AWM-PERM-001'), {
      when: pathEndsWith('manifest.json'),
    });
    await expectAwmError(s.service.get(first.id), 'AWM-BAK-002');
    expect(s.log.text()).toContain('Could not read a backup manifest');
  });

  it('verifies content and reports missing, replaced and tampered files', async () => {
    const s = setup();
    const root = path.join(s.work, 'd');
    for (const name of ['keep', 'tamper', 'same-size', 'delete', 'link'])
      writeFile(path.join(root, `${name}.txt`), `${name}-content`);
    const manifest = await s.service.create(request([root]));
    expect(await s.service.verify(manifest.id)).toEqual({
      id: manifest.id,
      ok: true,
      missing: [],
      mismatched: [],
      manifestValid: true,
    });

    const files = path.join(s.dataRoot, 'backups', manifest.id, 'files', '0', 'd');
    fs.writeFileSync(path.join(files, 'tamper.txt'), 'something else entirely');
    fs.writeFileSync(
      path.join(files, 'same-size.txt'),
      'SAME-SIZE-CONTENT'.slice(0, 'same-size-content'.length),
    );
    fs.rmSync(path.join(files, 'delete.txt'));
    fs.rmSync(path.join(files, 'link.txt'));
    linkDirectory(s.work, path.join(files, 'link.txt'));

    const result = await s.service.verify(manifest.id);
    expect(result.ok).toBe(false);
    expect(result.manifestValid).toBe(true);
    expect(result.missing).toEqual(['0/d/delete.txt']);
    expect([...result.mismatched].sort()).toEqual([
      '0/d/link.txt',
      '0/d/same-size.txt',
      '0/d/tamper.txt',
    ]);
  });

  it('reports an invalid manifest and refuses incomplete backups', async () => {
    const s = setup();
    const [first] = await twoBackups(s);
    rewriteManifest(s.dataRoot, first.id, (m) => ({ ...m, kind: 'weird' }));
    expect(await s.service.verify(first.id)).toEqual({
      id: first.id,
      ok: false,
      missing: [],
      mismatched: [],
      manifestValid: false,
    });
    await expectAwmError(s.service.verify(uuidOf(404)), 'AWM-BAK-003');
    await expectAwmError(s.service.verify('nope'), 'AWM-VAL-001');
  });

  describe('manifest validation', () => {
    const file =
      (over: Record<string, unknown>): ((m: Record<string, unknown>) => unknown) =>
      (m) => ({
        ...m,
        files: [{ ...(m.files as Record<string, unknown>[])[0], ...over }],
      });
    const cases: Array<[string, (m: Record<string, unknown>) => unknown]> = [
      ['not an object', () => [1]],
      ['schemaVersion', (m) => ({ ...m, schemaVersion: 2 })],
      ['id', (m) => ({ ...m, id: uuidOf(999) })],
      ['operation', (m) => ({ ...m, operation: '' })],
      ['createdAt', (m) => ({ ...m, createdAt: 'later' })],
      ['description', (m) => ({ ...m, description: 1 })],
      ['transactionId', (m) => ({ ...m, transactionId: 1 })],
      ['files', (m) => ({ ...m, files: 'x' })],
      ['file entry', (m) => ({ ...m, files: ['x'] })],
      ['relativePath traversal', file({ relativePath: '0/../../escape.txt' })],
      ['relativePath absolute', file({ relativePath: '/etc/passwd' })],
      ['relativePath empty segment', file({ relativePath: '0//a.txt' })],
      ['relativePath dot segment', file({ relativePath: './a.txt' })],
      ['relativePath empty', file({ relativePath: '' })],
      ['originalPath relative', file({ originalPath: 'relative/a.txt' })],
      [
        'originalPath not normalized',
        file({ originalPath: `${path.sep}x${path.sep}..${path.sep}y` }),
      ],
      ['sha256', file({ sha256: 'ABC' })],
      ['sizeBytes', file({ sizeBytes: -1 })],
      ['mode', file({ mode: 0o10000 })],
      [
        'duplicate relativePath',
        (m) => ({ ...m, files: [(m.files as unknown[])[0], (m.files as unknown[])[0]] }),
      ],
      [
        'links',
        (m) => ({ ...m, links: [{ originalPath: 'rel', target: 'x', linkType: 'symlink' }] }),
      ],
      [
        'link type',
        (m) => ({
          ...m,
          links: [
            { originalPath: (m.directories as string[])[0], target: 'x', linkType: 'hardlink' },
          ],
        }),
      ],
      ['link entry', (m) => ({ ...m, links: [7] })],
      [
        'link target',
        (m) => ({
          ...m,
          links: [
            { originalPath: (m.directories as string[])[0], target: '', linkType: 'symlink' },
          ],
        }),
      ],
      ['directories', (m) => ({ ...m, directories: ['relative'] })],
      [
        'settings scope',
        (m) => ({ ...m, settings: [{ section: 's', key: 'k', scope: 'user', value: 1 }] }),
      ],
      ['settings key', (m) => ({ ...m, settings: [{ section: 's', key: '', scope: 'global' }] })],
      ['settings entry', (m) => ({ ...m, settings: [null] })],
    ];

    it.each(cases)('treats a manifest with an invalid %s as corrupt', async (_name, mutate) => {
      const s = setup();
      writeFile(path.join(s.work, 'd', 'a.txt'), 'a');
      const manifest = await s.service.create(request([path.join(s.work, 'd')]));
      rewriteManifest(s.dataRoot, manifest.id, mutate);
      await expectAwmError(s.service.get(manifest.id), 'AWM-BAK-002');
      expect(await s.service.list()).toEqual([]);
    });

    it('accepts optional fields being absent', async () => {
      const s = setup();
      writeFile(path.join(s.work, 'd', 'a.txt'), 'a');
      const manifest = await s.service.create(request([path.join(s.work, 'd')]));
      rewriteManifest(s.dataRoot, manifest.id, (m) => {
        const { mode: _mode, ...entry } = (m.files as Record<string, unknown>[])[0] ?? {};
        return {
          ...m,
          files: [entry],
          settings: [{ section: 's', key: 'k', scope: 'workspaceFolder' }],
        };
      });
      const reread = await s.service.get(manifest.id);
      expect(reread.files[0]).not.toHaveProperty('mode');
      expect(reread.settings).toEqual([
        { section: 's', key: 'k', scope: 'workspaceFolder', value: undefined },
      ]);
    });

    it('applies the Windows segment rules when the platform is win32', async () => {
      const win = setup({ platform: 'win32' });
      writeFile(path.join(win.work, 'd', 'a.txt'), 'a');
      const manifest = await win.service.create(request([path.join(win.work, 'd')]));
      rewriteManifest(win.dataRoot, manifest.id, file({ relativePath: '0/d/a\\..\\..\\x.txt' }));
      await expectAwmError(win.service.get(manifest.id), 'AWM-BAK-002');
      rewriteManifest(win.dataRoot, manifest.id, file({ relativePath: '0/d/C:x.txt' }));
      await expectAwmError(win.service.get(manifest.id), 'AWM-BAK-002');
    });

    posixIt('allows backslashes inside POSIX file names on other platforms', async () => {
      const lin = setup({ platform: 'linux' });
      const root = path.join(lin.work, 'd');
      writeFile(path.join(root, 'odd\\name.txt'), 'odd');
      const manifest = await lin.service.create(request([root]));
      expect((await lin.service.get(manifest.id)).files[0]?.relativePath).toBe('0/d/odd\\name.txt');
      expect((await lin.service.verify(manifest.id)).ok).toBe(true);
    });
  });
});
