/**
 * Helpers shared by the Claude storage tests (unit, security and compatibility projects). Every real file
 * lives in a fresh directory under os.tmpdir(); platform adapters always get an injected home directory, so
 * nothing ever resolves to the developer's real home or a real Claude config dir.
 */
import { symlinkSync } from 'node:fs';
import { expect } from 'vitest';

import { createPlatformAdapter } from '../../../src/adapters/platforms';
import type { PlatformAdapter, PlatformId } from '../../../src/adapters/platforms/types';
import { isAwmError, type AwmError, type ErrorCode } from '../../../src/core/errors';
import { MemoryLogSink, createLogger, type Logger } from '../../../src/core/logger';

export const isWindowsHost = process.platform === 'win32';

/** Platform adapter whose home directory is `homeDir` (never the real home); no probing, no environment. */
export function testPlatform(platform: PlatformId, homeDir: string): PlatformAdapter {
  return createPlatformAdapter({
    platform,
    homeDir,
    env: {},
    arch: 'arm64',
    release: 'test',
    probeDirectorySymlinks: async () => false,
  });
}

/** Directory link that needs no privilege on any host (a junction on Windows). */
export function linkDirectory(target: string, link: string): void {
  symlinkSync(target, link, isWindowsHost ? 'junction' : 'dir');
}

/** Awaits a rejection and asserts it is an AwmError with `code`. */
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

/** Runs `fn` and asserts it throws an AwmError with `code`. */
export function expectThrownAwmError(fn: () => unknown, code: ErrorCode): AwmError {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(isAwmError(thrown)).toBe(true);
  const error = thrown as AwmError;
  expect(error.code).toBe(code);
  return error;
}

/** A logger writing into memory, so tests can assert what was (not) logged. */
export function memoryLogger(): { readonly logger: Logger; readonly sink: MemoryLogSink } {
  const sink = new MemoryLogSink();
  return { logger: createLogger(sink), sink };
}

/** Independent 32-bit "multiply by 31" hash (BigInt arithmetic), to cross-check claudePathHash. */
export function referenceHash(value: string): number {
  let hash = 0n;
  for (let index = 0; index < value.length; index++) {
    hash = (hash * 31n + BigInt(value.charCodeAt(index))) % (1n << 32n);
  }
  return Number(BigInt.asIntN(32, hash));
}
