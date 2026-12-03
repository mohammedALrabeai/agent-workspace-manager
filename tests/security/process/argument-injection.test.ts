/**
 * Command-injection attempts through process arguments. Without a shell (POSIX, and Windows .exe) the
 * payloads must reach the program literally and never execute; on the Windows batch-file path (cmd.exe)
 * they must be rejected before cmd.exe is started (BatBadBut).
 */
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AwmError } from '../../../src/core/errors';
import {
  NodeProcessRunner,
  type SpawnFunction,
} from '../../../src/infrastructure/process/node-process-runner';
import { buildCmdCommandLine } from '../../../src/infrastructure/process/windows-command-line';

const IS_WINDOWS = process.platform === 'win32';
const BATCH = path.join(os.tmpdir(), 'npm', 'claude.cmd');

/** Each payload tries to create the file PWNED in the working directory. */
const PAYLOADS: readonly string[] = [
  '; touch PWNED',
  '&& touch PWNED',
  '|| touch PWNED',
  '| touch PWNED',
  '$(touch PWNED)',
  '`touch PWNED`',
  'status\ntouch PWNED',
  'status\r\ntouch PWNED',
  '"; touch PWNED; echo "',
  "'; touch PWNED; echo '",
  '" & type nul > PWNED & "',
  '> PWNED',
  '%COMSPEC% /c type nul > PWNED',
  '!COMSPEC! /c type nul > PWNED',
  '^& type nul > PWNED',
  '(type nul > PWNED)',
];

let workDir: string;

beforeEach(async () => {
  workDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'awm-inject-')));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function rejectionOf(promise: Promise<unknown>): Promise<AwmError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('expected the promise to reject with an AwmError');
}

/** Splits a command line with the Microsoft C runtime rules (what node.exe started by a shim applies). */
function parseMsvcrtCommandLine(commandLine: string): string[] {
  const args: string[] = [];
  let current = '';
  let inQuotes = false;
  let inToken = false;
  let i = 0;
  while (i < commandLine.length) {
    const char = commandLine.charAt(i);
    if (char === '\\') {
      let end = i;
      while (commandLine.charAt(end) === '\\') end += 1;
      const count = end - i;
      const quoteFollows = commandLine.charAt(end) === '"';
      current += '\\'.repeat(quoteFollows ? Math.floor(count / 2) : count);
      if (quoteFollows && count % 2 === 1) {
        current += '"';
        end += 1;
      }
      i = end;
      inToken = true;
    } else if (char === '"') {
      if (inQuotes && commandLine.charAt(i + 1) === '"') {
        current += '"';
        i += 2;
      } else {
        inQuotes = !inQuotes;
        i += 1;
      }
      inToken = true;
    } else if ((char === ' ' || char === '\t') && !inQuotes) {
      if (inToken) args.push(current);
      current = '';
      inToken = false;
      i += 1;
    } else {
      current += char;
      inToken = true;
      i += 1;
    }
  }
  if (inToken) args.push(current);
  return args;
}

/** Deterministic PRNG (mulberry32) so the property test is reproducible. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('arguments are data, never commands, when no shell is involved', () => {
  it('passes every payload literally to a directly spawned program', async () => {
    const result = await new NodeProcessRunner().run({
      executable: process.execPath,
      args: [
        '-e',
        'process.stdout.write(JSON.stringify(process.argv.slice(1)))',
        '--',
        ...PAYLOADS,
      ],
      cwd: workDir,
      timeoutMs: 15_000,
    });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(PAYLOADS);
    expect(existsSync(path.join(workDir, 'PWNED'))).toBe(false);
  });

  it.skipIf(IS_WINDOWS)(
    'passes every payload literally even when the program is a shell script',
    async () => {
      const script = path.join(workDir, 'echo-args.sh');
      await writeFile(script, '#!/bin/sh\nfor arg in "$@"; do printf \'[%s]\' "$arg"; done\n');
      await chmod(script, 0o755);
      const result = await new NodeProcessRunner().run({
        executable: script,
        args: PAYLOADS,
        cwd: workDir,
        timeoutMs: 15_000,
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(PAYLOADS.map((payload) => `[${payload}]`).join(''));
      expect(existsSync(path.join(workDir, 'PWNED'))).toBe(false);
    },
  );
});

describe('the Windows batch-file path (cmd.exe) rejects injection payloads', () => {
  it.each(PAYLOADS)('rejects %j before cmd.exe is started', async (payload) => {
    const spawn = vi.fn<SpawnFunction>(() => {
      throw new Error('cmd.exe must not be started');
    });
    const runner = new NodeProcessRunner({ platform: 'win32', spawn, baseEnv: {} });
    const error = await rejectionOf(
      runner.run({ executable: BATCH, args: ['auth', payload], cwd: workDir, timeoutMs: 5_000 }),
    );
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toMatchObject({
      field: 'argument',
      index: 1,
      reason: 'cmd-metacharacter',
    });
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each(PAYLOADS)(
    'refuses %j inside the batch file path (AWM-CMP-007) before cmd.exe is started',
    async (payload) => {
      const direct = (() => {
        try {
          buildCmdCommandLine(`C:\\npm\\${payload}\\claude.cmd`, ['--version']);
        } catch (error) {
          return error;
        }
        return undefined;
      })();
      expect(direct).toBeInstanceOf(AwmError);
      expect((direct as AwmError).code).toBe('AWM-CMP-007');

      const spawn = vi.fn<SpawnFunction>(() => {
        throw new Error('cmd.exe must not be started');
      });
      const runner = new NodeProcessRunner({ platform: 'win32', spawn, baseEnv: {} });
      const executable = path.join(os.tmpdir(), payload, 'claude.cmd');
      const error = await rejectionOf(
        runner.run({ executable, args: ['--version'], cwd: workDir, timeoutMs: 5_000 }),
      );
      expect(error.code).toBe('AWM-CMP-007');
      expect(error.details).toMatchObject({ field: 'executable', reason: 'cmd-metacharacter' });
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it.each(['CLAUDE.CMD', 'claude.Bat', 'claude.cmd.', 'claude.cmd. .', 'claude.bat '])(
    'cannot be bypassed by spelling the extension as %j',
    async (name) => {
      const spawn = vi.fn<SpawnFunction>(() => {
        throw new Error('cmd.exe must not be started');
      });
      const runner = new NodeProcessRunner({ platform: 'win32', spawn, baseEnv: {} });
      const executable = path.join(os.tmpdir(), 'npm', name);
      const error = await rejectionOf(
        runner.run({ executable, args: ['&calc'], cwd: workDir, timeoutMs: 5_000 }),
      );
      expect(error.code).toBe('AWM-VAL-001');
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it('round-trips random safe arguments through the cmd.exe /s rule and the MSVCRT argument rules', () => {
    const alphabet = "abcXYZ019 -_.:=,/@+~#$'{}[]\\\\";
    const random = seededRandom(0x5eed);
    const token = (): string =>
      Array.from({ length: Math.floor(random() * 12) }, () =>
        alphabet.charAt(Math.floor(random() * alphabet.length)),
      ).join('');
    for (let run = 0; run < 1_000; run += 1) {
      const args = Array.from({ length: 1 + Math.floor(random() * 5) }, token);
      const operand = buildCmdCommandLine('C:\\npm\\claude.cmd', args);
      expect(operand.startsWith('"') && operand.endsWith('"')).toBe(true);
      // `/s` strips exactly the first and the last quote; the rest is run as is.
      expect(parseMsvcrtCommandLine(operand.slice(1, -1))).toEqual([
        'C:\\npm\\claude.cmd',
        ...args,
      ]);
    }
  });
});
