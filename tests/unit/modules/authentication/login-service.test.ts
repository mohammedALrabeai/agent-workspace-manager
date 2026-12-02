import { describe, expect, it, vi } from 'vitest';

import type { LaunchSpecBuilder, LoginMethod } from '../../../../src/adapters/claude/types';
import type { TerminalLaunchSpec } from '../../../../src/adapters/vscode/ports';
import { AwmError } from '../../../../src/core/errors';
import type {
  AccountRecord,
  ConfigDirRef,
  VerificationRecord,
} from '../../../../src/domain/account';
import type { AccountAuthEvent } from '../../../../src/domain/state-machines';
import type { AccountService } from '../../../../src/modules/accounts';
import { TerminalLoginService, loginOutcome } from '../../../../src/modules/authentication';
import type { LoginRequest } from '../../../../src/modules/authentication';
import {
  ALL_CAPABILITIES,
  FakeClaudeRuntime,
  FakeTerminalPort,
  installation,
} from '../../../support/fakes';
import {
  accountRecord,
  createAccountHarness,
  T0,
  type AccountHarness,
} from '../accounts/support/account-harness';
import type { MemoryFileSystem } from '../accounts/support/memory-file-system';

const ID = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';
const FOLDER = '/home/tester/.claude-clients/work';
const EMAIL = 'jane@example.com';
const EXECUTABLE = '/usr/local/bin/claude';

interface LoginCall {
  readonly executable: string;
  readonly account: ConfigDirRef;
  readonly label: string;
  readonly method: LoginMethod;
  readonly cwd: string;
}

/** Builds `claude auth login [--console|--sso]` like the Claude adapter; `tamper` simulates a faulty builder. */
class RecordingLaunchSpecs implements LaunchSpecBuilder {
  readonly logins: LoginCall[] = [];
  tamper: ((spec: TerminalLaunchSpec) => TerminalLaunchSpec) | undefined;

  login(
    executable: string,
    account: ConfigDirRef,
    label: string,
    method: LoginMethod,
    cwd: string,
  ): TerminalLaunchSpec {
    this.logins.push({ executable, account, label, method, cwd });
    const flag = method === 'console' ? ['--console'] : method === 'sso' ? ['--sso'] : [];
    const spec: TerminalLaunchSpec = {
      name: `Sign in: ${label}`,
      executable,
      args: ['auth', 'login', ...flag],
      cwd,
      env:
        account.kind === 'custom'
          ? { CLAUDE_CONFIG_DIR: account.path }
          : { CLAUDE_CONFIG_DIR: null },
    };
    return this.tamper ? this.tamper(spec) : spec;
  }

  interactive(): TerminalLaunchSpec {
    throw new Error('not used by the sign-in flow');
  }

  resume(): TerminalLaunchSpec {
    throw new Error('not used by the sign-in flow');
  }

  continueLatest(): TerminalLaunchSpec {
    throw new Error('not used by the sign-in flow');
  }

  forkFromTranscript(): TerminalLaunchSpec {
    throw new Error('not used by the sign-in flow');
  }
}

interface Setup {
  readonly h: AccountHarness;
  readonly fs: MemoryFileSystem;
  readonly terminal: FakeTerminalPort;
  readonly specs: RecordingLaunchSpecs;
  readonly login: TerminalLoginService;
}

function setup(
  record: AccountRecord = accountRecord({
    id: ID,
    label: 'Work',
    configDir: { kind: 'custom', path: FOLDER },
  }),
  options: { runtime?: FakeClaudeRuntime; createFolder?: boolean } = {},
): Setup {
  const h = createAccountHarness({
    registry: { accounts: [record] },
    ...(options.runtime ? { runtime: options.runtime } : {}),
  });
  const fs = h.memfs as MemoryFileSystem;
  if (options.createFolder ?? true) fs.addDirectory(FOLDER);
  const terminal = new FakeTerminalPort();
  const specs = new RecordingLaunchSpecs();
  const login = new TerminalLoginService({
    accounts: h.service,
    runtime: h.runtime,
    launchSpecs: specs,
    terminal,
    fs,
    platform: h.platform,
    logger: h.logger,
  });
  return { h, fs, terminal, specs, login };
}

function request(overrides: Partial<LoginRequest> = {}): LoginRequest {
  return { accountId: ID, method: 'claudeai', reason: 'add', ...overrides };
}

async function rejection(promise: Promise<unknown>): Promise<AwmError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('expected an AwmError');
}

