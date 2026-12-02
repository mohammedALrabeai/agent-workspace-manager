import { describe, expect, it } from 'vitest';
import {
  CachedClaudeRuntime,
  PROBE_DIR_MODE,
} from '../../../../../src/adapters/claude/cli/runtime';
import type {
  ClaudeInstallation,
  DiscoveryOptions,
} from '../../../../../src/adapters/claude/types';
import { createPlatformAdapter, type PlatformId } from '../../../../../src/adapters/platforms';
import { AwmError } from '../../../../../src/core/errors';
import {
  MemoryExecutableFileSystem,
  memoryLogger,
  processResult,
  rejectedAwmError,
  ScriptedProcessRunner,
} from './support';

const HOMES = { linux: '/home/dev', darwin: '/Users/dev', win32: 'C:\\Users\\dev' } as const;

class RecordingDirectories {
  readonly created: Array<{ path: string; mode: number | undefined }> = [];
  failures = 0;

  async mkdirp(path: string, mode?: number): Promise<void> {
    if (this.failures > 0) {
      this.failures--;
      throw new AwmError('AWM-PERM-001', { details: { errno: 'EACCES' } });
    }
    this.created.push({ path, mode });
  }
}

function setup(platform: PlatformId = 'linux', initialOptions: DiscoveryOptions = {}) {
  let options = initialOptions;
  const versions: Record<string, string> = {
    '/opt/a/claude': '2.1.320',
    '/opt/b/claude': '2.1.334',
  };
  const runner = new ScriptedProcessRunner((spec) => {
    const version = versions[spec.executable];
    return processResult(
      version === undefined ? { stdout: 'nope' } : { stdout: `${version} (Claude Code)` },
    );
  });
  const directories = new RecordingDirectories();
  const { logger } = memoryLogger();
  const runtime = new CachedClaudeRuntime({
    discoveryOptions: () => options,
    platform: createPlatformAdapter({ platform, homeDir: HOMES[platform], env: {} }),
    runner,
    fileSystem: directories,
    hostEnv: { PATH: '' },
    logger,
    executableFileSystem: new MemoryExecutableFileSystem({
      '/opt/a/claude': {},
      '/opt/b/claude': {},
    }),
  });
  return {
    runtime,
    runner,
    directories,
    setOptions: (next: DiscoveryOptions) => {
      options = next;
    },
  };
}

