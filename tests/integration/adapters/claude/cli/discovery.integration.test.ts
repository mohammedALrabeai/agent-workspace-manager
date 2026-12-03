/**
 * Discovery and the cached runtime against fake Claude CLIs (real processes, real file system, temp dirs).
 * Well-known install locations outside the temp HOME are filtered out so a real Claude binary on the
 * machine (e.g. /opt/homebrew/bin/claude) is never probed by these tests.
 */
import { stat, symlink, writeFile, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  discoverClaude,
  type DiscoveryDeps,
} from '../../../../../src/adapters/claude/cli/discovery';
import { CachedClaudeRuntime } from '../../../../../src/adapters/claude/cli/runtime';
import type {
  ClaudeInstallation,
  DiscoveryOptions,
} from '../../../../../src/adapters/claude/types';
import { createPlatformAdapter, type PlatformAdapter } from '../../../../../src/adapters/platforms';
import { NULL_LOGGER } from '../../../../../src/core/logger';
import { NodeFileSystem } from '../../../../../src/infrastructure/fs';
import { NodeProcessRunner } from '../../../../../src/infrastructure/process';
import {
  createLauncher,
  fixtureLauncher,
  readInvocations,
  testHostEnv,
} from '../../../../fixtures/fake-claude/harness';
import { createTempDir, type TempDir } from '../../../../support/fakes';

const isWindows = process.platform === 'win32';
const posixOnly = isWindows ? it.skip : it;

let tmp: TempDir;
let home: string;
let probeDir: string;
let hostEnv: Record<string, string | undefined>;
let platform: PlatformAdapter;

