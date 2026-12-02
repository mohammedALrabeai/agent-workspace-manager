/**
 * Launch specs executed the way a terminal runs them (executable + args + env overlay + cwd, no shell),
 * against the fake Claude CLI: sign-in followed by verification, cancel/failure exit codes, and the
 * resume / continue / fork commands as received by the CLI.
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CliAuthStatusRunner } from '../../../../../src/adapters/claude/cli/auth-status-runner';
import { toProcessEnv } from '../../../../../src/adapters/claude/cli/environment';
import { DefaultLaunchSpecBuilder } from '../../../../../src/adapters/claude/cli/launch-specs';
import type { LoginMethod } from '../../../../../src/adapters/claude/types';
import { createPlatformAdapter, type PlatformId } from '../../../../../src/adapters/platforms';
import type { TerminalLaunchSpec } from '../../../../../src/adapters/vscode/ports';
import type { ConfigDirRef } from '../../../../../src/domain/account';
import { NULL_LOGGER } from '../../../../../src/core/logger';
import { NodeProcessRunner, type ProcessResult } from '../../../../../src/infrastructure/process';
import {
  fixtureLauncher,
  readInvocations,
  testHostEnv,
} from '../../../../fixtures/fake-claude/harness';
import { claudeVersion, createTempDir, type TempDir } from '../../../../support/fakes';

const PLATFORM: PlatformId =
  process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';

let tmp: TempDir;
let home: string;
let workspace: string;
let launcher: string;
let accountA: ConfigDirRef & { kind: 'custom' };
let accountB: ConfigDirRef & { kind: 'custom' };

beforeEach(async () => {
  tmp = await createTempDir('awm-claude-terminal-');
  home = join(tmp.path, 'home');
  workspace = join(tmp.path, 'workspace');
  await mkdir(home, { recursive: true });
  await mkdir(workspace, { recursive: true });
  accountA = { kind: 'custom', path: join(tmp.path, 'accounts', 'a') };
  accountB = { kind: 'custom', path: join(tmp.path, 'accounts', 'b') };
  launcher = await fixtureLauncher();
});

afterEach(async () => {
  await tmp.cleanup();
});

function builder(hostEnv: Record<string, string | undefined>): DefaultLaunchSpecBuilder {
  return new DefaultLaunchSpecBuilder({
    hostEnv,
    platform: createPlatformAdapter({ platform: PLATFORM, homeDir: home, env: {} }),
    settings: () => ({ skipIdeAutoInstall: true }),
    configDirPath: (account) => (account.kind === 'default' ? join(home, '.claude') : account.path),
    colorOf: () => 'green',
  });
}

/** Runs a spec like the terminal adapter would: the executable directly, with the overlay applied. */
function runInTerminal(
  spec: TerminalLaunchSpec,
  hostEnv: Record<string, string | undefined>,
): Promise<ProcessResult> {
  return new NodeProcessRunner({ baseEnv: hostEnv }).run({
    executable: spec.executable,
    args: spec.args,
    env: toProcessEnv(spec.env),
    cwd: spec.cwd,
    timeoutMs: 15_000,
  });
}

describe('sign-in terminal followed by verification', () => {
  it.each<LoginMethod>(['claudeai', 'sso'])(
    'signs in with %s and auth status then sees the identity',
    async (method) => {
      const hostEnv = testHostEnv(home, {
        FAKE_CLAUDE_LOGIN_AS: 'new.user@example.com',
        CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'not-a-real-refresh-token',
        CLAUDE_CODE_OAUTH_SCOPES: 'user:inference',
        CLAUDECODE: '1',
      });
      const spec = builder(hostEnv).login(launcher, accountA, 'Client A', method, workspace);
      const login = await runInTerminal(spec, hostEnv);
      expect(login.exitCode).toBe(0);
      expect(login.stdout).toContain('Login successful.');

      const [invocation] = await readInvocations(accountA.path);
      expect(invocation?.argv).toEqual(
        method === 'sso' ? ['auth', 'login', '--sso'] : ['auth', 'login'],
      );
      // The OAuth refresh variables would have signed in without the browser: they never reach the CLI.
      expect(invocation?.claudeEnv).toEqual([
        'CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL',
        'CLAUDE_CONFIG_DIR',
      ]);

      const status = await new CliAuthStatusRunner({
        runner: new NodeProcessRunner({ baseEnv: hostEnv }),
        hostEnv,
        platform: PLATFORM,
        logger: NULL_LOGGER,
      }).run({
        executable: launcher,
        version: claudeVersion('2.1.334'),
        account: accountA,
        cwd: workspace,
      });
      expect(status).toMatchObject({
        kind: 'ok',
        exitCode: 0,
        status: { loggedIn: true, identity: { email: 'new.user@example.com' } },
      });
    },
  );

  it('reports a cancelled sign-in (exit 130) and a failed one (exit 1, "Login failed")', async () => {
    const cancelEnv = testHostEnv(home, { FAKE_CLAUDE_LOGIN: 'cancel' });
    const cancelled = await runInTerminal(
      builder(cancelEnv).login(launcher, accountA, 'A', 'claudeai', workspace),
      cancelEnv,
    );
    expect(cancelled.exitCode).toBe(130);
    const failEnv = testHostEnv(home, { FAKE_CLAUDE_LOGIN: 'fail' });
    const failed = await runInTerminal(
      builder(failEnv).login(launcher, accountA, 'A', 'console', workspace),
      failEnv,
    );
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toContain('Login failed:');
  });
});

describe('session terminals', () => {
  it('resumes, continues and starts sessions with the exact arguments and account', async () => {
    const hostEnv = testHostEnv(home);
    const specs = builder(hostEnv);
    const resumed = await runInTerminal(
      specs.resume(launcher, accountA, 'A', SESSION, workspace),
      hostEnv,
    );
    expect(resumed.stdout).toContain(`resume ${SESSION}`);
    await runInTerminal(specs.continueLatest(launcher, accountA, 'A', workspace), hostEnv);
    await runInTerminal(specs.interactive(launcher, accountA, 'A', workspace), hostEnv);
    const argv = (await readInvocations(accountA.path)).map((record) => record.argv);
    expect(argv).toEqual([['--resume', SESSION], ['--continue'], []]);
  });

  it("forks another account's transcript INTO the target account with --fork-session", async () => {
    const hostEnv = testHostEnv(home);
    const transcript = join(accountA.path, 'projects', '-workspace', `${SESSION}.jsonl`);
    const spec = builder(hostEnv).forkFromTranscript(
      launcher,
      accountB,
      'Client B',
      transcript,
      workspace,
    );
    const result = await runInTerminal(spec, hostEnv);
    expect(result.stdout).toContain('(fork)');
    const [invocation] = await readInvocations(accountB.path);
    expect(invocation?.argv).toEqual(['--resume', transcript, '--fork-session']);
    expect(invocation?.configDir).toBe(accountB.path);
    // Nothing ran as the source account.
    expect(await readInvocations(accountA.path)).toEqual([]);
  });

  it('starts the default account without CLAUDE_CONFIG_DIR even when the host exports one', async () => {
    const hostEnv = testHostEnv(home, { CLAUDE_CONFIG_DIR: join(tmp.path, 'inherited') });
    await runInTerminal(
      builder(hostEnv).interactive(launcher, { kind: 'default' }, 'Personal', workspace),
      hostEnv,
    );
    const [invocation] = await readInvocations(join(home, '.claude'));
    expect(invocation?.configDir).toBeNull();
    expect(await readInvocations(join(tmp.path, 'inherited'))).toEqual([]);
  });
});
