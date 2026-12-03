/**
 * CliAuthStatusRunner against the fake Claude CLI (real processes, temp dirs only). Covers signed in/out,
 * the default account, environment scrubbing, garbage/ANSI/crash output, abandon-on-timeout (the process
 * is never killed) and single-flight.
 */
import { existsSync } from 'node:fs';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CliAuthStatusRunner } from '../../../../../src/adapters/claude/cli/auth-status-runner';
import type { AuthStatusRequest, AuthStatusResult } from '../../../../../src/adapters/claude/types';
import type { ConfigDirRef } from '../../../../../src/domain/account';
import { AwmError } from '../../../../../src/core/errors';
import { NULL_LOGGER } from '../../../../../src/core/logger';
import { NodeProcessRunner } from '../../../../../src/infrastructure/process';
import {
  fixtureLauncher,
  isProcessAlive,
  readCompletions,
  readInvocations,
  terminate,
  testHostEnv,
  waitFor,
  waitForInvocations,
  writeFakeAuth,
} from '../../../../fixtures/fake-claude/harness';
import { claudeVersion, createTempDir, type TempDir } from '../../../../support/fakes';

let tmp: TempDir;
let home: string;
let cwd: string;
let launcher: string;
let account: ConfigDirRef & { kind: 'custom' };
const abandoned: number[] = [];

beforeEach(async () => {
  tmp = await createTempDir('awm-claude-status-');
  home = join(tmp.path, 'home');
  cwd = join(tmp.path, 'neutral-cwd');
  await mkdir(home, { recursive: true });
  await mkdir(cwd, { recursive: true });
  account = { kind: 'custom', path: join(tmp.path, 'accounts', 'client-a') };
  launcher = await fixtureLauncher();
});

afterEach(async () => {
  for (const pid of abandoned.splice(0)) terminate(pid);
  await tmp.cleanup();
});

function statusRunner(extraEnv: Record<string, string | undefined> = {}): CliAuthStatusRunner {
  const hostEnv = testHostEnv(home, extraEnv);
  return new CliAuthStatusRunner({
    runner: new NodeProcessRunner({ baseEnv: hostEnv }),
    hostEnv,
    platform:
      process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux',
    logger: NULL_LOGGER,
  });
}

function request(overrides: Partial<AuthStatusRequest> = {}): AuthStatusRequest {
  return { executable: launcher, version: claudeVersion('2.1.334'), account, cwd, ...overrides };
}

function okStatus(result: AuthStatusResult) {
  if (result.kind !== 'ok') throw new Error(`expected ok, got ${result.kind}`);
  return result.status;
}