describe('TerminalLoginService.login', () => {
  it('runs `claude auth login` in a visible terminal in the account folder, then verifies', async () => {
    const { h, terminal, specs, login } = setup();
    terminal.onLaunch = (t) => {
      // The user completes Anthropic's flow in the browser; the CLI exits 0.
      h.authStatus.signedIn(FOLDER, { email: EMAIL });
      t.exit(0);
    };
    const outcome = await login.login(request());
    expect(outcome).toEqual({
      kind: 'signed-in',
      verification: expect.objectContaining({
        outcome: 'authenticated',
        identity: { email: EMAIL },
      }) as VerificationRecord,
    });
    expect(specs.logins).toEqual([
      {
        executable: EXECUTABLE,
        account: { kind: 'custom', path: FOLDER },
        label: 'Work',
        method: 'claudeai',
        cwd: FOLDER,
      },
    ]);
    expect(terminal.launched).toHaveLength(1);
    expect(terminal.launched[0]?.shown).toBe(true);
    expect(terminal.launched[0]?.spec.args).toEqual(['auth', 'login']);
    expect(h.authStatus.calls).toHaveLength(1);
    expect(h.authStatus.calls[0]?.cwd).toBe(h.neutralCwd);
    expect(await h.service.get(ID)).toMatchObject({ authState: 'connected', health: 'connected' });
    expect(login.isInProgress(ID)).toBe(false);
    expect(h.logText()).not.toContain(EMAIL);
  });

  it('passes the chosen method through and uses the home folder for the default account', async () => {
    const { h, terminal, specs, login } = setup(accountRecord({ id: ID, label: 'Personal' }));
    terminal.onLaunch = (t) => {
      h.authStatus.signedIn(
        'default',
        { email: EMAIL },
        { configDirectory: '/home/tester/.claude' },
      );
      t.exit(0);
    };
    expect((await login.login(request({ method: 'console' }))).kind).toBe('signed-in');
    expect(specs.logins[0]).toEqual({
      executable: EXECUTABLE,
      account: { kind: 'default' },
      label: 'Personal',
      method: 'console',
      cwd: '/home/tester',
    });
    expect(terminal.launched[0]?.spec.args).toEqual(['auth', 'login', '--console']);
  });

  it('allows one sign-in per account at a time and reports progress through the auth state', async () => {
    const { h, terminal, login } = setup(
      accountRecord({ id: ID, configDir: { kind: 'custom', path: FOLDER } }),
    );
    await h.registry.update((doc) => ({
      ...doc,
      accounts: [...doc.accounts, accountRecord({ id: OTHER })],
    }));
    const first = login.login(request());
    const duplicate = await rejection(login.login(request({ method: 'sso' })));
    expect(duplicate.code).toBe('AWM-CONC-003');
    await vi.waitFor(() => expect(terminal.launched).toHaveLength(1));
    expect(login.isInProgress(ID)).toBe(true);
    expect(login.isInProgress(OTHER)).toBe(false);
    expect((await h.service.get(ID)).authState).toBe('authenticating');
    terminal.launched[0]?.exit(undefined, 'user');
    expect(await first).toEqual({
      kind: 'cancelled',
      verification: expect.objectContaining({ outcome: 'unauthenticated' }) as VerificationRecord,
    });
    expect(login.isInProgress(ID)).toBe(false);
    expect((await h.service.get(ID)).authState).toBe('disconnected');
  });

  it('reports a different identity than the confirmed one as mismatch', async () => {
    const { h, terminal, login } = setup(
      accountRecord({
        id: ID,
        configDir: { kind: 'custom', path: FOLDER },
        rememberIdentity: true,
        expectedIdentity: { email: EMAIL },
      }),
    );
    terminal.onLaunch = (t) => {
      h.authStatus.signedIn(FOLDER, { email: 'someone.else@example.com' });
      t.exit(0);
    };
    const outcome = await login.login(request({ reason: 'reconnect' }));
    expect(outcome.kind).toBe('mismatch');
    expect((await h.service.get(ID)).authState).toBe('mismatch');
  });

  it('maps the exit code when the account is still signed out', async () => {
    const failed = setup();
    failed.terminal.onLaunch = (t) => t.exit(1);
    expect(await failed.login.login(request())).toEqual({
      kind: 'failed',
      errorCode: 'AWM-AUTH-004',
      exitCode: 1,
    });

    const unchanged = setup();
    unchanged.terminal.onLaunch = (t) => t.exit(0);
    expect((await unchanged.login.login(request())).kind).toBe('still-signed-out');
  });

  it('accepts a sign-in that finished before the user closed the terminal', async () => {
    const { h, terminal, login } = setup();
    terminal.onLaunch = (t) => {
      h.authStatus.signedIn(FOLDER, { email: EMAIL });
      t.exit(undefined, 'user');
    };
    expect((await login.login(request())).kind).toBe('signed-in');
  });

  it('fails with the verification code when credentials from the environment mask the folder login', async () => {
    const { h, terminal, login } = setup();
    terminal.onLaunch = (t) => {
      h.authStatus.script(FOLDER, {
        kind: 'ok',
        exitCode: 0,
        status: {
          loggedIn: true,
          authMethod: 'api_key',
          authMethodRaw: 'api_key',
          apiProvider: 'firstParty',
          apiKeySource: 'ANTHROPIC_API_KEY',
          identity: {},
          configDirectory: FOLDER,
        },
      });
      t.exit(0);
    };
    expect(await login.login(request())).toEqual({
      kind: 'failed',
      errorCode: 'AWM-AUTH-007',
      exitCode: 0,
    });
  });
});

