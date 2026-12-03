/**
 * NodeProcessRunner against real child processes (the current Node binary running inline scripts).
 * Every test works in its own temp directory under os.tmpdir(), which is removed afterwards.
 */
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AwmError } from '../../../../src/core/errors';
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  KILL_GRACE_MS,
  NodeProcessRunner,
  STDIO_DRAIN_MS,
  STRICT_ENV_ALLOWLIST,
} from '../../../../src/infrastructure/process/node-process-runner';
import type { ProcessSpec } from '../../../../src/infrastructure/process/types';

const NODE = process.execPath;
const IS_WINDOWS = process.platform === 'win32';
/**
 * Variables libuv passes to every child on Windows when the child's environment lacks them, copied from
 * THIS process (uv_spawn "required_vars"); the first six are not on the strict allow-list.
 */
const LIBUV_WINDOWS_REQUIRED = [
  'HOMEDRIVE',
  'HOMEPATH',
  'LOGONSERVER',
  'SYSTEMDRIVE',
  'USERDOMAIN',
  'USERNAME',
  'PATH',
  'SYSTEMROOT',
  'TEMP',
  'USERPROFILE',
  'WINDIR',
];
/** Variables the OS or Node.js add to every child on their own (not inherited through the runner). */
const RUNTIME_INJECTED = new Set([
  '__CF_USER_TEXT_ENCODING',
  'NODE_V8_COVERAGE',
  ...(IS_WINDOWS ? LIBUV_WINDOWS_REQUIRED : []),
]);

const RUNNER_SOURCE = fileURLToPath(
  new URL('../../../../src/infrastructure/process/node-process-runner.ts', import.meta.url),
);

/** Runs inside the descriptor-starved child; prints the outcome of one run() as JSON on stdout. */
const EMFILE_HARNESS = `
const fs = require('node:fs');
const { NodeProcessRunner } = require('./node-process-runner.cjs');
const uncaught = [];
process.on('uncaughtException', (error) => uncaught.push(String((error && error.code) || error)));
const held = [];
try {
  for (;;) held.push(fs.openSync('/dev/null', 'r'));
} catch {}
fs.closeSync(held.pop()); // one descriptor left: too few for the stdio pipes of a child
new NodeProcessRunner()
  .run({ executable: process.execPath, args: ['-e', ''], cwd: __dirname, timeoutMs: 5000 })
  .then(
    () => ({ code: 'RESOLVED' }),
    (error) => ({ code: error.code || error.name, details: error.details }),
  )
  .then((outcome) => {
    for (const fd of held) fs.closeSync(fd);
    setTimeout(() => process.stdout.write(JSON.stringify({ ...outcome, uncaught })), 50);
  });
`;

let workDir: string;

beforeEach(async () => {
  workDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'awm-process-')));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