describe('auth status against the fake CLI', () => {
  it('reports a signed-in account with its identity and exact config directory', async () => {
    await writeFakeAuth(account.path, {
      loggedIn: true,
      email: 'dev@example.com',
      orgId: '11111111-2222-4333-8444-555555555555',
      orgName: 'Example Org',
      subscriptionType: 'max',
    });
    const result = await statusRunner().run(request());
    expect(result.kind).toBe('ok');
    const status = okStatus(result);
    expect(status).toMatchObject({
      loggedIn: true,
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      identity: {
        email: 'dev@example.com',
        orgId: '11111111-2222-4333-8444-555555555555',
        orgName: 'Example Org',
      },
      subscriptionType: 'max',
      configDirectory: account.path,
    });
    expect(status.loginExpiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const [invocation] = await readInvocations(account.path);
    expect(invocation?.argv).toEqual(['auth', 'status', '--json']);
    expect(invocation?.configDir).toBe(account.path);
    // Compared as physical paths: a child's process.cwd() is resolved on macOS (/private/var/...) and
    // keeps the spelling it was started with on Windows (8.3 short names such as RUNNER~1).
    expect(await realpath(invocation?.cwd ?? '')).toBe(await realpath(cwd));
  });

  it('reports a signed-out account (exit 1) and has the CLI side effect of creating .claude.json', async () => {
    const result = await statusRunner().run(request());
    expect(result).toMatchObject({
      kind: 'ok',
      exitCode: 1,
      status: { loggedIn: false, authMethod: 'none', identity: {} },
    });
    expect(existsSync(join(account.path, '.claude.json'))).toBe(true);
  });

  it('runs the default account without CLAUDE_CONFIG_DIR, even when the host exports one', async () => {
    const decoy = join(tmp.path, 'inherited-config');
    const result = await statusRunner({ CLAUDE_CONFIG_DIR: decoy }).run(
      request({ account: { kind: 'default' } }),
    );
    expect(okStatus(result).configDirectory).toBe(join(home, '.claude'));
    const [invocation] = await readInvocations(join(home, '.claude'));
    expect(invocation?.configDir).toBeNull();
    expect(invocation?.claudeEnv).not.toContain('CLAUDE_CONFIG_DIR');
    expect(existsSync(decoy)).toBe(false);
  });

  it('scrubs nested-session markers and the secure-storage redirect from the child environment', async () => {
    const markers = {
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'claude-vscode',
      CLAUDE_CODE_SESSION_ID: 'parent-session',
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDE_CODE_SSE_PORT: '54321',
      CLAUDE_PID: '123',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: join(tmp.path, 'shared-slot'),
    };
    await statusRunner(markers).run(request());
    const [invocation] = await readInvocations(account.path);
    expect(invocation?.claudeEnv).toEqual(['CLAUDE_CONFIG_DIR']);
  });

  it('reports environment credentials the way the CLI does (they beat the folder sign-in)', async () => {
    await writeFakeAuth(account.path, { loggedIn: true, email: 'folder@example.com' });
    const status = okStatus(
      await statusRunner({ ANTHROPIC_API_KEY: 'not-a-real-key' }).run(request()),
    );
    expect(status).toMatchObject({
      loggedIn: true,
      authMethod: 'api_key',
      apiKeySource: 'ANTHROPIC_API_KEY',
      identity: {},
    });
  });

  it('omits fields the CLI version does not have (2.1.317: no loginExpiresAt)', async () => {
    await writeFakeAuth(account.path, { loggedIn: true, email: 'dev@example.com' });
    const status = okStatus(
      await statusRunner({ FAKE_CLAUDE_VERSION: '2.1.317' }).run(
        request({ version: claudeVersion('2.1.317') }),
      ),
    );
    expect(status.configDirectory).toBe(account.path);
    expect(status.loginExpiresAt).toBeUndefined();
  });

  it('never starts an old CLI (2.1.221): AWM-CMP-002 and no invocation', async () => {
    const run = statusRunner({ FAKE_CLAUDE_VERSION: '2.1.221' }).run(
      request({ version: claudeVersion('2.1.221') }),
    );
    await expect(run).rejects.toThrow(AwmError);
    await expect(run).rejects.toMatchObject({ code: 'AWM-CMP-002' });
    expect(await readInvocations(account.path)).toEqual([]);
  });
});

describe('auth status: hostile or broken output', () => {
  it('reports garbage output as unparseable', async () => {
    expect(await statusRunner({ FAKE_CLAUDE_MODE: 'garbage' }).run(request())).toEqual({
      kind: 'unparseable',
      exitCode: 1,
    });
  });

  it('parses output wrapped in ANSI/VT sequences', async () => {
    await writeFakeAuth(account.path, { loggedIn: true, email: 'dev@example.com' });
    expect(
      okStatus(await statusRunner({ FAKE_CLAUDE_MODE: 'ansi' }).run(request())).identity.email,
    ).toBe('dev@example.com');
  });

  it('reports a crash with partial output as unparseable', async () => {
    expect(await statusRunner({ FAKE_CLAUDE_MODE: 'crash' }).run(request())).toEqual({
      kind: 'unparseable',
      exitCode: 134,
    });
  });

  it('abandons a hanging process on timeout and NEVER kills it', async () => {
    const run = statusRunner({ FAKE_CLAUDE_MODE: 'hang', FAKE_CLAUDE_HANG_MS: '15000' }).run(
      request({ timeoutMs: 700 }),
    );
    expect(await run).toEqual({ kind: 'timeout' });
    const [invocation] = await waitForInvocations(account.path, 1);
    expect(invocation).toBeDefined();
    const pid = invocation?.pid ?? 0;
    expect(pid).toBeGreaterThan(0);
    abandoned.push(pid);
    // Still alive well after the runner returned: it was left to finish (ADR-0012).
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(isProcessAlive(pid)).toBe(true);
  });

  it('lets a slow process finish its work after the timeout (token refresh is never interrupted)', async () => {
    const result = await statusRunner({ FAKE_CLAUDE_MODE: 'slow:1500' }).run(
      request({ timeoutMs: 300 }),
    );
    expect(result).toEqual({ kind: 'timeout' });
    expect(await readCompletions(account.path)).toEqual([]);
    const finished = await waitFor(
      async () => (await readCompletions(account.path)).length === 1,
      10_000,
    );
    expect(finished).toBe(true);
    expect(existsSync(join(account.path, '.claude.json'))).toBe(true);
  });
});

describe('auth status: single-flight', () => {
  it('shares one process between concurrent requests for the same account', async () => {
    const runner = statusRunner({ FAKE_CLAUDE_MODE: 'slow:400' });
    const [first, second, third] = await Promise.all([
      runner.run(request()),
      runner.run(request()),
      runner.run(request()),
    ]);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(await readInvocations(account.path)).toHaveLength(1);
  });

  it('runs separate processes for different accounts and again once a run has settled', async () => {
    const runner = statusRunner({ FAKE_CLAUDE_MODE: 'slow:200' });
    const other: ConfigDirRef = { kind: 'custom', path: join(tmp.path, 'accounts', 'client-b') };
    await Promise.all([runner.run(request()), runner.run(request({ account: other }))]);
    expect(await readInvocations(account.path)).toHaveLength(1);
    expect(await readInvocations(other.path)).toHaveLength(1);
    await runner.run(request());
    expect(await readInvocations(account.path)).toHaveLength(2);
  });
});