beforeEach(async () => {
  tmp = await createTempDir('awm-claude-discovery-');
  home = join(tmp.path, 'home');
  probeDir = join(home, '.agent-workspace-manager', 'probe');
  await mkdir(probeDir, { recursive: true });
  hostEnv = testHostEnv(home, { CLAUDECODE: '1', CLAUDE_CONFIG_DIR: join(tmp.path, 'inherited') });
  const real = createPlatformAdapter({
    homeDir: home,
    env: { USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming') },
  });
  platform = {
    ...real,
    claudeInstallCandidates: () =>
      real.claudeInstallCandidates().filter((path) => path.startsWith(home)),
  };
});

afterEach(async () => {
  await tmp.cleanup();
});

function deps(): DiscoveryDeps {
  return {
    platform,
    runner: new NodeProcessRunner({ baseEnv: hostEnv }),
    probeDir,
    hostEnv,
    logger: NULL_LOGGER,
  };
}

function discover(options: DiscoveryOptions): Promise<ClaudeInstallation> {
  return discoverClaude({ env: { PATH: '' }, ...options }, deps());
}

describe('discoverClaude with fake CLIs', () => {
  it('finds a CLI on PATH, probes --version against the probe folder and selects it', async () => {
    const bin = join(tmp.path, 'bin');
    const launcher = await createLauncher(bin, { version: '2.1.330' });
    const installation = await discover({ env: { PATH: bin } });
    expect(installation.selectionReason).toBe('highest-version');
    expect(installation.selected).toMatchObject({ path: await realpath(launcher), source: 'path' });
    expect(installation.selected?.version).toEqual({
      major: 2,
      minor: 1,
      patch: 330,
      raw: '2.1.330 (Claude Code)',
    });
    const invocations = await readInvocations(probeDir);
    expect(invocations).toHaveLength(1);
    expect(invocations[0]?.argv).toEqual(['--version']);
    expect(invocations[0]?.configDir).toBe(probeDir);
    expect(invocations[0]?.claudeEnv).toEqual(['CLAUDE_CONFIG_DIR']);
    // Compared as physical paths (macOS resolves /var, Windows keeps 8.3 short names in process.cwd()).
    expect(await realpath(invocations[0]?.cwd ?? '')).toBe(await realpath(probeDir));
  });

  it('prefers the newest of PATH, a well-known install location and the official binary', async () => {
    const bin = join(tmp.path, 'bin');
    await createLauncher(bin, { version: '2.1.300' });
    // The fake launcher is a script: `claude` on POSIX, `claude.cmd` on Windows. The well-known location
    // of a `.cmd` launcher is npm's global folder (the native installer puts a claude.exe into .local\bin).
    const [installDir, installSource] = isWindows
      ? [join(home, 'AppData', 'Roaming', 'npm'), 'npm-global']
      : [join(home, '.local', 'bin'), 'native-installer'];
    const native = await createLauncher(installDir, { version: '2.1.332' });
    const official = await createLauncher(
      join(tmp.path, 'extension', 'resources', 'native-binary'),
      { version: '2.1.334' },
    );
    const installation = await discover({ env: { PATH: bin }, officialExtensionBinary: official });
    expect(installation.candidates.map((c) => [c.source, c.version?.raw])).toEqual([
      ['path', '2.1.300 (Claude Code)'],
      [installSource, '2.1.332 (Claude Code)'],
      ['official-extension', '2.1.334 (Claude Code)'],
    ]);
    expect(installation.selected?.path).toBe(await realpath(official));
    expect(await realpath(native)).toBe(installation.candidates[1]?.path);
  });

  it('selects the configured executable (the committed fixture launcher) over newer ones', async () => {
    const configured = await fixtureLauncher();
    const official = await createLauncher(join(tmp.path, 'ext'), { version: '2.2.0' });
    const installation = await discover({
      configuredPath: configured,
      officialExtensionBinary: official,
    });
    expect(installation.selectionReason).toBe('setting');
    expect(installation.selected).toMatchObject({
      source: 'setting',
      path: await realpath(configured),
    });
    expect(installation.selected?.version?.raw).toBe('2.1.334 (Claude Code)');
  });

  posixOnly(
    'reports a configured file without execute permission and selects nothing',
    async () => {
      const notExecutable = join(tmp.path, 'claude-not-executable');
      await writeFile(notExecutable, '#!/usr/bin/env node\n', { mode: 0o644 });
      const official = await createLauncher(join(tmp.path, 'ext'), { version: '2.1.334' });
      const installation = await discover({
        configuredPath: notExecutable,
        officialExtensionBinary: official,
      });
      expect(installation.selectionReason).toBe('none');
      expect(installation.candidates[0]).toEqual({
        path: notExecutable,
        source: 'setting',
        errorCode: 'AWM-CMP-001',
      });
      expect(installation.candidates[1]?.version?.raw).toBe('2.1.334 (Claude Code)');
    },
  );

  it('reports executables that do not identify as Claude Code, or crash, without selecting them', async () => {
    const garbage = await createLauncher(join(tmp.path, 'garbage'), { mode: 'garbage' });
    const crash = await createLauncher(join(tmp.path, 'crash'), { mode: 'crash' });
    const installation = await discover({
      configuredPath: garbage,
      officialExtensionBinary: crash,
    });
    expect(installation.candidates.map((c) => c.errorCode)).toEqual([
      'AWM-CMP-002',
      'AWM-PROC-003',
    ]);
    expect(installation.selected).toBeUndefined();
  });

  posixOnly('deduplicates a PATH symlink to the official binary by canonical path', async () => {
    const official = await createLauncher(join(tmp.path, 'ext'), { version: '2.1.334' });
    const bin = join(tmp.path, 'bin');
    await mkdir(bin, { recursive: true });
    await symlink(official, join(bin, 'claude'));
    const installation = await discover({ env: { PATH: bin }, officialExtensionBinary: official });
    expect(installation.candidates).toHaveLength(1);
    expect(installation.candidates[0]).toMatchObject({
      source: 'path',
      path: await realpath(official),
    });
    expect(await readInvocations(probeDir)).toHaveLength(1);
  });
});

describe('CachedClaudeRuntime with the real file system', () => {
  it('creates the probe folder with mode 0700, caches discovery and refreshes on demand', async () => {
    const dataHome = join(tmp.path, 'runtime-home');
    const realPlatform = createPlatformAdapter({ homeDir: dataHome, env: {} });
    const first = await createLauncher(join(tmp.path, 'first'), { version: '2.1.320' });
    const second = await createLauncher(join(tmp.path, 'second'), { version: '2.1.334' });
    let configuredPath = first;
    const runtime = new CachedClaudeRuntime({
      discoveryOptions: () => ({ configuredPath, env: { PATH: '' } }),
      platform: { ...realPlatform, claudeInstallCandidates: () => [] },
      runner: new NodeProcessRunner({ baseEnv: hostEnv }),
      fileSystem: new NodeFileSystem(),
      hostEnv,
      logger: NULL_LOGGER,
    });
    const events: ClaudeInstallation[] = [];
    runtime.onDidChange((installation) => events.push(installation));

    expect((await runtime.current()).selected?.version?.raw).toBe('2.1.320 (Claude Code)');
    const probe = runtime.probeDir();
    expect(probe).toBe(join(dataHome, '.agent-workspace-manager', 'probe'));
    if (process.platform !== 'win32') expect((await stat(probe)).mode & 0o777).toBe(0o700);
    expect(await runtime.capabilities()).toMatchObject({
      safeAuthStatus: true,
      loginExpiresAtField: true,
      rtlPathsSafeOnWindows: false,
    });
    await runtime.current();
    expect(await readInvocations(probe)).toHaveLength(1);

    configuredPath = second;
    const refreshed = await runtime.refresh();
    expect(refreshed.selected?.version?.raw).toBe('2.1.334 (Claude Code)');
    expect(events).toEqual([refreshed]);
    expect(await runtime.capabilities()).toMatchObject({ rtlPathsSafeOnWindows: true });
    runtime.dispose();
  });
});
