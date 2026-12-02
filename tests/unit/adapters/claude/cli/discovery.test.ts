import { describe, expect, it } from 'vitest';
import {
  discoverClaude,
  installSource,
  VERSION_PROBE_MAX_OUTPUT_BYTES,
  VERSION_PROBE_TIMEOUT_MS,
  type DiscoveryDeps,
} from '../../../../../src/adapters/claude/cli/discovery';
import type { DiscoveryOptions } from '../../../../../src/adapters/claude/types';
import { createPlatformAdapter, type PlatformId } from '../../../../../src/adapters/platforms';
import { AwmError } from '../../../../../src/core/errors';
import type { ExecutableFileSystem, ProcessSpec } from '../../../../../src/infrastructure/process';
import {
  loggedText,
  memoryLogger,
  MemoryExecutableFileSystem,
  processResult,
  rejectedAwmError,
  ScriptedProcessRunner,
  type MemoryEntry,
} from './support';

const HOME = { darwin: '/Users/dev', linux: '/home/dev', win32: 'C:\\Users\\dev' } as const;
const PROBE = {
  darwin: '/Users/dev/.agent-workspace-manager/probe',
  linux: '/home/dev/.agent-workspace-manager/probe',
  win32: 'C:\\Users\\dev\\.agent-workspace-manager\\probe',
} as const;

interface Scenario {
  readonly platform?: PlatformId;
  readonly files?: Readonly<Record<string, MemoryEntry>>;
  /** executable path -> version reported by `--version` (or a full ProcessResult override). */
  readonly versions?: Readonly<Record<string, string>>;
  readonly runner?: ScriptedProcessRunner;
  readonly hostEnv?: Readonly<Record<string, string | undefined>>;
  readonly executableFileSystem?: ExecutableFileSystem;
  readonly probeDir?: string;
}

function setup(scenario: Scenario = {}) {
  const platform = scenario.platform ?? 'darwin';
  const adapter = createPlatformAdapter({
    platform,
    homeDir: HOME[platform],
    env:
      platform === 'win32'
        ? { USERPROFILE: HOME.win32, APPDATA: 'C:\\Users\\dev\\AppData\\Roaming' }
        : {},
  });
  const versions = scenario.versions ?? {};
  const runner =
    scenario.runner ??
    new ScriptedProcessRunner((spec) => {
      const version = versions[spec.executable];
      return version === undefined
        ? processResult({ exitCode: 0, stdout: 'not claude\n' })
        : processResult({ exitCode: 0, stdout: `${version} (Claude Code)\n` });
    });
  const { logger, sink } = memoryLogger();
  const fileSystem =
    scenario.executableFileSystem ??
    new MemoryExecutableFileSystem(scenario.files ?? {}, platform !== 'linux');
  const deps: DiscoveryDeps = {
    platform: adapter,
    runner,
    probeDir: scenario.probeDir ?? PROBE[platform],
    hostEnv: scenario.hostEnv ?? { PATH: '' },
    logger,
    executableFileSystem: fileSystem,
  };
  return {
    deps,
    runner,
    sink,
    discover: (options: DiscoveryOptions = {}) => discoverClaude(options, deps),
  };
}

