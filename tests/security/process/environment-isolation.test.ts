/**
 * Environment isolation: credentials and configuration overrides of the extension host must not leak into
 * probes run in strict mode, overlays must be able to remove inherited variables (every spelling on
 * Windows), the host environment is never mutated, and start failures do not expose paths or values.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AwmError } from '../../../src/core/errors';
import { createLogger, MemoryLogSink } from '../../../src/core/logger';
import {
  buildChildEnv,
  NodeProcessRunner,
} from '../../../src/infrastructure/process/node-process-runner';
import type { ProcessSpec } from '../../../src/infrastructure/process/types';

/** Variables that would redirect, authenticate or instrument a Claude CLI child if they leaked. */
const HOST_ONLY = {
  ANTHROPIC_API_KEY: 'not-a-real-api-key',
  ANTHROPIC_AUTH_TOKEN: 'not-a-real-auth-token',
  CLAUDE_CODE_OAUTH_TOKEN: 'not-a-real-oauth-token',
  CLAUDE_CONFIG_DIR: '/accounts/the-wrong-one',
  CLAUDECODE: '1',
  // If this leaked, the child Node.js would fail to start (the module does not exist).
  NODE_OPTIONS: '--require ./awm-missing-preload.js',
};

let workDir: string;

beforeEach(async () => {
  workDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'awm-env-')));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

function printEnv(names: readonly string[], overrides: Partial<ProcessSpec>): ProcessSpec {
  const script = `const out = {}; for (const n of ${JSON.stringify(names)}) out[n] = process.env[n] ?? null; process.stdout.write(JSON.stringify(out));`;
  return {
    executable: process.execPath,
    args: ['-e', script],
    cwd: workDir,
    timeoutMs: 15_000,
    ...overrides,
  };
}

describe('strict environment', () => {
  it('does not pass credentials or configuration overrides of the host to the child', async () => {
    const isolatedConfig = path.join(workDir, 'account-a');
    const runner = new NodeProcessRunner({ baseEnv: { ...process.env, ...HOST_ONLY } });
    const result = await runner.run(
      printEnv(Object.keys(HOST_ONLY), {
        envMode: 'strict',
        env: { CLAUDE_CONFIG_DIR: isolatedConfig },
      }),
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      ANTHROPIC_API_KEY: null,
      ANTHROPIC_AUTH_TOKEN: null,
      CLAUDE_CODE_OAUTH_TOKEN: null,
      CLAUDE_CONFIG_DIR: isolatedConfig,
      CLAUDECODE: null,
      NODE_OPTIONS: null,
    });
  });
});

describe('inherit environment', () => {
  it('lets the overlay remove an inherited CLAUDE_CONFIG_DIR so the CLI default applies', async () => {
    const runner = new NodeProcessRunner({
      baseEnv: { ...process.env, CLAUDE_CONFIG_DIR: HOST_ONLY.CLAUDE_CONFIG_DIR },
    });
    const result = await runner.run(
      printEnv(['CLAUDE_CONFIG_DIR'], { env: { CLAUDE_CONFIG_DIR: undefined } }),
    );
    expect(JSON.parse(result.stdout)).toEqual({ CLAUDE_CONFIG_DIR: null });
  });

  it('removes every spelling of a variable under Windows rules', () => {
    const base = { claude_config_dir: '/a', Claude_Config_Dir: '/b', PATH: 'C:\\Windows' };
    expect(buildChildEnv(base, { CLAUDE_CONFIG_DIR: undefined }, 'inherit', 'win32')).toEqual({
      PATH: 'C:\\Windows',
    });
  });
});

describe('the host environment is never modified', () => {
  it('leaves process.env and the configured base environment untouched', async () => {
    const baseEnv: NodeJS.ProcessEnv = { ...process.env, AWM_SENTINEL: 'original' };
    const baseBefore = { ...baseEnv };
    const processBefore = { ...process.env };
    const runner = new NodeProcessRunner({ baseEnv });
    await runner.run(
      printEnv(['AWM_SENTINEL'], {
        env: { AWM_SENTINEL: undefined, AWM_ADDED: 'added', PATH: undefined },
      }),
    );
    await runner.run(
      printEnv(['AWM_SENTINEL'], { envMode: 'strict', env: { AWM_ADDED: 'added' } }),
    );
    expect(baseEnv).toEqual(baseBefore);
    expect(process.env).toEqual(processBefore);
  });
});

describe('start failures do not leak details', () => {
  it('expose only the errno, and the redacting logger prints no path, argument or variable value', async () => {
    const missing = path.join(workDir, 'private-folder', 'claude');
    const runner = new NodeProcessRunner({ baseEnv: { ...process.env } });
    let failure: unknown;
    try {
      await runner.run({
        executable: missing,
        args: ['--private-argument'],
        env: { AWM_PRIVATE_VALUE: 'private-value' },
        cwd: workDir,
        timeoutMs: 5_000,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(AwmError);
    expect((failure as AwmError).details).toEqual({ errno: 'ENOENT' });

    const sink = new MemoryLogSink();
    createLogger(sink).error('Process could not be started', failure);
    const logged = sink.lines.map((entry) => entry.line).join('\n');
    expect(logged).toContain('AWM-PROC-001');
    for (const secret of ['private-folder', '--private-argument', 'private-value', workDir]) {
      expect(logged).not.toContain(secret);
    }
  });
});
