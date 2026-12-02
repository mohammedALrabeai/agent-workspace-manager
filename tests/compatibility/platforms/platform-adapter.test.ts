/**
 * PlatformAdapter behaviour for macOS, Windows and Linux, simulated on any host (no real I/O: the
 * Windows symlink probe and its file system are fakes).
 */
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createPlatformAdapter,
  isFullyQualifiedPath,
  probeDirectorySymlinks,
  toPlatformId,
  type LinkProbeFileSystem,
  type PlatformAdapter,
  type PlatformAdapterOptions,
  type PlatformId,
} from '../../../src/adapters/platforms';
import { createLogger, MemoryLogSink } from '../../../src/core/logger';
import { HOMES, errnoError, fakeStat, identityRealpath, thrownBy } from './fakes';

const PLATFORMS = ['darwin', 'linux', 'win32'] as const;

function adapterFor(
  id: PlatformId,
  overrides: Partial<PlatformAdapterOptions> = {},
): PlatformAdapter {
  return createPlatformAdapter({
    platform: id,
    arch: 'arm64',
    release: '1.0-test',
    homeDir: HOMES[id],
    env: {},
    realpath: identityRealpath(),
    stat: fakeStat([]),
    probeDirectorySymlinks: vi.fn(async () => true),
    ...overrides,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('platform identity', () => {
  it('exposes the simulated platform to the adapter and its path service', () => {
    const adapter = adapterFor('win32');
    expect(adapter.info).toEqual({ id: 'win32', arch: 'arm64', release: '1.0-test' });
    expect(adapter.paths.platform).toBe(adapter.info);
    expect(Object.isFrozen(adapter.info)).toBe(true);
  });

  it('defaults to the host platform, architecture and release', () => {
    const adapter = createPlatformAdapter({ homeDir: HOMES[toPlatformId(process.platform)] });
    expect(adapter.info).toEqual({ id: process.platform, arch: os.arch(), release: os.release() });
  });

  it.each(PLATFORMS)('accepts the supported platform %s', (id) => {
    expect(toPlatformId(id)).toBe(id);
  });

  it.each(['freebsd', 'openbsd', 'aix', 'sunos', 'android'])(
    'rejects the unsupported platform %s with AWM-CMP-006',
    (value) => {
      expect(thrownBy(() => toPlatformId(value))).toMatchObject({
        code: 'AWM-CMP-006',
        details: { platform: value },
      });
    },
  );
});

describe('Claude Code executables', () => {
  it.each([
    ['darwin', ['claude']],
    ['linux', ['claude']],
    ['win32', ['claude.exe', 'claude.cmd']],
  ] as const)('%s looks for %j', (id, names) => {
    const found = adapterFor(id).claudeExecutableNames();
    expect(found).toEqual(names);
    expect(Object.isFrozen(found)).toBe(true);
  });

  it('lists macOS install locations in priority order', () => {
    expect(adapterFor('darwin').claudeInstallCandidates()).toEqual([
      '/Users/Tester/.local/bin/claude',
      '/Users/Tester/.claude/local/claude',
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
      '/Users/Tester/.npm-global/bin/claude',
    ]);
  });

  it('lists Linux install locations in priority order', () => {
    expect(adapterFor('linux').claudeInstallCandidates()).toEqual([
      '/home/tester/.local/bin/claude',
      '/home/tester/.claude/local/claude',
      '/home/tester/.npm-global/bin/claude',
      '/usr/bin/claude',
      '/usr/local/bin/claude',
    ]);
  });

  it('lists Windows install locations from %USERPROFILE% and %APPDATA% (any key case)', () => {
    const adapter = adapterFor('win32', {
      env: { UserProfile: 'D:\\Profiles\\Tester', appdata: 'E:\\Roaming' },
    });
    expect(adapter.claudeInstallCandidates()).toEqual([
      'D:\\Profiles\\Tester\\.local\\bin\\claude.exe',
      'E:\\Roaming\\npm\\claude.cmd',
    ]);
  });

  it.each([
    {},
    { USERPROFILE: 'relative\\profile', APPDATA: '' },
    { USERPROFILE: undefined, APPDATA: 'C:\\bad\0dir' },
    { USERPROFILE: '\\rooted', APPDATA: 'C:roaming' },
  ])('falls back to the home folder for unusable Windows variables %j', (env) => {
    expect(adapterFor('win32', { env }).claudeInstallCandidates()).toEqual([
      'C:\\Users\\Tester\\.local\\bin\\claude.exe',
      'C:\\Users\\Tester\\AppData\\Roaming\\npm\\claude.cmd',
    ]);
  });

  it('reads %USERPROFILE% and %APPDATA% from the process environment by default', () => {
    vi.stubEnv('USERPROFILE', 'F:\\Stubbed');
    vi.stubEnv('APPDATA', 'F:\\Stubbed\\Roaming');
    const adapter = createPlatformAdapter({ platform: 'win32', homeDir: HOMES.win32 });
    expect(adapter.claudeInstallCandidates()).toEqual([
      'F:\\Stubbed\\.local\\bin\\claude.exe',
      'F:\\Stubbed\\Roaming\\npm\\claude.cmd',
    ]);
  });

  it.each(PLATFORMS)('lists only fully qualified, distinct paths (%s)', (id) => {
    const candidates = adapterFor(id).claudeInstallCandidates();
    expect(candidates.every((candidate) => isFullyQualifiedPath(id, candidate))).toBe(true);
    expect(new Set(candidates).size).toBe(candidates.length);
  });
});

describe('default directories', () => {
  it.each([
    [
      'darwin',
      '/Users/Tester/.claude',
      '/Users/Tester/.claude.json',
      '/Users/Tester/.agent-workspace-manager',
      '/Users/Tester/.claude-clients',
    ],
    [
      'linux',
      '/home/tester/.claude',
      '/home/tester/.claude.json',
      '/home/tester/.agent-workspace-manager',
      '/home/tester/.claude-clients',
    ],
    [
      'win32',
      'C:\\Users\\Tester\\.claude',
      'C:\\Users\\Tester\\.claude.json',
      'C:\\Users\\Tester\\.agent-workspace-manager',
      'C:\\Users\\Tester\\.claude-clients',
    ],
  ] as const)(
    '%s derives its defaults from the home folder',
    (id, configDir, globalConfig, dataRoot, accountsRoot) => {
      const adapter = adapterFor(id);
      expect(adapter.defaultClaudeConfigDir()).toBe(configDir);
      expect(adapter.defaultClaudeGlobalConfigFile()).toBe(globalConfig);
      expect(adapter.dataRoot()).toBe(dataRoot);
      expect(adapter.defaultAccountsRoot()).toBe(accountsRoot);
    },
  );

  it('normalizes the home folder first', () => {
    const adapter = adapterFor('win32', { homeDir: 'c:/Users/Tester/' });
    expect(adapter.dataRoot()).toBe('C:\\Users\\Tester\\.agent-workspace-manager');
    expect(adapter.claudeInstallCandidates()[0]).toBe('C:\\Users\\Tester\\.local\\bin\\claude.exe');
  });

  it('refuses to derive anything from a relative home folder', () => {
    const adapter = adapterFor('linux', { homeDir: 'tester' });
    for (const derive of [
      () => adapter.dataRoot(),
      () => adapter.defaultClaudeConfigDir(),
      () => adapter.claudeInstallCandidates(),
    ]) {
      expect(thrownBy(derive)).toMatchObject({
        code: 'AWM-VAL-001',
        details: { reason: 'home-not-absolute' },
      });
    }
  });
});

describe('pathEnvKey', () => {
  it('is PATH on macOS and Linux', () => {
    expect(adapterFor('darwin').pathEnvKey({ Path: '/usr/bin' })).toBe('PATH');
    expect(adapterFor('linux').pathEnvKey({})).toBe('PATH');
  });

  it.each([
    [{ Path: 'C:\\Windows' }, 'Path'],
    [{ PATH: 'C:\\Windows' }, 'PATH'],
    [{ path: 'C:\\Windows' }, 'path'],
    [{ HOME: 'C:\\Users\\Tester' }, 'Path'],
    [{}, 'Path'],
    [{ PATHEXT: '.EXE', MYPATH: 'x', PATH_X: 'y' }, 'Path'],
    [{ PATH: undefined, Path: 'C:\\Windows' }, 'Path'],
    [{ PATH: undefined }, 'PATH'],
  ])('on Windows reuses the existing key of %j -> %s', (env, expected) => {
    expect(adapterFor('win32').pathEnvKey(env)).toBe(expected);
  });
});

describe('linkCapabilities', () => {
  it.each(['darwin', 'linux'] as const)('%s supports symlinks without probing', async (id) => {
    const probe = vi.fn(async () => false);
    const adapter = adapterFor(id, { probeDirectorySymlinks: probe });
    expect(await adapter.linkCapabilities()).toEqual({ symlinks: true, junctions: false });
    expect(probe).not.toHaveBeenCalled();
  });

  it.each([true, false])('Windows reports junctions and the probed symlinks (%s)', async (ok) => {
    const adapter = adapterFor('win32', { probeDirectorySymlinks: vi.fn(async () => ok) });
    expect(await adapter.linkCapabilities()).toEqual({ symlinks: ok, junctions: true });
  });

  it('probes Windows only once, even for concurrent callers', async () => {
    const probe = vi.fn(async () => true);
    const adapter = adapterFor('win32', { probeDirectorySymlinks: probe });
    const [first, second] = await Promise.all([
      adapter.linkCapabilities(),
      adapter.linkCapabilities(),
    ]);
    const third = await adapter.linkCapabilities();
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('treats a failing probe as "no symlinks" and logs the errno only', async () => {
    const sink = new MemoryLogSink();
    const adapter = adapterFor('win32', {
      probeDirectorySymlinks: vi.fn(async () => {
        throw errnoError('EPERM');
      }),
      logger: createLogger(sink),
    });
    expect(await adapter.linkCapabilities()).toEqual({ symlinks: false, junctions: true });
    expect(sink.lines).toEqual([
      { level: 'warn', line: '[awm] Directory symlink probe failed {errno=EPERM}' },
      { level: 'debug', line: '[awm] Detected Windows link capabilities {symlinks=false}' },
    ]);
  });
});

describe('probeDirectorySymlinks (simulated file system)', () => {
  const tmpDir = path.join(path.parse(process.cwd()).root, 'simulated-tmp');
  const prefix = path.join(tmpDir, 'awm-link-probe-');
  const scratch = `${prefix}k3y`;
  const target = path.join(scratch, 'target');
  const link = path.join(scratch, 'link');
  const removal = `rm ${scratch} {"recursive":true,"force":true}`;

  function probeFs(overrides: Partial<LinkProbeFileSystem> = {}) {
    const calls: string[] = [];
    const fs: LinkProbeFileSystem = {
      mkdtemp: async (dirPrefix) => {
        calls.push(`mkdtemp ${dirPrefix}`);
        return `${dirPrefix}k3y`;
      },
      mkdir: async (dir) => {
        calls.push(`mkdir ${dir}`);
      },
      symlink: async (linkTarget, linkPath, type) => {
        calls.push(`symlink ${linkTarget} -> ${linkPath} (${type})`);
      },
      rm: async (dir, options) => {
        calls.push(`rm ${dir} ${JSON.stringify(options)}`);
      },
      ...overrides,
    };
    return { fs, calls };
  }

  it('creates a directory symlink in a fresh temp dir and removes that dir', async () => {
    const { fs, calls } = probeFs();
    expect(await probeDirectorySymlinks({ tmpDir, fs })).toBe(true);
    expect(calls).toEqual([
      `mkdtemp ${prefix}`,
      `mkdir ${target}`,
      `symlink ${target} -> ${link} (dir)`,
      removal,
    ]);
  });

  it('reports false when the symlink is refused (no Developer Mode) and still cleans up', async () => {
    const sink = new MemoryLogSink();
    const { fs, calls } = probeFs({
      symlink: async () => {
        throw errnoError('EPERM');
      },
    });
    expect(await probeDirectorySymlinks({ tmpDir, fs, logger: createLogger(sink) })).toBe(false);
    expect(calls).toEqual([`mkdtemp ${prefix}`, `mkdir ${target}`, removal]);
    expect(sink.lines).toEqual([
      { level: 'debug', line: '[awm] Directory symlink could not be created {errno=EPERM}' },
    ]);
  });

  it('reports false when the target directory cannot be created, and cleans up', async () => {
    const { fs, calls } = probeFs({
      mkdir: async () => {
        throw errnoError('ENOSPC');
      },
    });
    expect(await probeDirectorySymlinks({ tmpDir, fs })).toBe(false);
    expect(calls).toEqual([`mkdtemp ${prefix}`, removal]);
  });

  it('reports false without removing anything when no temp dir could be created', async () => {
    const sink = new MemoryLogSink();
    const { fs, calls } = probeFs({
      mkdtemp: async () => {
        throw errnoError('EACCES');
      },
    });
    expect(await probeDirectorySymlinks({ tmpDir, fs, logger: createLogger(sink) })).toBe(false);
    expect(calls).toEqual([]);
    expect(sink.lines).toEqual([
      {
        level: 'debug',
        line: '[awm] Link probe could not create a temporary directory {errno=EACCES}',
      },
    ]);
  });

  it('keeps the probe result when the cleanup fails, and warns', async () => {
    const sink = new MemoryLogSink();
    const { fs } = probeFs({
      rm: async () => {
        throw errnoError('EBUSY');
      },
    });
    expect(await probeDirectorySymlinks({ tmpDir, fs, logger: createLogger(sink) })).toBe(true);
    expect(sink.lines).toEqual([
      {
        level: 'warn',
        line: '[awm] Link probe could not remove its temporary directory {errno=EBUSY}',
      },
    ]);
  });

  it('defaults to the OS temp directory', async () => {
    const { fs, calls } = probeFs();
    await probeDirectorySymlinks({ fs });
    expect(calls[0]).toBe(`mkdtemp ${path.join(os.tmpdir(), 'awm-link-probe-')}`);
  });
});