describe('discoverClaude: automatic discovery', () => {
  it('reports no installation when nothing is found', async () => {
    const { discover, runner } = setup();
    expect(await discover()).toEqual({ candidates: [], selectionReason: 'none' });
    expect(runner.specs).toEqual([]);
  });

  it('lists PATH, install locations and the official binary in ADR-0013 order and selects the highest version', async () => {
    const { discover } = setup({
      hostEnv: { PATH: '/opt/tools/bin' },
      files: {
        '/opt/tools/bin/claude': {},
        '/Users/dev/.local/bin/claude': {},
        '/opt/homebrew/bin/claude': {},
        '/Users/dev/.npm-global/bin/claude': {},
        '/ext/anthropic.claude-code/resources/native-binary/claude': {},
      },
      versions: {
        '/opt/tools/bin/claude': '2.1.221',
        '/Users/dev/.local/bin/claude': '2.1.330',
        '/opt/homebrew/bin/claude': '2.1.334',
        '/Users/dev/.npm-global/bin/claude': '2.1.300',
        '/ext/anthropic.claude-code/resources/native-binary/claude': '2.1.334',
      },
    });
    const installation = await discover({
      officialExtensionBinary: '/ext/anthropic.claude-code/resources/native-binary/claude',
    });
    expect(installation.candidates.map((c) => [c.source, c.version?.raw])).toEqual([
      ['path', '2.1.221 (Claude Code)'],
      ['native-installer', '2.1.330 (Claude Code)'],
      ['homebrew', '2.1.334 (Claude Code)'],
      ['npm-global', '2.1.300 (Claude Code)'],
      ['official-extension', '2.1.334 (Claude Code)'],
    ]);
    // Ties keep discovery order: Homebrew (2.1.334) wins over the later official binary (2.1.334).
    expect(installation.selectionReason).toBe('highest-version');
    expect(installation.selected?.path).toBe('/opt/homebrew/bin/claude');
    expect(Object.isFrozen(installation)).toBe(true);
    expect(Object.isFrozen(installation.candidates)).toBe(true);
  });

  it('uses DiscoveryOptions.env for the PATH lookup when given', async () => {
    const { discover } = setup({
      hostEnv: { PATH: '/host/bin' },
      files: { '/host/bin/claude': {}, '/options/bin/claude': {} },
      versions: { '/host/bin/claude': '2.1.334', '/options/bin/claude': '2.1.320' },
    });
    const installation = await discover({ env: { PATH: '/options/bin' } });
    expect(installation.candidates.map((c) => c.path)).toEqual(['/options/bin/claude']);
  });

  it('ignores relative PATH entries (a workspace cannot plant an executable)', async () => {
    const { discover, runner } = setup({
      hostEnv: { PATH: '.:bin:' },
      files: { 'bin/claude': {}, './claude': {} },
    });
    expect((await discover()).candidates).toEqual([]);
    expect(runner.specs).toEqual([]);
  });

  it('skips missing well-known locations but reports broken ones', async () => {
    const { discover } = setup({
      files: {
        '/Users/dev/.local/bin/claude': { executable: false },
        '/opt/homebrew/bin/claude': { kind: 'directory' },
      },
    });
    const installation = await discover();
    expect(installation.candidates).toEqual([
      {
        path: '/Users/dev/.local/bin/claude',
        source: 'native-installer',
        errorCode: 'AWM-CMP-001',
      },
      { path: '/opt/homebrew/bin/claude', source: 'homebrew', errorCode: 'AWM-CMP-001' },
    ]);
    expect(installation.selectionReason).toBe('none');
  });

  it('treats blank options as absent', async () => {
    const { discover } = setup({
      files: { '/opt/homebrew/bin/claude': {} },
      versions: { '/opt/homebrew/bin/claude': '2.1.334' },
    });
    const installation = await discover({ configuredPath: '   ', officialExtensionBinary: '' });
    expect(installation.selectionReason).toBe('highest-version');
    expect(installation.candidates).toHaveLength(1);
  });

  it('keeps going when the PATH lookup itself fails', async () => {
    const failing: ExecutableFileSystem = {
      realpath: async (path) => {
        if (path.startsWith('/broken/')) throw new Error('not an errno failure');
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      },
      stat: async () => ({ isFile: () => true }),
      access: async () => undefined,
    };
    const { discover, sink } = setup({
      hostEnv: { PATH: '/broken/bin' },
      executableFileSystem: failing,
    });
    expect((await discover()).candidates).toEqual([]);
    expect(loggedText(sink)).toContain('PATH lookup for the Claude CLI failed');
  });
});

