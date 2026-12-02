import { describe, expect, it } from 'vitest';
import {
  AUTH_STATUS_MAX_OUTPUT_BYTES,
  authStatusKey,
  CliAuthStatusRunner,
  DEFAULT_AUTH_STATUS_TIMEOUT_MS,
} from '../../../../../src/adapters/claude/cli/auth-status-runner';
import type { AuthStatusRequest } from '../../../../../src/adapters/claude/types';
import { AwmError } from '../../../../../src/core/errors';
import type { ProcessResult } from '../../../../../src/infrastructure/process';
import { claudeVersion } from '../../../../support/fakes';
import {
  loggedText,
  memoryLogger,
  processResult,
  rejectedAwmError,
  ScriptedProcessRunner,
} from './support';

const CUSTOM = { kind: 'custom', path: '/Users/dev/.claude-clients/a' } as const;

function request(overrides: Partial<AuthStatusRequest> = {}): AuthStatusRequest {
  return {
    executable: '/opt/claude/bin/claude',
    version: claudeVersion('2.1.334'),
    account: CUSTOM,
    cwd: '/var/empty',
    ...overrides,
  };
}

const SIGNED_IN_STDOUT = JSON.stringify({
  loggedIn: true,
  authMethod: 'claude.ai',
  apiProvider: 'firstParty',
  email: 'secret.person@example.com',
  orgId: 'org-uuid-marker',
  orgName: 'Marker Org Name',
  configDirectory: CUSTOM.path,
});

function setup(handler?: ConstructorParameters<typeof ScriptedProcessRunner>[0]) {
  const runner = new ScriptedProcessRunner(handler);
  const { logger, sink } = memoryLogger();
  const authStatus = new CliAuthStatusRunner({
    runner,
    hostEnv: { CLAUDECODE: '1', ANTHROPIC_API_KEY: 'sk-ant-not-real' },
    platform: 'darwin',
    logger,
  });
  return { runner, sink, authStatus };
}

