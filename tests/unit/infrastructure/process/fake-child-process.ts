/**
 * Scriptable stand-in for a spawned ChildProcess (stdin ignored, stdout/stderr piped), mirroring Node's
 * event order: 'exit' when the process ends, 'close' once it ended AND both pipes closed.
 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { vi } from 'vitest';
import type {
  PipedChildProcess,
  PipedSpawnOptions,
  SpawnFunction,
} from '../../../../src/infrastructure/process/node-process-runner';

export class FakeChildProcess extends EventEmitter {
  readonly stdin = null;
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly kill = vi.fn((_signal?: NodeJS.Signals): boolean => true);
  readonly unref = vi.fn((): void => undefined);
  /** Undefined when the process could not be started (as in Node). */
  readonly pid: number | undefined;
  private exited = false;
  private openPipes = 2;

  constructor(options: { readonly started?: boolean } = {}) {
    super();
    this.pid = options.started === false ? undefined : 4242;
    for (const pipe of [this.stdout, this.stderr]) {
      pipe.on('close', () => {
        this.openPipes -= 1;
        this.maybeClose();
      });
    }
  }

  /** The process ends; its pipes may stay open (e.g. held by a grandchild). */
  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.exited = true;
    this.emit('exit', code, signal);
    this.maybeClose();
  }

  /** Both pipes reach end-of-file. */
  endOutput(): void {
    this.stdout.end();
    this.stderr.end();
  }

  /** Normal termination: output ends, then the process exits. */
  finish(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.endOutput();
    this.exit(code, signal);
  }

  private maybeClose(): void {
    if (this.exited && this.openPipes === 0) this.emit('close', this.exitCode, this.signalCode);
  }
}

/**
 * What `child_process.spawn` returns when it cannot even create the stdio pipes (EMFILE / ENFILE): no
 * pid and NO stdout/stderr streams; on the next tick Node emits 'error' and then 'close' with the
 * negative errno as exit code (lib/internal/child_process.js returns early before wiring up stdio).
 */
export function childWithoutPipes(errno: string, exitCode: number): PipedChildProcess {
  const child = Object.assign(new EventEmitter(), {
    pid: undefined,
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    kill: vi.fn((): boolean => false),
    unref: vi.fn((): void => undefined),
  });
  process.nextTick(() => {
    child.emit(
      'error',
      Object.assign(new Error(`spawn ${errno}`), { code: errno, syscall: 'spawn' }),
    );
    child.emit('close', exitCode, null);
  });
  return child as unknown as PipedChildProcess;
}

export interface SpawnCall {
  readonly file: string;
  readonly args: readonly string[];
  readonly options: PipedSpawnOptions;
}

/** A spawn function that records calls and returns the given fake children in order. */
export function fakeSpawn(...children: FakeChildProcess[]): {
  readonly spawn: SpawnFunction;
  readonly calls: SpawnCall[];
} {
  const calls: SpawnCall[] = [];
  const spawn: SpawnFunction = (file, args, options) => {
    calls.push({ file, args, options });
    const child = children.shift();
    if (child === undefined) throw new Error('fakeSpawn: no fake child left');
    return child as unknown as PipedChildProcess;
  };
  return { spawn, calls };
}

/** Lets pending stream callbacks (process.nextTick / microtasks) run. */
export async function flushStreams(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise<void>((resolve) => process.nextTick(resolve));
}
