import * as vscode from 'vscode';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformId } from '../../../../src/adapters/platforms';
import type {
  LaunchedTerminal,
  ShellLaunchSpec,
  TerminalLaunchSpec,
} from '../../../../src/adapters/vscode/ports';
import {
  collectionDescription,
  DEFAULT_TERMINAL_ICON_ID,
  exitReasonOf,
  VscodeTerminalPort,
  WINDOW_ENVIRONMENT_OPTIONS,
} from '../../../../src/adapters/vscode/terminal-port';
import { createLogger, MemoryLogSink } from '../../../../src/core/logger';
import { FakeExtensionHostEnvironment } from '../../../support/fakes';
import {
  fake,
  MarkdownString,
  ThemeColor,
  ThemeIcon,
  TerminalExitReason as FakeExitReason,
} from '../../../support/vscode-fake';
import {
  createdTerminal,
  settle,
  terminalEnv,
  terminalOptions,
  thrownAwmError,
  windowCollection,
} from './support';

const HOST = {
  PATH: '/usr/bin:/bin',
  HOME: '/Users/dev',
  ELECTRON_RUN_AS_NODE: '1',
  VSCODE_PID: '42',
};

function spec(overrides: Partial<TerminalLaunchSpec> = {}): TerminalLaunchSpec {
  return {
    name: 'Claude Code · Work',
    executable: '/usr/local/bin/claude',
    args: ['--resume', '00000000-0000-4000-8000-000000000001'],
    cwd: '/Users/dev/project',
    env: { CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/work', CLAUDECODE: null },
    ...overrides,
  };
}

function shellSpec(overrides: Partial<ShellLaunchSpec> = {}): ShellLaunchSpec {
  return {
    name: 'Shell · Work',
    cwd: '/Users/dev/project',
    env: { CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/work' },
    ...overrides,
  };
}

function createPort(
  platform: PlatformId = 'darwin',
  host: Record<string, string | undefined> = HOST,
  logger?: ReturnType<typeof createLogger>,
): VscodeTerminalPort {
  return new VscodeTerminalPort(
    windowCollection(),
    new FakeExtensionHostEnvironment(host),
    platform,
    logger ? { logger } : {},
  );
}

/** Records whether `exited` has resolved, without awaiting it. */
function track(terminal: LaunchedTerminal): { settled: boolean } {
  const state = { settled: false };
  void terminal.exited.then(() => {
    state.settled = true;
  });
  return state;
}

beforeEach(() => {
  fake.reset();
});

describe('VscodeTerminalPort.launch', () => {
  it('starts the executable directly (no shell) with the spec options', () => {
    const port = createPort();
    port.setWindowTerminalEnvironment(
      { CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/work' },
      'Work',
    );
    const launchSpec = spec({ iconId: 'history', colorId: 'terminal.ansiBlue' });

    port.launch(launchSpec);

    const options = terminalOptions();
    expect(options).toMatchObject({
      name: 'Claude Code · Work',
      shellPath: '/usr/local/bin/claude',
      shellArgs: ['--resume', '00000000-0000-4000-8000-000000000001'],
      cwd: '/Users/dev/project',
      isTransient: true,
      strictEnv: false,
    });
    expect(options.shellArgs).not.toBe(launchSpec.args);
    expect(options.iconPath).toBeInstanceOf(ThemeIcon);
    expect((options.iconPath as ThemeIcon).id).toBe('history');
    expect(options.color).toBeInstanceOf(ThemeColor);
    expect((options.color as ThemeColor).id).toBe('terminal.ansiBlue');
  });

  it('uses the account icon and no colour by default', () => {
    createPort().launch(spec({ iconId: '', colorId: '' }));
    expect((terminalOptions().iconPath as ThemeIcon).id).toBe(DEFAULT_TERMINAL_ICON_ID);
    expect(terminalOptions().color).toBeUndefined();
  });

  it('reveals the terminal unless asked not to', () => {
    const port = createPort();
    port.launch(spec());
    port.launch(spec(), { reveal: false });
    port.launch(spec(), { reveal: true });
    expect(fake.state.terminals.map((t) => t.shown)).toEqual([true, false, true]);
  });

  it('gives every launch its own id', () => {
    const port = createPort();
    const ids = [port.launch(spec()).id, port.launchShell(shellSpec()).id, port.launch(spec()).id];
    expect(new Set(ids).size).toBe(3);
    expect(ids).toEqual(['terminal-1', 'terminal-2', 'terminal-3']);
  });

  it('passes the overlay as env (null removes) when the window account is the same', () => {
    const port = createPort();
    port.setWindowTerminalEnvironment(
      { CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/work' },
      'Work',
    );
    port.launch(spec());
    expect(terminalOptions().strictEnv).toBe(false);
    expect(terminalEnv()).toEqual({
      CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/work',
      CLAUDECODE: null,
    });
  });

  it('uses a complete strict environment for another account', () => {
    fake.setVersion('1.148.0');
    const port = createPort();
    port.setWindowTerminalEnvironment(
      { CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/work' },
      'Work',
    );
    port.launch(
      spec({ env: { CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/personal', CLAUDECODE: null } }),
    );
    expect(terminalOptions().strictEnv).toBe(true);
    expect(terminalEnv()).toEqual({
      PATH: '/usr/bin:/bin',
      HOME: '/Users/dev',
      TERM_PROGRAM: 'vscode',
      TERM_PROGRAM_VERSION: '1.148.0',
      COLORTERM: 'truecolor',
      CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/personal',
    });
  });

  it('reads the window value from the collection, including mutators restored after a reload', () => {
    fake.state.envCollection.replace('CLAUDE_CONFIG_DIR', '/Users/dev/.claude-clients/work');
    const port = createPort();
    port.launch(spec());
    port.launch(spec({ env: { CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/personal' } }));
    expect(terminalOptions(0).strictEnv).toBe(false);
    expect(terminalOptions(1).strictEnv).toBe(true);
  });

  it('uses a strict environment for an account while the window has none', () => {
    createPort().launch(spec());
    expect(terminalOptions().strictEnv).toBe(true);
    expect(terminalEnv().CLAUDE_CONFIG_DIR).toBe('/Users/dev/.claude-clients/work');
  });

  it('keeps the default environment for the default account in a window without account', () => {
    createPort().launch(spec({ env: { CLAUDE_CONFIG_DIR: null } }));
    expect(terminalOptions().strictEnv).toBe(false);
    expect(terminalEnv()).toEqual({ CLAUDE_CONFIG_DIR: null });
  });

  it('matches collection names case-insensitively on Windows', () => {
    const port = createPort('win32', { Path: 'C:\\Windows' });
    port.setWindowTerminalEnvironment({ CLAUDE_CONFIG_DIR: 'C:\\accounts\\work' }, 'Work');
    port.launch(
      spec({
        executable: 'C:\\tools\\claude.exe',
        cwd: 'C:\\project',
        env: { claude_config_dir: 'C:\\accounts\\work' },
      }),
    );
    expect(terminalOptions().strictEnv).toBe(false);
  });

  it('logs the environment mode without names, paths or values', () => {
    const sink = new MemoryLogSink();
    const port = createPort('darwin', HOST, createLogger(sink));
    port.launch(spec());
    port.launchShell(shellSpec({ env: { CLAUDE_CONFIG_DIR: null } }));
    expect(sink.lines.map((l) => l.line)).toEqual([
      '[awm] Terminal started {kind=claude, strictEnv=true, reason=config-dir-differs}',
      '[awm] Terminal started {kind=shell, strictEnv=false}',
    ]);
  });

  it('reports a terminal VS Code refuses to create as AWM-PROC-001', () => {
    vi.spyOn(vscode.window, 'createTerminal').mockImplementation(() => {
      throw new Error('cannot create');
    });
    const error = thrownAwmError(() => createPort().launch(spec()));
    expect(error.code).toBe('AWM-PROC-001');
    expect(error.details).toEqual({ kind: 'claude' });
  });
});

describe('VscodeTerminalPort.launch validation', () => {
  const cases: Array<[string, Partial<TerminalLaunchSpec>, Record<string, unknown>]> = [
    [
      'a relative executable',
      { executable: 'claude' },
      { field: 'executable', reason: 'not-absolute' },
    ],
    [
      'an executable with ${...}',
      { executable: '/opt/${env:X}/claude' },
      { field: 'executable', reason: 'variable-syntax' },
    ],
    [
      'an executable with NUL',
      { executable: '/usr/bin/cla\0ude' },
      { field: 'executable', reason: 'nul-character' },
    ],
    ['a relative cwd', { cwd: 'project' }, { field: 'cwd', reason: 'not-absolute' }],
    [
      'a cwd with ${...}',
      { cwd: '/work/${workspaceFolder}' },
      { field: 'cwd', reason: 'variable-syntax' },
    ],
    [
      'an argument with ${...}',
      { args: ['--resume', '/t/${userHome}.jsonl'] },
      { field: 'args', reason: 'variable-syntax', index: 1 },
    ],
    [
      'an argument with NUL',
      { args: ['ok', 'b\0ad'] },
      { field: 'args', reason: 'nul-character', index: 1 },
    ],
    [
      'a non-string argument',
      { args: [42 as unknown as string] },
      { field: 'args', reason: 'not-a-string', index: 0 },
    ],
    [
      'arguments that are not an array',
      { args: 'x' as unknown as string[] },
      { field: 'args', reason: 'not-an-array' },
    ],
    [
      'a non-string name',
      { name: 7 as unknown as string },
      { field: 'name', reason: 'not-a-string' },
    ],
    [
      'env that is not an object',
      { env: null as unknown as Record<string, string> },
      { field: 'env', reason: 'not-an-object' },
    ],
    [
      'env that is an array',
      { env: [] as unknown as Record<string, string> },
      { field: 'env', reason: 'not-an-object' },
    ],
    ['an empty variable name', { env: { '': 'x' } }, { field: 'env', reason: 'invalid-name' }],
    ['a variable name with "="', { env: { 'A=B': 'x' } }, { field: 'env', reason: 'invalid-name' }],
    [
      'a non-string value',
      { env: { A: 1 as unknown as string } },
      { field: 'env', reason: 'not-a-string' },
    ],
    ['a value with NUL', { env: { A: 'x\0' } }, { field: 'env', reason: 'nul-character' }],
  ];

  it.each(cases)('refuses %s and creates nothing', (_label, overrides, details) => {
    const error = thrownAwmError(() => createPort().launch(spec(overrides)));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toMatchObject(details);
    expect(fake.state.terminals).toHaveLength(0);
  });

  it('refuses two spellings of one variable on Windows only', () => {
    const windowsSpec = spec({
      executable: 'C:\\tools\\claude.exe',
      cwd: 'C:\\project',
      env: { Path: 'C:\\a', PATH: 'C:\\b' },
    });
    const error = thrownAwmError(() => createPort('win32').launch(windowsSpec));
    expect(error.details).toMatchObject({ field: 'env', reason: 'duplicate-name' });
    createPort('darwin').launch(spec({ env: { Path: '/a', PATH: '/b' } }));
    expect(fake.state.terminals).toHaveLength(1);
  });

  it('applies the platform path rules', () => {
    const error = thrownAwmError(() => createPort('win32').launch(spec()));
    expect(error.details).toMatchObject({ field: 'cwd', reason: 'not-absolute' });
  });
});

describe('VscodeTerminalPort.launchShell', () => {
  it("starts the user's default shell with the same environment rules", () => {
    const port = createPort();
    port.setWindowTerminalEnvironment(
      { CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/work' },
      'Work',
    );
    port.launchShell(shellSpec());
    port.launchShell(shellSpec({ env: { CLAUDE_CONFIG_DIR: null }, iconId: 'terminal' }), {
      reveal: false,
    });

    const sameAccount = terminalOptions(0);
    expect(Object.hasOwn(sameAccount, 'shellPath')).toBe(false);
    expect(Object.hasOwn(sameAccount, 'shellArgs')).toBe(false);
    expect(sameAccount).toMatchObject({
      name: 'Shell · Work',
      isTransient: true,
      strictEnv: false,
    });
    expect(createdTerminal(0).shown).toBe(true);

    const defaultAccount = terminalOptions(1);
    expect(defaultAccount.strictEnv).toBe(true);
    expect(Object.hasOwn(terminalEnv(1), 'CLAUDE_CONFIG_DIR')).toBe(false);
    expect((defaultAccount.iconPath as ThemeIcon).id).toBe('terminal');
    expect(createdTerminal(1).shown).toBe(false);
  });

  it('validates the shell spec', () => {
    const error = thrownAwmError(() => createPort().launchShell(shellSpec({ cwd: '~/project' })));
    expect(error.details).toMatchObject({ field: 'cwd', reason: 'not-absolute' });
    expect(fake.state.terminals).toHaveLength(0);
  });
});

describe('LaunchedTerminal', () => {
  it.each([
    [FakeExitReason.Process, 'process'],
    [FakeExitReason.User, 'user'],
    [FakeExitReason.Shutdown, 'shutdown'],
    [FakeExitReason.Extension, 'extension'],
    [FakeExitReason.Unknown, 'unknown'],
  ] as const)(
    'resolves exited with the exit code and reason %s -> %s',
    async (reason, expected) => {
      const launched = createPort().launch(spec());
      fake.closeTerminal(createdTerminal(), 3, reason);
      await expect(launched.exited).resolves.toEqual({ exitCode: 3, reason: expected });
    },
  );

  it('reports no exit code when the user closed the terminal', async () => {
    const launched = createPort().launch(spec());
    fake.closeTerminal(createdTerminal(), undefined, FakeExitReason.User);
    await expect(launched.exited).resolves.toEqual({ exitCode: undefined, reason: 'user' });
  });

  it('reports an unknown reason when VS Code gives no exit status', async () => {
    const launched = createPort().launch(spec());
    const terminal = createdTerminal();
    Object.defineProperty(terminal, 'exitStatus', { get: () => undefined, set: () => undefined });
    fake.closeTerminal(terminal, 1);
    await expect(launched.exited).resolves.toEqual({ exitCode: undefined, reason: 'unknown' });
  });

  it('resolves each terminal on its own close only', async () => {
    const port = createPort();
    const first = port.launch(spec());
    const second = port.launch(spec());
    const firstState = track(first);
    vscode.window.createTerminal({ name: 'not ours' });
    fake.closeTerminal(createdTerminal(2), 0);
    fake.closeTerminal(createdTerminal(1), 0);
    await expect(second.exited).resolves.toEqual({ exitCode: 0, reason: 'process' });
    await settle();
    expect(firstState.settled).toBe(false);
  });

  it('shows and disposes its terminal', () => {
    const launched = createPort().launch(spec(), { reveal: false });
    const terminal = createdTerminal();
    const show = vi.spyOn(terminal, 'show');
    launched.show(true);
    launched.show();
    expect(show.mock.calls).toEqual([[true], [undefined]]);
    launched.dispose();
    expect(terminal.disposed).toBe(true);
  });

  it('stops tracking terminals once the port is disposed', async () => {
    const port = createPort();
    const launched = port.launch(spec());
    const state = track(launched);
    port.dispose();
    fake.closeTerminal(createdTerminal(), 0);
    await settle();
    expect(state.settled).toBe(false);
  });
});

describe('exitReasonOf', () => {
  it('maps a missing reason to unknown', () => {
    expect(exitReasonOf(undefined)).toBe('unknown');
  });
});

describe('VscodeTerminalPort window environment', () => {
  it('replaces every variable at process creation and after shell integration, persistently', () => {
    const collection = fake.state.envCollection;
    collection.persistent = false;
    createPort().setWindowTerminalEnvironment(
      {
        CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/work',
        CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: '1',
      },
      'Claude Code account "Work" for this window',
    );
    expect(collection.persistent).toBe(true);
    expect(collection.get('CLAUDE_CONFIG_DIR')).toEqual({
      value: '/Users/dev/.claude-clients/work',
      type: vscode.EnvironmentVariableMutatorType.Replace,
    });
    expect(collection.options.get('CLAUDE_CONFIG_DIR')).toEqual({
      applyAtProcessCreation: true,
      applyAtShellIntegration: true,
    });
    expect(collection.options.get('CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL')).toBe(
      WINDOW_ENVIRONMENT_OPTIONS,
    );
    expect(collection.description).toBeInstanceOf(MarkdownString);
    expect((collection.description as MarkdownString).value).toBe(
      'Claude Code account "Work" for this window',
    );
  });

  it('removes variables it set before but no longer wants, including restored ones', () => {
    const collection = fake.state.envCollection;
    collection.replace('STALE_FROM_LAST_SESSION', 'x');
    const port = createPort();
    port.setWindowTerminalEnvironment({ CLAUDE_CONFIG_DIR: '/a', EXTRA: '1' }, 'A');
    port.setWindowTerminalEnvironment({ CLAUDE_CONFIG_DIR: '/b' }, 'B');
    expect([...collection.map.keys()]).toEqual(['CLAUDE_CONFIG_DIR']);
    expect(collection.get('CLAUDE_CONFIG_DIR')?.value).toBe('/b');
  });

  it('switches the spelling of a variable on Windows without keeping the old one', () => {
    const collection = fake.state.envCollection;
    const port = createPort('win32');
    port.setWindowTerminalEnvironment({ Claude_Config_Dir: 'C:\\a' }, 'A');
    port.setWindowTerminalEnvironment({ CLAUDE_CONFIG_DIR: 'C:\\b' }, 'B');
    expect([...collection.map.keys()]).toEqual(['CLAUDE_CONFIG_DIR']);
  });

  it('clears what it set, so dedicated terminals then follow the strict rule', () => {
    const collection = fake.state.envCollection;
    const port = createPort();
    port.setWindowTerminalEnvironment(
      { CLAUDE_CONFIG_DIR: '/Users/dev/.claude-clients/work' },
      'Work',
    );
    port.clearWindowTerminalEnvironment();
    expect(collection.map.size).toBe(0);
    expect(collection.description).toBeUndefined();
    port.launch(spec());
    expect(terminalOptions().strictEnv).toBe(true);
  });

  it('refuses invalid variables and descriptions without touching the collection', () => {
    const port = createPort('win32');
    const invalid: Array<[Readonly<Record<string, string>>, unknown, Record<string, unknown>]> = [
      [{ 'A=B': 'x' }, 'd', { field: 'vars', reason: 'invalid-name' }],
      [{ A: 'x\0' }, 'd', { field: 'vars', reason: 'nul-character' }],
      [{ CLAUDE_CONFIG_DIR: '/a/${env:USER}' }, 'd', { field: 'vars', reason: 'variable-syntax' }],
      [{ A: null as unknown as string }, 'd', { field: 'vars', reason: 'not-a-string' }],
      [{ Path: 'a', PATH: 'b' }, 'd', { field: 'vars', reason: 'duplicate-name' }],
      [null as unknown as Record<string, string>, 'd', { field: 'vars', reason: 'not-an-object' }],
      [{ A: 'x' }, 3, { field: 'description', reason: 'not-a-string' }],
    ];
    for (const [vars, description, details] of invalid) {
      const error = thrownAwmError(() =>
        port.setWindowTerminalEnvironment(vars, description as string),
      );
      expect(error.details).toMatchObject(details);
    }
    expect(fake.state.envCollection.map.size).toBe(0);
  });
});

describe('collectionDescription', () => {
  it('turns controls and bidi overrides into spaces and drops blank text', () => {
    expect(collectionDescription('Work\u202e\n\tAccount')?.value).toBe('Work Account');
    expect(collectionDescription(' \u200f\n ')).toBeUndefined();
  });
});
