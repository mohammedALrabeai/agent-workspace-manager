import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import { NodeFileSystem } from '../../../../src/infrastructure/fs/node-file-system';
import type { FileStat } from '../../../../src/infrastructure/fs/types';
import { Quarantine } from '../../../../src/modules/recovery/quarantine';
import {
  createBuiltInStepHandlers,
  ROLLBACK_QUARANTINE_LABEL,
  STEP_QUARANTINE_LABEL,
} from '../../../../src/modules/recovery/step-handlers';
import type { ValidatingStepHandler } from '../../../../src/modules/recovery/transaction-manager';
import { STEP_ACTIONS } from '../../../../src/modules/recovery/types';
import {
  errnoError,
  expectAwmError,
  exists,
  FaultyFileSystem,
  isSymlink,
  isWindowsHost,
  linkDirectory,
  listTree,
  makeTempDir,
  memoryLogger,
  readFile,
  removeTempDir,
  sequentialIds,
  testClock,
  useTempDir,
  writeFile,
} from './recovery-test-support';

const tmp = useTempDir('awm-steps-');
const posixIt = it.skipIf(isWindowsHost);

const caseInsensitiveTemp = ((): boolean => {
  const dir = makeTempDir('awm-case-');
  try {
    fs.writeFileSync(path.join(dir, 'Probe'), '');
    return fs.existsSync(path.join(dir, 'probe'));
  } finally {
    removeTempDir(dir);
  }
})();

interface Setup {
  readonly fs: FaultyFileSystem;
  readonly quarantine: Quarantine;
  readonly log: ReturnType<typeof memoryLogger>;
  readonly handler: (action: string) => ValidatingStepHandler;
  readonly rollbackDir: string;
}

function setup(removeEmptyDirectory?: (directory: string) => Promise<void>): Setup {
  const fsys = new FaultyFileSystem(new NodeFileSystem());
  const log = memoryLogger();
  const quarantine = new Quarantine({
    fs: fsys,
    clock: testClock(),
    ids: sequentialIds(),
    dataRoot: path.join(tmp(), 'data'),
    logger: log.logger,
  });
  const handlers = createBuiltInStepHandlers({
    fs: fsys,
    quarantine,
    logger: log.logger,
    ...(removeEmptyDirectory ? { removeEmptyDirectory } : {}),
  });
  const handler = (action: string): ValidatingStepHandler => {
    const found = handlers.find((h) => h.action === action);
    if (found === undefined) throw new Error(`no handler for ${action}`);
    return found;
  };
  return {
    fs: fsys,
    quarantine,
    log,
    handler,
    rollbackDir: path.join(quarantine.rootPath, ROLLBACK_QUARANTINE_LABEL),
  };
}

function quarantinedNames(dir: string): string[] {
  return exists(dir) ? fs.readdirSync(dir).filter((name) => name !== '.meta') : [];
}

