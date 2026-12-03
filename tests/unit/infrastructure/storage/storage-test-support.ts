/**
 * Helpers shared by the storage infrastructure tests (unit and integration projects). Every test works
 * in a fresh directory under os.tmpdir(); nothing touches the home folder or a real Claude directory.
 * Fixture paths live under a neutral "awm-fixtures" root and are never accessed.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect } from 'vitest';

import { isAwmError, type AwmError, type ErrorCode } from '../../../../src/core/errors';
import {
  MemoryLogSink,
  createLogger,
  type LogLevel,
  type Logger,
} from '../../../../src/core/logger';
import type { AccountRecord } from '../../../../src/domain/account';
import type { RegistryDocument } from '../../../../src/domain/registry';

export const isWindowsHost = process.platform === 'win32';

/** Registers a fresh canonical temp dir per test (removed afterwards) and returns its accessor. */
export function useTempDir(prefix: string): () => string {
  let current: string | undefined;
  beforeEach(() => {
    current = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  });
  afterEach(() => {
    if (current !== undefined) fs.rmSync(current, { recursive: true, force: true, maxRetries: 3 });
    current = undefined;
  });
  return () => {
    if (current === undefined) throw new Error('temp dir is only available inside a test');
    return current;
  };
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
  if (!outcome.rejected) throw new Error(`expected a rejection with ${code}, but it resolved`);
  return assertAwmError(outcome.error, code);
}

/** Runs `fn`, asserts it throws an AwmError with `code` and returns that error. */
export function catchAwmError(fn: () => unknown, code: ErrorCode): AwmError {
  try {
    fn();
  } catch (error) {
    return assertAwmError(error, code);
  }
  throw new Error(`expected ${code} to be thrown, but nothing was thrown`);
}

function assertAwmError(error: unknown, code: ErrorCode): AwmError {
  expect(isAwmError(error)).toBe(true);
  const awm = error as AwmError;
  expect(awm.code).toBe(code);
  return awm;
}

/** A Node-style errno error, as thrown by fs functions. */
export function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

export interface TestLog {
  readonly logger: Logger;
  lines(level?: LogLevel): string[];
}

/** A real redacting logger writing into memory. */
export function memoryLog(): TestLog {
  const sink = new MemoryLogSink(5_000);
  return {
    logger: createLogger(sink),
    lines: (level) =>
      sink.lines.filter((entry) => level === undefined || entry.level === level).map((e) => e.line),
  };
}

/** Polls `condition` until it holds; fails after `timeoutMs`. */
export async function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Resolves after `ms` of real time. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ------------------------------------------------------------------------------------------------
// Registry fixtures
// ------------------------------------------------------------------------------------------------

export const IDS = {
  work: '11111111-1111-4111-8111-111111111111',
  personal: '22222222-2222-4222-8222-222222222222',
  binding: '33333333-3333-4333-8333-333333333331',
  secondBinding: '33333333-3333-4333-8333-333333333332',
  grant: '44444444-4444-4444-8444-444444444441',
  globalGrant: '44444444-4444-4444-8444-444444444442',
  importRecord: '55555555-5555-4555-8555-555555555555',
  session: '66666666-6666-4666-8666-666666666666',
  transaction: '77777777-7777-4777-8777-777777777777',
  unknownAccount: '99999999-9999-4999-8999-999999999999',
} as const;

export const T0 = '2026-12-02T12:00:00.000Z';
export const DIGEST = 'ab'.repeat(32);

/** Absolute path for `platform` under the neutral fixture root (never read or written). */
export function fixturePath(platform: NodeJS.Platform, ...segments: string[]): string {
  return platform === 'win32'
    ? `C:\\awm-fixtures\\${segments.join('\\')}`
    : `/awm-fixtures/${segments.join('/')}`;
}

export function makeAccount(
  id: string,
  label: string,
  overrides: Partial<AccountRecord> = {},
): AccountRecord {
  return {
    id,
    label,
    configDir: { kind: 'default' },
    rememberIdentity: false,
    managedDirectory: false,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

/** A registry that uses every field of schema v1, valid under the rules of `platform`. */
export function fullRegistry(platform: NodeJS.Platform = process.platform): RegistryDocument {
  const appKey = fixturePath(platform, 'repos', 'app').toLowerCase();
  return {
    schemaVersion: 1,
    revision: 7,
    updatedAt: T0,
    accounts: [
      {
        id: IDS.work,
        label: 'Work',
        color: 'blue',
        configDir: { kind: 'custom', path: fixturePath(platform, 'accounts', 'work') },
        expectedIdentity: { email: 'owner@example.com', orgId: 'org-1', orgName: 'Example Org' },
        rememberIdentity: true,
        lastVerification: {
          at: T0,
          outcome: 'authenticated',
          identity: { email: 'owner@example.com', orgId: 'org-1' },
          authMethod: 'claude.ai',
          apiProvider: 'firstParty',
          subscriptionType: 'max',
          cliVersion: '2.1.334',
        },
        managedDirectory: true,
        createdAt: T0,
        updatedAt: T0,
      },
      {
        id: IDS.personal,
        label: 'Personal',
        configDir: { kind: 'default' },
        rememberIdentity: false,
        lastVerification: { at: T0, outcome: 'error', errorCode: 'AWM-PROC-002' },
        managedDirectory: false,
        createdAt: T0,
        updatedAt: T0,
      },
    ],
    bindings: [
      {
        id: IDS.binding,
        workspaceKey: appKey,
        kind: 'folder',
        path: fixturePath(platform, 'repos', 'app'),
        displayName: 'app',
        accountId: IDS.work,
        git: {
          kind: 'main',
          commonDir: fixturePath(platform, 'repos', 'app', '.git'),
          remoteHash: DIGEST,
        },
        applyToWorktrees: true,
        createdAt: T0,
        updatedAt: T0,
        lastSeenAt: T0,
      },
      {
        id: IDS.secondBinding,
        workspaceKey: fixturePath(platform, 'repos', 'suite.code-workspace').toLowerCase(),
        kind: 'workspace-file',
        path: fixturePath(platform, 'repos', 'suite.code-workspace'),
        displayName: 'suite',
        accountId: IDS.personal,
        applyToWorktrees: false,
        createdAt: T0,
        updatedAt: T0,
      },
    ],
    shareGrants: [
      {
        id: IDS.grant,
        mode: 'per-project',
        workspaceKey: appKey,
        workspacePath: fixturePath(platform, 'repos', 'app'),
        accountIds: [IDS.work, IDS.personal],
        createdAt: T0,
        updatedAt: T0,
      },
      {
        id: IDS.globalGrant,
        mode: 'global',
        accountIds: [IDS.personal, IDS.work],
        createdAt: T0,
        updatedAt: T0,
      },
    ],
    importRecords: [
      {
        id: IDS.importRecord,
        method: 'copy',
        sessionId: IDS.session,
        sourceAccountId: IDS.work,
        targetAccountId: IDS.personal,
        sourceSha256: DIGEST,
        workspaceKey: appKey,
        at: T0,
        transactionId: IDS.transaction,
      },
    ],
    preferences: { defaultAccountId: IDS.work, onboardingCompletedAt: T0 },
  };
}

/** Deep, JSON-only copy that tests may freely modify. */
export function mutableCopy(document: RegistryDocument): Record<string, unknown> {
  return JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
}

/** Sequential uuids for generated records: 00000000-0000-4000-8000-000000000001, ... */
export function uuidFor(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}
