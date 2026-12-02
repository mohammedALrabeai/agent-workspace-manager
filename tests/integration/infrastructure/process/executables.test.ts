/**
 * validateExecutable / findOnPath against the real file system, using fake executables (shebang +
 * chmod 755) inside a temp directory under os.tmpdir() that is removed after each test.
 */
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AwmError } from '../../../../src/core/errors';
import { findOnPath, validateExecutable } from '../../../../src/infrastructure/process/executables';
import { NodeProcessRunner } from '../../../../src/infrastructure/process/node-process-runner';

const PLATFORM = process.platform;
const IS_WINDOWS = PLATFORM === 'win32';
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;

let workDir: string;

beforeEach(async () => {
  workDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'awm-exec-')));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function fakeExecutable(directory: string, name: string, mode = 0o755): Promise<string> {
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, name);
  await writeFile(file, `#!/bin/sh\necho "fake ${name}"\n`);
  await chmod(file, mode);
  return file;
}

async function rejectionOf(promise: Promise<unknown>): Promise<AwmError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('expected the promise to reject with an AwmError');
}

describe.skipIf(IS_WINDOWS)('validateExecutable on the real file system (POSIX)', () => {
  it('returns the canonical path of an executable that can then be run', async () => {
    const tool = await fakeExecutable(workDir, 'tool');
    const validated = await validateExecutable(tool, PLATFORM);
    expect(validated).toBe(tool);
    const result = await new NodeProcessRunner().run({
      executable: validated,
      args: [],
      cwd: workDir,
      timeoutMs: 10_000,
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: 'fake tool\n' });
  });

  it('resolves symbolic links to their final target', async () => {
    const target = await fakeExecutable(path.join(workDir, 'versions', '2.0.0'), 'claude');
    const bin = path.join(workDir, 'bin');
    await mkdir(bin);
    await symlink(target, path.join(bin, 'claude'));
    await expect(validateExecutable(path.join(bin, 'claude'), PLATFORM)).resolves.toBe(target);
  });

  it('canonicalizes paths with "." and ".." segments', async () => {
    const tool = await fakeExecutable(path.join(workDir, 'a'), 'tool');
    const indirect = `${workDir}/a/../a/./tool`;
    await expect(validateExecutable(indirect, PLATFORM)).resolves.toBe(tool);
  });

  it.each(['tool', './tool', '../tool', 'bin/tool'])(
    'rejects the relative path %j with AWM-VAL-001',
    async (relative) => {
      const error = await rejectionOf(validateExecutable(relative, PLATFORM));
      expect(error.code).toBe('AWM-VAL-001');
      expect(error.details).toEqual({ field: 'executable', reason: 'not-absolute' });
    },
  );

  it('reports a missing file as AWM-CMP-001 not-found', async () => {
    const error = await rejectionOf(validateExecutable(path.join(workDir, 'missing'), PLATFORM));
    expect(error.code).toBe('AWM-CMP-001');
    expect(error.details).toEqual({ reason: 'not-found', errno: 'ENOENT' });
  });

  it('reports a path through a regular file as not-found (ENOTDIR)', async () => {
    const tool = await fakeExecutable(workDir, 'tool');
    const error = await rejectionOf(validateExecutable(path.join(tool, 'inside'), PLATFORM));
    expect(error.details).toEqual({ reason: 'not-found', errno: 'ENOTDIR' });
  });

  it('reports a dangling symbolic link as not-found', async () => {
    const link = path.join(workDir, 'dangling');
    await symlink(path.join(workDir, 'nowhere'), link);
    const error = await rejectionOf(validateExecutable(link, PLATFORM));
    expect(error.details).toEqual({ reason: 'not-found', errno: 'ENOENT' });
  });

  it('reports a directory as AWM-CMP-001 not-a-file', async () => {
    const directory = path.join(workDir, 'tool');
    await mkdir(directory);
    await chmod(directory, 0o755);
    const error = await rejectionOf(validateExecutable(directory, PLATFORM));
    expect(error.code).toBe('AWM-CMP-001');
    expect(error.details).toMatchObject({ reason: 'not-a-file' });
  });

  it('reports a file without execute permission as AWM-CMP-001 not-executable', async () => {
    const tool = await fakeExecutable(workDir, 'tool', 0o644);
    const error = await rejectionOf(validateExecutable(tool, PLATFORM));
    expect(error.code).toBe('AWM-CMP-001');
    expect(error.details).toEqual({ reason: 'not-executable', errno: 'EACCES' });
  });

  it.skipIf(IS_ROOT)(
    'requires the execute bit that applies to this process, not just any execute bit',
    async () => {
      const tool = await fakeExecutable(workDir, 'tool', 0o611);
      const error = await rejectionOf(validateExecutable(tool, PLATFORM));
      expect(error.details).toMatchObject({ reason: 'not-executable' });
    },
  );

  it.skipIf(IS_ROOT)(
    'reports a file inside an unsearchable directory as inaccessible',
    async () => {
      const locked = path.join(workDir, 'locked');
      await fakeExecutable(locked, 'tool');
      await chmod(locked, 0o000);
      try {
        const error = await rejectionOf(validateExecutable(path.join(locked, 'tool'), PLATFORM));
        expect(error.code).toBe('AWM-CMP-001');
        expect(error.details).toEqual({ reason: 'inaccessible', errno: 'EACCES' });
      } finally {
        await chmod(locked, 0o755);
      }
    },
  );
});

