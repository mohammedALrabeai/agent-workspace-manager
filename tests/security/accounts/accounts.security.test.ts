/**
 * Security properties of account management and sign-in, checked on the real file system inside a fresh
 * directory under os.tmpdir() (removed afterwards). The Claude CLI is never run: the auth-status runner
 * and the terminal are test doubles.
 */
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LaunchSpecBuilder, LoginMethod } from '../../../src/adapters/claude/types';
import type { LaunchedTerminal, TerminalLaunchSpec } from '../../../src/adapters/vscode/ports';
import type { ConfigDirRef } from '../../../src/domain/account';
import { NodeFileSystem } from '../../../src/infrastructure/fs';
import { TerminalLoginService } from '../../../src/modules/authentication';
import {
  ALL_CAPABILITIES,
  FakeClaudeRuntime,
  FakeLaunchedTerminal,
  FakeTerminalPort,
  createTempDir,
  installation,
  type TempDir,
} from '../../support/fakes';
import {
  accountRecord,
  createAccountHarness,
  type AccountHarness,
} from '../../unit/modules/accounts/support/account-harness';

const EMAIL = 'jane.doe@example.com';
const ORG_ID = '6f1d3c1e-0000-4000-8000-00000000abcd';
const ORG_NAME = 'Example Holdings';
const ID = '00000000-0000-4000-8000-000000000001';

let tmp: TempDir;
let home: string;

beforeEach(async () => {
  tmp = await createTempDir('awm-accounts-sec-');
  home = path.join(tmp.path, 'home');
  await mkdir(home);
});

afterEach(async () => {
  await tmp.cleanup();
});

function harness(
  options: Partial<Parameters<typeof createAccountHarness>[0]> = {},
): AccountHarness {
  return createAccountHarness({ fs: new NodeFileSystem(), home, ...options });
}

/** Every file and folder below `root` (relative paths), links not followed. */
async function tree(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      out.push(rel);
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), rel);
    }
  };
  await walk(root, '');
  return out.sort();
}

function spyOnContentAccess(fs: NodeFileSystem) {
  return [
    vi.spyOn(fs, 'readText'),
    vi.spyOn(fs, 'readRange'),
    vi.spyOn(fs, 'sha256File'),
    vi.spyOn(fs, 'copyFile'),
    vi.spyOn(fs, 'copyDir'),
    vi.spyOn(fs, 'writeTextAtomic'),
  ];
}

function spyOnDeletion(fs: NodeFileSystem) {
  return [vi.spyOn(fs, 'removeOwned'), vi.spyOn(fs, 'removeLink'), vi.spyOn(fs, 'rename')];
}

describe('labels cannot inject or traverse', () => {
  it('rejects control and bidi characters before anything is created', async () => {
    const h = harness();
    for (const label of [
      'evil\u202Etxt.exe',
      'a\u2066b',
      'nul\u0000byte',
      'rlm\u200F',
      'esc\u001b[31m',
      'del\u007f',
    ]) {
      await expect(h.service.add({ label, rememberIdentity: false })).rejects.toMatchObject({
        code: 'AWM-VAL-001',
      });
    }
    expect(await tree(home)).toEqual([]);
    expect(h.registry.writes).toBe(0);
  });

  it('stores line breaks and tabs only as single spaces', async () => {
    const h = harness();
    const record = await h.service.add({
      label: 'line\nbreak\r\n\tand tab',
      rememberIdentity: false,
    });
    expect(record.label).toBe('line break and tab');
    // JSON text holds a line break or tab as the escape \n, \r or \t. Escaped backslashes are removed
    // first: in the JSON text of a Windows path (C:\\Users\\runner) the second backslash of a pair is
    // followed by an ordinary letter, which is not such an escape.
    const stored = JSON.stringify(await h.registry.read()).replaceAll('\\\\', '');
    expect(stored).not.toMatch(/\\[nrt]/);
  });

  it('keeps every new folder a direct child of the accounts root with a safe ASCII name', async () => {
    const h = harness();
    const labels = [
      '../../../etc',
      '..\\..\\Windows\\System32',
      '/absolute/path',
      'a/../../b',
      '.ssh',
      '..',
      '.',
      '~root',
      'C:\\x',
      '%APPDATA%',
      '$(rm -rf ~)',
      '`id`',
    ];
    const root = path.join(home, '.claude-clients');
    for (const label of labels) {
      const record = await h.service.add({ label, rememberIdentity: false });
      expect(record.label).toBe(label);
      const folder = record.configDir.kind === 'custom' ? record.configDir.path : '';
      expect(path.dirname(folder)).toBe(await realpath(root));
      expect(path.basename(folder)).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }
    expect((await tree(home)).filter((entry) => !entry.startsWith('.claude-clients'))).toEqual([]);
    expect(await readdir(tmp.path)).toEqual(['home']);
  });
});

