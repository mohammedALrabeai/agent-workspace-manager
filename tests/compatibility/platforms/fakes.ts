/**
 * In-memory stand-ins for realpath/stat so macOS, Windows and Linux path behaviour can be simulated on
 * any host without touching the real file system.
 */
import { vi } from 'vitest';

import type { FileIdentity, PlatformId } from '../../../src/adapters/platforms';
import { AwmError } from '../../../src/core/errors';

/** "مشاريع-أحمد": the hamza letter has a different NFD spelling (U+0627 U+0654). */
export const ARABIC_NFC = '\u0645\u0634\u0627\u0631\u064a\u0639-\u0623\u062d\u0645\u062f';
export const ARABIC_NFD = ARABIC_NFC.normalize('NFD');
export const CAFE_NFC = 'caf\u00e9';
export const CAFE_NFD = CAFE_NFC.normalize('NFD');

export const HOMES: Readonly<Record<PlatformId, string>> = {
  darwin: '/Users/Tester',
  linux: '/home/tester',
  win32: 'C:\\Users\\Tester',
};

export function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated failure`), { code });
}

/** realpath fake: known paths map to their real location; everything else is ENOENT. */
export function fakeRealpath(
  table: Readonly<Record<string, string | Error>>,
  options: { readonly caseInsensitive?: boolean } = {},
) {
  const fold = (path: string): string =>
    options.caseInsensitive === true ? path.toLowerCase() : path;
  const entries = new Map(Object.entries(table).map(([path, real]) => [fold(path), real]));
  return vi.fn(async (path: string): Promise<string> => {
    const real = entries.get(fold(path));
    if (real === undefined) throw errnoError('ENOENT');
    if (real instanceof Error) throw real;
    return real;
  });
}

/** realpath fake for paths without links: every path resolves to itself. */
export function identityRealpath() {
  return vi.fn(async (path: string): Promise<string> => path);
}

export interface FakeEntry {
  readonly path: string;
  readonly dev: number | bigint;
  readonly ino: number | bigint;
  /** The entry's parent directory looks names up case-insensitively. */
  readonly folded?: boolean;
}

/** Entries of one volume; inode numbers are assigned in order from `firstIno`. */
export function volume(
  dev: number,
  caseInsensitive: boolean,
  paths: readonly string[],
  firstIno = 100,
): FakeEntry[] {
  return paths.map((path, index) => ({
    path,
    dev,
    ino: firstIno + index,
    folded: caseInsensitive,
  }));
}

/** stat fake over a list of entries; `failures` reject specific paths with the given error. */
export function fakeStat(
  entries: readonly FakeEntry[],
  failures: Readonly<Record<string, Error>> = {},
) {
  return vi.fn(async (path: string): Promise<FileIdentity> => {
    const failure = failures[path];
    if (failure !== undefined) throw failure;
    const hit = entries.find(
      (entry) =>
        entry.path === path ||
        (entry.folded === true && entry.path.toLowerCase() === path.toLowerCase()),
    );
    if (hit === undefined) throw errnoError('ENOENT');
    return { dev: hit.dev, ino: hit.ino };
  });
}

/** Runs `fn` and returns the AwmError it throws (fails the test otherwise). */
export function thrownBy(fn: () => unknown): AwmError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('Expected an AwmError to be thrown');
}

/** Awaits `promise` and returns the AwmError it rejects with (fails the test otherwise). */
export async function rejectionOf(promise: Promise<unknown>): Promise<AwmError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('Expected an AwmError rejection');
}