describe('createBuiltInStepHandlers', () => {
  it('provides one validating handler per STEP_ACTIONS entry', () => {
    const { handler } = setup();
    for (const action of Object.values(STEP_ACTIONS)) {
      const h = handler(action);
      expect(typeof h.validate).toBe('function');
      expect(typeof h.execute).toBe('function');
      expect(typeof h.undo).toBe('function');
    }
  });

  describe('parameter validation (before anything touches the disk)', () => {
    const abs = (...parts: string[]): string =>
      path.join(path.parse(process.cwd()).root, 'awm', ...parts);
    const cases: Array<[string, unknown, string, string]> = [
      [STEP_ACTIONS.mkdir, {}, 'path', 'missing'],
      [STEP_ACTIONS.mkdir, { path: 'relative' }, 'path', 'not-absolute'],
      [STEP_ACTIONS.mkdir, { path: '/a/../b' }, 'path', 'parent-segment'],
      [STEP_ACTIONS.mkdir, null, 'params', 'not-an-object'],
      [STEP_ACTIONS.mkdir, ['x'], 'params', 'not-an-object'],
      [STEP_ACTIONS.move, { from: abs('a') }, 'to', 'missing'],
      [STEP_ACTIONS.move, { from: abs('a'), to: abs('a') }, 'to', 'same-as-from'],
      [
        STEP_ACTIONS.copyFile,
        { from: abs('.credentials.json'), to: abs('x') },
        'from',
        'sensitive-file',
      ],
      [
        STEP_ACTIONS.copyFile,
        { from: abs('x'), to: abs('oauth-cache.json') },
        'to',
        'sensitive-file',
      ],
      [STEP_ACTIONS.copyDir, { from: abs('secrets'), to: abs('y') }, 'from', 'sensitive-file'],
      [STEP_ACTIONS.createLink, { target: abs('t') }, 'link', 'missing'],
      [STEP_ACTIONS.createLink, { target: abs('t'), link: abs('t') }, 'link', 'same-as-target'],
      [STEP_ACTIONS.removeLink, { link: abs('l'), target: 'rel' }, 'target', 'not-absolute'],
      [STEP_ACTIONS.quarantine, { path: abs('p') }, 'quarantineName', 'unsafe-name'],
      [
        STEP_ACTIONS.quarantine,
        { path: abs('p'), quarantineName: '../escape' },
        'quarantineName',
        'unsafe-name',
      ],
    ];

    it.each(cases)('%s rejects %j', (action, params, field, reason) => {
      const { fs: fsys, handler } = setup();
      let caught: unknown;
      try {
        handler(action).validate(params as Record<string, string>);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AwmError);
      expect((caught as AwmError).code).toBe('AWM-VAL-001');
      expect((caught as AwmError).details).toMatchObject({ field, reason });
      expect(fsys.calls).toEqual([]);
    });

    it('execute and undo validate too (a corrupt journal entry never reaches the disk)', async () => {
      const { fs: fsys, handler } = setup();
      await expectAwmError(
        handler(STEP_ACTIONS.move).execute({ from: 'x', to: 'y' }),
        'AWM-VAL-001',
      );
      await expectAwmError(handler(STEP_ACTIONS.move).undo({ from: 'x', to: 'y' }), 'AWM-VAL-001');
      expect(fsys.calls).toEqual([]);
    });
  });
});

describe(STEP_ACTIONS.mkdir, () => {
  it('creates the directory (with parents) and refuses an existing path', async () => {
    const { handler } = setup();
    const dir = path.join(tmp(), 'a', 'b');
    await handler(STEP_ACTIONS.mkdir).execute({ path: dir });
    expect(fs.statSync(dir).isDirectory()).toBe(true);
    const error = await expectAwmError(
      handler(STEP_ACTIONS.mkdir).execute({ path: dir }),
      'AWM-FS-010',
    );
    expect(error.details.reason).toBe('destination-exists');
  });

  it('undo removes the created directory only while it is empty, and is idempotent', async () => {
    const { handler } = setup();
    const mkdir = handler(STEP_ACTIONS.mkdir);
    const dir = path.join(tmp(), 'made');
    await mkdir.execute({ path: dir });

    writeFile(path.join(dir, 'user-data.txt'), 'keep');
    await mkdir.undo({ path: dir });
    expect(readFile(path.join(dir, 'user-data.txt'))).toBe('keep');

    fs.rmSync(path.join(dir, 'user-data.txt'));
    await mkdir.undo({ path: dir });
    expect(exists(dir)).toBe(false);
    await mkdir.undo({ path: dir });
    expect(exists(dir)).toBe(false);
  });

  it('undo keeps a file or link that replaced the directory', async () => {
    const { handler, log } = setup();
    const dir = path.join(tmp(), 'made');
    writeFile(dir, 'now a file');
    await handler(STEP_ACTIONS.mkdir).undo({ path: dir });
    expect(readFile(dir)).toBe('now a file');
    expect(log.text()).toContain('Undo kept an entry that replaced a created directory');
  });

  it('maps rmdir outcomes: ENOENT and EEXIST are fine, other errors fail the undo', async () => {
    const dir = (): string => {
      const d = path.join(tmp(), 'made');
      fs.mkdirSync(d, { recursive: true });
      return d;
    };
    const gone = setup(() => Promise.reject(errnoError('ENOENT')));
    await gone.handler(STEP_ACTIONS.mkdir).undo({ path: dir() });

    const notEmpty = setup(() => Promise.reject(errnoError('EEXIST')));
    await notEmpty.handler(STEP_ACTIONS.mkdir).undo({ path: dir() });
    expect(notEmpty.log.text()).toContain('not empty');

    const denied = setup(() => Promise.reject(errnoError('EACCES')));
    await expectAwmError(denied.handler(STEP_ACTIONS.mkdir).undo({ path: dir() }), 'AWM-PERM-001');

    const odd = setup(() => Promise.reject(new Error('no errno')));
    await expectAwmError(odd.handler(STEP_ACTIONS.mkdir).undo({ path: dir() }), 'AWM-FS-003');
    expect(exists(dir())).toBe(true);
  });
});

