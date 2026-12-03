import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AwmError } from '../../../../src/core/errors';
import {
  buildChildEnv,
  decodeUtf8,
  DEFAULT_MAX_OUTPUT_BYTES,
  KILL_GRACE_MS,
  NodeProcessRunner,
  STDIO_DRAIN_MS,
  stripAnsi,
} from '../../../../src/infrastructure/process/node-process-runner';
import type { ProcessResult, ProcessSpec } from '../../../../src/infrastructure/process/types';
import { DEFAULT_COMSPEC } from '../../../../src/infrastructure/process/windows-command-line';
import {
  childWithoutPipes,
  FakeChildProcess,
  fakeSpawn,
  flushStreams,
  type SpawnCall,
} from './fake-child-process';

const CWD = os.tmpdir();
const EXECUTABLE = process.execPath;
/** Absolute on every host, so the Windows batch-file route can be exercised anywhere. */
const BATCH = path.join(os.tmpdir(), 'npm', 'claude.cmd');

function spec(overrides: Partial<ProcessSpec> = {}): ProcessSpec {
  return { executable: EXECUTABLE, args: [], cwd: CWD, timeoutMs: 1_000, ...overrides };
}

function errnoError(code: string): Error {
  return Object.assign(new Error(`spawn ${code}`), { code });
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

/** Tracks whether a promise settled, without awaiting it. */
function track(promise: Promise<ProcessResult>): { settled: () => boolean } {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  return { settled: () => settled };
}

describe('stripAnsi', () => {
  it.each([
    ['SGR colors', '\u001b[31mred\u001b[0m and \u001b[1;32;40mgreen\u001b[m', 'red and green'],
    ['cursor movement and erase', '\u001b[2K\u001b[1Gprogress\u001b[?25l\u001b[?25h', 'progress'],
    ['an OSC title ended by BEL', '\u001b]0;window title\u0007text', 'text'],
    [
      'an OSC hyperlink ended by ST',
      '\u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\',
      'link',
    ],
    ['character-set designations', '\u001b(Bplain\u001b)0', 'plain'],
    ['two-character sequences', '\u001b7saved\u001b8\u001bM', 'saved'],
    ['8-bit CSI', '\u009b31mred\u009b0m', 'red'],
    ['an 8-bit OSC ended by 8-bit ST', '\u009d0;title\u009cvisible', 'visible'],
    ['a DCS string', '\u001bPq#0;2;0;0;0\u001b\\after', 'after'],
  ])('removes %s', (_label, input, expected) => {
    expect(stripAnsi(input)).toBe(expected);
  });

  it('keeps ordinary text, whitespace and non-ASCII characters', () => {
    const text = 'Logged in\n\tمرحبا 😀\r\n{"loggedIn":true}';
    expect(stripAnsi(text)).toBe(text);
  });

  it('drops the introducer of an unterminated OSC string but keeps its text', () => {
    expect(stripAnsi('\u001b]unterminated')).toBe('unterminated');
  });

  it('handles many unterminated introducers in linear time', () => {
    expect(stripAnsi(`${'\u001b]'.repeat(50_000)}x`)).toBe('x');
  });

  it('stays linear when many 8-bit string introducers are never terminated (no ReDoS)', () => {
    // Regression: the string body used to accept 8-bit introducers, so every one of them re-scanned the
    // rest of the text (quadratic: ~1.5 s for these 150 000 characters, minutes at the 1 MiB output cap).
    const inputs = [
      '\u009d'.repeat(50_000),
      '\u0090'.repeat(50_000),
      `\u001b]${'\u009f'.repeat(50_000)}`,
    ];
    const started = performance.now();
    const stripped = inputs.map((input) => stripAnsi(input));
    expect(performance.now() - started).toBeLessThan(500);
    expect(stripped).toEqual([inputs[0], inputs[1], '\u009f'.repeat(50_000)]);
  });

  it('still removes terminated 8-bit strings next to unterminated ones', () => {
    expect(stripAnsi('\u009dopen\u009d0;title\u0007text\u0090q\u009cend')).toBe(
      '\u009dopentextend',
    );
  });
});

describe('decodeUtf8', () => {
  it('removes a leading byte order mark', () => {
    expect(decodeUtf8(Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d]), false)).toBe('{}');
  });

  it('replaces invalid bytes with U+FFFD', () => {
    expect(decodeUtf8(Buffer.from([0x61, 0xff, 0x62]), false)).toBe('a\uFFFDb');
  });

  it('keeps a replacement character for an incomplete sequence the process itself wrote last', () => {
    expect(decodeUtf8(Buffer.from([0x61, 0xe2, 0x82]), false)).toBe('a\uFFFD');
  });

  it('drops a sequence that was cut by the output cap', () => {
    expect(decodeUtf8(Buffer.from([0x61, 0xe2, 0x82]), true)).toBe('a');
  });
});

