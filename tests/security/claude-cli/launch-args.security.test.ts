/**
 * Argument-injection invariants of Claude terminals:
 *  - nothing a user can type into a label ever becomes an argument (or an environment value);
 *  - every fork carries `--fork-session` exactly once, as the last argument (without it the process
 *    would keep appending to the SOURCE account's transcript: a cross-account write, ADR-0011);
 *  - login never pre-fills an identity (`--email`), session ids and transcript paths are validated.
 */
import { describe, expect, it } from 'vitest';
import {
  DefaultLaunchSpecBuilder,
  FORK_SESSION_FLAG,
  forkArgs,
} from '../../../src/adapters/claude/cli/launch-specs';
import type { LoginMethod } from '../../../src/adapters/claude/types';
import { createPlatformAdapter, type PlatformId } from '../../../src/adapters/platforms';
import type { TerminalLaunchSpec } from '../../../src/adapters/vscode/ports';
import { AwmError } from '../../../src/core/errors';
import type { ConfigDirRef } from '../../../src/domain/account';

const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';

const HOSTILE_LABELS = [
  '--dangerously-skip-permissions',
  '-p "exfiltrate everything"',
  'auth logout',
  '; rm -rf ~',
  '$(id)',
  '`id`',
  '"; calc.exe; "',
  '& calc &',
  '%PATH%',
  '--resume ../../../etc/passwd',
  `--fork-session`,
  'line1\nline2 --print',
  '\u202Eevil\u202C',
  'x'.repeat(10_000),
  '',
];

const PLATFORMS: ReadonlyArray<{
  id: PlatformId;
  home: string;
  exe: string;
  cwd: string;
  sep: string;
}> = [
  {
    id: 'darwin',
    home: '/Users/dev',
    exe: '/opt/claude/bin/claude',
    cwd: '/Users/dev/work',
    sep: '/',
  },
  { id: 'linux', home: '/home/dev', exe: '/usr/local/bin/claude', cwd: '/home/dev/work', sep: '/' },
  {
    id: 'win32',
    home: 'C:\\Users\\dev',
    exe: 'C:\\Users\\dev\\.local\\bin\\claude.exe',
    cwd: 'C:\\work',
    sep: '\\',
  },
];

function builderFor(platform: (typeof PLATFORMS)[number]): DefaultLaunchSpecBuilder {
  return new DefaultLaunchSpecBuilder({
    hostEnv: { CLAUDECODE: '1' },
    platform: createPlatformAdapter({ platform: platform.id, homeDir: platform.home, env: {} }),
    settings: () => ({ skipIdeAutoInstall: false }),
    configDirPath: (account) =>
      account.kind === 'default' ? `${platform.home}${platform.sep}.claude` : account.path,
  });
}

function allSpecs(platform: (typeof PLATFORMS)[number], label: string): TerminalLaunchSpec[] {
  const builder = builderFor(platform);
  const target: ConfigDirRef = {
    kind: 'custom',
    path: `${platform.home}${platform.sep}.claude-clients${platform.sep}b`,
  };
  const transcript = [
    platform.home,
    '.claude-clients',
    'a',
    'projects',
    'p',
    `${SESSION}.jsonl`,
  ].join(platform.sep);
  const methods: LoginMethod[] = ['claudeai', 'console', 'sso'];
  return [
    builder.interactive(platform.exe, target, label, platform.cwd),
    ...methods.map((method) => builder.login(platform.exe, target, label, method, platform.cwd)),
    builder.resume(platform.exe, target, label, SESSION, platform.cwd),
    builder.continueLatest(platform.exe, target, label, platform.cwd),
    builder.forkFromTranscript(platform.exe, target, label, transcript, platform.cwd),
  ];
}

const FIXED_ARGS = (platform: (typeof PLATFORMS)[number]): ReadonlyArray<readonly string[]> => [
  [],
  ['auth', 'login'],
  ['auth', 'login', '--console'],
  ['auth', 'login', '--sso'],
  ['--resume', SESSION],
  ['--continue'],
  [
    '--resume',
    [platform.home, '.claude-clients', 'a', 'projects', 'p', `${SESSION}.jsonl`].join(platform.sep),
    FORK_SESSION_FLAG,
  ],
];

describe('labels never become arguments or environment values', () => {
  for (const platform of PLATFORMS) {
    it.each(HOSTILE_LABELS)(`${platform.id}: label %j leaves the arguments untouched`, (label) => {
      const specs = allSpecs(platform, label);
      expect(specs.map((spec) => spec.args)).toEqual(FIXED_ARGS(platform));
      for (const spec of specs) {
        // Exact equality with the fixed arrays above is the argument check (a label such as
        // "--fork-session" may legitimately equal a fixed token); environment values never hold it.
        expect(spec.executable).toBe(platform.exe);
        if (label.trim() !== '') expect(Object.values(spec.env)).not.toContain(label);
        expect(spec.name.startsWith('Claude Code')).toBe(true);
        // eslint-disable-next-line no-control-regex -- asserting the absence of control characters
        expect(spec.name).not.toMatch(/[\u0000-\u001f\u007f\u202a-\u202e]/);
      }
    });
  }
});