function nodeSpec(
  script: string,
  overrides: Partial<ProcessSpec> = {},
  args: readonly string[] = [],
): ProcessSpec {
  return {
    executable: NODE,
    args: ['-e', script, '--', ...args],
    cwd: workDir,
    timeoutMs: 15_000,
    ...overrides,
  };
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

describe('NodeProcessRunner with real processes: results', () => {
  const runner = new NodeProcessRunner();

  it('captures stdout of a successful process', async () => {
    const result = await runner.run(nodeSpec("process.stdout.write('hello from child')"));
    expect(result).toMatchObject({
      exitCode: 0,
      signal: null,
      stdout: 'hello from child',
      stderr: '',
      timedOut: false,
      outputTruncated: false,
    });
  });

  it('resolves with a non-zero exit code and stderr instead of rejecting', async () => {
    const result = await runner.run(
      nodeSpec("process.stderr.write('not logged in'); process.exitCode = 3;"),
    );
    expect(result).toMatchObject({
      exitCode: 3,
      signal: null,
      stdout: '',
      stderr: 'not logged in',
      timedOut: false,
    });
  });

  it('decodes UTF-8 characters that are split across output chunks', async () => {
    const script = [
      "const bytes = Buffer.from('مرحبا 😀 done', 'utf8');",
      'process.stdout.write(bytes.subarray(0, 3));',
      'setTimeout(() => process.stdout.write(bytes.subarray(3)), 50);',
    ].join('\n');
    const result = await runner.run(nodeSpec(script));
    expect(result.stdout).toBe('مرحبا 😀 done');
  });

  it('passes arguments as separate, unmodified values', async () => {
    const args = ['--json', 'two words', '', 'quote"inside', 'back\\slash\\', 'مرحبا'];
    const result = await runner.run(
      nodeSpec('process.stdout.write(JSON.stringify(process.argv.slice(1)))', {}, args),
    );
    expect(JSON.parse(result.stdout)).toEqual(args);
  });

  it('runs in the requested working directory', async () => {
    const result = await runner.run(nodeSpec('process.stdout.write(process.cwd())'));
    expect(result.stdout).toBe(workDir);
  });

  it('measures durationMs with a monotonic clock', async () => {
    const result = await runner.run(nodeSpec('setTimeout(() => {}, 300)'));
    expect(result.durationMs).toBeGreaterThanOrEqual(290);
    expect(result.durationMs).toBeLessThan(10_000);
  });

  it('keeps the output of concurrent processes apart', async () => {
    const counts = [1, 2, 3, 4, 5];
    const results = await Promise.all(
      counts.map((n) => runner.run(nodeSpec(`process.stdout.write('${n}'.repeat(${n * 2000}))`))),
    );
    results.forEach((result, index) => {
      const n = counts[index] ?? 0;
      expect(result.stdout).toBe(String(n).repeat(n * 2000));
    });
  });
});

describe('NodeProcessRunner with real processes: limits', () => {
  const runner = new NodeProcessRunner();

  it('terminates a process that exceeds its timeout and reports timedOut', async () => {
    const result = await runner.run(nodeSpec('setInterval(() => {}, 1000)', { timeoutMs: 500 }));
    expect(result.timedOut).toBe(true);
    expect(result.outputTruncated).toBe(false);
    expect(result.exitCode).not.toBe(0);
    if (!IS_WINDOWS) expect(result).toMatchObject({ exitCode: null, signal: 'SIGTERM' });
    expect(result.durationMs).toBeGreaterThanOrEqual(450);
    expect(result.durationMs).toBeLessThan(10_000);
  });

  it.skipIf(IS_WINDOWS)('escalates to SIGKILL when the process ignores SIGTERM', async () => {
    // The output cap triggers the termination only after the SIGTERM handler is installed.
    const script =
      "process.on('SIGTERM', () => {}); process.stdout.write('x'.repeat(64)); setInterval(() => {}, 1000);";
    const result = await runner.run(nodeSpec(script, { maxOutputBytes: 16 }));
    expect(result).toMatchObject({
      exitCode: null,
      signal: 'SIGKILL',
      stdout: 'x'.repeat(16),
      outputTruncated: true,
      timedOut: false,
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(KILL_GRACE_MS - 50);
  });

  it('stops capturing stdout at the cap and kills the process', async () => {
    const script = "process.stdout.write('x'.repeat(100000)); setInterval(() => {}, 1000);";
    const result = await runner.run(nodeSpec(script, { maxOutputBytes: 1000 }));
    expect(result.stdout).toBe('x'.repeat(1000));
    expect(result).toMatchObject({ outputTruncated: true, timedOut: false });
    expect(result.exitCode).not.toBe(0);
    if (!IS_WINDOWS) expect(result).toMatchObject({ exitCode: null, signal: 'SIGTERM' });
    // Well below the 15 s timeout: the cap, not the timeout, ended the process.
    expect(result.durationMs).toBeLessThan(10_000);
  });

  it('caps stderr independently of stdout', async () => {
    const script =
      "process.stdout.write('ok'); process.stderr.write('e'.repeat(5000)); setInterval(() => {}, 1000);";
    const result = await runner.run(nodeSpec(script, { maxOutputBytes: 100 }));
    expect(result.stdout).toBe('ok');
    expect(result.stderr).toBe('e'.repeat(100));
    expect(result.outputTruncated).toBe(true);
  });

  it('does not flag output that exactly fills the cap', async () => {
    const result = await runner.run(
      nodeSpec("process.stdout.write('y'.repeat(1000))", { maxOutputBytes: 1000 }),
    );
    expect(result).toMatchObject({ exitCode: 0, outputTruncated: false });
    expect(result.stdout).toHaveLength(1000);
  });

  it('drops a multi-byte character cut by the cap instead of emitting U+FFFD', async () => {
    const result = await runner.run(
      nodeSpec("process.stdout.write('€€€'); setInterval(() => {}, 1000);", { maxOutputBytes: 4 }),
    );
    expect(result.stdout).toBe('€');
    expect(result.outputTruncated).toBe(true);
  });

  it('applies the 1 MiB default cap per stream', async () => {
    const script = "process.stdout.write('z'.repeat(1536 * 1024)); setInterval(() => {}, 1000);";
    const result = await runner.run(nodeSpec(script));
    expect(result.stdout).toHaveLength(DEFAULT_MAX_OUTPUT_BYTES);
    expect(result.outputTruncated).toBe(true);
  });
});

describe('NodeProcessRunner with real processes: environment', () => {
  it('inherit: passes the base environment with the overlay applied (undefined deletes)', async () => {
    const runner = new NodeProcessRunner({
      baseEnv: { ...process.env, AWM_TEST_REMOVE: 'remove-me', AWM_TEST_KEEP: 'keep-me' },
    });
    const script =
      'const e = process.env; process.stdout.write(JSON.stringify({ remove: e.AWM_TEST_REMOVE ?? null, keep: e.AWM_TEST_KEEP ?? null, added: e.AWM_TEST_ADDED ?? null }));';
    const result = await runner.run(
      nodeSpec(script, { env: { AWM_TEST_REMOVE: undefined, AWM_TEST_ADDED: 'added' } }),
    );
    expect(JSON.parse(result.stdout)).toEqual({ remove: null, keep: 'keep-me', added: 'added' });
  });

  it('inherit: reads process.env at run time when no base environment is configured', async () => {
    const runner = new NodeProcessRunner();
    vi.stubEnv('AWM_TEST_FROM_PROCESS', 'from-process');
    const result = await runner.run(
      nodeSpec("process.stdout.write(process.env.AWM_TEST_FROM_PROCESS ?? 'missing')"),
    );
    expect(result.stdout).toBe('from-process');
  });

  it('strict: only allow-listed variables of the base environment reach the child', async () => {
    const baseEnv = { ...process.env, AWM_TEST_SECRET: 'not-a-real-secret', LANG: 'C.UTF-8' };
    const runner = new NodeProcessRunner({ baseEnv });
    const result = await runner.run(
      nodeSpec('process.stdout.write(JSON.stringify(process.env))', {
        envMode: 'strict',
        env: { AWM_TEST_OVERLAY: 'visible' },
      }),
    );
    const childEnv = JSON.parse(result.stdout) as Record<string, string>;
    expect(childEnv.AWM_TEST_SECRET).toBeUndefined();
    expect(childEnv.AWM_TEST_OVERLAY).toBe('visible');
    expect(childEnv.LANG).toBe('C.UTF-8');
    const allowed = new Set(STRICT_ENV_ALLOWLIST.map((name) => name.toUpperCase()));
    const leaked = Object.keys(childEnv).filter(
      (key) =>
        key !== 'AWM_TEST_OVERLAY' && !allowed.has(key.toUpperCase()) && !RUNTIME_INJECTED.has(key),
    );
    expect(leaked).toEqual([]);
  });

  it('strict: the overlay can remove an allow-listed variable', async () => {
    const runner = new NodeProcessRunner({ baseEnv: { ...process.env, LANG: 'C.UTF-8' } });
    const result = await runner.run(
      nodeSpec("process.stdout.write(process.env.LANG ?? 'unset')", {
        envMode: 'strict',
        env: { LANG: undefined },
      }),
    );
    expect(result.stdout).toBe('unset');
  });
});

describe('NodeProcessRunner with real processes: start failures', () => {
  const runner = new NodeProcessRunner();

  it('rejects with AWM-PROC-001 ENOENT when the executable does not exist', async () => {
    const missing = path.join(workDir, 'missing-tool');
    const error = await rejectionOf(
      runner.run({ executable: missing, args: [], cwd: workDir, timeoutMs: 5_000 }),
    );
    expect(error.code).toBe('AWM-PROC-001');
    expect(error.details).toEqual({ errno: 'ENOENT' });
  });

  it.skipIf(IS_WINDOWS)(
    'rejects with AWM-PROC-001 ENOENT when the working directory does not exist',
    async () => {
      const error = await rejectionOf(
        runner.run(nodeSpec('1', { cwd: path.join(workDir, 'gone') })),
      );
      expect(error.code).toBe('AWM-PROC-001');
      expect(error.details).toEqual({ errno: 'ENOENT' });
    },
  );

  it.skipIf(IS_WINDOWS)(
    'rejects with AWM-PROC-001 EACCES when the file is not executable',
    async () => {
      const script = path.join(workDir, 'not-executable.sh');
      await writeFile(script, '#!/bin/sh\necho never\n');
      await chmod(script, 0o644);
      const error = await rejectionOf(
        runner.run({ executable: script, args: [], cwd: workDir, timeoutMs: 5_000 }),
      );
      expect(error.code).toBe('AWM-PROC-001');
      expect(error.details).toEqual({ errno: 'EACCES' });
    },
  );

  it.skipIf(IS_WINDOWS)(
    'maps failures that spawn throws synchronously (cwd is a file: ENOTDIR)',
    async () => {
      const notADirectory = path.join(workDir, 'file.txt');
      await writeFile(notADirectory, 'x');
      const error = await rejectionOf(runner.run(nodeSpec('1', { cwd: notADirectory })));
      expect(error.code).toBe('AWM-PROC-001');
      expect(error.details).toEqual({ errno: 'ENOTDIR' });
    },
  );

  it.skipIf(IS_WINDOWS)(
    'rejects with AWM-PROC-001 EMFILE, without an uncaught error, when no descriptor is left for the pipes',
    async () => {
      // A separate Node process (soft fd limit 64) loads the real runner, exhausts its descriptors and
      // then asks for a process. Node returns a child WITHOUT stdout/stderr and emits 'error' later.
      const bundle = path.join(workDir, 'node-process-runner.cjs');
      await build({
        entryPoints: [RUNNER_SOURCE],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        outfile: bundle,
        logLevel: 'silent',
      });
      const harness = path.join(workDir, 'emfile-harness.cjs');
      await writeFile(harness, EMFILE_HARNESS);
      const result = await runner.run({
        executable: '/bin/sh',
        args: ['-c', 'ulimit -n 64 && exec "$0" "$1"', NODE, harness],
        cwd: workDir,
        timeoutMs: 15_000,
      });
      expect(result.stdout, `harness stderr: ${result.stderr}`).not.toBe('');
      expect(JSON.parse(result.stdout)).toEqual({
        code: 'AWM-PROC-001',
        details: { errno: 'EMFILE' },
        uncaught: [],
      });
      expect(result.exitCode).toBe(0);
    },
  );
});

describe.skipIf(IS_WINDOWS)('Windows batch-file route executed on a POSIX host', () => {
  it('starts the configured cmd.exe with /d /s /c and the quoted command line as a single argument', async () => {
    const printArgv = path.join(workDir, 'print-argv.js');
    await writeFile(printArgv, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
    const fakeCmd = path.join(workDir, 'cmd.exe');
    await writeFile(fakeCmd, `#!/bin/sh\nexec "${NODE}" "${printArgv}" "$@"\n`);
    await chmod(fakeCmd, 0o755);
    const shim = path.join(workDir, 'npm', 'claude.cmd');
    const runner = new NodeProcessRunner({ platform: 'win32', comSpec: fakeCmd });
    const result = await runner.run({
      executable: shim,
      args: ['auth', 'status', '--json'],
      cwd: workDir,
      timeoutMs: 15_000,
    });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([
      '/d',
      '/s',
      '/c',
      `""${shim}" "auth" "status" "--json""`,
    ]);
  });
});

describe.skipIf(!IS_WINDOWS)('Windows batch shims through the real cmd.exe', () => {
  async function writeShim(name: string, script: string): Promise<string> {
    const scriptFile = path.join(workDir, `${name}.js`);
    await writeFile(scriptFile, script);
    const shim = path.join(workDir, `${name}.cmd`);
    await writeFile(shim, `@"${NODE}" "${scriptFile}" %*\r\n`);
    return shim;
  }

  it('passes arguments through cmd.exe and the shim to the final program intact', async () => {
    const shim = await writeShim(
      'echo-args',
      'process.stdout.write(JSON.stringify(process.argv.slice(2)));',
    );
    const args = [
      'auth',
      'status',
      '--json',
      '0f8fad5b-d9cb-469f-a165-70867728950e',
      'two words',
      'C:\\trailing\\',
      "O'Brien",
    ];
    const result = await new NodeProcessRunner().run({
      executable: shim,
      args,
      cwd: workDir,
      timeoutMs: 15_000,
    });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(args);
  });

  it('treats environment names case-insensitively', async () => {
    // Observed on a variable of the test's own: libuv gives PATH (and the other LIBUV_WINDOWS_REQUIRED
    // variables) back to a child whose environment lacks it, so removing PATH cannot be observed.
    const script =
      "process.stdout.write(JSON.stringify(Object.entries(process.env).filter(([k]) => k.toUpperCase() === 'AWM_TEST_CASE')))";
    const runner = new NodeProcessRunner({ baseEnv: { ...process.env, Awm_Test_Case: 'base' } });
    const inherited = await runner.run(nodeSpec(script));
    expect(JSON.parse(inherited.stdout)).toEqual([['Awm_Test_Case', 'base']]);
    const removed = await runner.run(nodeSpec(script, { env: { AWM_TEST_CASE: undefined } }));
    expect(JSON.parse(removed.stdout)).toEqual([]);
    const replaced = await runner.run(nodeSpec(script, { env: { awm_test_case: 'overlay' } }));
    expect(JSON.parse(replaced.stdout)).toEqual([['awm_test_case', 'overlay']]);
    // PATH itself: the spelling of the base environment (usually "Path") is gone; the only one a child
    // may still see is the upper-case copy libuv adds.
    const paths = await new NodeProcessRunner().run(
      nodeSpec(
        "process.stdout.write(JSON.stringify(Object.keys(process.env).filter((k) => k.toUpperCase() === 'PATH')))",
        { env: { path: undefined } },
      ),
    );
    expect((JSON.parse(paths.stdout) as string[]).filter((key) => key !== 'PATH')).toEqual([]);
  });

  it('settles after a timeout even when the shim leaves its child holding the pipes', async () => {
    // node.exe outlives the killed cmd.exe for 5 s; its cwd is the system temp dir so that the test's own
    // temp dir can still be removed afterwards.
    const shim = await writeShim('linger', 'setTimeout(() => {}, 5000);');
    const result = await new NodeProcessRunner().run({
      executable: shim,
      args: [],
      cwd: os.tmpdir(),
      timeoutMs: 1_000,
    });
    expect(result.timedOut).toBe(true);
    expect(result.durationMs).toBeLessThan(1_000 + STDIO_DRAIN_MS + 1_500);
  });
});