describe(STEP_ACTIONS.move, () => {
  it('moves, undoes, and the undo is idempotent', async () => {
    const { handler } = setup();
    const move = handler(STEP_ACTIONS.move);
    const from = path.join(tmp(), 'src', 'file.txt');
    const to = path.join(tmp(), 'dst', 'file.txt');
    writeFile(from, 'payload');
    fs.mkdirSync(path.dirname(to), { recursive: true });

    await move.execute({ from, to });
    expect(readFile(to)).toBe('payload');
    expect(exists(from)).toBe(false);

    await move.undo({ from, to });
    expect(readFile(from)).toBe('payload');
    expect(exists(to)).toBe(false);
    await move.undo({ from, to });
    expect(readFile(from)).toBe('payload');
  });

  it('undo recreates a missing source parent', async () => {
    const { handler } = setup();
    const from = path.join(tmp(), 'gone', 'file.txt');
    const to = path.join(tmp(), 'file.txt');
    writeFile(to, 'moved');
    await handler(STEP_ACTIONS.move).undo({ from, to });
    expect(readFile(from)).toBe('moved');
  });

  it('undo refuses to resolve a real conflict', async () => {
    const { handler } = setup();
    const from = path.join(tmp(), 'from.txt');
    const to = path.join(tmp(), 'to.txt');
    writeFile(from, 'new file at the original place');
    writeFile(to, 'moved');
    const error = await expectAwmError(handler(STEP_ACTIONS.move).undo({ from, to }), 'AWM-FS-010');
    expect(error.details.reason).toBe('undo-conflict');
    expect(readFile(from)).toBe('new file at the original place');
    expect(readFile(to)).toBe('moved');
  });

  it('undo with neither side present logs and succeeds', async () => {
    const { handler, log } = setup();
    await handler(STEP_ACTIONS.move).undo({
      from: path.join(tmp(), 'a'),
      to: path.join(tmp(), 'b'),
    });
    expect(log.text()).toContain('neither the moved item nor its original');
  });

  it('treats unknown inode identities (0) as different entries', async () => {
    const { fs: fsys, handler } = setup();
    const from = path.join(tmp(), 'from.txt');
    const to = path.join(tmp(), 'to.txt');
    const stat: FileStat = {
      type: 'file',
      sizeBytes: 1,
      mtimeMs: 0,
      birthtimeMs: 0,
      mode: 0o600,
      dev: 1,
      ino: 0,
    };
    vi.spyOn(fsys, 'lstat').mockResolvedValue(stat);
    await expectAwmError(handler(STEP_ACTIONS.move).undo({ from, to }), 'AWM-FS-010');
  });

  it.runIf(caseInsensitiveTemp)(
    'undoes a case-only rename on a case-insensitive volume',
    async () => {
      const { handler } = setup();
      const from = path.join(tmp(), 'Name.txt');
      const to = path.join(tmp(), 'name.txt');
      writeFile(from, 'x');
      await handler(STEP_ACTIONS.move).execute({ from, to });
      expect(fs.readdirSync(tmp())).toContain('name.txt');
      await handler(STEP_ACTIONS.move).undo({ from, to });
      expect(fs.readdirSync(tmp())).toContain('Name.txt');
    },
  );
});

