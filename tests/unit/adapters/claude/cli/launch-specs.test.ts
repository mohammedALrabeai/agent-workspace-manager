import { describe, expect, it } from 'vitest';
import {
  DefaultLaunchSpecBuilder,
  forkArgs,
  loginArgs,
  resumeArgs,
  TERMINAL_COLOR_IDS,
  terminalColorId,
  terminalName,
  type LaunchSpecBuilderDeps,
} from '../../../../../src/adapters/claude/cli/launch-specs';
import type { LoginMethod } from '../../../../../src/adapters/claude/types';
import { createPlatformAdapter, type PlatformId } from '../../../../../src/adapters/platforms';
import {
  ACCOUNT_COLORS,
  type AccountColor,
  type ConfigDirRef,
} from '../../../../../src/domain/account';
import { thrownAwmError } from './support';

const HOMES = { linux: '/home/dev', darwin: '/Users/dev', win32: 'C:\\Users\\dev' } as const;
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const DEFAULT: ConfigDirRef = { kind: 'default' };

interface Options {
  readonly platform?: PlatformId;
  readonly skipIdeAutoInstall?: boolean;
  /** An account colour, or any other string to exercise unknown values. */
  readonly color?: string;
  readonly hostEnv?: Record<string, string>;
}

function setup(options: Options = {}) {
  const platform = options.platform ?? 'darwin';
  const home = HOMES[platform];
  const sep = platform === 'win32' ? '\\' : '/';
  const accountA: ConfigDirRef = { kind: 'custom', path: `${home}${sep}.claude-clients${sep}a` };
  const accountB: ConfigDirRef = { kind: 'custom', path: `${home}${sep}.claude-clients${sep}b` };
  let skip = options.skipIdeAutoInstall ?? false;
  const deps: LaunchSpecBuilderDeps = {
    hostEnv: options.hostEnv ?? { CLAUDECODE: '1' },
    platform: createPlatformAdapter({ platform, homeDir: home, env: {} }),
    settings: () => ({ skipIdeAutoInstall: skip }),
    configDirPath: (account) =>
      account.kind === 'default' ? `${home}${sep}.claude` : account.path,
    colorOf: () => options.color as AccountColor | undefined,
  };
  return {
    builder: new DefaultLaunchSpecBuilder(deps),
    home,
    sep,
    accountA,
    accountB,
    exe: platform === 'win32' ? 'C:\\Tools\\claude.exe' : '/opt/claude/bin/claude',
    cwd: platform === 'win32' ? 'C:\\work\\project' : `${home}/work/project`,
    setSkip: (value: boolean) => {
      skip = value;
    },
  };
}

describe('DefaultLaunchSpecBuilder: common shape', () => {
  it('builds an interactive spec that runs the executable directly with the account overlay', () => {
    const { builder, accountA, exe, cwd } = setup({ color: 'blue' });
    const spec = builder.interactive(exe, accountA, 'Client A', cwd);
    expect(spec).toMatchObject({
      name: 'Claude Code · Client A',
      executable: exe,
      args: [],
      cwd,
      iconId: 'account',
      colorId: 'terminal.ansiBlue',
    });
    expect(spec.env.CLAUDE_CONFIG_DIR).toBe(accountA.kind === 'custom' ? accountA.path : '');
    expect(spec.env.CLAUDECODE).toBeNull();
    expect(spec.env.CLAUDE_CODE_SSE_PORT).toBeNull();
    expect(Object.isFrozen(spec)).toBe(true);
    expect(Object.isFrozen(spec.args)).toBe(true);
  });

  it('removes CLAUDE_CONFIG_DIR for the default account', () => {
    const { builder, exe, cwd } = setup();
    expect(builder.interactive(exe, DEFAULT, 'Personal', cwd).env.CLAUDE_CONFIG_DIR).toBeNull();
  });

  it('reads the skipIdeAutoInstall setting at every build', () => {
    const { builder, accountA, exe, cwd, setSkip } = setup();
    expect(
      Object.hasOwn(
        builder.interactive(exe, accountA, 'A', cwd).env,
        'CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL',
      ),
    ).toBe(false);
    setSkip(true);
    expect(builder.interactive(exe, accountA, 'A', cwd).env.CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL).toBe(
      '1',
    );
  });

  it('omits colorId without a colour or for unknown colours', () => {
    const none = setup();
    expect(
      Object.hasOwn(none.builder.interactive(none.exe, none.accountA, 'A', none.cwd), 'colorId'),
    ).toBe(false);
    const odd = setup({ color: 'chartreuse' });
    expect(
      Object.hasOwn(odd.builder.interactive(odd.exe, odd.accountA, 'A', odd.cwd), 'colorId'),
    ).toBe(false);
  });

  it.each([
    ['executable', 'claude', '/work'],
    ['executable', '', '/work'],
    ['cwd', '/opt/claude', 'relative/work'],
    ['cwd', '/opt/claude', '~/work'],
  ])('refuses a non-absolute %s', (field, exe, cwd) => {
    const { builder, accountA } = setup();
    const error = thrownAwmError(() => builder.interactive(exe, accountA, 'A', cwd));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ field, reason: 'not-absolute' });
  });

  it('refuses an unusable custom account path (AWM-CFG-002)', () => {
    const { builder, exe, cwd } = setup();
    expect(
      thrownAwmError(() => builder.interactive(exe, { kind: 'custom', path: '' }, 'A', cwd)).code,
    ).toBe('AWM-CFG-002');
  });
});