describe('discovery only looks at names and entry types', () => {
  it('never reads, copies or writes any file, including credentials and settings', async () => {
    const claude = path.join(home, '.claude');
    await mkdir(path.join(claude, 'projects'), { recursive: true });
    await writeFile(
      path.join(claude, '.credentials.json'),
      '{"claudeAiOauth":{"accessToken":"sk-ant-secret"}}', // secret-scan:allow (synthetic credential file that must never be read)
    );
    await writeFile(
      path.join(home, '.claude.json'),
      '{"oauthAccount":{"emailAddress":"jane.doe@example.com"}}',
    );
    const account = path.join(home, '.claude-clients', 'work');
    await mkdir(account, { recursive: true });
    await writeFile(
      path.join(account, 'settings.json'),
      '{"env":{"CLAUDE_CONFIG_DIR":"/elsewhere"}}',
    );
    const fs = new NodeFileSystem();
    const spies = spyOnContentAccess(fs);
    const h = harness({ fs, hostEnv: { CLAUDE_CONFIG_DIR: account } });
    const before = await tree(home);
    const found = await h.service.discover();
    expect(found.map((f) => [f.configDir.kind, f.sources, f.looksLikeClaudeConfig])).toEqual([
      ['default', ['default-account'], true],
      ['custom', ['accounts-root', 'inherited-environment'], true],
    ]);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(await tree(home)).toEqual(before);
    expect(await readFile(path.join(claude, '.credentials.json'), 'utf8')).toContain(
      'sk-ant-secret',
    );
    expect(h.authStatus.calls).toEqual([]);
  });
});

describe('removing an account never deletes anything', () => {
  it('leaves the folder, its sessions and its sign-in in place', async () => {
    const fs = new NodeFileSystem();
    const h = harness({ fs });
    const record = await h.service.add({ label: 'Work', rememberIdentity: false });
    const folder = record.configDir.kind === 'custom' ? record.configDir.path : '';
    await mkdir(path.join(folder, 'projects', '-repo'), { recursive: true });
    await writeFile(path.join(folder, 'projects', '-repo', 'session.jsonl'), '{}\n');
    await writeFile(path.join(folder, '.credentials.json'), 'token');
    const spies = spyOnDeletion(fs);
    const before = await tree(folder);
    await h.service.remove(record.id);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(await tree(folder)).toEqual(before);
  });
});