describe(STEP_ACTIONS.copyFile, () => {
  it('copies without overwriting and undo moves the copy into the quarantine', async () => {
    const { handler, rollbackDir } = setup();
    const copy = handler(STEP_ACTIONS.copyFile);
    const from = path.join(tmp(), 'session.jsonl');
    const to = path.join(tmp(), 'target', 'session.jsonl');
    writeFile(from, 'line\n');
    fs.mkdirSync(path.dirname(to));

    await copy.execute({ from, to });
    expect(readFile(to)).toBe('line\n');
    await expectAwmError(copy.execute({ from, to }), 'AWM-FS-010');

    await copy.undo({ from, to });
    expect(exists(to)).toBe(false);
    expect(readFile(from)).toBe('line\n');
    const [name] = quarantinedNames(rollbackDir);
    expect(readFile(path.join(rollbackDir, name ?? ''))).toBe('line\n');
    await copy.undo({ from, to });
    expect(quarantinedNames(rollbackDir)).toHaveLength(1);
  });

  it('moves a partial copy into the quarantine when the copy fails', async () => {
    const { fs: fsys, handler, rollbackDir } = setup();
    const from = path.join(tmp(), 'big.bin');
    const to = path.join(tmp(), 'copy.bin');
    writeFile(from, 'complete content');
    fsys.failOn('copyFile', new AwmError('AWM-FS-003', { details: { errno: 'ENOSPC' } }), {
      before: () => writeFile(to, 'compl'),
    });
    await expectAwmError(handler(STEP_ACTIONS.copyFile).execute({ from, to }), 'AWM-FS-003');
    expect(exists(to)).toBe(false);
    expect(quarantinedNames(rollbackDir)).toHaveLength(1);
  });

  it('leaves a destination that appeared concurrently alone', async () => {
    const { fs: fsys, handler, rollbackDir } = setup();
    const from = path.join(tmp(), 'a.txt');
    const to = path.join(tmp(), 'b.txt');
    writeFile(from, 'a');
    fsys.failOn('copyFile', new AwmError('AWM-FS-010'), { before: () => writeFile(to, 'theirs') });
    await expectAwmError(handler(STEP_ACTIONS.copyFile).execute({ from, to }), 'AWM-FS-010');
    expect(readFile(to)).toBe('theirs');
    expect(quarantinedNames(rollbackDir)).toEqual([]);
  });

  it('reports the copy error even when the cleanup fails as well', async () => {
    const { fs: fsys, handler, log } = setup();
    const from = path.join(tmp(), 'a.txt');
    const to = path.join(tmp(), 'b.txt');
    writeFile(from, 'a');
    fsys.failOn('copyFile', new Error('disk on fire'), { before: () => writeFile(to, 'partial') });
    fsys.failOn('rename', new AwmError('AWM-PERM-001'));
    await expectAwmError(handler(STEP_ACTIONS.copyFile).execute({ from, to }), 'AWM-FS-003');
    expect(log.text()).toContain('Could not move a partial copy into the quarantine');
    expect(readFile(to)).toBe('partial');
  });
});