describe('CachedClaudeRuntime', () => {
  it('places the probe folder under the data root with the platform path rules', () => {
    expect(setup('linux').runtime.probeDir()).toBe('/home/dev/.agent-workspace-manager/probe');
    expect(setup('win32').runtime.probeDir()).toBe(
      'C:\\Users\\dev\\.agent-workspace-manager\\probe',
    );
  });

  it('discovers on the first request, creates the probe folder (0700) and caches the result', async () => {
    const { runtime, runner, directories } = setup('linux', { configuredPath: '/opt/a/claude' });
    const first = await runtime.current();
    const second = await runtime.current();
    expect(second).toBe(first);
    expect(first.selected).toMatchObject({ path: '/opt/a/claude', source: 'setting' });
    expect(directories.created).toEqual([
      { path: '/home/dev/.agent-workspace-manager/probe', mode: PROBE_DIR_MODE },
    ]);
    expect(PROBE_DIR_MODE).toBe(0o700);
    expect(runner.specs).toHaveLength(1);
    expect(runner.specs[0]?.cwd).toBe('/home/dev/.agent-workspace-manager/probe');
    expect(runner.specs[0]?.env?.CLAUDE_CONFIG_DIR).toBe(
      '/home/dev/.agent-workspace-manager/probe',
    );
  });

  it('shares one discovery between concurrent first requests', async () => {
    const { runtime, runner } = setup('linux', { configuredPath: '/opt/a/claude' });
    const [a, b] = await Promise.all([runtime.current(), runtime.current()]);
    expect(a).toBe(b);
    expect(runner.specs).toHaveLength(1);
  });

  it('refresh re-reads the options, re-discovers and fires onDidChange', async () => {
    const { runtime, setOptions } = setup('linux', { configuredPath: '/opt/a/claude' });
    const events: ClaudeInstallation[] = [];
    runtime.onDidChange((installation) => events.push(installation));
    expect((await runtime.current()).selected?.path).toBe('/opt/a/claude');
    expect(events).toEqual([]);
    setOptions({ configuredPath: '/opt/b/claude' });
    const refreshed = await runtime.refresh();
    expect(refreshed.selected?.path).toBe('/opt/b/claude');
    expect(events).toEqual([refreshed]);
    expect(await runtime.current()).toBe(refreshed);
  });

  it('only the latest of overlapping refreshes fires', async () => {
    const { runtime, setOptions } = setup('linux', { configuredPath: '/opt/a/claude' });
    const events: ClaudeInstallation[] = [];
    runtime.onDidChange((installation) => events.push(installation));
    const older = runtime.refresh();
    setOptions({ configuredPath: '/opt/b/claude' });
    const newer = runtime.refresh();
    const [olderResult, newerResult] = await Promise.all([older, newer]);
    expect(olderResult.selected?.path).toBe('/opt/a/claude');
    expect(events).toEqual([newerResult]);
    expect(await runtime.current()).toBe(newerResult);
  });

  it('reports capabilities of the selected version, undefined without a selection', async () => {
    const withCli = setup('linux', { configuredPath: '/opt/a/claude' });
    expect(await withCli.runtime.capabilities()).toMatchObject({
      authSubcommands: true,
      safeAuthStatus: true,
      rtlPathsSafeOnWindows: false,
    });
    const without = setup('linux', { configuredPath: '/missing/claude' });
    expect(await without.runtime.capabilities()).toBeUndefined();
  });

  it('retries after a failed discovery instead of caching the failure', async () => {
    const { runtime, directories } = setup('linux', { configuredPath: '/opt/b/claude' });
    directories.failures = 1;
    expect((await rejectedAwmError(runtime.current())).code).toBe('AWM-PERM-001');
    await new Promise((resolve) => setImmediate(resolve));
    expect((await runtime.current()).selected?.path).toBe('/opt/b/claude');
  });

  it('a failed discovery that was already superseded does not clear the newer cached result', async () => {
    const { runtime, runner, directories } = setup('linux', { configuredPath: '/opt/b/claude' });
    directories.failures = 1;
    const failing = runtime.refresh();
    const succeeding = runtime.refresh();
    expect((await rejectedAwmError(failing)).code).toBe('AWM-PERM-001');
    const installation = await succeeding;
    await new Promise((resolve) => setImmediate(resolve));
    expect(await runtime.current()).toBe(installation);
    expect(runner.specs).toHaveLength(1);
  });

  it('does not fire after dispose', async () => {
    const { runtime } = setup('linux', { configuredPath: '/opt/a/claude' });
    const events: ClaudeInstallation[] = [];
    runtime.onDidChange((installation) => events.push(installation));
    runtime.dispose();
    await runtime.refresh();
    expect(events).toEqual([]);
  });

  it('defaults to process.env and a silent logger', async () => {
    const runner = new ScriptedProcessRunner(() =>
      processResult({ stdout: '2.1.334 (Claude Code)' }),
    );
    const runtime = new CachedClaudeRuntime({
      discoveryOptions: () => ({ configuredPath: '/opt/a/claude' }),
      platform: createPlatformAdapter({ platform: 'linux', homeDir: '/home/dev', env: {} }),
      runner,
      fileSystem: new RecordingDirectories(),
      // Memory file system: nothing on the real PATH is ever validated or run.
      executableFileSystem: new MemoryExecutableFileSystem({ '/opt/a/claude': {} }),
    });
    expect((await runtime.current()).selected?.version?.raw).toBe('2.1.334 (Claude Code)');
    expect(runner.specs.map((spec) => spec.executable)).toEqual(['/opt/a/claude']);
  });
});
