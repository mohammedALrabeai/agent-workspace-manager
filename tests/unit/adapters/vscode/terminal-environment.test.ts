import { describe, expect, it } from 'vitest';
import {
  hasVariableSyntax,
  mergeEnvironment,
  strictEnvironmentReason,
  strictTerminalEnvironment,
  terminalBaseEnvironment,
  type WindowCollectionEntry,
} from '../../../../src/adapters/vscode/terminal-environment';

function collection(
  entries: Record<string, string | WindowCollectionEntry>,
): Map<string, WindowCollectionEntry> {
  return new Map(
    Object.entries(entries).map(([name, entry]) => [
      name,
      typeof entry === 'string' ? { value: entry, replaces: true } : entry,
    ]),
  );
}

describe('mergeEnvironment', () => {
  it('copies string values, sets strings, removes nulls and ignores undefined', () => {
    const base = { PATH: '/usr/bin', HOME: '/home/dev', EMPTY: '', MISSING: undefined };
    const env = mergeEnvironment(
      base,
      { HOME: '/home/other', PATH: null, NEW: 'value', UNCHANGED: undefined },
      'linux',
    );
    expect(env).toEqual({ HOME: '/home/other', EMPTY: '', NEW: 'value' });
    expect(Object.hasOwn(env, 'MISSING')).toBe(false);
    expect(Object.hasOwn(env, 'UNCHANGED')).toBe(false);
  });

  it('never mutates the base environment', () => {
    const base = Object.freeze({ PATH: '/usr/bin' });
    const env = mergeEnvironment(base, { PATH: null, OTHER: 'x' }, 'darwin');
    expect(base).toEqual({ PATH: '/usr/bin' });
    expect(env).toEqual({ OTHER: 'x' });
  });

  it('matches names case-insensitively on Windows and keeps a single spelling', () => {
    const base = { Path: 'C:\\Windows', PATH: 'C:\\dup', Claude_Config_Dir: 'C:\\old', Other: '1' };
    const env = mergeEnvironment(
      base,
      { PATH: 'C:\\Tools', CLAUDE_CONFIG_DIR: null, other: '2' },
      'win32',
    );
    expect(env).toEqual({ PATH: 'C:\\Tools', other: '2' });
  });

  it('treats differently cased names as different variables on POSIX', () => {
    const env = mergeEnvironment({ Path: '/a', PATH: '/b' }, { path: null }, 'darwin');
    expect(env).toEqual({ Path: '/a', PATH: '/b' });
  });

  it('keeps a variable named __proto__ as plain data', () => {
    const base = JSON.parse('{"__proto__":"value","PATH":"/bin"}') as Record<string, string>;
    const env = mergeEnvironment(base, {}, 'linux');
    expect(Object.getPrototypeOf(env)).toBeNull();
    expect(Object.hasOwn(env, '__proto__')).toBe(true);
    expect(env.__proto__).toBe('value');
  });
});