describe(STEP_ACTIONS.copyDir, () => {
  it('copies recursively without sensitive entries or links, and undo quarantines the copy', async () => {
    const { handler, log, rollbackDir } = setup();
    const from = path.join(tmp(), 'session-dir');
    writeFile(path.join(from, 'subagents', 'agent.jsonl'), 'agent');
    writeFile(path.join(from, 'tool-results', 'r.txt'), 'result');
    writeFile(path.join(from, '.credentials.json'), 'never');
    writeFile(path.join(from, 'token-store', 'x.json'), 'never');
    linkDirectory(path.join(tmp(), 'elsewhere'), path.join(from, 'link'));
    fs.mkdirSync(path.join(tmp(), 'elsewhere'), { recursive: true });
    const to = path.join(tmp(), 'copy');

    await handler(STEP_ACTIONS.copyDir).execute({ from, to });

    expect(listTree(to)).toEqual([
      'subagents/',
      'subagents/agent.jsonl',
      'tool-results/',
      'tool-results/r.txt',
    ]);
    expect(log.text()).toContain('Directory copy skipped entries');

    await handler(STEP_ACTIONS.copyDir).undo({ from, to });
    expect(exists(to)).toBe(false);
    const [name] = quarantinedNames(rollbackDir);
    expect(readFile(path.join(rollbackDir, name ?? '', 'subagents', 'agent.jsonl'))).toBe('agent');
  });

  it('does not log skipped entries when there are none and refuses an existing destination', async () => {
    const { handler, log } = setup();
    const from = path.join(tmp(), 'src');
    writeFile(path.join(from, 'a.txt'), 'a');
    const to = path.join(tmp(), 'dst');
    await handler(STEP_ACTIONS.copyDir).execute({ from, to });
    expect(log.text()).not.toContain('Directory copy skipped entries');
    writeFile(path.join(to, 'mine.txt'), 'mine');
    await expectAwmError(handler(STEP_ACTIONS.copyDir).execute({ from, to }), 'AWM-FS-010');
    expect(readFile(path.join(to, 'mine.txt'))).toBe('mine');
  });

  it('moves a partially copied tree into the quarantine on failure', async () => {
    const { fs: fsys, handler, rollbackDir } = setup();
    const from = path.join(tmp(), 'src');
    writeFile(path.join(from, 'a.txt'), 'a');
    const to = path.join(tmp(), 'dst');
    fsys.failOn('copyDir', new AwmError('AWM-FS-003'), {
      before: () => writeFile(path.join(to, 'a.txt'), 'a'),
    });
    await expectAwmError(handler(STEP_ACTIONS.copyDir).execute({ from, to }), 'AWM-FS-003');
    expect(exists(to)).toBe(false);
    expect(quarantinedNames(rollbackDir)).toHaveLength(1);
  });
});

describe(`${STEP_ACTIONS.createLink} / ${STEP_ACTIONS.removeLink}`, () => {
  function targets(): { target: string; other: string; link: string } {
    const target = path.join(tmp(), 'target');
    const other = path.join(tmp(), 'other');
    writeFile(path.join(target, 'data.txt'), 'target data');
    writeFile(path.join(other, 'data.txt'), 'other data');
    return { target, other, link: path.join(tmp(), 'links', 'project') };
  }

  it('creates a link and undo removes only that link (idempotent)', async () => {
    const { handler } = setup();
    const { target, link } = targets();
    fs.mkdirSync(path.dirname(link));
    const create = handler(STEP_ACTIONS.createLink);
    await create.execute({ target, link });
    expect(isSymlink(link)).toBe(true);
    await create.undo({ target, link });
    expect(exists(link)).toBe(false);
    expect(readFile(path.join(target, 'data.txt'))).toBe('target data');
    await create.undo({ target, link });
  });

  it('undo keeps a link that now points elsewhere and a real directory that replaced it', async () => {
    const { handler, log } = setup();
    const { target, other, link } = targets();
    linkDirectory(other, link);
    await handler(STEP_ACTIONS.createLink).undo({ target, link });
    expect(isSymlink(link)).toBe(true);
    fs.unlinkSync(link);
    writeFile(path.join(link, 'user.txt'), 'user');
    await handler(STEP_ACTIONS.createLink).undo({ target, link });
    expect(readFile(path.join(link, 'user.txt'))).toBe('user');
    expect(log.text()).toContain('Undo kept an entry that replaced a created link');
  });

  it('removes a link (never its target) and undo recreates it idempotently', async () => {
    const { handler } = setup();
    const { target, link } = targets();
    linkDirectory(target, link);
    const remove = handler(STEP_ACTIONS.removeLink);
    await remove.execute({ link, target });
    expect(exists(link)).toBe(false);
    expect(readFile(path.join(target, 'data.txt'))).toBe('target data');
    await remove.undo({ link, target });
    expect(isSymlink(link)).toBe(true);
    expect(readFile(path.join(link, 'data.txt'))).toBe('target data');
    await remove.undo({ link, target });
    expect(isSymlink(link)).toBe(true);
  });

  it('refuses to remove something that is not the described link', async () => {
    const { handler } = setup();
    const { target, other, link } = targets();
    fs.mkdirSync(link, { recursive: true });
    const notLink = await expectAwmError(
      handler(STEP_ACTIONS.removeLink).execute({ link, target }),
      'AWM-VAL-001',
    );
    expect(notLink.details.reason).toBe('not-a-link');
    fs.rmdirSync(link);
    linkDirectory(other, link);
    const mismatch = await expectAwmError(
      handler(STEP_ACTIONS.removeLink).execute({ link, target }),
      'AWM-VAL-001',
    );
    expect(mismatch.details.reason).toBe('link-target-mismatch');
    expect(isSymlink(link)).toBe(true);
  });

  posixIt('understands relative link targets', async () => {
    const { handler } = setup();
    const { target, link } = targets();
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.relative(path.dirname(link), target), link, 'dir');
    await handler(STEP_ACTIONS.removeLink).execute({ link, target });
    expect(exists(link)).toBe(false);
  });

  it('undo of remove-link refuses to replace whatever took the place of the link', async () => {
    const { handler } = setup();
    const { target, other, link } = targets();
    writeFile(path.join(link, 'user.txt'), 'user');
    await expectAwmError(handler(STEP_ACTIONS.removeLink).undo({ link, target }), 'AWM-FS-010');
    fs.rmSync(link, { recursive: true });
    linkDirectory(other, link);
    await expectAwmError(handler(STEP_ACTIONS.removeLink).undo({ link, target }), 'AWM-FS-010');
  });
});