describe('DefaultLaunchSpecBuilder: commands', () => {
  it.each<[LoginMethod, readonly string[]]>([
    ['claudeai', ['auth', 'login']],
    ['console', ['auth', 'login', '--console']],
    ['sso', ['auth', 'login', '--sso']],
  ])('login with %s runs %j and drops the OAuth refresh variables', (method, args) => {
    const { builder, accountA, exe, cwd } = setup();
    const spec = builder.login(exe, accountA, 'Client A', method, cwd);
    expect(spec.args).toEqual(args);
    expect(spec.args).not.toContain('--email');
    expect(spec.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN).toBeNull();
    expect(spec.env.CLAUDE_CODE_OAUTH_SCOPES).toBeNull();
  });

  it('refuses unknown login methods', () => {
    const { builder, accountA, exe, cwd } = setup();
    expect(
      thrownAwmError(() => builder.login(exe, accountA, 'A', 'email' as LoginMethod, cwd)).details,
    ).toEqual({
      field: 'loginMethod',
      reason: 'unknown',
    });
  });

  it('resumes by validated, lower-cased session id', () => {
    const { builder, accountA, exe, cwd } = setup();
    expect(builder.resume(exe, accountA, 'A', SESSION.toUpperCase(), cwd).args).toEqual([
      '--resume',
      SESSION,
    ]);
  });

  it.each([
    '',
    'latest',
    '--dangerously-skip-permissions',
    `${SESSION}.jsonl`,
    `../${SESSION}`,
    `${SESSION} --fork-session`,
  ])('refuses the session id %j', (id) => {
    const { builder, accountA, exe, cwd } = setup();
    expect(thrownAwmError(() => builder.resume(exe, accountA, 'A', id, cwd)).details).toEqual({
      field: 'sessionId',
      reason: 'not-a-uuid',
    });
  });

  it('continues the latest session with --continue', () => {
    const { builder, accountA, exe, cwd } = setup();
    expect(builder.continueLatest(exe, accountA, 'A', cwd).args).toEqual(['--continue']);
  });

  it('exposes the argument builders', () => {
    expect(loginArgs('sso')).toEqual(['auth', 'login', '--sso']);
    expect(resumeArgs(SESSION)).toEqual(['--resume', SESSION]);
    expect(forkArgs('/x/y.jsonl')).toEqual(['--resume', '/x/y.jsonl', '--fork-session']);
  });
});

