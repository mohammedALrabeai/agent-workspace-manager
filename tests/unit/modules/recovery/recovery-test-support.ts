/**
 * Helpers shared by the backup/recovery tests (unit, integration and security projects).
 * Every test works inside a fresh directory under os.tmpdir(); nothing ever touches the home folder or
 * a real Claude configuration directory. The fake config tree below only imitates its layout.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect } from 'vitest';

import { isAwmError, type AwmError, type ErrorCode } from '../../../../src/core/errors';
import { createLogger, MemoryLogSink, type Logger } from '../../../../src/core/logger';
import type {
  CopyDirOptions,
  CopyReport,
  DirEntry,
  FileStat,
  FileSystem,
  OwnedRoots,
  ReadRangeOptions,
  ReadTextOptions,
  WriteOptions,
} from '../../../../src/infrastructure/fs/types';
import type { Clock, IdGenerator } from '../../../../src/shared/clock';

export const isWindowsHost = process.platform === 'win32';

// ------------------------------------------------------------------------------------------------
// Temp dirs, files, links
// ------------------------------------------------------------------------------------------------

/** Fresh canonical temp directory (realpath, so /var -> /private/var does not fool comparisons). */
export function makeTempDir(prefix = 'awm-recovery-'): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function removeTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}

/** Registers a fresh temp dir per test (removed afterwards) and returns its accessor. */
export function useTempDir(prefix?: string): () => string {
  let current: string | undefined;
  beforeEach(() => {
    current = makeTempDir(prefix);
  });
  afterEach(() => {
    if (current !== undefined) removeTempDir(current);
    current = undefined;
  });
  return () => {
    if (current === undefined) throw new Error('temp dir is only available inside a test');
    return current;
  };
}

export function writeFile(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

export function readFile(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

export function exists(target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

export function isSymlink(target: string): boolean {
  return exists(target) && fs.lstatSync(target).isSymbolicLink();
}

/** Directory link that needs no privilege on any platform (junction on Windows). */
export function linkDirectory(target: string, link: string): void {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, isWindowsHost ? 'junction' : 'dir');
}

/** Relative paths of everything below `root` ("dir/", "file", "link@"), never following links. */
export function listTree(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string, prefix: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const rel = prefix === '' ? name : `${prefix}/${name}`;
      const info = fs.lstatSync(full);
      if (info.isSymbolicLink()) out.push(`${rel}@`);
      else if (info.isDirectory()) {
        out.push(`${rel}/`);
        visit(full, rel);
      } else out.push(rel);
    }
  };
  if (exists(root)) visit(root, '');
  return out;
}

/** Concatenated content of every regular file below `root` (links are not followed). */
export function allFileContents(root: string): string {
  return listTree(root)
    .filter((rel) => !rel.endsWith('/') && !rel.endsWith('@'))
    .map((rel) => readFile(path.join(root, ...rel.split('/'))))
    .join('\n');
}

// ------------------------------------------------------------------------------------------------
// Fake Claude config dir (layout only; the secret files hold harmless markers)
// ------------------------------------------------------------------------------------------------

export const CREDENTIALS_MARKER = 'MARKER-CREDENTIALS-MUST-NOT-BE-BACKED-UP';
export const GLOBAL_CONFIG_MARKER = 'MARKER-GLOBAL-CONFIG-MUST-NOT-BE-BACKED-UP';
export const NESTED_SECRET_MARKER = 'MARKER-NESTED-SECRET-MUST-NOT-BE-BACKED-UP';
export const OUTSIDE_MARKER = 'MARKER-OUTSIDE-LINK-TARGET-MUST-NOT-BE-FOLLOWED';
export const SESSION_ID = '3f2b9c1e-8d4a-4f6b-9a2e-1c5d7e9f0a1b';
export const PROJECT_DIR_NAME = '-tmp-demo-project';

export interface FakeClaudeConfig {
  readonly configDir: string;
  readonly projectDir: string;
  readonly sessionFile: string;
  readonly subagentFile: string;
  readonly memoryFile: string;
  readonly settingsFile: string;
  readonly emptyDir: string;
  /** Symlink inside the config dir pointing OUTSIDE of it. */
  readonly outsideLink: string;
  readonly outsideDir: string;
  readonly credentialsFile: string;
  readonly globalConfigFile: string;
}

/**
 * <base>/config/
 *   projects/-tmp-demo-project/<uuid>.jsonl, <uuid>/subagents/agent-1.jsonl, oauth-token.json (sensitive)
 *   memory/notes.md, settings.json, empty/ (empty dir)
 *   .credentials.json, .claude.json, secrets/vault.txt (sensitive)
 *   shared-link -> <base>/outside (link pointing outside the config dir)
 * <base>/outside/private.txt
 */