describe.skipIf(IS_WINDOWS)('findOnPath on the real file system (POSIX)', () => {
  it('returns the first match in PATH order', async () => {
    const first = await fakeExecutable(path.join(workDir, 'first'), 'claude');
    await fakeExecutable(path.join(workDir, 'second'), 'claude');
    const env = {
      PATH: [path.join(workDir, 'first'), path.join(workDir, 'second')].join(path.delimiter),
    };
    await expect(findOnPath(['claude'], env, PLATFORM)).resolves.toBe(first);
  });

  it('skips non-executable files and directories with the same name', async () => {
    await fakeExecutable(path.join(workDir, 'a'), 'claude', 0o644);
    await mkdir(path.join(workDir, 'b', 'claude'), { recursive: true });
    const usable = await fakeExecutable(path.join(workDir, 'c'), 'claude');
    const env = {
      PATH: ['a', 'b', 'c'].map((dir) => path.join(workDir, dir)).join(path.delimiter),
    };
    await expect(findOnPath(['claude'], env, PLATFORM)).resolves.toBe(usable);
  });

  it('returns the canonical target of a symlinked executable on PATH', async () => {
    const target = await fakeExecutable(path.join(workDir, 'pkg'), 'cli.js');
    const bin = path.join(workDir, 'bin');
    await mkdir(bin);
    await symlink(target, path.join(bin, 'claude'));
    await expect(findOnPath(['claude'], { PATH: bin }, PLATFORM)).resolves.toBe(target);
  });

  it('tries the names in order within each directory', async () => {
    const dir = path.join(workDir, 'bin');
    const preferred = await fakeExecutable(dir, 'claude-preferred');
    await fakeExecutable(dir, 'claude-fallback');
    await expect(
      findOnPath(['claude-preferred', 'claude-fallback'], { PATH: dir }, PLATFORM),
    ).resolves.toBe(preferred);
    await expect(
      findOnPath(['claude-missing', 'claude-fallback'], { PATH: dir }, PLATFORM),
    ).resolves.toBe(path.join(dir, 'claude-fallback'));
  });

  it('returns undefined when nothing matches or PATH is unset', async () => {
    await fakeExecutable(path.join(workDir, 'bin'), 'other');
    await expect(
      findOnPath(['claude'], { PATH: path.join(workDir, 'bin') }, PLATFORM),
    ).resolves.toBeUndefined();
    await expect(findOnPath(['claude'], {}, PLATFORM)).resolves.toBeUndefined();
  });
});

describe.skipIf(!IS_WINDOWS)('executables on the real file system (Windows)', () => {
  async function plainFile(directory: string, name: string): Promise<string> {
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, name);
    await writeFile(file, '@echo off\r\n');
    return realpath(file);
  }

  it('accepts .cmd shims and rejects files Windows cannot start', async () => {
    const shim = await plainFile(workDir, 'tool.cmd');
    await expect(validateExecutable(shim, PLATFORM)).resolves.toBe(shim);
    for (const name of ['tool.ps1', 'tool']) {
      const error = await rejectionOf(validateExecutable(await plainFile(workDir, name), PLATFORM));
      expect(error.details).toMatchObject({ reason: 'not-executable' });
    }
  });

  it('honours PATHEXT when looking up a command without extension', async () => {
    const shim = await plainFile(path.join(workDir, 'npm'), 'claude.cmd');
    await plainFile(path.join(workDir, 'npm'), 'claude');
    const env = { Path: path.join(workDir, 'npm'), PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    await expect(findOnPath(['claude'], env, PLATFORM)).resolves.toBe(shim);
  });
});
