/**
 * ProcessRunner on top of `child_process.spawn`:
 *  - never through a shell (`shell: false`), always with an argument array and a hidden window;
 *  - Windows batch shims (.cmd/.bat) run through cmd.exe with a validated, fully quoted command line
 *    (see windows-command-line.ts for the BatBadBut background);
 *  - explicit environment: inherit + overlay, or a strict allow-list + overlay;
 *  - bounded in time (SIGTERM, then SIGKILL on POSIX) and in captured output (per stream).
 */
import {
  spawn,
  type ChildProcessByStdio,
  type SpawnOptionsWithStdioTuple,
  type StdioNull,
  type StdioPipe,
} from 'node:child_process';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Readable } from 'node:stream';
import { TextDecoder } from 'node:util';
import { AwmError } from '../../core/errors';
import { errnoOf, getEnvVariable, hasAlternateDataStream, isBatchFile } from './executables';
import type { ProcessResult, ProcessRunner, ProcessSpec } from './types';
import { buildCmdInvocation, isUsableComSpec, resolveComSpec } from './windows-command-line';

/** Default cap of captured bytes per stream (1 MiB). */
export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
/** Time a POSIX process gets to exit after SIGTERM before it receives SIGKILL. */
export const KILL_GRACE_MS = 2_000;
/** Time stdout/stderr may stay open after the process exited (descendants can hold the pipes). */
export const STDIO_DRAIN_MS = 2_000;
/** Largest delay setTimeout supports; longer delays would fire immediately. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** Variables a 'strict' environment starts from (matched case-insensitively on Windows). */
export const STRICT_ENV_ALLOWLIST: readonly string[] = [
  'PATH',
  'Path',
  'HOME',
  'USERPROFILE',
  'SystemRoot',
  'windir',
  'ComSpec',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'APPDATA',
  'LOCALAPPDATA',
];

export type EnvMode = NonNullable<ProcessSpec['envMode']>;
type EnvRecord = Readonly<Record<string, string | undefined>>;

export type PipedSpawnOptions = SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe>;
export type PipedChildProcess = ChildProcessByStdio<null, Readable, Readable>;
/** The `child_process.spawn` overload the runner uses (stdin ignored, stdout/stderr piped). */
export type SpawnFunction = (
  file: string,
  args: readonly string[],
  options: PipedSpawnOptions,
) => PipedChildProcess;

export interface NodeProcessRunnerOptions {
  /** Platform whose rules apply (default: `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Environment that 'inherit' copies and 'strict' filters (default: `process.env` at run time). */
  readonly baseEnv?: NodeJS.ProcessEnv;
  /** cmd.exe used for batch files on Windows (default: a usable %ComSpec%, else C:\Windows\System32\cmd.exe). */
  readonly comSpec?: string;
  /** Monotonic clock in milliseconds (default: `performance.now`). */
  readonly monotonicNow?: () => number;
  /** Process spawner (default: `child_process.spawn`). */
  readonly spawn?: SpawnFunction;
}

// The patterns below match terminal control sequences, so control characters are intended.
const ANSI_ESCAPE_SEQUENCE = new RegExp(
  [
    // OSC, DCS, SOS, PM and APC strings (7-bit or 8-bit introducer) up to BEL or ST (ESC \ or 0x9C).
    '(?:\\u001b[\\]PX^_]|[\\u0090\\u0098\\u009d-\\u009f])[^\\u0007\\u001b\\u009c]*(?:\\u0007|\\u001b\\\\|\\u009c)',
    // CSI sequences: parameter bytes, intermediate bytes, final byte.
    '(?:\\u001b\\[|\\u009b)[\\u0030-\\u003f]*[\\u0020-\\u002f]*[\\u0040-\\u007e]',
    // nF escape sequences, e.g. character-set designation ESC ( B.
    '\\u001b[\\u0020-\\u002f]+[\\u0030-\\u007e]',
    // Two-character escape sequences (Fp, Fe, Fs), e.g. ESC 7 / ESC 8.
    '\\u001b[\\u0030-\\u007e]',
  ].join('|'),
  'g',
);

/** Removes VT/ANSI escape sequences (colors, cursor movement, OSC titles and hyperlinks) for parsers. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_SEQUENCE, '');
}

/**
 * Decodes captured output as UTF-8 (a leading BOM is removed, invalid bytes become U+FFFD). When the
 * output was truncated, a multi-byte sequence cut by the cap is dropped instead of becoming U+FFFD.
 */