describe('buildChildEnv', () => {
  it('inherit: copies the base environment and applies the overlay (undefined deletes)', () => {
    const base = { PATH: '/usr/bin', HOME: '/home/example', REMOVE_ME: 'x', NOT_SET: undefined };
    const env = buildChildEnv(
      base,
      { REMOVE_ME: undefined, ADDED: 'yes', HOME: '/tmp/h' },
      'inherit',
      'linux',
    );
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/tmp/h', ADDED: 'yes' });
    expect(Object.keys(env)).not.toContain('NOT_SET');
  });

  it('never mutates the base environment or the overlay', () => {
    const base = Object.freeze({ PATH: '/usr/bin', GONE: 'x' });
    const overlay = Object.freeze({ GONE: undefined, NEW: 'y' });
    buildChildEnv(base, overlay, 'inherit', 'win32');
    expect(base).toEqual({ PATH: '/usr/bin', GONE: 'x' });
    expect(overlay).toEqual({ GONE: undefined, NEW: 'y' });
  });

  it('treats names case-sensitively on POSIX', () => {
    expect(
      buildChildEnv({ PATH: '/usr/bin' }, { path: undefined, Home: 'x' }, 'inherit', 'darwin'),
    ).toEqual({
      PATH: '/usr/bin',
      Home: 'x',
    });
  });

  it('Windows: deleting "path" removes "Path"', () => {
    expect(
      buildChildEnv({ Path: 'C:\\a', Other: '1' }, { path: undefined }, 'inherit', 'win32'),
    ).toEqual({ Other: '1' });
  });

  it('Windows: overlay "PATH" replaces "Path" without leaving a duplicate', () => {
    const env = buildChildEnv(
      { Path: 'C:\\a', PATH_EXTRA: 'x' },
      { PATH: 'C:\\b' },
      'inherit',
      'win32',
    );
    expect(env).toEqual({ PATH: 'C:\\b', PATH_EXTRA: 'x' });
    expect(Object.keys(env).filter((key) => key.toUpperCase() === 'PATH')).toEqual(['PATH']);
  });

  it('Windows: an overlay entry replaces every spelling present in the base', () => {
    expect(
      buildChildEnv({ Path: 'a', PATH: 'b', path: 'c' }, { PaTh: 'd' }, 'inherit', 'win32'),
    ).toEqual({ PaTh: 'd' });
  });

  it('applies overlay entries in their order', () => {
    expect(buildChildEnv({}, { PATH: 'a', path: undefined }, 'inherit', 'win32')).toEqual({});
    expect(buildChildEnv({}, { path: undefined, PATH: 'a' }, 'inherit', 'win32')).toEqual({
      PATH: 'a',
    });
  });

  it('strict: keeps only allow-listed variables of the base environment', () => {
    const base = {
      PATH: '/usr/bin',
      HOME: '/home/example',
      TMPDIR: '/tmp',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'C',
      SECRET_TOKEN: 'not-a-real-secret',
      CLAUDE_CONFIG_DIR: '/accounts/one',
      NODE_OPTIONS: '--require ./hook.js',
    };
    expect(buildChildEnv(base, undefined, 'strict', 'linux')).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/example',
      TMPDIR: '/tmp',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'C',
    });
  });

  it('strict: matches the allow-list exactly on POSIX', () => {
    expect(
      buildChildEnv({ home: '/h', path: '/p', Path: '/q' }, undefined, 'strict', 'linux'),
    ).toEqual({ Path: '/q' });
  });

  it('strict: matches the allow-list case-insensitively on Windows', () => {
    const base = {
      Path: 'C:\\Windows',
      SYSTEMROOT: 'C:\\Windows',
      windir: 'C:\\Windows',
      COMSPEC: 'C:\\Windows\\system32\\cmd.exe',
      UserProfile: 'C:\\Users\\example',
      temp: 'C:\\Temp',
      TMP: 'C:\\Temp',
      APPDATA: 'C:\\AppData\\Roaming',
      LocalAppData: 'C:\\AppData\\Local',
      USERNAME: 'example',
      ANTHROPIC_API_KEY: 'not-a-real-key',
    };
    expect(buildChildEnv(base, undefined, 'strict', 'win32')).toEqual({
      Path: 'C:\\Windows',
      SYSTEMROOT: 'C:\\Windows',
      windir: 'C:\\Windows',
      COMSPEC: 'C:\\Windows\\system32\\cmd.exe',
      UserProfile: 'C:\\Users\\example',
      temp: 'C:\\Temp',
      TMP: 'C:\\Temp',
      APPDATA: 'C:\\AppData\\Roaming',
      LocalAppData: 'C:\\AppData\\Local',
    });
  });

  it('strict: the overlay can add variables and remove allow-listed ones', () => {
    const env = buildChildEnv(
      { PATH: '/usr/bin', HOME: '/h' },
      { HOME: undefined, CLAUDE_CONFIG_DIR: '/tmp/account' },
      'strict',
      'linux',
    );
    expect(env).toEqual({ PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/tmp/account' });
  });
});