function deferred(): { promise: Promise<ProcessResult>; resolve: (result: ProcessResult) => void } {
  let resolve!: (result: ProcessResult) => void;
  const promise = new Promise<ProcessResult>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('CliAuthStatusRunner: version gate', () => {
  it.each(['2.1.40', '2.1.41', '2.1.221', '2.1.316'])(
    'refuses %s with AWM-CMP-002 before starting anything',
    async (raw) => {
      const { runner, authStatus } = setup();
      const error = await rejectedAwmError(
        authStatus.run(request({ version: claudeVersion(raw) })),
      );
      expect(error.code).toBe('AWM-CMP-002');
      expect(error.details).toMatchObject({
        operation: 'auth-status',
        version: raw,
        required: '2.1.317',
      });
      expect(runner.specs).toHaveLength(0);
    },
  );

  it.each(['2.1.317', '2.1.334', '2.2.0'])('runs on %s', async (raw) => {
    const { runner, authStatus } = setup(() =>
      processResult({ exitCode: 1, stdout: '{"loggedIn":false}' }),
    );
    await authStatus.run(request({ version: claudeVersion(raw) }));
    expect(runner.specs).toHaveLength(1);
  });
});

describe('CliAuthStatusRunner: process spec', () => {
  it('runs exactly `auth status --json` with the account overlay, abandon-on-timeout and an output cap', async () => {
    const { runner, authStatus } = setup(() =>
      processResult({ exitCode: 1, stdout: '{"loggedIn":false}' }),
    );
    await authStatus.run(request());
    const [spec] = runner.specs;
    expect(spec).toMatchObject({
      executable: '/opt/claude/bin/claude',
      args: ['auth', 'status', '--json'],
      envMode: 'inherit',
      cwd: '/var/empty',
      timeoutMs: DEFAULT_AUTH_STATUS_TIMEOUT_MS,
      onTimeout: 'abandon',
      maxOutputBytes: AUTH_STATUS_MAX_OUTPUT_BYTES,
    });
    expect(DEFAULT_AUTH_STATUS_TIMEOUT_MS).toBe(60_000);
    expect(AUTH_STATUS_MAX_OUTPUT_BYTES).toBe(256 * 1024);
    expect(spec?.env?.CLAUDE_CONFIG_DIR).toBe(CUSTOM.path);
    expect(Object.hasOwn(spec?.env ?? {}, 'CLAUDECODE')).toBe(true);
    expect(spec?.env?.CLAUDECODE).toBeUndefined();
    // Status runs are not logins: the OAuth refresh variables are left alone.
    expect(Object.hasOwn(spec?.env ?? {}, 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN')).toBe(false);
  });

  it('removes CLAUDE_CONFIG_DIR for the default account and honours a custom timeout', async () => {
    const { runner, authStatus } = setup(() =>
      processResult({ exitCode: 1, stdout: '{"loggedIn":false}' }),
    );
    await authStatus.run(request({ account: { kind: 'default' }, timeoutMs: 1234 }));
    const [spec] = runner.specs;
    expect(Object.hasOwn(spec?.env ?? {}, 'CLAUDE_CONFIG_DIR')).toBe(true);
    expect(spec?.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(spec?.timeoutMs).toBe(1234);
  });

  it('refuses an unusable custom config dir (AWM-CFG-002) without starting a process', async () => {
    const { runner, authStatus } = setup();
    const error = await rejectedAwmError(
      authStatus.run(request({ account: { kind: 'custom', path: '~/.claude-a' } })),
    );
    expect(error.code).toBe('AWM-CFG-002');
    expect(runner.specs).toHaveLength(0);
  });
});

describe('CliAuthStatusRunner: results', () => {
  it('parses a signed-in result', async () => {
    const { authStatus } = setup(() => processResult({ exitCode: 0, stdout: SIGNED_IN_STDOUT }));
    const result = await authStatus.run(request());
    expect(result).toMatchObject({
      kind: 'ok',
      exitCode: 0,
      status: { loggedIn: true, identity: { email: 'secret.person@example.com' } },
    });
  });

  it('reports exit 1 + loggedIn:false as signed out', async () => {
    const { authStatus } = setup(() =>
      processResult({ exitCode: 1, stdout: '{"loggedIn":false,"authMethod":"none"}' }),
    );
    expect(await authStatus.run(request())).toMatchObject({
      kind: 'ok',
      exitCode: 1,
      status: { loggedIn: false },
    });
  });

  it('reports garbage as unparseable', async () => {
    const { authStatus } = setup(() => processResult({ exitCode: 0, stdout: 'garbage' }));
    expect(await authStatus.run(request())).toEqual({ kind: 'unparseable', exitCode: 0 });
  });

  it('reports a crash (no exit code) as unparseable', async () => {
    const { authStatus } = setup(() =>
      processResult({ exitCode: null, signal: 'SIGSEGV', stdout: '{"loggedIn": tr' }),
    );
    expect(await authStatus.run(request())).toEqual({ kind: 'unparseable', exitCode: null });
  });

  it('reports an abandoned run as timeout, even when partial output exists', async () => {
    const { authStatus } = setup(() =>
      processResult({
        exitCode: null,
        timedOut: true,
        abandoned: true,
        stdout: '{"loggedIn":false}',
      }),
    );
    expect(await authStatus.run(request())).toEqual({ kind: 'timeout' });
  });
});

describe('CliAuthStatusRunner: failures', () => {
  it('propagates start failures as AwmErrors', async () => {
    const { authStatus } = setup(() => {
      throw new AwmError('AWM-PROC-001', { details: { errno: 'ENOENT' } });
    });
    expect((await rejectedAwmError(authStatus.run(request()))).code).toBe('AWM-PROC-001');
  });

  it('maps the runner refusing cmd.exe metacharacters to AWM-CMP-007', async () => {
    const { authStatus } = setup(() => {
      throw new AwmError('AWM-VAL-001', {
        details: { field: 'executable', reason: 'cmd-metacharacter', codePoint: 'U+0026' },
      });
    });
    const error = await rejectedAwmError(authStatus.run(request()));
    expect(error.code).toBe('AWM-CMP-007');
    expect(error.details).toMatchObject({ reason: 'cmd-metacharacter', codePoint: 'U+0026' });
  });

  it('normalizes unexpected errors and clears the in-flight entry after a failure', async () => {
    let calls = 0;
    const { runner, authStatus } = setup(() => {
      calls++;
      if (calls === 1) throw new Error('boom');
      return processResult({ exitCode: 1, stdout: '{"loggedIn":false}' });
    });
    expect((await rejectedAwmError(authStatus.run(request()))).code).toBe('AWM-INT-001');
    expect((await authStatus.run(request())).kind).toBe('ok');
    expect(runner.specs).toHaveLength(2);
  });
});

describe('CliAuthStatusRunner: single-flight', () => {
  it('shares one process between concurrent calls for the same account', async () => {
    const pending = deferred();
    const { runner, authStatus } = setup(() => pending.promise);
    const first = authStatus.run(request());
    const second = authStatus.run(request({ cwd: '/other', timeoutMs: 5 }));
    expect(second).toBe(first);
    pending.resolve(processResult({ exitCode: 1, stdout: '{"loggedIn":false}' }));
    expect(await first).toEqual(await second);
    expect(runner.specs).toHaveLength(1);
  });

  it('starts a new process once the previous one settled', async () => {
    const { runner, authStatus } = setup(() =>
      processResult({ exitCode: 1, stdout: '{"loggedIn":false}' }),
    );
    await authStatus.run(request());
    await authStatus.run(request());
    expect(runner.specs).toHaveLength(2);
  });

  it('runs different accounts concurrently (default, custom, other custom)', async () => {
    const pending = deferred();
    const { runner, authStatus } = setup(() => pending.promise);
    const runs = [
      authStatus.run(request({ account: { kind: 'default' } })),
      authStatus.run(request()),
      authStatus.run(
        request({ account: { kind: 'custom', path: '/Users/dev/.claude-clients/b' } }),
      ),
      authStatus.run(
        request({ account: { kind: 'custom', path: '/Users/dev/.claude-clients/a/' } }),
      ),
    ];
    expect(runner.specs).toHaveLength(4);
    pending.resolve(processResult({ exitCode: 1, stdout: '{"loggedIn":false}' }));
    await Promise.all(runs);
  });

  it('keys accounts by kind and exact string', () => {
    expect(authStatusKey({ kind: 'default' })).toBe('default');
    expect(authStatusKey({ kind: 'custom', path: '/a' })).toBe('custom:/a');
    expect(authStatusKey({ kind: 'custom', path: 'default' })).not.toBe(
      authStatusKey({ kind: 'default' }),
    );
  });

  it('does not let a refused (old CLI) call join or block a running one', async () => {
    const pending = deferred();
    const { runner, authStatus } = setup(() => pending.promise);
    const running = authStatus.run(request());
    await expect(authStatus.run(request({ version: claudeVersion('2.1.221') }))).rejects.toThrow(
      AwmError,
    );
    pending.resolve(processResult({ exitCode: 1, stdout: '{"loggedIn":false}' }));
    expect((await running).kind).toBe('ok');
    expect(runner.specs).toHaveLength(1);
  });
});

describe('CliAuthStatusRunner: logging', () => {
  it('logs kind, exit code and field presence, never stdout/stderr content', async () => {
    const { authStatus, sink } = setup(() =>
      processResult({ exitCode: 0, stdout: SIGNED_IN_STDOUT, stderr: 'stderr-marker-text' }),
    );
    await authStatus.run(request());
    const text = loggedText(sink);
    expect(text).toContain('kind=ok');
    expect(text).toContain('exitCode=0');
    expect(text).toContain('hasEmail=true');
    expect(text).toContain('hasConfigDirectory=true');
    for (const secret of [
      'secret.person',
      'org-uuid-marker',
      'Marker Org Name',
      'stderr-marker-text',
      CUSTOM.path,
      'sk-ant',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('logs timeouts and unparseable output without content', async () => {
    const timeout = setup(() => processResult({ exitCode: null, timedOut: true, abandoned: true }));
    await timeout.authStatus.run(request());
    expect(loggedText(timeout.sink)).toContain('kind=timeout');
    const garbage = setup(() => processResult({ exitCode: null, stdout: 'garbage-marker' }));
    await garbage.authStatus.run(request());
    expect(loggedText(garbage.sink)).toContain('exitCode=none');
    expect(loggedText(garbage.sink)).not.toContain('garbage-marker');
  });

  it('logs start failures by code only', async () => {
    const { authStatus, sink } = setup(() => {
      throw new AwmError('AWM-PROC-001', { details: { errno: 'EACCES' } });
    });
    await expect(authStatus.run(request())).rejects.toThrow(AwmError);
    expect(loggedText(sink)).toContain('code=AWM-PROC-001');
  });
});