export function decodeUtf8(bytes: Uint8Array, truncated: boolean): string {
  return new TextDecoder('utf-8').decode(bytes, { stream: truncated });
}

function normalizedName(name: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? name.toUpperCase() : name;
}

function startingEnvironment(
  base: EnvRecord,
  mode: EnvMode,
  platform: NodeJS.Platform,
): Record<string, string> {
  const allowed =
    mode === 'strict'
      ? new Set(STRICT_ENV_ALLOWLIST.map((name) => normalizedName(name, platform)))
      : undefined;
  const env = Object.create(null) as Record<string, string>;
  for (const [key, value] of Object.entries(base)) {
    if (
      value !== undefined &&
      (allowed === undefined || allowed.has(normalizedName(key, platform)))
    ) {
      env[key] = value;
    }
  }
  return env;
}

/**
 * Builds the child environment: 'inherit' copies `base`, 'strict' keeps only STRICT_ENV_ALLOWLIST; then
 * the overlay is applied in order, where `undefined` deletes a variable. On Windows names are
 * case-insensitive: an overlay entry replaces or deletes every spelling of its name (no duplicates).
 */
export function buildChildEnv(
  base: EnvRecord,
  overlay: EnvRecord | undefined,
  mode: EnvMode,
  platform: NodeJS.Platform,
): Record<string, string> {
  const env = startingEnvironment(base, mode, platform);
  for (const [key, value] of Object.entries(overlay ?? {})) {
    const wanted = normalizedName(key, platform);
    for (const existing of Object.keys(env)) {
      if (normalizedName(existing, platform) === wanted) delete env[existing];
    }
    if (value !== undefined) env[key] = value;
  }
  return env;
}

interface Limits {
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  /** 'abandon' stops waiting without ever signalling the child (ProcessSpec.onTimeout). */
  readonly onTimeout: 'kill' | 'abandon';
}

function invalidSpec(field: string, reason: string, index?: number): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason, index } });
}

function assertAbsolutePath(value: string, field: 'executable' | 'cwd'): void {
  if (value.includes('\0')) throw invalidSpec(field, 'nul-character');
  if (!path.isAbsolute(value)) throw invalidSpec(field, 'not-absolute');
}

function assertValidOverlay(overlay: EnvRecord | undefined): void {
  for (const [key, value] of Object.entries(overlay ?? {})) {
    if (key === '' || key.includes('=') || key.includes('\0') || value?.includes('\0') === true) {
      throw invalidSpec('env', 'invalid-variable');
    }
  }
}

function validTimeout(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMER_DELAY_MS) {
    throw invalidSpec('timeoutMs', 'out-of-range');
  }
  return timeoutMs;
}

function validTimeoutPolicy(policy: ProcessSpec['onTimeout']): 'kill' | 'abandon' {
  if (policy === undefined || policy === 'kill') return 'kill';
  if (policy === 'abandon') return 'abandon';
  throw invalidSpec('onTimeout', 'unknown-policy');
}

function validOutputCap(maxOutputBytes: number | undefined): number {
  const value = maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw invalidSpec('maxOutputBytes', 'out-of-range');
  }
  return value;
}

/** Rejects specs that could not be run safely or deterministically (AWM-VAL-001). */
function validateSpec(spec: ProcessSpec, platform: NodeJS.Platform): Limits {
  assertAbsolutePath(spec.executable, 'executable');
  if (platform === 'win32' && hasAlternateDataStream(spec.executable)) {
    throw invalidSpec('executable', 'alternate-data-stream');
  }
  assertAbsolutePath(spec.cwd, 'cwd');
  spec.args.forEach((arg, index) => {
    if (arg.includes('\0')) throw invalidSpec('args', 'nul-character', index);
  });
  assertValidOverlay(spec.env);
  return {
    timeoutMs: validTimeout(spec.timeoutMs),
    maxOutputBytes: validOutputCap(spec.maxOutputBytes),
    onTimeout: validTimeoutPolicy(spec.onTimeout),
  };
}

function startFailure(error: unknown): AwmError {
  return new AwmError('AWM-PROC-001', {
    cause: error,
    details: { errno: errnoOf(error) ?? 'UNKNOWN' },
  });
}

/** Captures up to `limit` bytes of one stream and reports the first byte beyond it. */
class OutputBuffer {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  private overflowed = false;

  constructor(
    private readonly limit: number,
    private readonly onOverflow: () => void,
  ) {}