describe('NodeProcessRunner input validation', () => {
  const invalid: ReadonlyArray<readonly [string, Partial<ProcessSpec>, Record<string, unknown>]> = [
    [
      'a relative executable',
      { executable: 'node' },
      { field: 'executable', reason: 'not-absolute' },
    ],
    ['an empty executable', { executable: '' }, { field: 'executable', reason: 'not-absolute' }],
    [
      'an executable containing NUL',
      { executable: `${EXECUTABLE}\0x` },
      { field: 'executable', reason: 'nul-character' },
    ],
    ['a relative cwd', { cwd: 'workspace' }, { field: 'cwd', reason: 'not-absolute' }],
    ['a cwd containing NUL', { cwd: `${CWD}\0` }, { field: 'cwd', reason: 'nul-character' }],
    [
      'an argument containing NUL',
      { args: ['ok', 'a\0b'] },
      { field: 'args', reason: 'nul-character', index: 1 },
    ],
    ['an empty variable name', { env: { '': 'x' } }, { field: 'env', reason: 'invalid-variable' }],
    [
      'a variable name containing "="',
      { env: { 'A=B': 'x' } },
      { field: 'env', reason: 'invalid-variable' },
    ],
    [
      'a variable name containing NUL',
      { env: { 'A\0': 'x' } },
      { field: 'env', reason: 'invalid-variable' },
    ],
    [
      'a variable value containing NUL',
      { env: { A: 'x\0y' } },
      { field: 'env', reason: 'invalid-variable' },
    ],
    ['a zero timeout', { timeoutMs: 0 }, { field: 'timeoutMs', reason: 'out-of-range' }],
    ['a negative timeout', { timeoutMs: -5 }, { field: 'timeoutMs', reason: 'out-of-range' }],
    ['a NaN timeout', { timeoutMs: Number.NaN }, { field: 'timeoutMs', reason: 'out-of-range' }],
    [
      'an infinite timeout',
      { timeoutMs: Number.POSITIVE_INFINITY },
      { field: 'timeoutMs', reason: 'out-of-range' },
    ],
    [
      'a timeout setTimeout cannot represent',
      { timeoutMs: 2 ** 31 },
      { field: 'timeoutMs', reason: 'out-of-range' },
    ],
    [
      'a zero output cap',
      { maxOutputBytes: 0 },
      { field: 'maxOutputBytes', reason: 'out-of-range' },
    ],
    [
      'a fractional output cap',
      { maxOutputBytes: 1.5 },
      { field: 'maxOutputBytes', reason: 'out-of-range' },
    ],
    [
      // Regression: any value other than 'strict' used to fall back to inheriting the FULL environment.
      'an unknown envMode (instead of silently inheriting everything)',
      { envMode: 'isolated' as unknown as 'strict' },
      { field: 'envMode', reason: 'unknown-mode' },
    ],
    [
      'an unknown timeout policy',
      { onTimeout: 'detach' as unknown as 'kill' },
      { field: 'onTimeout', reason: 'unknown-policy' },
    ],
  ];

  it.each(invalid)(
    'rejects %s with AWM-VAL-001 before spawning',
    async (_label, overrides, details) => {
      const { spawn, calls } = fakeSpawn();
      const runner = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} });
      const error = await rejectionOf(runner.run(spec(overrides)));
      expect(error.code).toBe('AWM-VAL-001');
      expect(error.details).toEqual(details);
      expect(calls).toHaveLength(0);
    },
  );

  it('rejects an executable naming an alternate data stream on Windows', async () => {
    const { spawn, calls } = fakeSpawn();
    const runner = new NodeProcessRunner({ platform: 'win32', spawn, baseEnv: {} });
    const error = await rejectionOf(runner.run(spec({ executable: `${BATCH}:hidden` })));
    expect(error.details).toEqual({ field: 'executable', reason: 'alternate-data-stream' });
    expect(calls).toHaveLength(0);
  });

  it('accepts the largest timeout setTimeout supports', async () => {
    const child = new FakeChildProcess();
    const { spawn, calls } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 2 ** 31 - 1 }),
    );
    child.finish(0);
    await expect(pending).resolves.toMatchObject({ exitCode: 0, timedOut: false });
    expect(calls).toHaveLength(1);
  });

  it('refuses a comSpec option that is not an absolute path to cmd.exe', () => {
    for (const comSpec of [
      'cmd.exe',
      'C:\\Windows\\System32\\powershell.exe',
      'C:\\Program Files\\cmd.exe',
    ]) {
      let thrown: unknown;
      try {
        new NodeProcessRunner({ comSpec });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(AwmError);
      expect((thrown as AwmError).code).toBe('AWM-VAL-001');
      expect((thrown as AwmError).details).toEqual({ field: 'comSpec', reason: 'not-cmd-exe' });
    }
  });
});