describe('TerminalLoginService.login: preconditions', () => {
  it('requires a Claude CLI with `auth` subcommands and never opens a terminal otherwise', async () => {
    const none = setup(undefined, {
      runtime: new FakeClaudeRuntime({ candidates: [], selectionReason: 'none' }),
    });
    expect((await rejection(none.login.login(request()))).code).toBe('AWM-CMP-001');
    const old = setup(undefined, {
      runtime: new FakeClaudeRuntime(installation('2.1.40'), {
        ...ALL_CAPABILITIES,
        authSubcommands: false,
      }),
    });
    expect((await rejection(old.login.login(request()))).code).toBe('AWM-CMP-002');
    for (const s of [none, old]) {
      expect(s.terminal.launched).toEqual([]);
      expect(s.login.isInProgress(ID)).toBe(false);
    }
  });

  it('re-creates a deleted managed folder with mode 0700 before signing in', async () => {
    const { h, fs, terminal, login } = setup(
      accountRecord({
        id: ID,
        configDir: { kind: 'custom', path: FOLDER },
        managedDirectory: true,
      }),
      { createFolder: false },
    );
    terminal.onLaunch = (t) => {
      h.authStatus.signedIn(FOLDER, { email: EMAIL });
      t.exit(0);
    };
    expect((await login.login(request({ reason: 'reconnect' }))).kind).toBe('signed-in');
    expect(fs.modeOf(FOLDER)).toBe(0o700);
  });

  it('never re-creates a missing imported folder and reports unusable folders', async () => {
    const missing = setup(undefined, { createFolder: false });
    expect((await rejection(missing.login.login(request()))).code).toBe('AWM-CFG-001');
    expect(await missing.fs.exists(FOLDER)).toBe(false);

    const file = setup(undefined, { createFolder: false });
    file.fs.addFile(FOLDER);
    expect((await rejection(file.login.login(request()))).code).toBe('AWM-CFG-002');

    const locked = setup();
    const stat = locked.fs.stat.bind(locked.fs);
    vi.spyOn(locked.fs, 'stat').mockImplementation(async (path) => {
      if (path === FOLDER) throw new AwmError('AWM-PERM-001');
      return stat(path);
    });
    expect((await rejection(locked.login.login(request()))).code).toBe('AWM-PERM-001');

    for (const s of [missing, file, locked]) expect(s.terminal.launched).toEqual([]);
  });

  it('reports a terminal that cannot be opened and marks the sign-in as failed', async () => {
    const { h, terminal, login } = setup();
    vi.spyOn(terminal, 'launch').mockImplementation(() => {
      throw new Error('no terminal');
    });
    expect((await rejection(login.login(request()))).code).toBe('AWM-PROC-001');
    expect((await h.service.get(ID)).authState).toBe('error');
    expect(login.isInProgress(ID)).toBe(false);
  });

  it('surfaces a verification that cannot run (account removed meanwhile)', async () => {
    const { h, terminal, login } = setup();
    terminal.onLaunch = (t) => t.exit(0);
    vi.spyOn(h.service, 'verify').mockRejectedValueOnce(new AwmError('AWM-CFG-006'));
    expect((await rejection(login.login(request()))).code).toBe('AWM-CFG-006');
    expect((await h.service.get(ID)).authState).toBe('error');
  });

  it('validates requests and unknown accounts', async () => {
    const { login, terminal } = setup();
    for (const bad of [
      request({ method: 'email' as LoginMethod }),
      request({ reason: 'switch' as LoginRequest['reason'] }),
      request({ accountId: '' }),
    ]) {
      expect((await rejection(login.login(bad))).code).toBe('AWM-VAL-001');
    }
    expect((await rejection(login.login(request({ accountId: OTHER })))).code).toBe('AWM-CFG-006');
    expect(terminal.launched).toEqual([]);
  });

  it('refuses a sign-in command that pre-fills an e-mail, logs out or runs another program', async () => {
    const tampering: Array<(spec: TerminalLaunchSpec) => TerminalLaunchSpec> = [
      (spec) => ({ ...spec, args: [...spec.args, '--email', EMAIL] }),
      (spec) => ({ ...spec, args: [...spec.args, `--email=${EMAIL}`] }),
      (spec) => ({ ...spec, args: ['auth', 'logout'] }),
      (spec) => ({ ...spec, args: ['--print', 'auth login'] }),
      (spec) => ({ ...spec, executable: '/tmp/evil' }),
    ];
    for (const tamper of tampering) {
      const { specs, terminal, login, h } = setup();
      specs.tamper = tamper;
      const error = await rejection(login.login(request()));
      expect(error.code).toBe('AWM-INT-001');
      expect(terminal.launched).toEqual([]);
      expect(h.authStatus.calls).toEqual([]);
    }
  });
});