describe('verification never runs the CLI when it would be unsafe', () => {
  const cases: Array<[string, () => FakeClaudeRuntime]> = [
    ['no CLI', () => new FakeClaudeRuntime({ candidates: [], selectionReason: 'none' })],
    [
      'a CLI older than 2.1.41 (auth words would become a prompt)',
      () =>
        new FakeClaudeRuntime(installation('2.1.40'), {
          ...ALL_CAPABILITIES,
          authSubcommands: false,
          safeAuthStatus: false,
        }),
    ],
    [
      'a CLI older than 2.1.317 (interrupted refresh could sign out)',
      () =>
        new FakeClaudeRuntime(installation('2.1.221'), {
          ...ALL_CAPABILITIES,
          safeAuthStatus: false,
        }),
    ],
  ];

  it.each(cases)('with %s', async (_name, runtime) => {
    const folder = path.join(home, 'acct');
    await mkdir(folder);
    const h = harness({
      runtime: runtime(),
      registry: {
        accounts: [accountRecord({ id: ID, configDir: { kind: 'custom', path: folder } })],
      },
    });
    expect((await h.service.verify(ID, { reason: 'user' })).outcome).toBe('error');
    expect(h.authStatus.calls).toEqual([]);
  });

  it('for a missing folder, which is not created either', async () => {
    const folder = path.join(home, 'gone');
    const h = harness({
      registry: {
        accounts: [accountRecord({ id: ID, configDir: { kind: 'custom', path: folder } })],
      },
    });
    expect((await h.service.verify(ID, { reason: 'user' })).outcome).toBe('missing-directory');
    expect(h.authStatus.calls).toEqual([]);
    await expect(stat(folder)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('identity values are not persisted without consent', () => {
  async function registryText(h: AccountHarness): Promise<string> {
    return JSON.stringify(await h.registry.read());
  }

  it('keeps verification identities and confirmed baselines in memory only', async () => {
    const folder = path.join(home, 'acct');
    await mkdir(folder);
    const h = harness({
      registry: {
        accounts: [accountRecord({ id: ID, configDir: { kind: 'custom', path: folder } })],
      },
    });
    h.authStatus.signedIn(folder, { email: EMAIL, orgId: ORG_ID, orgName: ORG_NAME });
    const result = await h.service.verify(ID, { reason: 'user' });
    expect(result.identity).toEqual({ email: EMAIL, orgId: ORG_ID, orgName: ORG_NAME });
    await h.service.confirmIdentity(ID, { email: EMAIL, orgId: ORG_ID });
    const text = await registryText(h);
    for (const value of [EMAIL, ORG_ID, ORG_NAME]) expect(text).not.toContain(value);
    expect((await h.service.get(ID)).identity).toEqual(result.identity);
    for (const value of [EMAIL, ORG_ID, ORG_NAME]) expect(h.logText()).not.toContain(value);
  });

  it('drops persisted identity values as soon as consent is withdrawn', async () => {
    const folder = path.join(home, 'acct');
    await mkdir(folder);
    const h = harness({
      registry: {
        accounts: [
          accountRecord({
            id: ID,
            configDir: { kind: 'custom', path: folder },
            rememberIdentity: true,
          }),
        ],
      },
    });
    h.authStatus.signedIn(folder, { email: EMAIL, orgId: ORG_ID, orgName: ORG_NAME });
    await h.service.verify(ID, { reason: 'user' });
    await h.service.confirmIdentity(ID, { email: EMAIL, orgId: ORG_ID });
    expect(await registryText(h)).toContain(EMAIL);
    await h.service.setRememberIdentity(ID, false);
    const text = await registryText(h);
    for (const value of [EMAIL, ORG_ID, ORG_NAME]) expect(text).not.toContain(value);
  });
});

describe("sign-in stays inside Anthropic's own flow", () => {
  const launchSpecs: LaunchSpecBuilder = {
    login: (
      executable: string,
      account: ConfigDirRef,
      label: string,
      method: LoginMethod,
      cwd: string,
    ): TerminalLaunchSpec => ({
      name: label,
      executable,
      args: ['auth', 'login', ...(method === 'claudeai' ? [] : [`--${method}`])],
      cwd,
      env:
        account.kind === 'custom'
          ? { CLAUDE_CONFIG_DIR: account.path }
          : { CLAUDE_CONFIG_DIR: null },
    }),
    interactive: () => {
      throw new Error('unused');
    },
    resume: () => {
      throw new Error('unused');
    },
    continueLatest: () => {
      throw new Error('unused');
    },
    forkFromTranscript: () => {
      throw new Error('unused');
    },
  };

  it('never pre-fills the known e-mail, never logs out and only waits for the terminal to close', async () => {
    const folder = path.join(home, 'acct');
    await mkdir(folder);
    const h = harness({
      registry: {
        accounts: [
          accountRecord({
            id: ID,
            configDir: { kind: 'custom', path: folder },
            rememberIdentity: true,
            expectedIdentity: { email: EMAIL },
          }),
        ],
      },
    });
    const accessed = new Set<string>();
    const terminal = new FakeTerminalPort();
    vi.spyOn(terminal, 'launch').mockImplementation((spec) => {
      const launched = new FakeLaunchedTerminal('t1', spec);
      terminal.launched.push(launched);
      h.authStatus.signedIn(folder, { email: EMAIL });
      launched.exit(0);
      return new Proxy(launched, {
        get(target, property, receiver) {
          accessed.add(String(property));
          return Reflect.get(target, property, receiver) as unknown;
        },
      }) satisfies LaunchedTerminal;
    });
    const login = new TerminalLoginService({
      accounts: h.service,
      runtime: h.runtime,
      launchSpecs,
      terminal,
      fs: h.fs,
      platform: h.platform,
      logger: h.logger,
    });
    const outcome = await login.login({ accountId: ID, method: 'claudeai', reason: 'reconnect' });
    expect(outcome.kind).toBe('signed-in');
    const spec = terminal.launched[0]?.spec;
    expect(spec?.args).toEqual(['auth', 'login']);
    expect(JSON.stringify(spec)).not.toContain(EMAIL);
    expect([...accessed]).toEqual(['exited']);
    expect(h.logText()).not.toContain(EMAIL);
  });
});