describe('NodeProcessRunner spawn invocation', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('spawns the executable directly, without a shell, hidden, with stdin ignored and output piped', async () => {
    const child = new FakeChildProcess();
    const { spawn, calls } = fakeSpawn(child);
    const runner = new NodeProcessRunner({
      platform: 'linux',
      spawn,
      baseEnv: { PATH: '/usr/bin' },
    });
    const pending = runner.run(spec({ args: ['--version'], env: { EXTRA: '1' } }));
    child.stdout.write('2.1.0\n');
    child.finish(0);
    await expect(pending).resolves.toMatchObject({ exitCode: 0, stdout: '2.1.0\n' });
    expect(calls).toEqual([
      {
        file: EXECUTABLE,
        args: ['--version'],
        options: {
          cwd: CWD,
          env: { PATH: '/usr/bin', EXTRA: '1' },
          shell: false,
          windowsHide: true,
          windowsVerbatimArguments: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      },
    ]);
  });

  it('runs a Windows batch file through the configured cmd.exe with a verbatim, fully quoted operand', async () => {
    const child = new FakeChildProcess();
    const { spawn, calls } = fakeSpawn(child);
    const runner = new NodeProcessRunner({
      platform: 'win32',
      spawn,
      baseEnv: {},
      comSpec: 'C:\\Windows\\System32\\cmd.exe',
    });
    const pending = runner.run(spec({ executable: BATCH, args: ['auth', 'status', '--json'] }));
    child.finish(0);
    await pending;
    expect(calls[0]?.file).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(calls[0]?.args).toEqual(['/d', '/s', '/c', `""${BATCH}" "auth" "status" "--json""`]);
    expect(calls[0]?.options).toMatchObject({
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  });

  it('takes %ComSpec% from the base environment in any spelling', async () => {
    const child = new FakeChildProcess();
    const { spawn, calls } = fakeSpawn(child);
    const runner = new NodeProcessRunner({
      platform: 'win32',
      spawn,
      baseEnv: { COMSPEC: 'D:\\Windows\\system32\\cmd.exe' },
    });
    const pending = runner.run(spec({ executable: BATCH, args: ['--version'] }));
    child.finish(0);
    await pending;
    expect(calls[0]?.file).toBe('D:\\Windows\\system32\\cmd.exe');
  });

  it('falls back to the system cmd.exe when %ComSpec% is not a usable cmd.exe', async () => {
    const child = new FakeChildProcess();
    const { spawn, calls } = fakeSpawn(child);
    const runner = new NodeProcessRunner({
      platform: 'win32',
      spawn,
      baseEnv: { ComSpec: 'C:\\Tools\\other-shell.exe' },
    });
    const pending = runner.run(spec({ executable: BATCH, args: ['--version'] }));
    child.finish(0);
    await pending;
    expect(calls[0]?.file).toBe(DEFAULT_COMSPEC);
  });

  it('rejects cmd.exe metacharacters on the batch path before anything is spawned', async () => {
    const { spawn, calls } = fakeSpawn();
    const runner = new NodeProcessRunner({ platform: 'win32', spawn, baseEnv: {} });
    const error = await rejectionOf(
      runner.run(spec({ executable: BATCH, args: ['auth', '&calc'] })),
    );
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toMatchObject({ field: 'argument', index: 1, codePoint: 'U+0026' });
    expect(calls).toHaveLength(0);
  });

  it('reports a batch file whose location cmd.exe cannot run safely as AWM-CMP-007, before spawning', async () => {
    const { spawn, calls } = fakeSpawn();
    const runner = new NodeProcessRunner({ platform: 'win32', spawn, baseEnv: {} });
    const executable = path.join(os.tmpdir(), 'Tom & Jerry', 'npm', 'claude.cmd');
    const error = await rejectionOf(runner.run(spec({ executable, args: ['--version'] })));
    expect(error.code).toBe('AWM-CMP-007');
    expect(error.details).toEqual({
      field: 'executable',
      reason: 'cmd-metacharacter',
      codePoint: 'U+0026',
    });
    expect(calls).toHaveLength(0);
  });

  it('spawns non-batch executables directly on Windows and lets Node quote the arguments', async () => {
    const child = new FakeChildProcess();
    const { spawn, calls } = fakeSpawn(child);
    const exe = path.join(os.tmpdir(), 'claude.exe');
    const pending = new NodeProcessRunner({ platform: 'win32', spawn, baseEnv: {} }).run(
      spec({ executable: exe, args: ['a&b'] }),
    );
    child.finish(0);
    await pending;
    expect(calls[0]).toMatchObject({
      file: exe,
      args: ['a&b'],
      options: { windowsVerbatimArguments: false },
    });
  });

  it('does not treat .cmd files specially on POSIX', async () => {
    const child = new FakeChildProcess();
    const { spawn, calls } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'darwin', spawn, baseEnv: {} }).run(
      spec({ executable: BATCH, args: ['a&b'] }),
    );
    child.finish(0);
    await pending;
    expect(calls[0]).toMatchObject({
      file: BATCH,
      args: ['a&b'],
      options: { windowsVerbatimArguments: false },
    });
  });

  it('reads process.env at run time when no base environment is configured', async () => {
    const child = new FakeChildProcess();
    const { spawn, calls } = fakeSpawn(child);
    const runner = new NodeProcessRunner({ platform: 'linux', spawn });
    vi.stubEnv('AWM_UNIT_PROBE', 'present');
    const pending = runner.run(spec());
    child.finish(0);
    await pending;
    expect(calls[0]?.options.env).toMatchObject({ AWM_UNIT_PROBE: 'present' });
  });

  it('passes the strict environment when requested', async () => {
    const child = new FakeChildProcess();
    const { spawn, calls } = fakeSpawn(child);
    const runner = new NodeProcessRunner({
      platform: 'linux',
      spawn,
      baseEnv: { PATH: '/usr/bin', HOME: '/h', SECRET: 'x' },
    });
    const pending = runner.run(spec({ envMode: 'strict', env: { CLAUDE_CONFIG_DIR: '/tmp/a' } }));
    child.finish(0);
    await pending;
    expect(calls[0]?.options.env).toEqual({
      PATH: '/usr/bin',
      HOME: '/h',
      CLAUDE_CONFIG_DIR: '/tmp/a',
    });
  });
});

