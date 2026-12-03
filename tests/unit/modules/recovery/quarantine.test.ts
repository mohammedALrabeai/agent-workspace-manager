import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import { NodeFileSystem } from '../../../../src/infrastructure/fs/node-file-system';
import {
  foldsCase,
  isSameOrInside,
  pathKey,
  Quarantine,
  requireAbsolutePath,
  requireSafeName,
  samePath,
  segmentsBelow,
} from '../../../../src/modules/recovery/quarantine';
import {
  expectAwmError,
  exists,
  FaultyFileSystem,
  isSymlink,
  isWindowsHost,
  linkDirectory,
  memoryLogger,
  readFile,
  scriptedIds,
  sequentialIds,
  testClock,
  useTempDir,
  uuidOf,
  writeFile,
} from './recovery-test-support';

const tmp = useTempDir('awm-quarantine-');
/** Root of a fully qualified host path: "/" on POSIX, the current drive ("C:\\") on Windows. */
const HOST_ROOT = path.parse(process.cwd()).root;
const posixIt = it.skipIf(isWindowsHost);

interface Setup {
  readonly dataRoot: string;
  readonly fs: FaultyFileSystem;
  readonly quarantine: Quarantine;
  readonly log: ReturnType<typeof memoryLogger>;
}

function setup(options: { ids?: ReturnType<typeof sequentialIds> } = {}): Setup {
  const dataRoot = path.join(tmp(), 'data');
  const fsys = new FaultyFileSystem(new NodeFileSystem());
  const log = memoryLogger();
  const quarantine = new Quarantine({
    fs: fsys,
    clock: testClock(),
    ids: options.ids ?? sequentialIds(),
    dataRoot,
    logger: log.logger,
  });
  return { dataRoot, fs: fsys, quarantine, log };
}