describe('terminalBaseEnvironment', () => {
  const host = {
    PATH: '/usr/bin',
    HOME: '/home/dev',
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_NO_ATTACH_CONSOLE: '1',
    ELECTRON_: 'kept: nothing after the prefix',
    VSCODE_PID: '123',
    VSCODE_IPC_HOOK: '/tmp/ipc.sock',
    VSCODE_NLS_CONFIG: '{}',
    VSCODE_IPC_HOOK_CLI: '/tmp/cli.sock',
    VSCODE_PORTABLE: '/portable',
    VSCODE_SHELL_LOGIN: '1',
    VSCODE_ENV_REPLACE: 'A=1',
    VSCODE_ENV_APPEND: 'B=2',
    VSCODE_ENV_PREPEND: 'C=3',
    SNAP: '/snap/code/1',
    SNAP_NAME: 'code',
    SNAPSHOT_DIR: '/kept',
    GDK_PIXBUF_MODULE_FILE: '/snap/lib',
  };

  it('removes VS Code and Electron internals like VS Code does for its terminals', () => {
    const env = terminalBaseEnvironment(host, 'linux');
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/dev',
      ELECTRON_: 'kept: nothing after the prefix',
      VSCODE_IPC_HOOK_CLI: '/tmp/cli.sock',
      VSCODE_PORTABLE: '/portable',
      VSCODE_SHELL_LOGIN: '1',
      VSCODE_ENV_REPLACE: 'A=1',
      VSCODE_ENV_APPEND: 'B=2',
      VSCODE_ENV_PREPEND: 'C=3',
      SNAPSHOT_DIR: '/kept',
    });
  });

  it('matches the internal names case-insensitively on Windows', () => {
    const env = terminalBaseEnvironment(
      {
        Path: 'C:\\Windows',
        Electron_Run_As_Node: '1',
        vscode_pid: '1',
        vscode_ipc_hook_cli: 'pipe',
      },
      'win32',
    );
    expect(env).toEqual({ Path: 'C:\\Windows', vscode_ipc_hook_cli: 'pipe' });
  });

  it('is case-sensitive elsewhere, as VS Code is', () => {
    const env = terminalBaseEnvironment(
      { electron_run_as_node: '1', ELECTRON_RUN_AS_NODE: '1' },
      'linux',
    );
    expect(env).toEqual({ electron_run_as_node: '1' });
  });

  it('restores NODE_OPTIONS and NODE_REPL_EXTERNAL_MODULE saved by VS Code on macOS', () => {
    const env = terminalBaseEnvironment(
      {
        NODE_OPTIONS: '--old',
        VSCODE_NODE_OPTIONS: '--max-old-space-size=4096',
        VSCODE_NODE_REPL_EXTERNAL_MODULE: '/repl.js',
      },
      'darwin',
    );
    expect(env).toEqual({
      NODE_OPTIONS: '--max-old-space-size=4096',
      NODE_REPL_EXTERNAL_MODULE: '/repl.js',
    });
  });

  it('does not restore empty saved values, nor anything on other platforms', () => {
    expect(terminalBaseEnvironment({ VSCODE_NODE_OPTIONS: '' }, 'darwin')).toEqual({});
    expect(terminalBaseEnvironment({ VSCODE_NODE_OPTIONS: '--inspect' }, 'linux')).toEqual({});
  });
});

describe('strictTerminalEnvironment', () => {
  const host = {
    PATH: '/usr/bin',
    HOME: '/home/dev',
    TERM_PROGRAM: 'iTerm.app',
    CLAUDE_CONFIG_DIR: '/inherited/config',
    CLAUDECODE: '1',
    ELECTRON_RUN_AS_NODE: '1',
  };

  it('is the sanitized host environment with VS Code terminal keys and the overlay applied last', () => {
    const env = strictTerminalEnvironment(
      host,
      { CLAUDE_CONFIG_DIR: '/accounts/work', CLAUDECODE: null },
      'linux',
      '1.148.0',
    );
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/dev',
      TERM_PROGRAM: 'vscode',
      TERM_PROGRAM_VERSION: '1.148.0',
      COLORTERM: 'truecolor',
      CLAUDE_CONFIG_DIR: '/accounts/work',
    });
  });

  it('removes an inherited CLAUDE_CONFIG_DIR for the default account', () => {
    const env = strictTerminalEnvironment(host, { CLAUDE_CONFIG_DIR: null }, 'darwin', '1.94.0');
    expect(Object.hasOwn(env, 'CLAUDE_CONFIG_DIR')).toBe(false);
  });

  it('omits TERM_PROGRAM_VERSION without a version and lets explicit overlay values win', () => {
    const env = strictTerminalEnvironment(
      {},
      { COLORTERM: null, TERM_PROGRAM: 'custom' },
      'linux',
      '',
    );
    expect(env).toEqual({ TERM_PROGRAM: 'custom' });
  });
});

