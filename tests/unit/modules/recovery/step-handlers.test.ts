import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import { NodeFilePublisher } from '../../../../src/infrastructure/fs/file-publish';
import { NodeFileSystem } from '../../../../src/infrastructure/fs/node-file-system';
import type { FileStat } from '../../../../src/infrastructure/fs/types';
import { treeDigest } from '../../../../src/modules/recovery/copy-identity';
import { Quarantine } from '../../../../src/modules/recovery/quarantine';
import {
  createBuiltInStepHandlers,
  ROLLBACK_QUARANTINE_LABEL,
  STEP_QUARANTINE_LABEL,
} from '../../../../src/modules/recovery/step-handlers';
import type { ValidatingStepHandler } from '../../../../src/modules/recovery/transaction-manager';
import { STEP_ACTIONS, leftResidue } from '../../../../src/modules/recovery/types';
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
      [
        STEP_ACTIONS.mkdir,
        { path: `${abs('a')}${path.sep}..${path.sep}b` },
        'path',
        'parent-segment',
      ],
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

  it('moves a partial copy into the quarantine when the copy fails; the final name is never used', async () => {
    const { fs: fsys, handler, rollbackDir } = setup();
    const from = path.join(tmp(), 'big.bin');
    const to = path.join(tmp(), 'copy.bin');
    writeFile(from, 'complete content');
    let partialAt = '';
    fsys.failOn('copyFile', new AwmError('AWM-FS-003', { details: { errno: 'ENOSPC' } }), {
      before: (args) => {
        partialAt = String(args[1]);
        writeFile(partialAt, 'compl');
        expect(exists(to)).toBe(false);
      },
    });
    const error = await expectAwmError(
      handler(STEP_ACTIONS.copyFile).execute({ from, to }),
      'AWM-FS-003',
    );
    expect(leftResidue(error)).toBe(false);
    expect(partialAt).toBe(path.join(tmp(), '.copy.bin.awm-tmp'));
    expect(exists(to)).toBe(false);
    expect(exists(partialAt)).toBe(false);
    const [name] = quarantinedNames(rollbackDir);
    expect(readFile(path.join(rollbackDir, name ?? ''))).toBe('compl');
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

  it('reports the copy error and marks it as leaving something behind when the cleanup fails as well', async () => {
    const { fs: fsys, handler, log } = setup();
    const from = path.join(tmp(), 'a.txt');
    const to = path.join(tmp(), 'b.txt');
    const temp = path.join(tmp(), '.b.txt.awm-tmp');
    writeFile(from, 'a');
    fsys.failOn('copyFile', new Error('disk on fire'), {
      before: () => writeFile(temp, 'partial'),
    });
    fsys.failOn('rename', new AwmError('AWM-PERM-001'));
    const error = await expectAwmError(
      handler(STEP_ACTIONS.copyFile).execute({ from, to }),
      'AWM-FS-003',
    );
    // F4: the transaction manager must not call this journal rolled back.
    expect(leftResidue(error)).toBe(true);
    expect(log.text()).toContain('A failed copy could not be cleaned up');
    expect(readFile(temp)).toBe('partial');
    expect(exists(to)).toBe(false);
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
      before: (args) => writeFile(path.join(String(args[1]), 'a.txt'), 'a'),
    });
    await expectAwmError(handler(STEP_ACTIONS.copyDir).execute({ from, to }), 'AWM-FS-003');
    expect(exists(to)).toBe(false);
    expect(exists(path.join(tmp(), '.dst.awm-tmp'))).toBe(false);
    expect(quarantinedNames(rollbackDir)).toHaveLength(1);
  });
});