  get truncated(): boolean {
    return this.overflowed;
  }

  append(chunk: Buffer): void {
    if (this.overflowed) return;
    const room = this.limit - this.size;
    if (chunk.length <= room) {
      this.chunks.push(chunk);
      this.size += chunk.length;
      return;
    }
    this.chunks.push(chunk.subarray(0, room));
    this.size = this.limit;
    this.overflowed = true;
    this.onOverflow();
  }

  text(): string {
    return decodeUtf8(Buffer.concat(this.chunks, this.size), this.overflowed);
  }
}

interface Supervision extends Limits {
  readonly platform: NodeJS.Platform;
  readonly now: () => number;
  readonly startedAt: number;
}

interface Settlement {
  resolve(result: ProcessResult): void;
  reject(error: AwmError): void;
}

function capture(stream: Readable, buffer: OutputBuffer): void {
  stream.on('data', (chunk: Buffer) => buffer.append(chunk));
  // A read error must never crash the extension host; the stream still closes afterwards.
  stream.on('error', () => undefined);
}

/** Owns one running child: output capture, timeout, termination and the final result. */
class ChildSupervisor {
  private readonly stdout: OutputBuffer;
  private readonly stderr: OutputBuffer;
  private settled = false;
  private timedOut = false;
  private terminating = false;
  /** Set when the timeout elapsed with the 'abandon' policy: the child must never be signalled. */
  private abandoned = false;
  private timeoutTimer: NodeJS.Timeout | undefined;
  private killTimer: NodeJS.Timeout | undefined;
  private drainTimer: NodeJS.Timeout | undefined;
  private drainImmediate: NodeJS.Immediate | undefined;

  constructor(
    private readonly child: PipedChildProcess,
    private readonly supervision: Supervision,
    private readonly settlement: Settlement,
  ) {
    // Output-cap overflow kills the child, except under the 'abandon' policy: such a process must never
    // be interrupted, so extra output is only discarded while the pipes keep draining.
    const stop = (): void => {
      if (!this.abandoned && supervision.onTimeout !== 'abandon') this.terminate();
    };
    this.stdout = new OutputBuffer(supervision.maxOutputBytes, stop);
    this.stderr = new OutputBuffer(supervision.maxOutputBytes, stop);
  }

  start(): void {
    capture(this.child.stdout, this.stdout);
    capture(this.child.stderr, this.stderr);
    this.child.on('error', (error) => this.onError(error));
    this.child.once('exit', () => this.onExit());
    this.child.once('close', (code, signal) => this.onClose(code, signal));
    this.timeoutTimer = setTimeout(() => this.onTimeout(), this.supervision.timeoutMs);
  }

  private onError(error: Error): void {
    // Once the process has started, 'error' only reports a failed kill: the process is still tracked.
    if (this.child.pid !== undefined) return;
    this.settled = true;
    this.clearTimers();
    this.settlement.reject(startFailure(error));
  }

  private onTimeout(): void {
    this.timedOut = true;
    if (this.supervision.onTimeout === 'abandon') {
      this.abandon();
      return;
    }
    this.terminate();
  }

  /**
   * Stops waiting but lets the process finish its work (e.g. `claude auth status` saving a refreshed
   * token). Its output keeps being consumed - so it can never block on a full pipe or get SIGPIPE - and
   * discarded; the child is unref'd and never signalled.
   */
  private abandon(): void {
    if (this.settled) return;
    this.abandoned = true;
    this.settled = true;
    clearTimeout(this.timeoutTimer);
    this.safely(() => this.child.unref());
    this.settlement.resolve({
      exitCode: null,
      signal: null,
      stdout: this.stdout.text(),
      stderr: this.stderr.text(),
      timedOut: true,
      abandoned: true,
      outputTruncated: this.stdout.truncated || this.stderr.truncated,
      durationMs: Math.round(this.supervision.now() - this.supervision.startedAt),
    });
  }

  private terminate(): void {
    if (this.terminating) return;
    this.terminating = true;
    if (this.supervision.platform === 'win32') {
      // TerminateProcess: immediate and forceful, there is no graceful signal to escalate from.
      this.safely(() => this.child.kill());
      return;
    }
    this.safely(() => this.child.kill('SIGTERM'));
    this.killTimer = setTimeout(() => this.safely(() => this.child.kill('SIGKILL')), KILL_GRACE_MS);
  }

  private safely(kill: () => void): void {
    try {
      kill();
    } catch {
      // The process is already gone or the signal is unsupported: nothing is left to terminate.
    }
  }

