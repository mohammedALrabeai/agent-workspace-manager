/**
 * Account isolation of terminals (ACCOUNT_ISOLATION R1, R4, R7; ADR-0006, ADR-0010): VS Code applies
 * environment-variable collections AFTER TerminalOptions.env, so a terminal for another account must be
 * strict, or the window's CLAUDE_CONFIG_DIR would silently replace its account.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { PlatformId } from '../../../src/adapters/platforms';
import type { TerminalLaunchSpec } from '../../../src/adapters/vscode/ports';
import { VscodeTerminalPort } from '../../../src/adapters/vscode/terminal-port';
import { FakeExtensionHostEnvironment } from '../../support/fakes';
import { fake } from '../../support/vscode-fake';
import {
  terminalEnv,
  terminalOptions,
  thrownAwmError,
  windowCollection,
} from '../../unit/adapters/vscode/support';

const WORK = '/Users/dev/.claude-clients/work';
const PERSONAL = '/Users/dev/.claude-clients/personal';
const INHERITED = '/Users/dev/.claude-inherited';

/** Host environment of a VS Code window started from a terminal that had its own Claude session. */
const HOST = {
  PATH: '/usr/bin:/bin',
  HOME: '/Users/dev',
  CLAUDE_CONFIG_DIR: INHERITED,
  CLAUDECODE: '1',
  CLAUDE_CODE_SSE_PORT: '41234',
  ELECTRON_RUN_AS_NODE: '1',
  VSCODE_IPC_HOOK: '/tmp/vscode-ipc.sock',
};

/** What the account environment builder produces (string = set, null = remove). */
function accountOverlay(configDir: string | null): Record<string, string | null> {
  return {
    CLAUDECODE: null,
    CLAUDE_CODE_SSE_PORT: null,
    CLAUDE_SECURESTORAGE_CONFIG_DIR: null,
    CLAUDE_CONFIG_DIR: configDir,
  };
}

function claudeSpec(
  configDir: string | null,
  overrides: Partial<TerminalLaunchSpec> = {},
): TerminalLaunchSpec {
  return {
    name: 'Claude Code · Personal',
    executable: '/usr/local/bin/claude',
    args: [],
    cwd: '/Users/dev/project',
    env: accountOverlay(configDir),
    ...overrides,
  };
}

function windowBoundTo(
  configDir: string,
  platform: PlatformId = 'darwin',
  host: Record<string, string> = HOST,
): VscodeTerminalPort {
  const port = new VscodeTerminalPort(
    windowCollection(),
    new FakeExtensionHostEnvironment(host),
    platform,
  );
  port.setWindowTerminalEnvironment({ CLAUDE_CONFIG_DIR: configDir }, 'Window account');
  return port;
}

function valuesOf(
  env: Record<string, string | null | undefined>,
): Array<string | null | undefined> {
  return Object.values(env);
}

beforeEach(() => {
  fake.reset();
});

describe('terminals for another account', () => {
  it('never inherit the window collection value nor the host value', () => {
    windowBoundTo(WORK).launch(claudeSpec(PERSONAL));
    expect(terminalOptions().strictEnv).toBe(true);
    const env = terminalEnv();
    expect(env.CLAUDE_CONFIG_DIR).toBe(PERSONAL);
    expect(valuesOf(env)).not.toContain(WORK);
    expect(valuesOf(env)).not.toContain(INHERITED);
  });

  it('apply to shells opened for an account too', () => {
    windowBoundTo(WORK).launchShell({
      name: 'Shell',
      cwd: '/Users/dev',
      env: accountOverlay(PERSONAL),
    });
    expect(terminalOptions().strictEnv).toBe(true);
    expect(terminalEnv().CLAUDE_CONFIG_DIR).toBe(PERSONAL);
  });

  it('stay strict after a window reload restored the persisted collection', () => {
    fake.state.envCollection.replace('CLAUDE_CONFIG_DIR', WORK);
    const port = new VscodeTerminalPort(
      windowCollection(),
      new FakeExtensionHostEnvironment(HOST),
      'linux',
    );
    port.launch(claudeSpec(PERSONAL));
    expect(terminalOptions().strictEnv).toBe(true);
    expect(terminalEnv().CLAUDE_CONFIG_DIR).toBe(PERSONAL);
  });

  it('are strict in a window without account, so no other collection can supply the folder', () => {
    const port = new VscodeTerminalPort(
      windowCollection(),
      new FakeExtensionHostEnvironment(HOST),
      'linux',
    );
    port.launch(claudeSpec(PERSONAL));
    expect(terminalOptions().strictEnv).toBe(true);
  });
});