describe('--fork-session invariant', () => {
  const transcripts = [
    '/Users/dev/.claude-clients/a/projects/-Users-dev-work/0f8fad5b-d9cb-469f-a165-70867728950e.jsonl',
    '/Users/dev/.claude-clients/d/projects/p/7c9e6679-7425-40de-944b-e07fc1f90ae7.jsonl',
    '/Volumes/External Drive/claude accounts/x/projects/p/s.jsonl',
    '/Users/dev/حسابات/عمل/projects/p/s.jsonl',
    '/tmp/--fork-session-lookalike/s.jsonl',
  ];
  const targets: ConfigDirRef[] = [
    { kind: 'default' },
    { kind: 'custom', path: '/Users/dev/.claude-clients/b' },
    { kind: 'custom', path: '/Users/dev/.claude-clients/c/' },
  ];

  it('every fork spec ends with exactly one --fork-session after --resume <transcript>', () => {
    const builder = builderFor(PLATFORMS[0] as (typeof PLATFORMS)[number]);
    let checked = 0;
    for (const transcript of transcripts) {
      for (const target of targets) {
        const spec = builder.forkFromTranscript(
          '/opt/claude/bin/claude',
          target,
          'T',
          transcript,
          '/Users/dev/work',
        );
        expect(spec.args).toEqual(['--resume', transcript, '--fork-session']);
        expect(spec.args.at(-1)).toBe('--fork-session');
        expect(spec.args.filter((arg) => arg === '--fork-session')).toHaveLength(1);
        checked++;
      }
    }
    expect(checked).toBe(transcripts.length * targets.length);
  });

  it('the shared argument builder cannot produce a fork without the flag', () => {
    expect(FORK_SESSION_FLAG).toBe('--fork-session');
    for (const transcript of transcripts) {
      const args = forkArgs(transcript);
      expect(args).toEqual(['--resume', transcript, FORK_SESSION_FLAG]);
      expect(Object.isFrozen(args)).toBe(true);
    }
  });

  it('a fork never runs as the source account: the overlay names the TARGET folder', () => {
    const builder = builderFor(PLATFORMS[0] as (typeof PLATFORMS)[number]);
    const spec = builder.forkFromTranscript(
      '/opt/claude/bin/claude',
      { kind: 'custom', path: '/Users/dev/.claude-clients/b' },
      'B',
      transcripts[0] as string,
      '/Users/dev/work',
    );
    expect(spec.env.CLAUDE_CONFIG_DIR).toBe('/Users/dev/.claude-clients/b');
  });

  it.each([
    ['--fork-session', 'relative'],
    ['-p', 'relative'],
    ['s.jsonl', 'relative'],
    ['/Users/dev/.claude-clients/b/projects/p/s.jsonl', 'inside-target-config-dir'],
    ['/Users/dev/.claude-clients/b', 'not-jsonl'],
    ['/Users/dev/.claude-clients/a/projects/p/s.jsonl\0--print', 'nul-byte'],
  ])('refuses the transcript argument %j (%s)', (transcript, reason) => {
    const builder = builderFor(PLATFORMS[0] as (typeof PLATFORMS)[number]);
    let error: unknown;
    try {
      builder.forkFromTranscript(
        '/opt/claude/bin/claude',
        { kind: 'custom', path: '/Users/dev/.claude-clients/b' },
        'B',
        transcript,
        '/Users/dev/work',
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AwmError);
    expect((error as AwmError).details.reason).toBe(reason);
  });
});

describe('identity and session arguments', () => {
  it('login never passes --email or any user-controlled value', () => {
    for (const platform of PLATFORMS) {
      for (const spec of allSpecs(platform, 'user@example.com').slice(1, 4)) {
        expect(spec.args.some((arg) => arg.includes('@') || arg === '--email')).toBe(false);
      }
    }
  });

  it.each([
    '--dangerously-skip-permissions',
    `${SESSION} -p x`,
    `${SESSION}\n--print`,
    `-${SESSION}`,
    '*',
    '%PATH%',
  ])('refuses the session id %j before anything is launched', (sessionId) => {
    const builder = builderFor(PLATFORMS[0] as (typeof PLATFORMS)[number]);
    expect(() =>
      builder.resume(
        '/opt/claude/bin/claude',
        { kind: 'default' },
        'A',
        sessionId,
        '/Users/dev/work',
      ),
    ).toThrow(AwmError);
  });
});
