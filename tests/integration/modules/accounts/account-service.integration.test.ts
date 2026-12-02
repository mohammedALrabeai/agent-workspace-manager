/**
 * RegistryAccountService and TerminalLoginService on the real file system: a fake home tree inside a
 * fresh directory under os.tmpdir() (removed afterwards). Nothing outside that directory is touched and
 * the Claude CLI is never run (ScriptedAuthStatusRunner, FakeTerminalPort).
 */
import { mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LaunchSpecBuilder, LoginMethod } from '../../../../src/adapters/claude/types';
import type { TerminalLaunchSpec } from '../../../../src/adapters/vscode/ports';
import type { ConfigDirRef } from '../../../../src/domain/account';
import { NodeFileSystem } from '../../../../src/infrastructure/fs';
import { TerminalLoginService } from '../../../../src/modules/authentication';
import { FakeTerminalPort, createTempDir, type TempDir } from '../../../support/fakes';
import {
  accountRecord,
  createAccountHarness,
  type AccountHarness,
} from '../../../unit/modules/accounts/support/account-harness';

const isWindows = process.platform === 'win32';
const EMAIL = 'jane@example.com';

let tmp: TempDir;
let home: string;

beforeEach(async () => {
  tmp = await createTempDir('awm-accounts-it-');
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

function display(...parts: string[]): string {
  return ['~', ...parts].join(path.sep);
}

async function makeDir(...parts: string[]): Promise<string> {
  const dir = path.join(home, ...parts);
  await mkdir(dir, { recursive: true });
  return dir;
}

async function makeFile(content: string, ...parts: string[]): Promise<string> {
  const file = path.join(home, ...parts);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
}

function modeOf(info: { mode: number }): number {
  return info.mode & 0o777;
}

describe('accounts on the real file system', () => {
  it('creates managed account folders (owner-only) and stores their realpath', async () => {
    const h = harness();
    const record = await h.service.add({ label: 'Client A', rememberIdentity: false });
    const expected = (await realpath(path.join(home, '.claude-clients', 'client-a'))).normalize(
      'NFC',
    );
    expect(record.configDir).toEqual({ kind: 'custom', path: expected });
    const info = await stat(expected);
    expect(info.isDirectory()).toBe(true);
    if (!isWindows) expect(modeOf(info)).toBe(0o700);
    const second = await h.service.add({ label: 'Client A', rememberIdentity: false });
    expect(second.configDir).toEqual({ kind: 'custom', path: `${expected}-2` });
    expect((await h.registry.read()).accounts).toHaveLength(2);
  });

  it('imports existing folders by their exact spelling and detects other spellings of the same folder', async () => {
    const h = harness();
    const real = await makeDir('real-account');
    const link = path.join(home, 'linked-account');
    await symlink(real, link, isWindows ? 'junction' : 'dir');
    const imported = await h.service.import({
      label: 'Linked',
      configDir: { kind: 'custom', path: `${link}${path.sep}` },
      rememberIdentity: false,
    });
    expect(imported.configDir).toEqual({ kind: 'custom', path: `${link}${path.sep}` });
    await expect(
      h.service.import({
        label: 'Real',
        configDir: { kind: 'custom', path: real },
        rememberIdentity: false,
      }),
    ).rejects.toMatchObject({ code: 'AWM-CFG-005' });
    await expect(
      h.service.import({
        label: 'Missing',
        configDir: { kind: 'custom', path: path.join(home, 'missing') },
        rememberIdentity: false,
      }),
    ).rejects.toMatchObject({ code: 'AWM-CFG-001' });
    await expect(
      h.service.import({
        label: 'Home',
        configDir: { kind: 'custom', path: home },
        rememberIdentity: false,
      }),
    ).rejects.toMatchObject({ code: 'AWM-CFG-002' });
  });

  it('discovers candidate folders on a fake home tree with names and lstat only', async () => {
    await makeDir('.claude', 'projects');
    await makeFile('{"oauthAccount":"never read"}', '.claude.json');
    await makeDir('.claude-clients', 'alpha', 'projects');
    const managed = await makeDir('.claude-clients', 'beta');
    await makeDir('.claude-clients', '.trash');
    await makeFile('notes', '.claude-clients', 'notes.txt');
    await makeFile('{}', '.claude-profiles', 'gamma', 'settings.json');
    const panel = await makeDir('panel-account');
    const fromEnv = await makeDir('env-account');
    const h = harness({
      hostEnv: { CLAUDE_CONFIG_DIR: fromEnv },
      registry: {
        accounts: [
          accountRecord({
            id: '00000000-0000-4000-8000-000000000001',
            configDir: { kind: 'custom', path: managed },
          }),
        ],
      },
    });
    h.settingsPort.set('claudeCode.environmentVariables', {
      globalValue: [{ name: 'CLAUDE_CONFIG_DIR', value: panel }],
    });
    const terminalKey = isWindows ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
    h.settingsPort.set(`terminal.integrated.env.${terminalKey}`, {
      globalValue: { CLAUDE_CONFIG_DIR: 'relative/path' },
    });
    const readText = vi.spyOn(h.fs, 'readText');
    const readRange = vi.spyOn(h.fs, 'readRange');

    const found = await h.service.discover();
    expect(
      found.map((f) => [f.displayPath, f.sources, f.looksLikeClaudeConfig, f.alreadyManaged]),
    ).toEqual([
      [display('.claude'), ['default-account'], true, false],
      [display('.claude-clients', 'alpha'), ['accounts-root'], true, false],
      [display('.claude-clients', 'beta'), ['accounts-root'], false, true],
      [display('.claude-profiles', 'gamma'), ['other-tool-profiles'], true, false],
      [display('panel-account'), ['claude-panel-setting'], false, false],
      [display('env-account'), ['inherited-environment'], false, false],
    ]);
    expect(found[0]?.configDir).toEqual({ kind: 'default' });
    expect(found[4]?.configDir).toEqual({ kind: 'custom', path: panel });
    expect(readText).not.toHaveBeenCalled();
    expect(readRange).not.toHaveBeenCalled();
    expect(h.authStatus.calls).toEqual([]);
    expect(h.logText()).toContain('reason=relative');
  });

  it('verifies only existing folders and never creates a missing one', async () => {
    const folder = await makeDir('acct');
    const h = harness({
      registry: {
        accounts: [
          accountRecord({
            id: '00000000-0000-4000-8000-000000000001',
            configDir: { kind: 'custom', path: folder },
          }),
        ],
      },
    });
    h.authStatus.signedIn(folder, { email: EMAIL });
    expect(
      (await h.service.verify('00000000-0000-4000-8000-000000000001', { reason: 'user' })).outcome,
    ).toBe('authenticated');
    await rm(folder, { recursive: true });
    const result = await h.service.verify('00000000-0000-4000-8000-000000000001', {
      reason: 'user',
    });
    expect(result.outcome).toBe('missing-directory');
    expect(h.authStatus.calls).toHaveLength(1);
    await expect(stat(folder)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('removes accounts from the registry without touching their folders', async () => {
    const h = harness();
    const record = await h.service.add({ label: 'Keep me', rememberIdentity: false });
    const folder = record.configDir.kind === 'custom' ? record.configDir.path : '';
    await writeFile(path.join(folder, '.credentials.json'), 'secret');
    expect(await h.service.remove(record.id)).toEqual({ orphanedBindings: 0 });
    expect(await readFile(path.join(folder, '.credentials.json'), 'utf8')).toBe('secret');
  });

  it('re-creates a deleted managed folder (0700) before the sign-in terminal starts', async () => {
    const h = harness();
    const record = await h.service.add({ label: 'Work', rememberIdentity: false });
    const folder = record.configDir.kind === 'custom' ? record.configDir.path : '';
    await rm(folder, { recursive: true });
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
    const terminal = new FakeTerminalPort();
    terminal.onLaunch = (t) => {
      h.authStatus.signedIn(folder, { email: EMAIL });
      t.exit(0);
    };
    const login = new TerminalLoginService({
      accounts: h.service,
      runtime: h.runtime,
      launchSpecs,
      terminal,
      fs: h.fs,
      platform: h.platform,
      logger: h.logger,
    });
    const outcome = await login.login({
      accountId: record.id,
      method: 'claudeai',
      reason: 'reconnect',
    });
    expect(outcome.kind).toBe('signed-in');
    expect(terminal.launched[0]?.spec.cwd).toBe(folder);
    const info = await stat(folder);
    expect(info.isDirectory()).toBe(true);
    if (!isWindows) expect(modeOf(info)).toBe(0o700);
  });
});