describe('discoverClaude: the setting', () => {
  const files = { '/custom/claude': {}, '/opt/homebrew/bin/claude': {} };
  const versions = { '/custom/claude': '2.1.320', '/opt/homebrew/bin/claude': '2.1.334' };

  it('selects a valid setting even when another candidate is newer', async () => {
    const { discover } = setup({ files, versions });
    const installation = await discover({ configuredPath: '/custom/claude' });
    expect(installation.selectionReason).toBe('setting');
    expect(installation.selected).toMatchObject({ path: '/custom/claude', source: 'setting' });
    expect(installation.candidates.map((c) => c.source)).toEqual(['setting', 'homebrew']);
  });

  it.each([
    ['/missing/claude', 'AWM-CMP-001'],
    ['claude', 'AWM-VAL-001'],
    ['~/bin/claude', 'AWM-VAL-001'],
  ])(
    'reports an unusable setting %j with %s and selects NOTHING (no silent fallback)',
    async (configuredPath, code) => {
      const { discover } = setup({ files, versions });
      const installation = await discover({ configuredPath });
      expect(installation.selectionReason).toBe('none');
      expect(installation.selected).toBeUndefined();
      expect(installation.candidates[0]).toEqual({
        path: configuredPath,
        source: 'setting',
        errorCode: code,
      });
      // Other candidates are still listed for diagnostics.
      expect(installation.candidates[1]?.version?.raw).toBe('2.1.334 (Claude Code)');
    },
  );

  it('selects nothing when the configured executable is not Claude Code', async () => {
    const { discover } = setup({ files: { ...files, '/usr/bin/python3': {} }, versions });
    const installation = await discover({ configuredPath: '/usr/bin/python3' });
    expect(installation.selectionReason).toBe('none');
    expect(installation.candidates[0]).toMatchObject({
      source: 'setting',
      errorCode: 'AWM-CMP-002',
    });
  });

  it('trims the configured path', async () => {
    const { discover } = setup({ files, versions });
    expect((await discover({ configuredPath: '  /custom/claude ' })).selected?.path).toBe(
      '/custom/claude',
    );
  });
});

describe('discoverClaude: deduplication', () => {
  it('keeps the first candidate per canonical path', async () => {
    const { discover, runner } = setup({
      hostEnv: { PATH: '/usr/local/bin' },
      files: {
        '/usr/local/bin/claude': { canonical: '/Users/dev/.local/share/claude/versions/2.1.334' },
        '/Users/dev/.local/bin/claude': {
          canonical: '/Users/dev/.local/share/claude/versions/2.1.334',
        },
      },
      versions: { '/Users/dev/.local/share/claude/versions/2.1.334': '2.1.334' },
    });
    const installation = await discover({
      officialExtensionBinary: '/Users/dev/.local/bin/claude',
    });
    expect(installation.candidates).toHaveLength(1);
    expect(installation.candidates[0]).toMatchObject({
      source: 'path',
      path: '/Users/dev/.local/share/claude/versions/2.1.334',
    });
    expect(runner.specs).toHaveLength(1);
  });

  it('folds case where the platform does (macOS, Windows) but not on Linux', async () => {
    const darwin = setup({
      files: { '/a/Claude': { canonical: '/a/Claude' }, '/b/claude': { canonical: '/A/claude' } },
      versions: { '/a/Claude': '2.1.334', '/A/claude': '2.1.334' },
    });
    expect(
      (await darwin.discover({ configuredPath: '/a/Claude', officialExtensionBinary: '/b/claude' }))
        .candidates,
    ).toHaveLength(1);
    const linux = setup({
      platform: 'linux',
      files: { '/a/Claude': {}, '/A/claude': {} },
      versions: { '/a/Claude': '2.1.334', '/A/claude': '2.1.334' },
    });
    expect(
      (await linux.discover({ configuredPath: '/a/Claude', officialExtensionBinary: '/A/claude' }))
        .candidates,
    ).toHaveLength(2);
  });
});