describe('strictEnvironmentReason', () => {
  it('keeps the default environment when the terminal uses the window account', () => {
    const reason = strictEnvironmentReason(
      { CLAUDE_CONFIG_DIR: '/accounts/work', CLAUDECODE: null },
      collection({ CLAUDE_CONFIG_DIR: '/accounts/work' }),
      'darwin',
    );
    expect(reason).toBeUndefined();
  });

  it('needs strictEnv for another account, the default account, or a window without account', () => {
    const work = collection({ CLAUDE_CONFIG_DIR: '/accounts/work' });
    expect(strictEnvironmentReason({ CLAUDE_CONFIG_DIR: '/accounts/other' }, work, 'linux')).toBe(
      'config-dir-differs',
    );
    expect(strictEnvironmentReason({ CLAUDE_CONFIG_DIR: null }, work, 'linux')).toBe(
      'config-dir-differs',
    );
    expect(
      strictEnvironmentReason({ CLAUDE_CONFIG_DIR: '/accounts/work' }, new Map(), 'linux'),
    ).toBe('config-dir-differs');
  });

  it('keeps the default environment for the default account in a window without account', () => {
    expect(
      strictEnvironmentReason({ CLAUDE_CONFIG_DIR: null }, new Map(), 'linux'),
    ).toBeUndefined();
  });

  it('has no opinion when the overlay does not mention CLAUDE_CONFIG_DIR', () => {
    const work = collection({ CLAUDE_CONFIG_DIR: '/accounts/work' });
    expect(strictEnvironmentReason({ CLAUDECODE: null }, work, 'linux')).toBeUndefined();
    expect(strictEnvironmentReason({}, work, 'linux')).toBeUndefined();
  });

  it('treats a non-replace mutator as unpredictable', () => {
    const appended = collection({
      CLAUDE_CONFIG_DIR: { value: '/accounts/work', replaces: false },
    });
    expect(
      strictEnvironmentReason({ CLAUDE_CONFIG_DIR: '/accounts/work' }, appended, 'linux'),
    ).toBe('config-dir-differs');
    const otherAppended = collection({ EXTRA: { value: '1', replaces: false } });
    expect(strictEnvironmentReason({ EXTRA: '1' }, otherAppended, 'linux')).toBe(
      'collection-conflict',
    );
  });

  it('detects other variables the window collection would change', () => {
    const window = collection({ CLAUDE_CONFIG_DIR: '/a', EXTRA: '1' });
    expect(strictEnvironmentReason({ CLAUDE_CONFIG_DIR: '/a', EXTRA: null }, window, 'linux')).toBe(
      'collection-conflict',
    );
    expect(strictEnvironmentReason({ EXTRA: '2' }, window, 'linux')).toBe('collection-conflict');
    expect(
      strictEnvironmentReason({ EXTRA: '1', UNRELATED: 'x' }, window, 'linux'),
    ).toBeUndefined();
  });

  it('reports the CLAUDE_CONFIG_DIR difference first, whatever the overlay order', () => {
    const window = collection({ CLAUDE_CONFIG_DIR: '/a', EXTRA: '1' });
    expect(strictEnvironmentReason({ EXTRA: null, CLAUDE_CONFIG_DIR: '/b' }, window, 'linux')).toBe(
      'config-dir-differs',
    );
  });

  it('compares names case-insensitively on Windows only', () => {
    const window = collection({ claude_config_dir: 'C:\\accounts\\work' });
    expect(
      strictEnvironmentReason({ CLAUDE_CONFIG_DIR: 'C:\\accounts\\work' }, window, 'win32'),
    ).toBeUndefined();
    expect(
      strictEnvironmentReason({ CLAUDE_CONFIG_DIR: 'C:\\accounts\\other' }, window, 'win32'),
    ).toBe('config-dir-differs');
    const posix = collection({ claude_config_dir: '/accounts/work' });
    expect(strictEnvironmentReason({ CLAUDE_CONFIG_DIR: '/accounts/work' }, posix, 'linux')).toBe(
      'config-dir-differs',
    );
  });

  it('needs strictEnv when VS Code would resolve ${...} in a value', () => {
    const window = collection({ CLAUDE_CONFIG_DIR: '/accounts/${env:USER}' });
    expect(
      strictEnvironmentReason({ CLAUDE_CONFIG_DIR: '/accounts/${env:USER}' }, window, 'linux'),
    ).toBe('unresolved-value');
    expect(
      strictEnvironmentReason({ NOTE: '$HOME and {braces}' }, new Map(), 'linux'),
    ).toBeUndefined();
  });
});

describe('hasVariableSyntax', () => {
  it('finds "${" only', () => {
    expect(hasVariableSyntax('/a/${workspaceFolder}/b')).toBe(true);
    expect(hasVariableSyntax('/a/$workspaceFolder/{b}')).toBe(false);
  });
});
