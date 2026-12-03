/**
 * End-to-end backup flows on the real file system (NodeFileSystem) over a fake Claude config tree:
 * create -> verify -> damage -> restore, tamper detection and retention. Everything lives in a temp dir.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { NodeFileSystem } from '../../../../src/infrastructure/fs/node-file-system';
import { FileBackupService } from '../../../../src/modules/backup';
import {
  allFileContents,
  createFakeClaudeConfig,
  CREDENTIALS_MARKER,
  exists,
  expectAwmError,
  GLOBAL_CONFIG_MARKER,
  isSymlink,
  listTree,
  memoryLogger,
  NESTED_SECRET_MARKER,
  OUTSIDE_MARKER,
  PROJECT_DIR_NAME,
  readFile,
  SESSION_ID,
  sequentialIds,
  testClock,
  useTempDir,
  writeFile,
} from '../../../unit/modules/recovery/recovery-test-support';

const tmp = useTempDir('awm-backup-it-');

function service(log = memoryLogger()): {
  backups: FileBackupService;
  dataRoot: string;
  clock: ReturnType<typeof testClock>;
} {
  const dataRoot = path.join(tmp(), 'awm-data');
  const clock = testClock();
  const backups = new FileBackupService({
    fs: new NodeFileSystem(),
    clock,
    ids: sequentialIds(),
    dataRoot,
    logger: log.logger,
  });
  return { backups, dataRoot, clock };
}

describe('backup of a Claude config dir', () => {
  it('round-trips create -> verify -> damage -> restore without losing anything', async () => {
    const config = createFakeClaudeConfig(tmp());
    const { backups, dataRoot } = service();
    const sessionBefore = readFile(config.sessionFile);

    const manifest = await backups.create({
      kind: 'automatic',
      operation: 'history.share',
      description: 'Before sharing history',
      paths: [config.configDir],
    });

    expect(manifest.description).toBe('Before sharing history (4 sensitive items excluded)');
    expect(manifest.files.map((f) => f.relativePath).sort()).toEqual([
      '0/config/memory/notes.md',
      `0/config/projects/${PROJECT_DIR_NAME}/${SESSION_ID}.jsonl`,
      `0/config/projects/${PROJECT_DIR_NAME}/${SESSION_ID}/subagents/agent-1.jsonl`,
      '0/config/settings.json',
    ]);
    expect(manifest.links.map((l) => l.originalPath)).toEqual([config.outsideLink]);
    expect(manifest.directories).toContain(config.emptyDir);
    expect(await backups.verify(manifest.id)).toMatchObject({ ok: true, manifestValid: true });

    // The operation (or the user) changes things afterwards.
    writeFile(config.sessionFile, '{"type":"user","message":"rewritten"}\n');
    fs.rmSync(path.dirname(config.memoryFile), { recursive: true });
    fs.unlinkSync(config.outsideLink);
    writeFile(path.join(config.outsideLink, 'real.txt'), 'a real folder now');
    fs.rmdirSync(config.emptyDir);
    const newFile = path.join(config.projectDir, 'created-later.jsonl');
    writeFile(newFile, 'new');

    const report = await backups.restore(manifest.id);

    expect(readFile(config.sessionFile)).toBe(sessionBefore);
    expect(readFile(config.memoryFile)).toBe('# Memory\nremember this\n');
    expect(isSymlink(config.outsideLink)).toBe(true);
    expect(readFile(path.join(config.outsideLink, 'private.txt'))).toBe(OUTSIDE_MARKER);
    expect(fs.statSync(config.emptyDir).isDirectory()).toBe(true);
    expect(readFile(newFile)).toBe('new'); // restore never deletes
    expect(readFile(config.credentialsFile)).toContain(CREDENTIALS_MARKER); // never touched
    expect(report).toMatchObject({ restoredFiles: 2, restoredLinks: 1, skipped: [] });
    expect(report.quarantined).toHaveLength(2);
    const quarantined = report.quarantined.map((q) =>
      fs.lstatSync(q).isDirectory() ? readFile(path.join(q, 'real.txt')) : readFile(q),
    );
    expect(quarantined.sort()).toEqual([
      'a real folder now',
      '{"type":"user","message":"rewritten"}\n',
    ]);
    for (const q of report.quarantined) {
      expect(path.dirname(q)).toBe(path.join(dataRoot, 'quarantine', `restore-${manifest.id}`));
    }
  });

  it('never copies credential material, and never follows the link to the outside', async () => {
    const config = createFakeClaudeConfig(tmp());
    const { backups, dataRoot } = service();
    const manifest = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'Manual',
      paths: [config.configDir, config.credentialsFile, config.globalConfigFile],
    });
    const folder = path.join(dataRoot, 'backups', manifest.id);
    const everything = `${listTree(folder).join('\n')}\n${allFileContents(folder)}`;
    for (const forbidden of [
      CREDENTIALS_MARKER,
      GLOBAL_CONFIG_MARKER,
      NESTED_SECRET_MARKER,
      OUTSIDE_MARKER,
      '.credentials.json',
      '.claude.json',
      'oauth-token',
      'vault.txt',
      'private.txt',
    ]) {
      expect(everything).not.toContain(forbidden);
    }
    expect(manifest.description).toBe('Manual (6 sensitive items excluded)');
  });

  it('detects tampering and refuses to restore from a damaged backup', async () => {
    const config = createFakeClaudeConfig(tmp());
    const { backups, dataRoot } = service();
    const manifest = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'Manual',
      paths: [config.configDir],
    });
    const copy = path.join(
      dataRoot,
      'backups',
      manifest.id,
      'files',
      '0',
      'config',
      'settings.json',
    );
    fs.writeFileSync(copy, '{"theme":"light"}\n');
    fs.rmSync(
      path.join(dataRoot, 'backups', manifest.id, 'files', '0', 'config', 'memory', 'notes.md'),
    );
    writeFile(config.settingsFile, '{"theme":"current"}\n');

    const verification = await backups.verify(manifest.id);
    expect(verification).toEqual({
      id: manifest.id,
      ok: false,
      missing: ['0/config/memory/notes.md'],
      mismatched: ['0/config/settings.json'],
      manifestValid: true,
    });
    await expectAwmError(backups.restore(manifest.id), 'AWM-BAK-002');
    expect(readFile(config.settingsFile)).toBe('{"theme":"current"}\n');
  });

  it('applies retention to automatic backups only and cleans up incomplete ones', async () => {
    const config = createFakeClaudeConfig(tmp());
    const { backups, dataRoot, clock } = service();
    const make = async (kind: 'automatic' | 'manual'): Promise<string> => {
      const manifest = await backups.create({
        kind,
        operation: kind === 'manual' ? 'manual' : 'settings.apply',
        description: kind,
        paths: [config.settingsFile],
      });
      clock.advance(60_000);
      return manifest.id;
    };
    const manual = await make('manual');
    const autos = [await make('automatic'), await make('automatic'), await make('automatic')];
    const incomplete = path.join(dataRoot, 'backups', '0f0f0f0f-0000-4000-8000-000000000000');
    writeFile(path.join(incomplete, 'files', '0', 'partial.txt'), 'partial');
    // Abandoned long ago: a folder without a marker is kept only during the grace period.
    fs.utimesSync(
      incomplete,
      new Date('2020-01-01T00:00:00.000Z'),
      new Date('2020-01-01T00:00:00.000Z'),
    );

    const removed = await backups.applyRetention({ maxAutomaticBackups: 1, maxAgeDays: 30 });

    expect([...removed].sort()).toEqual([autos[0], autos[1], path.basename(incomplete)].sort());
    expect((await backups.list()).map((b) => b.id)).toEqual([autos[2], manual]);
    expect(exists(incomplete)).toBe(false);
  });
});