describe('path helpers', () => {
  it('requireAbsolutePath normalizes absolute paths', () => {
    const base = tmp();
    const messy = `${base}${path.sep}.${path.sep}a${path.sep}${path.sep}b${path.sep}`;
    expect(requireAbsolutePath(messy, 'p')).toBe(path.join(base, 'a', 'b'));
  });

  it.each([
    [undefined, 'missing'],
    [42, 'missing'],
    ['', 'missing'],
    ['relative/dir', 'not-absolute'],
    [`${path.sep}a\0b`, 'nul-byte'],
    [`${HOST_ROOT}x${path.sep}..${path.sep}etc`, 'parent-segment'],
    [`${HOST_ROOT.replace(/\\/g, '/')}x/../etc`, 'parent-segment'],
  ])('requireAbsolutePath rejects %j (%s)', (value, reason) => {
    const error = (() => {
      try {
        requireAbsolutePath(value, 'field');
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(AwmError);
    expect((error as AwmError).code).toBe('AWM-VAL-001');
    expect((error as AwmError).details).toMatchObject({ field: 'field', reason });
  });

  it('requireAbsolutePath applies the Windows rules for win32', () => {
    expect(() => requireAbsolutePath('C:\\Users\\x', 'p', 'win32')).not.toThrow();
    expect(() => requireAbsolutePath('\\\\server\\share\\x', 'p', 'win32')).not.toThrow();
    for (const value of ['\\x', 'C:x', '/x', 'x\\y']) {
      expect(() => requireAbsolutePath(value, 'p', 'win32')).toThrow(AwmError);
    }
    expect(() => requireAbsolutePath('C:\\a\\..\\b', 'p', 'win32')).toThrow(/Input is not valid/);
  });

  it.each(['rollback', 'restore-00000000-0000-4000-8000-000000000001', 'a', 'A.b_c-d', '9'])(
    'requireSafeName accepts %s',
    (name) => {
      expect(requireSafeName(name, 'label')).toBe(name);
    },
  );

  it.each([
    '',
    '.meta',
    '..',
    'a/b',
    'a\\b',
    'trailing.',
    'with space',
    'CON',
    'nul.txt',
    'lpt1',
    'x'.repeat(129),
    42,
  ])('requireSafeName rejects %j', (name) => {
    expect(() => requireSafeName(name, 'label')).toThrow(AwmError);
  });

  it('folds case only on Windows and macOS', () => {
    expect(foldsCase('win32')).toBe(true);
    expect(foldsCase('darwin')).toBe(true);
    expect(foldsCase('linux')).toBe(false);
  });

  it('segmentsBelow is segment-aware and keeps the original spelling', () => {
    const base = path.join(tmp(), 'Root');
    expect(segmentsBelow(path.join(base, 'Sub', 'File'), base, 'linux')).toEqual(['Sub', 'File']);
    expect(segmentsBelow(base, base, 'linux')).toEqual([]);
    expect(segmentsBelow(`${base}x`, base, 'linux')).toBeUndefined();
    expect(segmentsBelow(path.dirname(base), base, 'linux')).toBeUndefined();
    const upper = path.join(path.dirname(base), 'ROOT', 'Sub');
    expect(segmentsBelow(upper, base, 'darwin')).toEqual(['Sub']);
    expect(segmentsBelow(upper, base, 'win32')).toEqual(['Sub']);
    expect(segmentsBelow(upper, base, 'linux')).toBeUndefined();
    expect(isSameOrInside(upper, base, 'darwin')).toBe(true);
    expect(isSameOrInside(upper, base, 'linux')).toBe(false);
  });

  it('pathKey/samePath fold case and Unicode normalization like the platform', () => {
    const base = tmp();
    const composed = path.join(base, 'caf\u00e9');
    const decomposed = path.join(base, 'cafe\u0301');
    expect(samePath(composed, decomposed, 'darwin')).toBe(true);
    expect(samePath(composed, decomposed, 'linux')).toBe(false);
    expect(samePath(path.join(base, 'A'), path.join(base, 'a'), 'win32')).toBe(true);
    expect(samePath(path.join(base, 'A'), path.join(base, 'a'), 'linux')).toBe(false);
    expect(pathKey(path.join(base, 'x', '.', 'y'))).toBe(pathKey(path.join(base, 'x', 'y')));
  });
});

describe('Quarantine', () => {
  it('rejects a relative data root', () => {
    expect(
      () =>
        new Quarantine({
          fs: new NodeFileSystem(),
          clock: testClock(),
          ids: sequentialIds(),
          dataRoot: 'relative/data',
          logger: memoryLogger().logger,
        }),
    ).toThrow(AwmError);
  });

  it('moves a file in with a unique name and an origin record', async () => {
    const { dataRoot, quarantine } = setup();
    const source = path.join(tmp(), 'work', 'settings.json');
    writeFile(source, '{"a":1}');

    const entry = await quarantine.moveIn(source, 'rollback');

    expect(quarantine.rootPath).toBe(path.join(dataRoot, 'quarantine'));
    expect(entry.originalPath).toBe(source);
    expect(path.dirname(entry.quarantinedPath)).toBe(path.join(dataRoot, 'quarantine', 'rollback'));
    expect(path.basename(entry.quarantinedPath)).toBe(
      '2026-12-02T12-00-00-000Z-000000000001-settings.json',
    );
    expect(exists(source)).toBe(false);
    expect(readFile(entry.quarantinedPath)).toBe('{"a":1}');
    const recordPath = path.join(
      dataRoot,
      'quarantine',
      'rollback',
      '.meta',
      `${path.basename(entry.quarantinedPath)}.json`,
    );
    const record = JSON.parse(readFile(recordPath)) as Record<string, unknown>;
    expect(record).toEqual({
      schemaVersion: 1,
      originalPath: source,
      label: 'rollback',
      name: path.basename(entry.quarantinedPath),
      entryType: 'file',
      movedAt: '2026-12-02T12:00:00.000Z',
    });
  });

  posixIt('writes the origin record with mode 0600', async () => {
    const { dataRoot, quarantine } = setup();
    const source = path.join(tmp(), 'file.txt');
    writeFile(source, 'x');
    const entry = await quarantine.moveIn(source, 'rollback');
    const record = path.join(
      dataRoot,
      'quarantine',
      'rollback',
      '.meta',
      `${path.basename(entry.quarantinedPath)}.json`,
    );
    expect(fs.statSync(record).mode & 0o777).toBe(0o600);
  });

  it('moves whole directories and moves links as links (their target stays put)', async () => {
    const { quarantine } = setup();
    const dir = path.join(tmp(), 'tree');
    writeFile(path.join(dir, 'nested', 'a.txt'), 'A');
    const target = path.join(tmp(), 'target');
    writeFile(path.join(target, 'keep.txt'), 'K');
    const link = path.join(tmp(), 'alias');
    linkDirectory(target, link);

    const movedDir = await quarantine.moveIn(dir, 'rollback');
    const movedLink = await quarantine.moveIn(link, 'rollback');

    expect(readFile(path.join(movedDir.quarantinedPath, 'nested', 'a.txt'))).toBe('A');
    expect(isSymlink(movedLink.quarantinedPath)).toBe(true);
    expect(exists(link)).toBe(false);
    expect(readFile(path.join(target, 'keep.txt'))).toBe('K');
  });

  it('gives same-named items distinct names even at the same instant', async () => {
    const { quarantine } = setup();
    const first = path.join(tmp(), 'a', 'same.txt');
    const second = path.join(tmp(), 'b', 'same.txt');
    writeFile(first, '1');
    writeFile(second, '2');
    const one = await quarantine.moveIn(first, 'rollback');
    const two = await quarantine.moveIn(second, 'rollback');
    expect(one.quarantinedPath).not.toBe(two.quarantinedPath);
    expect(readFile(one.quarantinedPath)).toBe('1');
    expect(readFile(two.quarantinedPath)).toBe('2');
  });

  it('retries with a fresh name when the generated one is taken', async () => {
    const { quarantine } = setup({ ids: scriptedIds(uuidOf(7), uuidOf(7), uuidOf(8)) });
    const first = path.join(tmp(), 'a', 'same.txt');
    const second = path.join(tmp(), 'b', 'same.txt');
    writeFile(first, '1');
    writeFile(second, '2');
    await quarantine.moveIn(first, 'rollback');
    const two = await quarantine.moveIn(second, 'rollback');
    expect(path.basename(two.quarantinedPath)).toContain('000000000008');
    expect(readFile(two.quarantinedPath)).toBe('2');
  });

  it('gives up after repeated name clashes without touching the source', async () => {
    const { dataRoot, quarantine } = setup({ ids: scriptedIds(uuidOf(7)) });
    const first = path.join(tmp(), 'a', 'same.txt');
    const second = path.join(tmp(), 'b', 'same.txt');
    writeFile(first, '1');
    writeFile(second, '2');
    await quarantine.moveIn(first, 'rollback');
    await expectAwmError(quarantine.moveIn(second, 'rollback'), 'AWM-FS-010');
    expect(readFile(second)).toBe('2');
    expect(fs.readdirSync(path.join(dataRoot, 'quarantine', 'rollback', '.meta'))).toHaveLength(1);
  });

  it.each(['../escape', 'a/b', '.meta', '', 'CON'])('refuses the label %j', async (label) => {
    const { quarantine } = setup();
    const source = path.join(tmp(), 'f.txt');
    writeFile(source, 'x');
    await expectAwmError(quarantine.moveIn(source, label), 'AWM-VAL-001');
    expect(readFile(source)).toBe('x');
  });

  it('refuses relative sources, sources inside the quarantine and sources containing it', async () => {
    const { dataRoot, quarantine } = setup();
    await expectAwmError(quarantine.moveIn('relative.txt', 'rollback'), 'AWM-VAL-001');
    const inside = await expectAwmError(
      quarantine.moveIn(path.join(dataRoot, 'quarantine', 'rollback', 'x'), 'rollback'),
      'AWM-VAL-001',
    );
    expect(inside.details.reason).toBe('inside-quarantine');
    const containing = await expectAwmError(quarantine.moveIn(dataRoot, 'rollback'), 'AWM-VAL-001');
    expect(containing.details.reason).toBe('contains-quarantine');
  });

  it('reports a missing source as AWM-FS-001', async () => {
    const { quarantine } = setup();
    const error = await expectAwmError(
      quarantine.moveIn(path.join(tmp(), 'missing.txt'), 'rollback'),
      'AWM-FS-001',
    );
    expect(error.details.reason).toBe('quarantine-source-missing');
  });

  it('fails clearly across volumes and never deletes the source', async () => {
    const { dataRoot, fs: fsys, quarantine, log } = setup();
    const source = path.join(tmp(), 'f.txt');
    writeFile(source, 'keep me');
    fsys.failOn(
      'rename',
      new AwmError('AWM-FS-003', { details: { errno: 'EXDEV', reason: 'cross-device' } }),
    );

    const error = await expectAwmError(quarantine.moveIn(source, 'rollback'), 'AWM-FS-003');

    expect(error.details.reason).toBe('cross-device');
    expect(readFile(source)).toBe('keep me');
    expect(fs.readdirSync(path.join(dataRoot, 'quarantine', 'rollback', '.meta'))).toEqual([]);
    expect(log.text()).toContain('across volumes');
  });

  it('rethrows other rename failures after discarding the origin record', async () => {
    const { dataRoot, fs: fsys, quarantine, log } = setup();
    const source = path.join(tmp(), 'f.txt');
    writeFile(source, 'x');
    fsys.failOn('rename', new AwmError('AWM-PERM-001'));
    await expectAwmError(quarantine.moveIn(source, 'rollback'), 'AWM-PERM-001');
    expect(fs.readdirSync(path.join(dataRoot, 'quarantine', 'rollback', '.meta'))).toEqual([]);
    expect(log.text()).not.toContain('across volumes');
  });

  it.each([
    ['an AwmError', new AwmError('AWM-FS-003'), 'code=AWM-FS-003'],
    ['any other error', new Error('boom'), 'code=unknown'],
  ])(
    'logs (but survives) %s while discarding the origin record',
    async (_kind, failure, logged) => {
      const { fs: fsys, quarantine, log } = setup();
      const source = path.join(tmp(), 'f.txt');
      writeFile(source, 'x');
      fsys.failOn('rename', new AwmError('AWM-PERM-001'));
      fsys.failOn('removeOwned', failure);
      await expectAwmError(quarantine.moveIn(source, 'rollback'), 'AWM-PERM-001');
      expect(log.text()).toContain('Could not remove a quarantine metadata record');
      expect(log.text()).toContain(logged);
      expect(readFile(source)).toBe('x');
    },
  );

  it('places items deterministically with moveInAs and never replaces an existing one', async () => {
    const { quarantine } = setup();
    const first = path.join(tmp(), 'one.txt');
    const second = path.join(tmp(), 'two.txt');
    writeFile(first, '1');
    writeFile(second, '2');

    const entry = await quarantine.moveInAs(first, 'transactions', 'step-1');

    expect(entry.quarantinedPath).toBe(quarantine.locate('transactions', 'step-1'));
    expect(readFile(entry.quarantinedPath)).toBe('1');
    await expectAwmError(quarantine.moveInAs(second, 'transactions', 'step-1'), 'AWM-FS-010');
    expect(readFile(second)).toBe('2');
    await expectAwmError(quarantine.moveInAs(second, 'transactions', '../x'), 'AWM-VAL-001');
    expect(() => quarantine.locate('../x', 'y')).toThrow(AwmError);
  });

  it('moves an item back when the original path is free and recreates missing parents', async () => {
    const { dataRoot, quarantine } = setup();
    const source = path.join(tmp(), 'deep', 'er', 'f.txt');
    writeFile(source, 'x');
    const entry = await quarantine.moveIn(source, 'rollback');
    fs.rmSync(path.join(tmp(), 'deep'), { recursive: true });

    await expect(quarantine.moveBack(entry)).resolves.toBe('restored');

    expect(readFile(source)).toBe('x');
    expect(exists(entry.quarantinedPath)).toBe(false);
    expect(fs.readdirSync(path.join(dataRoot, 'quarantine', 'rollback', '.meta'))).toEqual([]);
  });

  it('never replaces an occupied original path and reports items already gone', async () => {
    const { quarantine } = setup();
    const source = path.join(tmp(), 'f.txt');
    writeFile(source, 'old');
    const entry = await quarantine.moveIn(source, 'rollback');
    writeFile(source, 'new');

    await expect(quarantine.moveBack(entry)).resolves.toBe('original-occupied');
    expect(readFile(source)).toBe('new');
    expect(readFile(entry.quarantinedPath)).toBe('old');

    fs.rmSync(entry.quarantinedPath);
    await expect(quarantine.moveBack(entry)).resolves.toBe('not-in-quarantine');
  });

  it('refuses to move back anything that is not a quarantined item', async () => {
    const { quarantine } = setup();
    const root = quarantine.rootPath;
    const original = path.join(tmp(), 'restored.txt');
    const outside = path.join(tmp(), 'elsewhere', 'x');
    writeFile(outside, 'not ours');
    const candidates = [
      outside,
      path.join(root, 'rollback'),
      path.join(root, 'rollback', 'x', 'extra'),
      path.join(root, 'rollback', '.meta'),
      path.join(root, 'bad label', 'x'),
      path.join(root, 'rollback', '..', '..', 'escape'),
      'relative/x',
    ];
    for (const quarantinedPath of candidates) {
      await expectAwmError(
        quarantine.moveBack({ originalPath: original, quarantinedPath }),
        'AWM-VAL-001',
      );
    }
    expect(readFile(outside)).toBe('not ours');
    expect(exists(original)).toBe(false);
  });

  it('keeps long names within limits on whole code points', async () => {
    const { quarantine } = setup();
    const arabic = '\u0639'.repeat(100);
    const source = path.join(tmp(), arabic);
    writeFile(source, 'x');
    const entry = await quarantine.moveIn(source, 'rollback');
    const name = path.basename(entry.quarantinedPath);
    expect(Buffer.byteLength(name, 'utf8')).toBeLessThan(200);
    expect(name.endsWith('\u0639'.repeat(48))).toBe(true);
    expect(name).not.toContain('\uFFFD');
  });

  posixIt('trims trailing dots and falls back to "item" for dot-only names', async () => {
    const { quarantine } = setup();
    const dots = path.join(tmp(), '...');
    writeFile(dots, 'x');
    const truncated = path.join(tmp(), `${'b'.repeat(95)}.ext`);
    writeFile(truncated, 'y');
    const dotsEntry = await quarantine.moveIn(dots, 'rollback');
    const truncatedEntry = await quarantine.moveIn(truncated, 'rollback');
    expect(path.basename(dotsEntry.quarantinedPath)).toMatch(/-item$/);
    expect(path.basename(truncatedEntry.quarantinedPath)).toMatch(/-b{95}$/);
  });

  it('never logs paths', async () => {
    const { quarantine, log } = setup();
    const source = path.join(tmp(), 'private-name.txt');
    writeFile(source, 'x');
    const entry = await quarantine.moveIn(source, 'rollback');
    await quarantine.moveBack(entry);
    expect(log.text()).not.toContain(tmp());
    expect(log.text()).not.toContain('private-name');
  });
});