export function createFakeClaudeConfig(base: string): FakeClaudeConfig {
  const configDir = path.join(base, 'config');
  const projectDir = path.join(configDir, 'projects', PROJECT_DIR_NAME);
  const outsideDir = path.join(base, 'outside');
  const layout: FakeClaudeConfig = {
    configDir,
    projectDir,
    sessionFile: path.join(projectDir, `${SESSION_ID}.jsonl`),
    subagentFile: path.join(projectDir, SESSION_ID, 'subagents', 'agent-1.jsonl'),
    memoryFile: path.join(configDir, 'memory', 'notes.md'),
    settingsFile: path.join(configDir, 'settings.json'),
    emptyDir: path.join(configDir, 'empty'),
    outsideLink: path.join(configDir, 'shared-link'),
    outsideDir,
    credentialsFile: path.join(configDir, '.credentials.json'),
    globalConfigFile: path.join(configDir, '.claude.json'),
  };
  writeFile(layout.sessionFile, '{"type":"user","message":"hello"}\n{"type":"assistant"}\n');
  writeFile(layout.subagentFile, '{"type":"user","message":"sub"}\n');
  writeFile(layout.memoryFile, '# Memory\nremember this\n');
  writeFile(layout.settingsFile, '{"theme":"dark"}\n');
  fs.mkdirSync(layout.emptyDir, { recursive: true });
  writeFile(layout.credentialsFile, `{"marker":"${CREDENTIALS_MARKER}"}\n`);
  writeFile(layout.globalConfigFile, `{"marker":"${GLOBAL_CONFIG_MARKER}"}\n`);
  writeFile(path.join(projectDir, 'oauth-token.json'), `{"marker":"${NESTED_SECRET_MARKER}"}\n`);
  writeFile(path.join(configDir, 'secrets', 'vault.txt'), NESTED_SECRET_MARKER);
  writeFile(path.join(outsideDir, 'private.txt'), OUTSIDE_MARKER);
  linkDirectory(outsideDir, layout.outsideLink);
  return layout;
}

// ------------------------------------------------------------------------------------------------
// Clock, ids, logger
// ------------------------------------------------------------------------------------------------

export interface TestClock extends Clock {
  advance(ms: number): void;
  set(iso: string): void;
}

export function testClock(iso = '2026-12-02T12:00:00.000Z'): TestClock {
  let now = Date.parse(iso);
  return {
    now: () => new Date(now),
    advance: (ms) => {
      now += ms;
    },
    set: (value) => {
      now = Date.parse(value);
    },
  };
}

/** Deterministic, valid v4-shaped UUIDs: 00000000-0000-4000-8000-000000000001, ... */
export function sequentialIds(start = 1): IdGenerator {
  let next = start;
  return { uuid: () => uuidOf(next++) };
}

