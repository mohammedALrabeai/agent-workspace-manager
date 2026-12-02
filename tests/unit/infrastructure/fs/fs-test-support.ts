/**
 * Helpers shared by the file-system infrastructure tests (unit, integration and security projects).
 * Every test works inside a fresh directory under os.tmpdir(); nothing ever touches the home folder or
 * a real Claude configuration directory.
 */
import * as fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import { isAwmError, type AwmError, type ErrorCode } from '../../../../src/core/errors';

export const isWindowsHost = process.platform === 'win32';

/** Fresh canonical (realpath) temp directory, so path comparisons are not fooled by /var -> /private/var. */
export function makeTempDir(prefix = 'awm-fs-'): string {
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

/** Directory link that needs no privilege on any platform (junction on Windows). */
export function linkDirectory(target: string, link: string): void {
  fs.symlinkSync(target, link, isWindowsHost ? 'junction' : 'dir');
}

export function writeFile(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

export function readFile(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

/** Names of atomic-write temp files (".<name>.<random>.tmp") left in a directory. */
export function tempFilesIn(dir: string): string[] {
  return fs.readdirSync(dir).filter((name) => /^\..+\.[0-9a-f]{12}\.tmp$/.test(name));
}

export function modeOf(file: string): number {
  return fs.statSync(file).mode & 0o7777;
}

/** True when the volume holding `dir` treats names case-insensitively (default macOS/Windows volumes). */
export function isCaseInsensitiveVolume(dir: string): boolean {
  const probe = path.join(dir, 'CaseProbe');
  fs.writeFileSync(probe, '');
  try {
    return fs.existsSync(path.join(dir, 'caseprobe'));
  } finally {
    fs.unlinkSync(probe);
  }
}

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

/** Makes the next close() of `handle` fail with `code` AFTER really closing it (no descriptor leaks). */
export function failCloseAfterClosing(handle: FileHandle, code: string): void {
  const realClose = handle.close.bind(handle);
  vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
    await realClose();
    throw errnoError(code);
  });
}