describe('the default account', () => {
  it('runs with CLAUDE_CONFIG_DIR removed, even when the window and the host set one', () => {
    windowBoundTo(WORK).launch(claudeSpec(null));
    expect(terminalOptions().strictEnv).toBe(true);
    const env = terminalEnv();
    expect(Object.keys(env)).not.toContain('CLAUDE_CONFIG_DIR');
    expect(valuesOf(env)).not.toContain(WORK);
    expect(valuesOf(env)).not.toContain(INHERITED);
  });

  it('removes every spelling of the variable on Windows', () => {
    const host = {
      Path: 'C:\\Windows',
      Claude_Config_Dir: 'C:\\inherited',
      claude_config_dir: 'C:\\x',
    };
    windowBoundTo('C:\\accounts\\work', 'win32', host).launch(
      claudeSpec(null, { executable: 'C:\\tools\\claude.exe', cwd: 'C:\\project' }),
    );
    expect(terminalOptions().strictEnv).toBe(true);
    expect(Object.keys(terminalEnv()).filter((name) => /^claude_config_dir$/i.test(name))).toEqual(
      [],
    );
  });
});

describe('strict environments', () => {
  it('drop nested-session markers and VS Code internals the host inherited', () => {
    windowBoundTo(WORK).launch(claudeSpec(PERSONAL));
    const names = Object.keys(terminalEnv());
    for (const name of [
      'CLAUDECODE',
      'CLAUDE_CODE_SSE_PORT',
      'ELECTRON_RUN_AS_NODE',
      'VSCODE_IPC_HOOK',
    ]) {
      expect(names).not.toContain(name);
    }
    expect(valuesOf(terminalEnv())).not.toContain(null);
  });

  it('pass an exact folder string verbatim, even one VS Code would otherwise resolve', () => {
    const exact = '/Users/dev/My Accounts/caf\u0065\u0301/${env:USER}/';
    windowBoundTo(WORK).launch(claudeSpec(exact));
    expect(terminalOptions().strictEnv).toBe(true);
    expect(terminalEnv().CLAUDE_CONFIG_DIR).toBe(exact);
  });
});

describe('values VS Code would resolve', () => {
  it('make even a window-account terminal strict, so they reach the process verbatim', () => {
    windowBoundTo(WORK).launch(
      claudeSpec(WORK, { env: { ...accountOverlay(WORK), NOTE: '${env:HOME}' } }),
    );
    expect(terminalOptions().strictEnv).toBe(true);
    expect(terminalEnv().NOTE).toBe('${env:HOME}');
  });

  it('are refused in the window collection, which every terminal of the window resolves', () => {
    const port = new VscodeTerminalPort(
      windowCollection(),
      new FakeExtensionHostEnvironment(HOST),
      'linux',
    );
    const error = thrownAwmError(() =>
      port.setWindowTerminalEnvironment({ CLAUDE_CONFIG_DIR: '/Users/dev/${env:USER}' }, 'Work'),
    );
    expect(error.details).toMatchObject({ field: 'vars', reason: 'variable-syntax' });
    expect(fake.state.envCollection.map.size).toBe(0);
  });
});

describe('the same account as the window', () => {
  it('keeps the default environment, where the overlay removes the inherited markers', () => {
    windowBoundTo(WORK).launch(claudeSpec(WORK));
    expect(terminalOptions().strictEnv).toBe(false);
    expect(terminalEnv()).toEqual(accountOverlay(WORK));
  });
});

describe('commands VS Code would rewrite', () => {
  it.each([
    ['executable', { executable: '/opt/${env:CLAUDE_BIN}/claude' }],
    ['args', { args: ['--resume', '/Users/dev/${env:ANTHROPIC_API_KEY}.jsonl', '--fork-session'] }],
    ['cwd', { cwd: '/Users/dev/${workspaceFolder}' }],
  ] as const)('are refused when the %s contains ${...}', (field, overrides) => {
    const error = thrownAwmError(() => windowBoundTo(WORK).launch(claudeSpec(WORK, overrides)));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toMatchObject({ field, reason: 'variable-syntax' });
    expect(fake.state.terminals).toHaveLength(0);
  });
});