describe('discoverClaude: version probe', () => {
  it('probes with --version in the probe folder, scrubbed environment, 15 s timeout (kill allowed), 64 KiB cap', async () => {
    const { discover, runner } = setup({
      hostEnv: { PATH: '', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/real/account' },
      files: { '/opt/homebrew/bin/claude': {} },
      versions: { '/opt/homebrew/bin/claude': '2.1.334' },
    });
    await discover();
    const spec = runner.specs[0] as ProcessSpec;
    expect(spec).toMatchObject({
      executable: '/opt/homebrew/bin/claude',
      args: ['--version'],
      cwd: PROBE.darwin,
      envMode: 'inherit',
      timeoutMs: VERSION_PROBE_TIMEOUT_MS,
      maxOutputBytes: VERSION_PROBE_MAX_OUTPUT_BYTES,
    });
    expect(VERSION_PROBE_TIMEOUT_MS).toBe(15_000);
    expect(VERSION_PROBE_MAX_OUTPUT_BYTES).toBe(64 * 1024);
    expect(spec.onTimeout).toBeUndefined();
    expect(spec.env?.CLAUDE_CONFIG_DIR).toBe(PROBE.darwin);
    expect(Object.hasOwn(spec.env ?? {}, 'CLAUDECODE')).toBe(true);
    expect(spec.env?.CLAUDECODE).toBeUndefined();
  });

  it.each([
    [processResult({ timedOut: true, exitCode: null, signal: 'SIGTERM' }), 'AWM-PROC-002'],
    [processResult({ exitCode: 1, stdout: '2.1.334 (Claude Code)\n' }), 'AWM-PROC-003'],
    [processResult({ exitCode: null, signal: 'SIGKILL' }), 'AWM-PROC-003'],
    [processResult({ exitCode: 0, stdout: 'claude 2.1.334\n' }), 'AWM-CMP-002'],
  ])('maps probe result %# to %s', async (result, code) => {
    const runner = new ScriptedProcessRunner(() => result);
    const { discover } = setup({ runner, files: { '/opt/homebrew/bin/claude': {} } });
    const installation = await discover();
    expect(installation.candidates[0]?.errorCode).toBe(code);
    expect(installation.candidates[0]?.version).toBeUndefined();
    expect(installation.selectionReason).toBe('none');
  });

  it.each([
    [new AwmError('AWM-PROC-001', { details: { errno: 'EACCES' } }), 'AWM-PROC-001'],
    [new AwmError('AWM-VAL-001', { details: { reason: 'cmd-metacharacter' } }), 'AWM-CMP-007'],
    [new AwmError('AWM-VAL-001', { details: { reason: 'not-absolute' } }), 'AWM-VAL-001'],
    [new Error('spawn exploded'), 'AWM-INT-001'],
  ])('maps a probe start failure (%#) to %s', async (failure, code) => {
    const runner = new ScriptedProcessRunner(() => {
      throw failure;
    });
    const { discover } = setup({ runner, files: { '/opt/homebrew/bin/claude': {} } });
    expect((await discover()).candidates[0]?.errorCode).toBe(code);
  });

  it('probes candidates concurrently and keeps their order', async () => {
    let active = 0;
    let maxActive = 0;
    const runner = new ScriptedProcessRunner(async (spec) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) =>
        setTimeout(resolve, spec.executable.includes('homebrew') ? 20 : 1),
      );
      active--;
      return processResult({ stdout: '2.1.334 (Claude Code)' });
    });
    const { discover } = setup({
      runner,
      files: { '/Users/dev/.local/bin/claude': {}, '/opt/homebrew/bin/claude': {} },
    });
    const installation = await discover();
    expect(maxActive).toBe(2);
    expect(installation.candidates.map((c) => c.source)).toEqual(['native-installer', 'homebrew']);
  });

  it('rejects an unusable probe folder (AWM-VAL-001) before probing anything', async () => {
    const { discover, runner } = setup({
      probeDir: 'relative/probe',
      files: { '/opt/homebrew/bin/claude': {} },
    });
    const error = await rejectedAwmError(discover());
    expect(error.code).toBe('AWM-VAL-001');
    expect(runner.specs).toEqual([]);
  });

  it('logs a summary without paths', async () => {
    const { discover, sink } = setup({
      files: { '/opt/homebrew/bin/claude': {} },
      versions: { '/opt/homebrew/bin/claude': '2.1.334' },
    });
    await discover();
    const text = loggedText(sink);
    expect(text).toContain('selectionReason=highest-version');
    expect(text).toContain('selectedSource=homebrew');
    expect(text).toContain('selectedVersion=2.1.334 (Claude Code)');
    expect(text).not.toContain('/opt/homebrew');
  });
});