  private onExit(): void {
    clearTimeout(this.timeoutTimer);
    clearTimeout(this.killTimer);
    // Descendants (e.g. node.exe started by a .cmd shim) may keep the pipes open after the child exited.
    // After a grace period our ends are closed; setImmediate lets one more I/O poll phase read anything
    // still buffered in the pipes first.
    this.drainTimer = setTimeout(() => {
      this.drainImmediate = setImmediate(() => {
        this.child.stdout.destroy();
        this.child.stderr.destroy();
      });
    }, STDIO_DRAIN_MS);
  }

  private onClose(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.settled) return;
    this.settled = true;
    this.clearTimers();
    this.settlement.resolve({
      exitCode: code,
      signal,
      stdout: this.stdout.text(),
      stderr: this.stderr.text(),
      timedOut: this.timedOut,
      outputTruncated: this.stdout.truncated || this.stderr.truncated,
      durationMs: Math.round(this.supervision.now() - this.supervision.startedAt),
    });
  }

  private clearTimers(): void {
    clearTimeout(this.timeoutTimer);
    clearTimeout(this.killTimer);
    clearTimeout(this.drainTimer);
    clearImmediate(this.drainImmediate);
  }
}

interface Invocation {
  readonly file: string;
  readonly args: readonly string[];
  readonly windowsVerbatimArguments: boolean;
}

export class NodeProcessRunner implements ProcessRunner {
  private readonly platform: NodeJS.Platform;
  private readonly configuredBaseEnv: NodeJS.ProcessEnv | undefined;
  private readonly configuredComSpec: string | undefined;
  private readonly now: () => number;
  private readonly spawnProcess: SpawnFunction;

  /** Throws AWM-VAL-001 when `comSpec` is given but is not an absolute path to cmd.exe. */
  constructor(options: NodeProcessRunnerOptions = {}) {
    if (options.comSpec !== undefined && !isUsableComSpec(options.comSpec)) {
      throw invalidSpec('comSpec', 'not-cmd-exe');
    }
    this.platform = options.platform ?? process.platform;
    this.configuredBaseEnv = options.baseEnv;
    this.configuredComSpec = options.comSpec;
    this.now = options.monotonicNow ?? (() => performance.now());
    this.spawnProcess = options.spawn ?? spawn;
  }

  /**
   * Resolves with the result for any exit code, timeout or output cap. Rejects with AWM-VAL-001 for an
   * invalid spec (including cmd.exe metacharacters on the batch-file path) and with AWM-PROC-001
   * (`details.errno`, e.g. ENOENT / EACCES / EINVAL) when the process cannot be started.
   */
  async run(spec: ProcessSpec): Promise<ProcessResult> {
    const limits = validateSpec(spec, this.platform);
    const invocation = this.planInvocation(spec);
    const env = buildChildEnv(this.baseEnv(), spec.env, spec.envMode ?? 'inherit', this.platform);
    return await this.execute(invocation, spec.cwd, env, limits);
  }

  private baseEnv(): EnvRecord {
    return this.configuredBaseEnv ?? process.env;
  }

  private planInvocation(spec: ProcessSpec): Invocation {
    if (this.platform !== 'win32' || !isBatchFile(spec.executable)) {
      return { file: spec.executable, args: spec.args, windowsVerbatimArguments: false };
    }
    const comSpec =
      this.configuredComSpec ?? resolveComSpec(getEnvVariable(this.baseEnv(), 'ComSpec', 'win32'));
    return buildCmdInvocation(comSpec, spec.executable, spec.args);
  }

  private execute(
    invocation: Invocation,
    cwd: string,
    env: Record<string, string>,
    limits: Limits,
  ): Promise<ProcessResult> {
    return new Promise<ProcessResult>((resolve, reject) => {
      const startedAt = this.now();
      let child: PipedChildProcess;
      try {
        child = this.spawnProcess(invocation.file, invocation.args, {
          cwd,
          env,
          shell: false,
          windowsHide: true,
          windowsVerbatimArguments: invocation.windowsVerbatimArguments,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        // Some start failures (ENOEXEC, ENOTDIR, EINVAL for batch files...) are thrown synchronously.
        reject(startFailure(error));
        return;
      }
      const supervision = { ...limits, platform: this.platform, now: this.now, startedAt };
      new ChildSupervisor(child, supervision, { resolve, reject }).start();
    });
  }
}