describe('copies are written to a temporary sibling, verified and published without replacing', () => {
  const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
  const INTERRUPTED = { executed: 'interrupted' } as const;
  const COMPLETED = { executed: 'completed' } as const;

  function fileCase(): { from: string; to: string; temp: string } {
    const from = path.join(tmp(), 'source', 'session.jsonl');
    const to = path.join(tmp(), 'target', 'session.jsonl');
    writeFile(from, 'line 1\nline 2\n');
    fs.mkdirSync(path.dirname(to), { recursive: true });
    return { from, to, temp: path.join(tmp(), 'target', '.session.jsonl.tok-12345678.awm-tmp') };
  }

  it('validates the temporary name and the journaled digest before anything touches the disk', () => {
    const { handler } = setup();
    const { from, to, temp } = fileCase();
    const reasonOf = (action: string, params: Record<string, string>): unknown => {
      try {
        handler(action).validate(params);
      } catch (error) {
        return `${String((error as AwmError).details.field)}:${String((error as AwmError).details.reason)}`;
      }
      return 'valid';
    };
    expect(reasonOf(STEP_ACTIONS.copyFile, { from, to, temp, sha256: sha('x') })).toBe('valid');
    expect(reasonOf(STEP_ACTIONS.copyFile, { from, to })).toBe('valid');
    // Not next to the destination, not a temporary name, or the destination itself.
    for (const bad of [
      path.join(tmp(), 'elsewhere', '.session.jsonl.tok.awm-tmp'),
      path.join(tmp(), 'target', 'other.jsonl'),
      path.join(tmp(), 'target', 'session.awm-tmp'),
      to,
    ]) {
      expect(reasonOf(STEP_ACTIONS.copyFile, { from, to, temp: bad })).toBe(
        'temp:not-a-temporary-sibling',
      );
    }
    expect(reasonOf(STEP_ACTIONS.copyFile, { from, to, temp: 'relative.awm-tmp' })).toBe(
      'temp:not-absolute',
    );
    expect(reasonOf(STEP_ACTIONS.copyFile, { from, to, sha256: 'ABC' })).toBe(
      'sha256:not-a-sha256',
    );
    expect(reasonOf(STEP_ACTIONS.copyDir, { from, to, tree: 'xyz' })).toBe('tree:not-a-sha256');
  });

  it('shows the final name only when the complete, verified file is there', async () => {
    const { fs: fsys, handler } = setup();
    const { from, to, temp } = fileCase();
    const seen: string[] = [];
    fsys.onCall('sha256File', () => {
      seen.push(`temp:${readFile(temp)}`, `final:${String(exists(to))}`);
    });
    await handler(STEP_ACTIONS.copyFile).execute({
      from,
      to,
      temp,
      sha256: sha('line 1\nline 2\n'),
    });
    expect(seen).toEqual(['temp:line 1\nline 2\n', 'final:false']);
    expect(readFile(to)).toBe('line 1\nline 2\n');
    expect(fs.readdirSync(path.dirname(to))).toEqual(['session.jsonl']);
    if (!isWindowsHost) expect(fs.statSync(to).nlink).toBe(1);
  });

  it('refuses to publish bytes that differ from the journaled SHA-256 (AWM-FS-009) and moves them aside', async () => {
    const { handler, rollbackDir } = setup();
    const { from, to, temp } = fileCase();
    const error = await expectAwmError(
      handler(STEP_ACTIONS.copyFile).execute({ from, to, temp, sha256: sha('something else') }),
      'AWM-FS-009',
    );
    expect(error.details).toMatchObject({ reason: 'copy-checksum-mismatch' });
    expect(leftResidue(error)).toBe(false);
    expect(fs.readdirSync(path.dirname(to))).toEqual([]);
    expect(quarantinedNames(rollbackDir)).toHaveLength(1);
  });

  it('never replaces a file that appears under the final name while the copy is written', async () => {
    const { fs: fsys, handler, rollbackDir } = setup();
    const { from, to, temp } = fileCase();
    fsys.onCall('sha256File', () => writeFile(to, 'theirs'));
    await expectAwmError(
      handler(STEP_ACTIONS.copyFile).execute({ from, to, temp, sha256: sha('line 1\nline 2\n') }),
      'AWM-FS-010',
    );
    expect(readFile(to)).toBe('theirs');
    expect(exists(temp)).toBe(false);
    // Only this step's own temporary file was moved aside.
    const [name] = quarantinedNames(rollbackDir);
    expect(readFile(path.join(rollbackDir, name ?? ''))).toBe('line 1\nline 2\n');
    expect(quarantinedNames(rollbackDir)).toHaveLength(1);
  });

  it('takes the published file away again when publishing fails after the name was given', async () => {
    const fsys = new FaultyFileSystem(new NodeFileSystem());
    const log = memoryLogger();
    const quarantine = new Quarantine({
      fs: fsys,
      clock: testClock(),
      ids: sequentialIds(),
      dataRoot: path.join(tmp(), 'data'),
      logger: log.logger,
    });
    const real = new NodeFilePublisher();
    const [copy] = createBuiltInStepHandlers({
      fs: fsys,
      quarantine,
      logger: log.logger,
      publisher: {
        syncFile: (file) => real.syncFile(file),
        // The name is given (hard link), then removing the temporary name fails.
        publishFile: async (temp, destination) => {
          fs.linkSync(temp, destination);
          throw new AwmError('AWM-FS-003', { details: { errno: 'EIO' } });
        },
      },
    }).filter((h) => h.action === STEP_ACTIONS.copyFile);
    const { from, to, temp } = fileCase();
    await expectAwmError(copy?.execute({ from, to, temp }) ?? Promise.resolve(), 'AWM-FS-003');
    expect(fs.readdirSync(path.dirname(to))).toEqual([]);
    expect(
      quarantinedNames(path.join(quarantine.rootPath, ROLLBACK_QUARANTINE_LABEL)),
    ).toHaveLength(2);
  });

  describe('undo of fs.copy-file', () => {
    it('moves an unfinished temporary file to the quarantine (interrupted step)', async () => {
      const { handler, rollbackDir } = setup();
      const { from, to, temp } = fileCase();
      writeFile(temp, 'line 1\nli');
      await handler(STEP_ACTIONS.copyFile).undo({ from, to, temp, sha256: sha('x') }, INTERRUPTED);
      expect(fs.readdirSync(path.dirname(to))).toEqual([]);
      expect(quarantinedNames(rollbackDir)).toHaveLength(1);
      // Nothing left: a second undo is a no-op.
      await handler(STEP_ACTIONS.copyFile).undo({ from, to, temp, sha256: sha('x') }, INTERRUPTED);
      expect(quarantinedNames(rollbackDir)).toHaveLength(1);
    });

    it('moves the copy to the quarantine only while it has the journaled SHA-256 (F6)', async () => {
      const { handler, rollbackDir } = setup();
      const { from, to, temp } = fileCase();
      const params = { from, to, temp, sha256: sha('line 1\nline 2\n') };
      await handler(STEP_ACTIONS.copyFile).execute(params);
      fs.appendFileSync(to, 'line 3, written by the target account\n');

      for (const context of [COMPLETED, INTERRUPTED]) {
        const error = await expectAwmError(
          handler(STEP_ACTIONS.copyFile).undo(params, context),
          'AWM-FS-010',
        );
        expect(error.details).toMatchObject({ reason: 'undo-conflict' });
      }
      expect(readFile(to)).toContain('written by the target account');
      expect(quarantinedNames(rollbackDir)).toEqual([]);

      fs.writeFileSync(to, 'line 1\nline 2\n');
      await handler(STEP_ACTIONS.copyFile).undo(params);
      expect(exists(to)).toBe(false);
      expect(quarantinedNames(rollbackDir)).toHaveLength(1);
    });

    it('refuses a directory or link that took the place of the copy', async () => {
      const { handler } = setup();
      const { from, to, temp } = fileCase();
      fs.mkdirSync(to);
      await expectAwmError(
        handler(STEP_ACTIONS.copyFile).undo({ from, to, temp, sha256: sha('x') }),
        'AWM-FS-010',
      );
      expect(fs.statSync(to).isDirectory()).toBe(true);
    });

    it('leaves a foreign file under the final name alone while the temporary file still exists', async () => {
      const { handler, rollbackDir, log } = setup();
      const { from, to, temp } = fileCase();
      writeFile(temp, 'line 1\n');
      writeFile(to, 'not ours');
      const params = { from, to, temp, sha256: sha('line 1\nline 2\n') };
      await handler(STEP_ACTIONS.copyFile).undo(params, INTERRUPTED);
      expect(readFile(to)).toBe('not ours');
      expect(exists(temp)).toBe(false);
      expect(quarantinedNames(rollbackDir)).toHaveLength(1);
      expect(log.text()).toContain('never published');
    });

    posixIt(
      'takes both names when the process died between the link and removing the temporary name',
      async () => {
        const { handler, rollbackDir } = setup();
        const { from, to, temp } = fileCase();
        writeFile(temp, 'line 1\nline 2\n');
        fs.linkSync(temp, to);
        const params = { from, to, temp, sha256: sha('line 1\nline 2\n') };
        await handler(STEP_ACTIONS.copyFile).undo(params, INTERRUPTED);
        expect(fs.readdirSync(path.dirname(to))).toEqual([]);
        expect(quarantinedNames(rollbackDir)).toHaveLength(2);
      },
    );

    it('without a journaled digest (older journals) accepts only bytes of the source: the copy or a prefix of it', async () => {
      const { handler, rollbackDir } = setup();
      const { from, to } = fileCase();
      const undo = (): Promise<void> =>
        handler(STEP_ACTIONS.copyFile).undo({ from, to }, INTERRUPTED);

      writeFile(to, 'line 1\nli'); // an interrupted in-place copy
      await undo();
      expect(exists(to)).toBe(false);

      writeFile(to, 'line 1\nline 2\n'); // the complete copy
      await undo();
      expect(exists(to)).toBe(false);
      expect(quarantinedNames(rollbackDir)).toHaveLength(2);

      for (const foreign of ['line 1\nLINE 2\n', 'line 1\nline 2\nline 3\n', 'x']) {
        writeFile(to, foreign);
        await expectAwmError(undo(), 'AWM-FS-010');
        expect(readFile(to)).toBe(foreign);
      }
      fs.rmSync(from);
      writeFile(to, 'line 1\n');
      await expectAwmError(undo(), 'AWM-FS-010');
      expect(quarantinedNames(rollbackDir)).toHaveLength(2);
    });
  });

  describe('fs.copy-dir', () => {
    function dirCase(): { from: string; to: string; temp: string } {
      const from = path.join(tmp(), 'source', 'subagents');
      writeFile(path.join(from, 'agent-1.jsonl'), 'one\n');
      writeFile(path.join(from, 'nested', 'agent-2.jsonl'), 'two\n');
      const to = path.join(tmp(), 'target', 'subagents');
      fs.mkdirSync(path.dirname(to), { recursive: true });
      return { from, to, temp: path.join(tmp(), 'target', '.subagents.tok-12345678.awm-tmp') };
    }
    const digestOf = (root: string, foreignEntries: 'skip' | 'include'): Promise<string> =>
      treeDigest(new NodeFileSystem(), root, { foreignEntries });

    it('copies into the temporary folder, verifies its digest and publishes it by a rename', async () => {
      const { fs: fsys, handler } = setup();
      const { from, to, temp } = dirCase();
      const tree = await digestOf(from, 'skip');
      let finalDuringCopy = true;
      fsys.onCall('copyDir', (args) => {
        expect(args[1]).toBe(temp);
        finalDuringCopy = exists(to);
      });
      await handler(STEP_ACTIONS.copyDir).execute({ from, to, temp, tree });
      expect(finalDuringCopy).toBe(false);
      expect(listTree(to)).toEqual(['agent-1.jsonl', 'nested/', 'nested/agent-2.jsonl']);
      expect(fs.readdirSync(path.dirname(to))).toEqual(['subagents']);
      expect(await digestOf(to, 'include')).toBe(tree);
    });

    it('refuses to publish a folder that differs from the journaled digest', async () => {
      const { fs: fsys, handler, rollbackDir } = setup();
      const { from, to, temp } = dirCase();
      const tree = await digestOf(from, 'skip');
      // The source changes while it is copied.
      fsys.onCall('copyDir', () => writeFile(path.join(from, 'agent-3.jsonl'), 'late\n'));
      await expectAwmError(
        handler(STEP_ACTIONS.copyDir).execute({ from, to, temp, tree }),
        'AWM-FS-009',
      );
      expect(fs.readdirSync(path.dirname(to))).toEqual([]);
      expect(quarantinedNames(rollbackDir)).toHaveLength(1);
    });

    it('undo moves the unfinished temporary folder and - only while unchanged - the published folder', async () => {
      const { handler, rollbackDir } = setup();
      const { from, to, temp } = dirCase();
      const params = { from, to, temp, tree: await digestOf(from, 'skip') };
      await handler(STEP_ACTIONS.copyDir).execute(params);

      writeFile(path.join(to, 'agent-9.jsonl'), 'added by the target account\n');
      await expectAwmError(handler(STEP_ACTIONS.copyDir).undo(params), 'AWM-FS-010');
      expect(readFile(path.join(to, 'agent-9.jsonl'))).toContain('added by the target account');
      fs.rmSync(path.join(to, 'agent-9.jsonl'));

      if (!isWindowsHost) {
        // A link inside the copy is not something the step created either.
        fs.symlinkSync(from, path.join(to, 'link'), 'dir');
        await expectAwmError(handler(STEP_ACTIONS.copyDir).undo(params), 'AWM-FS-010');
        fs.unlinkSync(path.join(to, 'link'));
      }

      writeFile(path.join(temp, 'agent-1.jsonl'), 'o');
      await handler(STEP_ACTIONS.copyDir).undo(params, INTERRUPTED);
      expect(fs.readdirSync(path.dirname(to))).toEqual([]);
      expect(quarantinedNames(rollbackDir)).toHaveLength(2);
    });

    it('without a journaled digest (older journals) accepts only a folder made of parts of the source', async () => {
      const { handler, rollbackDir } = setup();
      const { from, to } = dirCase();
      const undo = (): Promise<void> =>
        handler(STEP_ACTIONS.copyDir).undo({ from, to }, INTERRUPTED);

      // An interrupted in-place copy: one file complete, one cut off, one not yet there.
      writeFile(path.join(to, 'agent-1.jsonl'), 'one\n');
      writeFile(path.join(to, 'nested', 'agent-2.jsonl'), 'tw');
      await undo();
      expect(exists(to)).toBe(false);
      expect(quarantinedNames(rollbackDir)).toHaveLength(1);

      for (const [file, content] of [
        ['agent-1.jsonl', 'ONE\n'],
        ['unknown.jsonl', 'one\n'],
        ['nested/agent-2.jsonl/deeper.txt', 'x'],
      ] as const) {
        writeFile(path.join(to, file), content);
        await expectAwmError(undo(), 'AWM-FS-010');
        expect(exists(to)).toBe(true);
        fs.rmSync(to, { recursive: true });
      }
      if (!isWindowsHost) {
        fs.mkdirSync(to);
        fs.symlinkSync(from, path.join(to, 'nested'), 'dir');
        await expectAwmError(undo(), 'AWM-FS-010');
        fs.rmSync(to, { recursive: true });
      }
      writeFile(path.join(to, 'agent-1.jsonl'), 'one\n');
      fs.rmSync(from, { recursive: true });
      await expectAwmError(undo(), 'AWM-FS-010');
    });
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