describe('discoverClaude: Windows', () => {
  it('finds claude.exe on PATH, the native installer and the npm shim', async () => {
    const { discover } = setup({
      platform: 'win32',
      hostEnv: { Path: 'C:\\Tools;relative\\bin' },
      files: {
        'C:\\Tools\\claude.exe': {},
        'C:\\Users\\dev\\.local\\bin\\claude.exe': {},
        'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd': {},
      },
      versions: {
        'C:\\Tools\\claude.exe': '2.1.330',
        'C:\\Users\\dev\\.local\\bin\\claude.exe': '2.1.334',
        'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd': '2.1.334',
      },
    });
    const installation = await discover();
    expect(installation.candidates.map((c) => [c.source, c.path])).toEqual([
      ['path', 'C:\\Tools\\claude.exe'],
      ['native-installer', 'C:\\Users\\dev\\.local\\bin\\claude.exe'],
      ['npm-global', 'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd'],
    ]);
    expect(installation.selected?.source).toBe('native-installer');
  });

  it('reports a .cmd shim the runner refuses to start through cmd.exe as AWM-CMP-007', async () => {
    const runner = new ScriptedProcessRunner(() => {
      throw new AwmError('AWM-VAL-001', {
        details: { field: 'executable', reason: 'cmd-metacharacter', codePoint: 'U+0026' },
      });
    });
    const { discover } = setup({
      platform: 'win32',
      runner,
      files: { 'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd': {} },
    });
    expect((await discover()).candidates[0]).toMatchObject({
      source: 'npm-global',
      errorCode: 'AWM-CMP-007',
    });
  });

  it('refuses non-launchable extensions for the setting', async () => {
    const { discover } = setup({ platform: 'win32', files: { 'C:\\Tools\\claude.ps1': {} } });
    const installation = await discover({ configuredPath: 'C:\\Tools\\claude.ps1' });
    expect(installation.candidates[0]).toEqual({
      path: 'C:\\Tools\\claude.ps1',
      source: 'setting',
      errorCode: 'AWM-CMP-001',
    });
  });
});

describe('installSource', () => {
  it.each<[string, PlatformId, string]>([
    ['/Users/dev/.local/bin/claude', 'darwin', 'native-installer'],
    ['/Users/dev/.claude/local/claude', 'darwin', 'legacy-local'],
    ['/opt/homebrew/bin/claude', 'darwin', 'homebrew'],
    ['/usr/local/bin/claude', 'darwin', 'homebrew'],
    ['/Users/dev/.npm-global/bin/claude', 'darwin', 'npm-global'],
    ['/home/dev/.local/bin/claude', 'linux', 'native-installer'],
    ['/home/dev/.claude/local/claude', 'linux', 'legacy-local'],
    ['/home/dev/.npm-global/bin/claude', 'linux', 'npm-global'],
    ['/home/linuxbrew/.linuxbrew/bin/claude', 'linux', 'homebrew'],
    ['/usr/bin/claude', 'linux', 'system'],
    ['/usr/local/bin/claude', 'linux', 'system'],
    ['C:\\Users\\dev\\.local\\bin\\claude.exe', 'win32', 'native-installer'],
    ['C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd', 'win32', 'npm-global'],
    ['C:\\Program Files\\Claude\\claude.exe', 'win32', 'system'],
  ])('%s (%s) -> %s', (path, platform, source) => {
    expect(installSource(path, platform)).toBe(source);
  });

  it('classifies every candidate the platform adapters list', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const adapter = createPlatformAdapter({ platform, homeDir: HOME[platform], env: {} });
      const sources = adapter
        .claudeInstallCandidates()
        .map((path) => installSource(path, platform));
      expect(sources.length).toBeGreaterThan(0);
      expect(sources[0]).toBe('native-installer');
    }
  });
});