export function uuidOf(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

/** Returns the given ids in order, then repeats the last one. */
export function scriptedIds(...ids: string[]): IdGenerator {
  let index = 0;
  return {
    uuid: () => {
      const id = ids[Math.min(index, ids.length - 1)];
      index += 1;
      if (id === undefined) throw new Error('scriptedIds needs at least one id');
      return id;
    },
  };
}

export interface CapturedLog {
  readonly logger: Logger;
  readonly sink: MemoryLogSink;
  text(): string;
}

export function memoryLogger(): CapturedLog {
  const sink = new MemoryLogSink(5000);
  return {
    logger: createLogger(sink),
    sink,
    text: () => sink.lines.map((line) => `${line.level} ${line.line}`).join('\n'),
  };
}

// ------------------------------------------------------------------------------------------------
// Assertions
// ------------------------------------------------------------------------------------------------

/** Awaits a rejection and asserts it is an AwmError with `code`; returns it for further checks. */
export async function expectAwmError(
  promise: Promise<unknown>,
  code: ErrorCode,
): Promise<AwmError> {
  const outcome = await promise.then(
    () => ({ rejected: false as const }),
    (error: unknown) => ({ rejected: true as const, error }),
  );
  if (!outcome.rejected)
    throw new Error(`expected a rejection with ${code}, but the promise resolved`);
  expect(isAwmError(outcome.error)).toBe(true);
  const error = outcome.error as AwmError;
  expect(error.code).toBe(code);
  return error;
}

/** A Node-style errno error, as thrown by fs functions. */
export function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

// ------------------------------------------------------------------------------------------------
// Fault injection
// ------------------------------------------------------------------------------------------------

type FsMethod = keyof FileSystem;

interface Fault {
  readonly method: FsMethod;
  readonly error: unknown;
  readonly when: (args: readonly unknown[]) => boolean;
  remaining: number;
  /** Runs (against the real file system) right before the failure is thrown. */
  readonly before?: (args: readonly unknown[]) => Promise<void> | void;
}

export interface FaultOptions {
  readonly when?: (args: readonly unknown[]) => boolean;
  /** How many matching calls fail (default 1; Infinity for all). */
  readonly times?: number;
  readonly before?: (args: readonly unknown[]) => Promise<void> | void;
}

interface Hook {
  readonly method: FsMethod;
  readonly when: (args: readonly unknown[]) => boolean;
  remaining: number;
  readonly run: (args: readonly unknown[]) => Promise<void> | void;
}

/** FileSystem decorator: delegates to a real implementation unless a test injected a failure. */
export class FaultyFileSystem implements FileSystem {
  readonly calls: Array<{ readonly method: FsMethod; readonly args: readonly unknown[] }> = [];
  private readonly faults: Fault[] = [];
  private readonly hooks: Hook[] = [];

  constructor(private readonly inner: FileSystem) {}

  failOn(method: FsMethod, error: unknown, options: FaultOptions = {}): void {
    this.faults.push({
      method,
      error,
      when: options.when ?? (() => true),
      remaining: options.times ?? 1,
      before: options.before,
    });
  }

  /** Runs `run` right before a matching call is delegated (to simulate concurrent changes). */
  onCall(
    method: FsMethod,
    run: (args: readonly unknown[]) => Promise<void> | void,
    options: {
      readonly when?: (args: readonly unknown[]) => boolean;
      readonly times?: number;
    } = {},
  ): void {
    this.hooks.push({
      method,
      run,
      when: options.when ?? (() => true),
      remaining: options.times ?? 1,
    });
  }

  clearFaults(): void {
    this.faults.length = 0;
    this.hooks.length = 0;
  }

  callsTo(method: FsMethod): ReadonlyArray<readonly unknown[]> {
    return this.calls.filter((call) => call.method === method).map((call) => call.args);
  }

  private async intercept(method: FsMethod, args: readonly unknown[]): Promise<void> {
    this.calls.push({ method, args });
    const hook = this.hooks.find((h) => h.method === method && h.remaining > 0 && h.when(args));
    if (hook !== undefined) {
      hook.remaining -= 1;
      await hook.run(args);
    }
    const fault = this.faults.find((f) => f.method === method && f.remaining > 0 && f.when(args));
    if (fault === undefined) return;
    fault.remaining -= 1;
    await fault.before?.(args);
    throw fault.error;
  }

  async readText(p: string, o?: ReadTextOptions): Promise<string> {
    await this.intercept('readText', [p, o]);
    return this.inner.readText(p, o);
  }
  async readRange(p: string, pos: number, len: number, o?: ReadRangeOptions): Promise<Buffer> {
    await this.intercept('readRange', [p, pos, len, o]);
    return this.inner.readRange(p, pos, len, o);
  }
  async writeTextAtomic(p: string, text: string, o?: WriteOptions): Promise<void> {
    await this.intercept('writeTextAtomic', [p, text, o]);
    return this.inner.writeTextAtomic(p, text, o);
  }
  async exists(p: string): Promise<boolean> {
    await this.intercept('exists', [p]);
    return this.inner.exists(p);
  }
  async stat(p: string): Promise<FileStat | undefined> {
    await this.intercept('stat', [p]);
    return this.inner.stat(p);
  }
  async lstat(p: string): Promise<FileStat | undefined> {
    await this.intercept('lstat', [p]);
    return this.inner.lstat(p);
  }
  async realpath(p: string): Promise<string> {
    await this.intercept('realpath', [p]);
    return this.inner.realpath(p);
  }
  async readdir(p: string): Promise<readonly DirEntry[]> {
    await this.intercept('readdir', [p]);
    return this.inner.readdir(p);
  }
  async mkdirp(p: string, mode?: number): Promise<void> {
    await this.intercept('mkdirp', [p, mode]);
    return this.inner.mkdirp(p, mode);
  }
  async copyFile(from: string, to: string, overwrite?: boolean): Promise<void> {
    await this.intercept('copyFile', [from, to, overwrite]);
    return this.inner.copyFile(from, to, overwrite);
  }
  async copyDir(from: string, to: string, o?: CopyDirOptions): Promise<CopyReport> {
    await this.intercept('copyDir', [from, to, o]);
    return this.inner.copyDir(from, to, o);
  }
  async rename(from: string, to: string): Promise<void> {
    await this.intercept('rename', [from, to]);
    return this.inner.rename(from, to);
  }
  async createDirectoryLink(target: string, link: string): Promise<'symlink' | 'junction'> {
    await this.intercept('createDirectoryLink', [target, link]);
    return this.inner.createDirectoryLink(target, link);
  }
  async readLink(p: string): Promise<string> {
    await this.intercept('readLink', [p]);
    return this.inner.readLink(p);
  }
  async removeLink(p: string): Promise<void> {
    await this.intercept('removeLink', [p]);
    return this.inner.removeLink(p);
  }
  async removeOwned(p: string, owned: OwnedRoots): Promise<void> {
    await this.intercept('removeOwned', [p, owned]);
    return this.inner.removeOwned(p, owned);
  }
  async sha256File(p: string): Promise<string> {
    await this.intercept('sha256File', [p]);
    return this.inner.sha256File(p);
  }
  async chmod(p: string, mode: number): Promise<void> {
    await this.intercept('chmod', [p, mode]);
    return this.inner.chmod(p, mode);
  }
  async setTimes(p: string, accessed: Date, modified: Date): Promise<void> {
    await this.intercept('setTimes', [p, accessed, modified]);
    return this.inner.setTimes(p, accessed, modified);
  }
}

/** True when the first argument (a path) ends with `suffix` (segment-wise, either separator). */
export function pathEndsWith(suffix: string): (args: readonly unknown[]) => boolean {
  const normalized = suffix.split('/').join(path.sep);
  return (args) => typeof args[0] === 'string' && args[0].endsWith(normalized);
}