describe('DefaultLaunchSpecBuilder: fork from transcript', () => {
  it('runs --resume <transcript> --fork-session as the TARGET account', () => {
    const { builder, accountB, exe, cwd, home } = setup();
    const transcript = `${home}/.claude-clients/a/projects/-work-project/${SESSION}.jsonl`;
    const spec = builder.forkFromTranscript(exe, accountB, 'Client B', transcript, cwd);
    expect(spec.args).toEqual(['--resume', transcript, '--fork-session']);
    expect(spec.env.CLAUDE_CONFIG_DIR).toBe(accountB.kind === 'custom' ? accountB.path : '');
    expect(spec.name).toBe('Claude Code · Client B');
  });

  it('allows forking a default-account transcript into a custom account and vice versa', () => {
    const { builder, accountA, exe, cwd, home } = setup();
    expect(
      builder.forkFromTranscript(
        exe,
        accountA,
        'A',
        `${home}/.claude/projects/p/${SESSION}.jsonl`,
        cwd,
      ).args[2],
    ).toBe('--fork-session');
    expect(
      builder.forkFromTranscript(
        exe,
        DEFAULT,
        'Me',
        `${home}/.claude-clients/a/projects/p/${SESSION}.jsonl`,
        cwd,
      ).env.CLAUDE_CONFIG_DIR,
    ).toBeNull();
  });

  it.each([
    ['projects/p/s.jsonl', 'relative'],
    ['~/.claude-clients/a/projects/p/s.jsonl', 'relative'],
    ['', 'empty'],
    ['/Users/dev/.claude-clients/a/projects/p/s\0x.jsonl', 'nul-byte'],
    ['/Users/dev/.claude-clients/a/projects/p/s.json', 'not-jsonl'],
    ['/Users/dev/.claude-clients/a/projects/p/s.JSONL', 'not-jsonl'],
    ['/Users/dev/.claude-clients/a/projects/p/s.jsonl/', 'not-jsonl'],
    ['/Users/dev/.claude-clients/a/projects/p/.jsonl', 'not-jsonl'],
    ['/Users/dev/.claude-clients/a/projects/p/../../../b/projects/p/s.jsonl', 'not-normalized'],
    ['/Users/dev/.claude-clients/a/./projects/s.jsonl', 'not-normalized'],
  ])('refuses the transcript %j (%s)', (transcript, reason) => {
    const { builder, accountB, exe, cwd } = setup();
    const error = thrownAwmError(() =>
      builder.forkFromTranscript(exe, accountB, 'B', transcript, cwd),
    );
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ field: 'transcriptPath', reason });
  });

  it("refuses a transcript inside the target account's own config dir", () => {
    const { builder, accountB, exe, cwd, home } = setup();
    const own = `${home}/.claude-clients/b/projects/p/${SESSION}.jsonl`;
    expect(
      thrownAwmError(() => builder.forkFromTranscript(exe, accountB, 'B', own, cwd)).details,
    ).toEqual({
      field: 'transcriptPath',
      reason: 'inside-target-config-dir',
    });
  });

  it('compares case-insensitively on macOS and Windows but not on Linux', () => {
    const mac = setup({ platform: 'darwin' });
    const macOwn = `${mac.home}/.Claude-Clients/B/projects/p/${SESSION}.jsonl`;
    expect(
      thrownAwmError(() =>
        mac.builder.forkFromTranscript(mac.exe, mac.accountB, 'B', macOwn, mac.cwd),
      ).details.reason,
    ).toBe('inside-target-config-dir');
    const win = setup({ platform: 'win32' });
    const winOwn = `c:/users/dev/.claude-clients/B/projects/p/${SESSION}.jsonl`;
    expect(
      thrownAwmError(() =>
        win.builder.forkFromTranscript(win.exe, win.accountB, 'B', winOwn, win.cwd),
      ).details.reason,
    ).toBe('inside-target-config-dir');
    const linux = setup({ platform: 'linux' });
    const otherFolder = `${linux.home}/.claude-clients/B/projects/p/${SESSION}.jsonl`;
    expect(
      linux.builder.forkFromTranscript(linux.exe, linux.accountB, 'B', otherFolder, linux.cwd).args,
    ).toEqual(['--resume', otherFolder, '--fork-session']);
  });

  it('refuses a default-account transcript when forking into the default account', () => {
    const { builder, exe, cwd, home } = setup();
    expect(
      thrownAwmError(() =>
        builder.forkFromTranscript(
          exe,
          DEFAULT,
          'Me',
          `${home}/.claude/projects/p/${SESSION}.jsonl`,
          cwd,
        ),
      ).details.reason,
    ).toBe('inside-target-config-dir');
  });

  it('is segment-aware: a sibling folder sharing a prefix is not "inside"', () => {
    const { builder, accountB, exe, cwd, home } = setup();
    const sibling = `${home}/.claude-clients/b-archive/projects/p/${SESSION}.jsonl`;
    expect(builder.forkFromTranscript(exe, accountB, 'B', sibling, cwd).args[1]).toBe(sibling);
  });

  it('refuses when the target config dir cannot be resolved to an absolute path', () => {
    const { home, exe, cwd } = setup();
    const deps: LaunchSpecBuilderDeps = {
      hostEnv: {},
      platform: createPlatformAdapter({ platform: 'darwin', homeDir: home, env: {} }),
      settings: () => ({ skipIdeAutoInstall: false }),
      configDirPath: () => 'relative/target',
    };
    const unresolved = new DefaultLaunchSpecBuilder(deps);
    expect(
      thrownAwmError(() =>
        unresolved.forkFromTranscript(exe, DEFAULT, 'B', `${home}/x/${SESSION}.jsonl`, cwd),
      ).details,
    ).toEqual({
      field: 'targetConfigDir',
      reason: 'not-absolute',
    });
  });
});

