/**
 * Test doubles for the Claude CLI adapter's unit tests: a scripted ProcessRunner (no process is ever
 * started) and an in-memory ExecutableFileSystem. Shared port fakes live in tests/support/fakes.ts.
 */
import { AwmError } from '../../../../../src/core/errors';
import { createLogger, MemoryLogSink, type Logger } from '../../../../../src/core/logger';
import type {
  ExecutableFileSystem,
  ProcessResult,
  ProcessRunner,
  ProcessSpec,
} from '../../../../../src/infrastructure/process';

export function processResult(overrides: Partial<ProcessResult> = {}): ProcessResult {
  return {
    exitCode: 0,
    signal: null,
    stdout: '',
    stderr: '',
    timedOut: false,
    outputTruncated: false,
    durationMs: 5,
    ...overrides,
  };
}

export type ProcessHandler = (spec: ProcessSpec) => ProcessResult | Promise<ProcessResult>;

/** Records every spec and answers with the handler (which may also throw/reject). */
export class ScriptedProcessRunner implements ProcessRunner {
  readonly specs: ProcessSpec[] = [];

  constructor(private handler: ProcessHandler = () => processResult()) {}

  respond(handler: ProcessHandler): void {
    this.handler = handler;
  }

  async run(spec: ProcessSpec): Promise<ProcessResult> {
    this.specs.push(spec);
    return this.handler(spec);
  }
}

export function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

export interface MemoryEntry {
  /** Canonical path realpath returns (default: the entry's own spelling). */
  readonly canonical?: string;
  readonly kind?: 'file' | 'directory';
  /** POSIX execute permission (default true). */
  readonly executable?: boolean;
  /** realpath fails with this errno. */
  readonly realpathError?: string;
}

/** In-memory executable lookup; case-insensitive when requested (Windows, macOS default volumes). */
export class MemoryExecutableFileSystem implements ExecutableFileSystem {
  readonly probed: string[] = [];
  private readonly entries = new Map<string, MemoryEntry & { readonly path: string }>();

  constructor(
    entries: Readonly<Record<string, MemoryEntry>>,
    private readonly caseInsensitive = false,
  ) {
    for (const [path, entry] of Object.entries(entries))
      this.entries.set(this.key(path), { ...entry, path });
  }

  private key(path: string): string {
    return this.caseInsensitive ? path.toLowerCase() : path;
  }

  private find(path: string): MemoryEntry & { readonly path: string } {
    const entry = this.entries.get(this.key(path)) ?? this.byCanonical(path);
    if (entry === undefined) throw errnoError('ENOENT');
    return entry;
  }

  private byCanonical(path: string): (MemoryEntry & { readonly path: string }) | undefined {
    return [...this.entries.values()].find(
      (entry) => entry.canonical !== undefined && this.key(entry.canonical) === this.key(path),
    );
  }

  async realpath(path: string): Promise<string> {
    this.probed.push(path);
    const entry = this.find(path);
    if (entry.realpathError !== undefined) throw errnoError(entry.realpathError);
    return entry.canonical ?? entry.path;
  }

  async stat(path: string): Promise<{ isFile(): boolean }> {
    const entry = this.find(path);
    return { isFile: () => (entry.kind ?? 'file') === 'file' };
  }

  async access(path: string): Promise<void> {
    if (this.find(path).executable === false) throw errnoError('EACCES');
  }
}

/** The AwmError `fn` throws; fails the test when it throws nothing or something else. */
export function thrownAwmError(fn: () => unknown): AwmError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('expected an AwmError to be thrown');
}

/** The AwmError `promise` rejects with; fails the test when it resolves or rejects with something else. */
export async function rejectedAwmError(promise: Promise<unknown>): Promise<AwmError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('expected the promise to reject with an AwmError');
}

export function memoryLogger(): { readonly logger: Logger; readonly sink: MemoryLogSink } {
  const sink = new MemoryLogSink();
  return { logger: createLogger(sink), sink };
}

/** All logged text, for "never logged" assertions. */
export function loggedText(sink: MemoryLogSink): string {
  return sink.lines.map((entry) => entry.line).join('\n');
}
