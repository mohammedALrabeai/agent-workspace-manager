/**
 * Links (symlinks / junctions) must never be followed by backup, verify, restore, retention or undo:
 * a link is recorded and recreated as a link, and a link planted in the data folder never redirects reads,
 * writes or deletions outside of it.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import { FileBackupService } from '../../../src/modules/backup';
import {
  createBuiltInStepHandlers,
  Quarantine,
  STEP_ACTIONS,
  type ValidatingStepHandler,
} from '../../../src/modules/recovery';
import {
  allFileContents,
  createFakeClaudeConfig,
  exists,
  expectAwmError,
  isSymlink,
  isWindowsHost,
  linkDirectory,
  listTree,
  memoryLogger,
  OUTSIDE_MARKER,
  readFile,
  sequentialIds,
  testClock,
  useTempDir,
  writeFile,
} from '../../unit/modules/recovery/recovery-test-support';

const tmp = useTempDir('awm-links-');
const posixIt = it.skipIf(isWindowsHost);

function backupService(): { backups: FileBackupService; dataRoot: string } {
  const dataRoot = path.join(tmp(), 'data');
  return {
    dataRoot,
    backups: new FileBackupService({
      fs: new NodeFileSystem(),
      clock: testClock(),
      ids: sequentialIds(),
      dataRoot,
      logger: memoryLogger().logger,
    }),
  };
}

describe('backup never follows links', () => {
  it('records a link to the outside (nested or requested) without copying what it points to', async () => {
    const config = createFakeClaudeConfig(tmp());
    const { backups, dataRoot } = backupService();
    const manifest = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'm',
      paths: [config.configDir, config.outsideLink],
    });
    const folder = path.join(dataRoot, 'backups', manifest.id);
    expect(allFileContents(folder)).not.toContain(OUTSIDE_MARKER);
    expect(listTree(folder).join('\n')).not.toContain('private.txt');
    expect(manifest.links.map((l) => l.originalPath)).toEqual([
      config.outsideLink,
      config.outsideLink,
    ]);
    expect(manifest.files.every((f) => !f.originalPath.startsWith(config.outsideDir))).toBe(true);
  });

  posixIt('records a link to a file as a link and never copies the file', async () => {
    const work = path.join(tmp(), 'work');
    const outsideFile = path.join(tmp(), 'outside.txt');
    writeFile(outsideFile, OUTSIDE_MARKER);
    fs.mkdirSync(work, { recursive: true });
    fs.symlinkSync(outsideFile, path.join(work, 'file-link'));
    const { backups, dataRoot } = backupService();
    const manifest = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'm',
      paths: [work],
    });
    expect(manifest.files).toEqual([]);
    expect(manifest.links).toEqual([
      { originalPath: path.join(work, 'file-link'), target: outsideFile, linkType: 'symlink' },
    ]);
    expect(allFileContents(path.join(dataRoot, 'backups', manifest.id))).not.toContain(
      OUTSIDE_MARKER,
    );
  });

  it('does not walk into a link-loop', async () => {
    const work = path.join(tmp(), 'work');
    writeFile(path.join(work, 'a.txt'), 'a');
    linkDirectory(work, path.join(work, 'loop'));
    const { backups } = backupService();
    const manifest = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'm',
      paths: [work],
    });
    expect(manifest.files.map((f) => f.relativePath)).toEqual(['0/work/a.txt']);
    expect(manifest.links.map((l) => path.basename(l.originalPath))).toEqual(['loop']);
  });
});

describe('links planted in the data folder', () => {
  posixIt('a backup file replaced by a link to identical outside content is refused', async () => {
    const work = path.join(tmp(), 'work');
    const original = path.join(work, 'notes.md');
    writeFile(original, 'notes');
    const { backups, dataRoot } = backupService();
    const manifest = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'm',
      paths: [work],
    });
    const copy = path.join(dataRoot, 'backups', manifest.id, 'files', '0', 'work', 'notes.md');
    const decoy = path.join(tmp(), 'decoy.md');
    writeFile(decoy, 'notes');
    fs.rmSync(copy);
    fs.symlinkSync(decoy, copy, 'file');
    // Following the link would even pass the hash check: the type check is what refuses it.
    expect(createHash('sha256').update(readFile(copy)).digest('hex')).toBe(
      manifest.files[0]?.sha256,
    );
    fs.rmSync(original);

    const verification = await backups.verify(manifest.id);
    expect(verification.mismatched).toEqual(['0/work/notes.md']);
    await expectAwmError(backups.restore(manifest.id), 'AWM-BAK-002');
    expect(exists(original)).toBe(false);
  });

  posixIt('a manifest replaced by a link is treated as corrupt', async () => {
    const work = path.join(tmp(), 'work');
    writeFile(path.join(work, 'a.txt'), 'a');
    const { backups, dataRoot } = backupService();
    const manifest = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'm',
      paths: [work],
    });
    const manifestPath = path.join(dataRoot, 'backups', manifest.id, 'manifest.json');
    const elsewhere = path.join(tmp(), 'forged-manifest.json');
    fs.copyFileSync(manifestPath, elsewhere);
    fs.rmSync(manifestPath);
    fs.symlinkSync(elsewhere, manifestPath, 'file');
    await expectAwmError(backups.get(manifest.id), 'AWM-BAK-002');
    expect(await backups.list()).toEqual([]);
  });

  it('retention removes an incomplete backup containing a link without touching the link target', async () => {
    const outside = path.join(tmp(), 'precious');
    writeFile(path.join(outside, 'keep.txt'), OUTSIDE_MARKER);
    const { backups, dataRoot } = backupService();
    const incomplete = path.join(dataRoot, 'backups', '11111111-2222-4333-8444-555555555555');
    linkDirectory(outside, path.join(incomplete, 'files', 'link'));
    // A folder without a marker is abandoned only after the grace period (it may be brand new).
    fs.utimesSync(
      incomplete,
      new Date('2020-01-01T00:00:00.000Z'),
      new Date('2020-01-01T00:00:00.000Z'),
    );

    const removed = await backups.applyRetention({ maxAutomaticBackups: 1, maxAgeDays: 0 });

    expect(removed).toEqual([path.basename(incomplete)]);
    expect(exists(incomplete)).toBe(false);
    expect(readFile(path.join(outside, 'keep.txt'))).toBe(OUTSIDE_MARKER);
  });

  it('a backup folder that is itself a link is never read nor deleted through', async () => {
    const outside = path.join(tmp(), 'precious');
    writeFile(path.join(outside, 'manifest.json'), '{}');
    const { backups, dataRoot } = backupService();
    const id = '22222222-3333-4444-8555-666666666666';
    linkDirectory(outside, path.join(dataRoot, 'backups', id));
    await expectAwmError(backups.get(id), 'AWM-BAK-002');
    expect(await backups.applyRetention({ maxAutomaticBackups: 1, maxAgeDays: 0 })).toEqual([]);
    expect(readFile(path.join(outside, 'manifest.json'))).toBe('{}');
  });
});

describe('restore and undo keep links as links', () => {
  it('restore recreates the recorded link instead of materializing its target', async () => {
    const config = createFakeClaudeConfig(tmp());
    const { backups } = backupService();
    const manifest = await backups.create({
      kind: 'manual',
      operation: 'manual',
      description: 'm',
      paths: [config.configDir],
    });
    fs.unlinkSync(config.outsideLink);
    await backups.restore(manifest.id);
    expect(isSymlink(config.outsideLink)).toBe(true);
    expect(fs.realpathSync(config.outsideLink)).toBe(fs.realpathSync(config.outsideDir));
  });

  it('undo steps move or remove links, never the data behind them', async () => {
    const fsys = new NodeFileSystem();
    const logger = memoryLogger().logger;
    const quarantine = new Quarantine({
      fs: fsys,
      clock: testClock(),
      ids: sequentialIds(),
      dataRoot: path.join(tmp(), 'data'),
      logger,
    });
    const handlers = createBuiltInStepHandlers({ fs: fsys, quarantine, logger });
    const handler = (action: string): ValidatingStepHandler => {
      const found = handlers.find((h) => h.action === action);
      if (found === undefined) throw new Error(action);
      return found;
    };
    const target = path.join(tmp(), 'shared-store');
    writeFile(path.join(target, 'session.jsonl'), OUTSIDE_MARKER);
    const link = path.join(tmp(), 'account', 'projects', 'shared');
    fs.mkdirSync(path.dirname(link), { recursive: true });

    await handler(STEP_ACTIONS.createLink).execute({ target, link });
    await handler(STEP_ACTIONS.createLink).undo({ target, link });
    expect(exists(link)).toBe(false);

    linkDirectory(target, link);
    await handler(STEP_ACTIONS.quarantine).execute({ path: link, quarantineName: 'shared-link' });
    expect(isSymlink(quarantine.locate('transactions', 'shared-link'))).toBe(true);
    await handler(STEP_ACTIONS.quarantine).undo({ path: link, quarantineName: 'shared-link' });
    expect(isSymlink(link)).toBe(true);

    await handler(STEP_ACTIONS.copyDir).execute({
      from: path.dirname(link),
      to: path.join(tmp(), 'copy'),
    });
    expect(fs.statSync(path.join(tmp(), 'copy')).isDirectory()).toBe(true);
    expect(listTree(path.join(tmp(), 'copy'))).toEqual([]);
    expect(readFile(path.join(target, 'session.jsonl'))).toBe(OUTSIDE_MARKER);
  });
});