describe('DefaultLaunchSpecBuilder: Windows batch launchers', () => {
  it('refuses cmd.exe metacharacters in arguments of a .cmd launcher (AWM-CMP-007)', () => {
    const { builder, accountB, cwd } = setup({ platform: 'win32' });
    const transcript = `C:\\Users\\Tom & Jerry\\.claude-clients\\a\\projects\\p\\${SESSION}.jsonl`;
    const error = thrownAwmError(() =>
      builder.forkFromTranscript(
        'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd',
        accountB,
        'B',
        transcript,
        cwd,
      ),
    );
    expect(error.code).toBe('AWM-CMP-007');
    expect(error.details).toMatchObject({ field: 'argument', index: 1, codePoint: 'U+0026' });
  });

  it('refuses a .cmd launcher whose own path has metacharacters', () => {
    const { builder, accountB, cwd } = setup({ platform: 'win32' });
    const error = thrownAwmError(() =>
      builder.interactive('C:\\100%\\claude.cmd', accountB, 'B', cwd),
    );
    expect(error.code).toBe('AWM-CMP-007');
    expect(error.details).toMatchObject({ field: 'executable', codePoint: 'U+0025' });
  });

  it('passes the same path to claude.exe (no cmd.exe involved)', () => {
    const { builder, accountB, cwd } = setup({ platform: 'win32' });
    const transcript = `C:\\Users\\Tom & Jerry\\.claude-clients\\a\\projects\\p\\${SESSION}.jsonl`;
    expect(
      builder.forkFromTranscript('C:\\Tools\\claude.exe', accountB, 'B', transcript, cwd).args[1],
    ).toBe(transcript);
  });
});

describe('terminal names and colours', () => {
  it('names terminals "Claude Code · <label>"', () => {
    expect(terminalName('Client A')).toBe('Claude Code · Client A');
    expect(terminalName('عميل أ')).toBe('Claude Code · عميل أ');
  });

  it('removes control and bidi-override characters and collapses whitespace', () => {
    expect(terminalName('Evil\u202Eabc\u0007\nlabel\t ')).toBe('Claude Code · Evil abc label');
  });

  it('cuts long labels and falls back to the product name when nothing is left', () => {
    expect(terminalName('x'.repeat(200))).toBe(`Claude Code · ${'x'.repeat(48)}`);
    expect(terminalName(' \u0000\u200F ')).toBe('Claude Code');
    expect(terminalName(undefined as unknown as string)).toBe('Claude Code');
  });

  it('maps every account colour to the design-system theme colour', () => {
    expect(Object.keys(TERMINAL_COLOR_IDS).sort()).toEqual([...ACCOUNT_COLORS].sort());
    expect(TERMINAL_COLOR_IDS).toEqual({
      blue: 'terminal.ansiBlue',
      green: 'terminal.ansiGreen',
      yellow: 'terminal.ansiYellow',
      orange: 'charts.orange',
      red: 'terminal.ansiRed',
      purple: 'charts.purple',
      magenta: 'terminal.ansiMagenta',
      cyan: 'terminal.ansiCyan',
      gray: 'disabledForeground',
    });
    expect(terminalColorId('red')).toBe('terminal.ansiRed');
    expect(terminalColorId('toString')).toBeUndefined();
    expect(terminalColorId(undefined)).toBeUndefined();
  });
});