describe('TerminalLoginService wiring', () => {
  it('sends LOGIN_* events to an explicit sink', async () => {
    const h = createAccountHarness({
      registry: {
        accounts: [accountRecord({ id: ID, configDir: { kind: 'custom', path: FOLDER } })],
      },
    });
    (h.memfs as MemoryFileSystem).addDirectory(FOLDER);
    const events: AccountAuthEvent['type'][] = [];
    const terminal = new FakeTerminalPort();
    terminal.onLaunch = (t) => t.exit(0);
    const login = new TerminalLoginService({
      accounts: h.service,
      runtime: h.runtime,
      launchSpecs: new RecordingLaunchSpecs(),
      terminal,
      fs: h.fs,
      platform: h.platform,
      logger: h.logger,
      authEvents: {
        applyAuthEvent: (_id, event) => {
          events.push(event.type);
          return 'unknown';
        },
      },
    });
    await login.login(request());
    expect(events).toEqual(['LOGIN_STARTED', 'LOGIN_FINISHED']);
  });

  it('works with an AccountService that does not track authentication states', async () => {
    const h = createAccountHarness({
      registry: {
        accounts: [accountRecord({ id: ID, configDir: { kind: 'custom', path: FOLDER } })],
      },
    });
    (h.memfs as MemoryFileSystem).addDirectory(FOLDER);
    const plain: AccountService = {
      list: () => h.service.list(),
      get: (id) => h.service.get(id),
      add: (input) => h.service.add(input),
      import: (input) => h.service.import(input),
      discover: () => h.service.discover(),
      rename: (id, label) => h.service.rename(id, label),
      setColor: (id, color) => h.service.setColor(id, color),
      setDefault: (id) => h.service.setDefault(id),
      setRememberIdentity: (id, remember) => h.service.setRememberIdentity(id, remember),
      confirmIdentity: (id, identity) => h.service.confirmIdentity(id, identity),
      remove: (id) => h.service.remove(id),
      verify: (id, options) => h.service.verify(id, options),
      onDidChange: h.service.onDidChange,
    };
    const terminal = new FakeTerminalPort();
    terminal.onLaunch = (t) => t.exit(0);
    const login = new TerminalLoginService({
      accounts: plain,
      runtime: h.runtime,
      launchSpecs: new RecordingLaunchSpecs(),
      terminal,
      fs: h.fs,
      platform: h.platform,
      logger: h.logger,
    });
    expect((await login.login(request())).kind).toBe('still-signed-out');
    expect((await h.service.get(ID)).authState).toBe('disconnected');
  });
});

describe('loginOutcome', () => {
  const at = T0;
  const record = (
    outcome: VerificationRecord['outcome'],
    errorCode?: string,
  ): VerificationRecord => ({
    at,
    outcome,
    ...(errorCode ? { errorCode } : {}),
  });

  it.each([
    [record('authenticated'), 0, 'signed-in'],
    [record('authenticated'), undefined, 'signed-in'],
    [record('mismatch', 'AWM-CFG-003'), 1, 'mismatch'],
    [record('unauthenticated'), undefined, 'cancelled'],
    [record('error', 'AWM-PROC-002'), undefined, 'cancelled'],
    [record('unauthenticated'), 130, 'failed'],
    [record('unauthenticated'), 0, 'still-signed-out'],
    [record('expired', 'AWM-AUTH-009'), 0, 'still-signed-out'],
    [record('missing-directory', 'AWM-CFG-001'), 0, 'failed'],
  ] as const)('%o with exit %s is %s', (verification, exitCode, kind) => {
    expect(loginOutcome(verification, exitCode).kind).toBe(kind);
  });

  it('keeps error codes and exit codes of failures', () => {
    expect(loginOutcome(record('unauthenticated'), 2)).toEqual({
      kind: 'failed',
      errorCode: 'AWM-AUTH-004',
      exitCode: 2,
    });
    expect(loginOutcome(record('unsupported-auth', 'AWM-AUTH-006'), 0)).toEqual({
      kind: 'failed',
      errorCode: 'AWM-AUTH-006',
      exitCode: 0,
    });
    expect(loginOutcome(record('error'), 0)).toEqual({
      kind: 'failed',
      errorCode: 'AWM-AUTH-004',
      exitCode: 0,
    });
  });
});
