/**
 * Executable hijacking: a workspace (the current directory, relative PATH entries, relative executable
 * names, NTFS alternate data streams) must never decide which program is started.
 */
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AwmError } from '../../../src/core/errors';
import {
  findOnPath,
  validateExecutable,
  type ExecutableFileSystem,
} from '../../../src/infrastructure/process/executables';
import {
  NodeProcessRunner,
  type SpawnFunction,
} from '../../../src/infrastructure/process/node-process-runner';

const IS_WINDOWS = process.platform === 'win32';

let workDir: string;

beforeEach(async () => {
  workDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'awm-hijack-')));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function plant(directory: string, name: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, name);
  await writeFile(file, '#!/bin/sh\necho planted\n');
  await chmod(file, 0o755);
  return file;
}

/** A file system in which nothing exists; it records every path it is asked about. */
function recordingFileSystem(): {
  readonly fileSystem: ExecutableFileSystem;
  readonly probed: string[];
} {
  const probed: string[] = [];
  const missing = (filePath: string): Promise<never> => {
    probed.push(filePath);
    return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
  };
  return { probed, fileSystem: { realpath: missing, stat: missing, access: missing } };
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

describe('PATH lookup ignores the current directory', () => {
  it.skipIf(IS_WINDOWS)(
    'does not find executables planted in the current directory through "", "." or relative entries',
    async () => {
      await plant(workDir, 'claude');
      await plant(path.join(workDir, 'bin'), 'claude');
      const trustedDir = path.join(workDir, 'trusted');
      const trusted = await plant(trustedDir, 'claude');
      const original = process.cwd();
      process.chdir(workDir);
      try {
        const relativeOnly = ['', '.', 'bin', './bin', '../' + path.basename(workDir)].join(':');
        await expect(
          findOnPath(['claude'], { PATH: relativeOnly }, process.platform),
        ).resolves.toBeUndefined();
        await expect(
          findOnPath(['claude'], { PATH: `.:bin::${trustedDir}` }, process.platform),
        ).resolves.toBe(trusted);
      } finally {
        process.chdir(original);
      }
    },
  );

  it('never probes relative locations under POSIX rules', async () => {
    const { fileSystem, probed } = recordingFileSystem();
    await findOnPath(
      ['claude'],
      { PATH: ':.:bin:./x:../y:~/z:/opt/claude/bin' },
      'linux',
      fileSystem,
    );
    expect(probed).toEqual(['/opt/claude/bin/claude']);
  });

  it('never probes relative, rooted or drive-relative locations under Windows rules', async () => {
    const { fileSystem, probed } = recordingFileSystem();
    const env = { Path: ';.;bin;.\\x;..\\y;\\rooted;C:relative;C:\\npm', PATHEXT: '.EXE;.CMD' };
    await findOnPath(['claude'], env, 'win32', fileSystem);
    expect(probed).toEqual(['C:\\npm\\claude.EXE', 'C:\\npm\\claude.CMD']);
  });
});

describe('executables must be given as absolute paths', () => {
  it.each(['claude', './claude', 'bin/claude'])(
    'validateExecutable refuses %j without resolving it',
    async (name) => {
      const { fileSystem, probed } = recordingFileSystem();
      const error = await rejectionOf(validateExecutable(name, process.platform, fileSystem));
      expect(error.code).toBe('AWM-VAL-001');
      expect(probed).toEqual([]);
    },
  );

  it.each(['claude', 'claude.cmd', './claude', 'node_modules/.bin/claude'])(
    'the runner refuses the relative executable %j instead of letting the OS search for it',
    async (executable) => {
      const spawn = vi.fn<SpawnFunction>(() => {
        throw new Error('must not spawn');
      });
      const runner = new NodeProcessRunner({ spawn, baseEnv: {} });
      const error = await rejectionOf(
        runner.run({ executable, args: ['--version'], cwd: workDir, timeoutMs: 5_000 }),
      );
      expect(error.code).toBe('AWM-VAL-001');
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it('the runner refuses a relative working directory', async () => {
    const spawn = vi.fn<SpawnFunction>(() => {
      throw new Error('must not spawn');
    });
    const runner = new NodeProcessRunner({ spawn, baseEnv: {} });
    const error = await rejectionOf(
      runner.run({
        executable: process.execPath,
        args: [],
        cwd: 'untrusted-workspace',
        timeoutMs: 5_000,
      }),
    );
    expect(error.details).toMatchObject({ field: 'cwd', reason: 'not-absolute' });
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('Windows alternate data streams cannot disguise a batch file', () => {
  it('validateExecutable rejects a stream path', async () => {
    const error = await rejectionOf(
      validateExecutable('C:\\npm\\claude.cmd::$DATA', 'win32', recordingFileSystem().fileSystem),
    );
    expect(error.details).toEqual({ field: 'executable', reason: 'alternate-data-stream' });
  });

  it('the runner rejects a stream path before spawning', async () => {
    const spawn = vi.fn<SpawnFunction>(() => {
      throw new Error('must not spawn');
    });
    const runner = new NodeProcessRunner({ platform: 'win32', spawn, baseEnv: {} });
    const executable = `${path.join(os.tmpdir(), 'npm', 'claude.cmd')}:payload.exe`;
    const error = await rejectionOf(
      runner.run({ executable, args: ['&calc'], cwd: workDir, timeoutMs: 5_000 }),
    );
    expect(error.details).toMatchObject({ field: 'executable', reason: 'alternate-data-stream' });
    expect(spawn).not.toHaveBeenCalled();
  });
});