describe(STEP_ACTIONS.quarantine, () => {
  it('moves the path to transactions/<quarantineName> and undo moves it back (idempotent)', async () => {
    const { handler, quarantine } = setup();
    const step = handler(STEP_ACTIONS.quarantine);
    const target = path.join(tmp(), 'old-account');
    writeFile(path.join(target, 'projects', 's.jsonl'), 's');
    const params = { path: target, quarantineName: 'account-1' };

    await step.execute(params);
    const placed = quarantine.locate(STEP_QUARANTINE_LABEL, 'account-1');
    expect(readFile(path.join(placed, 'projects', 's.jsonl'))).toBe('s');
    expect(exists(target)).toBe(false);
    await expectAwmError(
      step.execute({ path: path.join(tmp(), 'x'), quarantineName: 'account-1' }),
      'AWM-FS-001',
    );

    await step.undo(params);
    expect(readFile(path.join(target, 'projects', 's.jsonl'))).toBe('s');
    expect(exists(placed)).toBe(false);
    await step.undo(params);
    expect(readFile(path.join(target, 'projects', 's.jsonl'))).toBe('s');
  });

  it('never overwrites a taken quarantine name', async () => {
    const { handler } = setup();
    const a = path.join(tmp(), 'a.txt');
    const b = path.join(tmp(), 'b.txt');
    writeFile(a, 'a');
    writeFile(b, 'b');
    await handler(STEP_ACTIONS.quarantine).execute({ path: a, quarantineName: 'same' });
    await expectAwmError(
      handler(STEP_ACTIONS.quarantine).execute({ path: b, quarantineName: 'same' }),
      'AWM-FS-010',
    );
    expect(readFile(b)).toBe('b');
  });

  it('undo reports a conflict when the original place is taken, and logs when both are gone', async () => {
    const { handler, log } = setup();
    const target = path.join(tmp(), 'f.txt');
    writeFile(target, 'original');
    const params = { path: target, quarantineName: 'q1' };
    await handler(STEP_ACTIONS.quarantine).execute(params);
    writeFile(target, 'newcomer');
    await expectAwmError(handler(STEP_ACTIONS.quarantine).undo(params), 'AWM-FS-010');
    expect(readFile(target)).toBe('newcomer');

    await handler(STEP_ACTIONS.quarantine).undo({
      path: path.join(tmp(), 'never-existed'),
      quarantineName: 'q2',
    });
    expect(log.text()).toContain('neither the quarantined item nor its original');
  });
});