describe('NodeProcessRunner start failures', () => {
  it('rejects with AWM-PROC-001 and the errno when the start failure is reported asynchronously', async () => {
    const child = new FakeChildProcess({ started: false });
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(spec());
    const failure = errnoError('ENOENT');
    child.emit('error', failure);
    child.finish(-2);
    const error = await rejectionOf(pending);
    expect(error.code).toBe('AWM-PROC-001');
    expect(error.details).toEqual({ errno: 'ENOENT' });
    expect(error.cause).toBe(failure);
  });

  it.each(['EINVAL', 'ENOEXEC', 'ENOTDIR'])(
    'maps a synchronously thrown %s to AWM-PROC-001',
    async (code) => {
      const failure = errnoError(code);
      const spawn = (): never => {
        throw failure;
      };
      const error = await rejectionOf(
        new NodeProcessRunner({ platform: 'win32', spawn, baseEnv: {} }).run(spec()),
      );
      expect(error.code).toBe('AWM-PROC-001');
      expect(error.details).toEqual({ errno: code });
      expect(error.cause).toBe(failure);
    },
  );

  it.each([
    ['EMFILE', -24],
    ['ENFILE', -23],
  ])(
    'rejects with AWM-PROC-001 %s when Node cannot create the stdio pipes (no crash, no TypeError)',
    async (code, exitCode) => {
      // Regression: Node returns such a child without stdout/stderr; the runner used to dereference them
      // (rejecting with a TypeError) before listening for 'error', which then escaped as an uncaught
      // exception in the extension host.
      const calls: SpawnCall[] = [];
      const spawn = (file: string, args: readonly string[], options: SpawnCall['options']) => {
        calls.push({ file, args, options });
        return childWithoutPipes(code, exitCode);
      };
      const error = await rejectionOf(
        new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(spec()),
      );
      expect(error.code).toBe('AWM-PROC-001');
      expect(error.details).toEqual({ errno: code });
      expect(calls).toHaveLength(1);
      await flushStreams();
    },
  );

  it('reports UNKNOWN when a start failure carries no errno', async () => {
    const spawn = (): never => {
      throw new TypeError('invalid argument');
    };
    const error = await rejectionOf(
      new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(spec()),
    );
    expect(error.details).toEqual({ errno: 'UNKNOWN' });
  });
});

describe('NodeProcessRunner supervision', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves non-zero exits with the captured output instead of rejecting', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(spec());
    child.stdout.write('partial result');
    child.stderr.write('Error: not logged in');
    child.finish(1);
    await expect(pending).resolves.toEqual({
      exitCode: 1,
      signal: null,
      stdout: 'partial result',
      stderr: 'Error: not logged in',
      timedOut: false,
      outputTruncated: false,
      durationMs: expect.any(Number) as number,
    });
  });

  it('on POSIX sends SIGTERM at the timeout and SIGKILL after the grace period', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 1_000 }),
    );
    await vi.advanceTimersByTimeAsync(999);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
    await vi.advanceTimersByTimeAsync(KILL_GRACE_MS - 1);
    expect(child.kill).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
    child.finish(null, 'SIGKILL');
    await expect(pending).resolves.toMatchObject({
      timedOut: true,
      exitCode: null,
      signal: 'SIGKILL',
    });
  });

  it('on POSIX does not escalate when the process exits after SIGTERM', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'darwin', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 500 }),
    );
    await vi.advanceTimersByTimeAsync(500);
    child.finish(null, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(KILL_GRACE_MS * 2);
    await expect(pending).resolves.toMatchObject({ timedOut: true, signal: 'SIGTERM' });
    expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
  });

  it('on Windows terminates once with child.kill() and never escalates', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'win32', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 500 }),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(child.kill.mock.calls).toEqual([[]]);
    await vi.advanceTimersByTimeAsync(KILL_GRACE_MS * 2);
    expect(child.kill).toHaveBeenCalledTimes(1);
    child.finish(null, 'SIGTERM');
    await expect(pending).resolves.toMatchObject({ timedOut: true });
  });

  it('does not report a timeout for a process that exited in time, even if its pipes stay open', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 1_000 }),
    );
    child.exit(0);
    await vi.advanceTimersByTimeAsync(STDIO_DRAIN_MS + 10);
    await expect(pending).resolves.toMatchObject({ exitCode: 0, timedOut: false });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('stops capturing at the cap, terminates once and ignores later output', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 60_000, maxOutputBytes: 4 }),
    );
    child.stdout.write('abc');
    await flushStreams();
    expect(child.kill).not.toHaveBeenCalled();
    child.stdout.write('def');
    await flushStreams();
    expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
    child.stderr.write('123456');
    child.stdout.write('ignored');
    await flushStreams();
    expect(child.kill).toHaveBeenCalledTimes(1);
    child.finish(null, 'SIGTERM');
    await expect(pending).resolves.toMatchObject({
      stdout: 'abcd',
      stderr: '1234',
      outputTruncated: true,
      timedOut: false,
      signal: 'SIGTERM',
    });
  });

  it('does not flag output that exactly fills the cap', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(
      spec({ maxOutputBytes: 4 }),
    );
    child.stdout.write('ab');
    child.stdout.write('cd');
    child.finish(0);
    await expect(pending).resolves.toMatchObject({ stdout: 'abcd', outputTruncated: false });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it(`uses a ${DEFAULT_MAX_OUTPUT_BYTES}-byte cap per stream by default`, async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(spec());
    child.stdout.write(Buffer.alloc(DEFAULT_MAX_OUTPUT_BYTES, 0x61));
    await flushStreams();
    expect(child.kill).not.toHaveBeenCalled();
    child.stdout.write('b');
    await flushStreams();
    expect(child.kill).toHaveBeenCalledTimes(1);
    child.finish(null, 'SIGTERM');
    const result = await pending;
    expect(result.stdout).toHaveLength(DEFAULT_MAX_OUTPUT_BYTES);
    expect(result.outputTruncated).toBe(true);
  });

  it('ignores error events after the process started (e.g. a failed kill)', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(spec());
    child.emit('error', errnoError('EPERM'));
    child.finish(0);
    await expect(pending).resolves.toMatchObject({ exitCode: 0 });
  });

  it('survives kill() throwing and settles once the process exits', async () => {
    const child = new FakeChildProcess();
    child.kill.mockImplementation(() => {
      throw errnoError('ENOSYS');
    });
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 100 }),
    );
    await vi.advanceTimersByTimeAsync(100 + KILL_GRACE_MS);
    expect(child.kill).toHaveBeenCalledTimes(2);
    child.finish(null, 'SIGKILL');
    await expect(pending).resolves.toMatchObject({ timedOut: true, signal: 'SIGKILL' });
  });

  it('closes the pipes when descendants keep them open after the process exited', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'win32', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 60_000 }),
    );
    const state = track(pending);
    child.stdout.write('output before exit');
    child.exit(0);
    await vi.advanceTimersByTimeAsync(STDIO_DRAIN_MS - 1);
    expect(state.settled()).toBe(false);
    expect(child.stdout.destroyed).toBe(false);
    // The drain timer fires, then its setImmediate (which fake timers run 1 ms later).
    await vi.advanceTimersByTimeAsync(2);
    await flushStreams();
    expect(child.stdout.destroyed).toBe(true);
    expect(child.stderr.destroyed).toBe(true);
    await expect(pending).resolves.toMatchObject({
      exitCode: 0,
      stdout: 'output before exit',
      timedOut: false,
    });
  });

  it('does not let a stream error escape', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(spec());
    child.stdout.emit('error', errnoError('EIO'));
    child.finish(0);
    await expect(pending).resolves.toMatchObject({ exitCode: 0 });
  });

  it('measures durationMs with the injected monotonic clock', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const monotonicNow = vi
      .fn<() => number>()
      .mockReturnValueOnce(1_000)
      .mockReturnValueOnce(1_250.4);
    const pending = new NodeProcessRunner({
      platform: 'linux',
      spawn,
      baseEnv: {},
      monotonicNow,
    }).run(spec());
    child.finish(0);
    await expect(pending).resolves.toMatchObject({ durationMs: 250 });
    expect(monotonicNow).toHaveBeenCalledTimes(2);
  });

  it('leaves no timers behind once settled', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 100 }),
    );
    await vi.advanceTimersByTimeAsync(100);
    child.finish(null, 'SIGTERM');
    await pending;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('NodeProcessRunner supervision with onTimeout: abandon (ADR-0012)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['linux', 'win32'] as const)(
    '%s: resolves at the timeout with timedOut + abandoned, unrefs the child and never signals it',
    async (platform) => {
      const child = new FakeChildProcess();
      const { spawn } = fakeSpawn(child);
      const pending = new NodeProcessRunner({ platform, spawn, baseEnv: {} }).run(
        spec({ timeoutMs: 1_000, onTimeout: 'abandon' }),
      );
      const state = track(pending);
      child.stdout.write('{"loggedIn":');
      await flushStreams();
      await vi.advanceTimersByTimeAsync(999);
      expect(state.settled()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({
        exitCode: null,
        signal: null,
        stdout: '{"loggedIn":',
        stderr: '',
        timedOut: true,
        abandoned: true,
        outputTruncated: false,
        durationMs: expect.any(Number) as number,
      });
      expect(child.unref).toHaveBeenCalledTimes(1);
      // The process keeps running: no SIGTERM, no SIGKILL escalation, ever.
      await vi.advanceTimersByTimeAsync(KILL_GRACE_MS * 10);
      expect(child.kill).not.toHaveBeenCalled();
    },
  );

  it('never kills when the output cap overflows before the timeout, and reports the real exit', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 60_000, onTimeout: 'abandon', maxOutputBytes: 4 }),
    );
    child.stdout.write('abcdef');
    child.stderr.write('123456');
    await flushStreams();
    await vi.advanceTimersByTimeAsync(KILL_GRACE_MS * 2);
    expect(child.kill).not.toHaveBeenCalled();
    child.finish(0);
    const result = await pending;
    expect(result).toMatchObject({
      exitCode: 0,
      signal: null,
      stdout: 'abcd',
      stderr: '1234',
      outputTruncated: true,
      timedOut: false,
    });
    expect(result.abandoned).toBeUndefined();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('keeps reading and discarding output after resolving, without ever killing', async () => {
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 100, onTimeout: 'abandon', maxOutputBytes: 8 }),
    );
    await vi.advanceTimersByTimeAsync(100);
    const result = await pending;
    for (let i = 0; i < 64; i += 1) child.stdout.write(Buffer.alloc(1024, 0x78));
    await flushStreams();
    expect(child.stdout.readableLength).toBe(0);
    expect(child.stdout.writableLength).toBe(0);
    expect(child.kill).not.toHaveBeenCalled();
    expect(result.stdout).toBe('');
  });

  it('leaves no timers behind once the abandoned process has exited', async () => {
    // Regression: the stdio drain timer armed on 'exit' was not cleared because 'close' returned early for
    // an already settled (abandoned) run.
    const child = new FakeChildProcess();
    const { spawn } = fakeSpawn(child);
    const pending = new NodeProcessRunner({ platform: 'linux', spawn, baseEnv: {} }).run(
      spec({ timeoutMs: 100, onTimeout: 'abandon' }),
    );
    await vi.advanceTimersByTimeAsync(100);
    await expect(pending).resolves.toMatchObject({ abandoned: true });
    child.finish(0);
    await flushStreams();
    expect(vi.getTimerCount()).toBe(0);
    expect(child.kill).not.toHaveBeenCalled();
  });
});
