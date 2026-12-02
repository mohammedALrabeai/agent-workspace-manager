/**
 * PlatformAdapter on this machine. Paths derived from the real home folder are compared as strings
 * only (nothing under it is read); link probes run in temporary directories under os.tmpdir() that
 * are removed afterwards.
 */
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPlatformAdapter, probeDirectorySymlinks } from '../../../src/adapters/platforms';

let base: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'awm-platform-adapter-it-'));
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function upperDrive(value: string): string {
  return value.replace(/^[a-z]:/, (drive) => drive.toUpperCase());
}

/** Independent check: can this process create a directory symlink (not a junction) right now? */
async function canCreateDirectorySymlink(root: string): Promise<boolean> {
  const scratch = await mkdtemp(path.join(root, 'independent-'));
  try {
    await mkdir(path.join(scratch, 'target'));
    return await symlink(path.join(scratch, 'target'), path.join(scratch, 'link'), 'dir').then(
      () => true,
      () => false,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

describe('createPlatformAdapter() on this host', () => {
  it('describes the host and derives directories from the home folder (strings only)', () => {
    const adapter = createPlatformAdapter();
    const home = upperDrive(path.resolve(os.homedir())).normalize('NFC');
    expect(adapter.info).toEqual({ id: process.platform, arch: os.arch(), release: os.release() });
    expect(adapter.paths.homeDir()).toBe(home);
    expect(adapter.defaultClaudeConfigDir()).toBe(path.join(home, '.claude'));
    expect(adapter.defaultClaudeGlobalConfigFile()).toBe(path.join(home, '.claude.json'));
    expect(adapter.dataRoot()).toBe(path.join(home, '.agent-workspace-manager'));
    expect(adapter.defaultAccountsRoot()).toBe(path.join(home, '.claude-clients'));
    expect(adapter.claudeExecutableNames()).toEqual(
      process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'],
    );
    const candidates = adapter.claudeInstallCandidates();
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((candidate) => path.isAbsolute(candidate))).toBe(true);
  });

  it('names the PATH variable the way this process environment does', () => {
    const key = createPlatformAdapter({ homeDir: base }).pathEnvKey(process.env);
    const expected =
      process.platform === 'win32'
        ? (Object.keys(process.env).find((name) => /^path$/i.test(name)) ?? 'Path')
        : 'PATH';
    expect(key).toBe(expected);
    expect(process.env[key]).toBeTruthy();
  });

  it('reports the link capabilities of this host', async () => {
    const capabilities = await createPlatformAdapter({ homeDir: base }).linkCapabilities();
    const symlinksWork = await canCreateDirectorySymlink(base);
    expect(capabilities).toEqual(
      process.platform === 'win32'
        ? { symlinks: symlinksWork, junctions: true }
        : { symlinks: true, junctions: false },
    );
  });

  it('runs the real directory-symlink probe when Windows rules are selected', async () => {
    const adapter = createPlatformAdapter({ platform: 'win32', homeDir: 'C:\\Users\\Tester' });
    expect(await adapter.linkCapabilities()).toEqual({
      symlinks: await canCreateDirectorySymlink(base),
      junctions: true,
    });
  });
});

describe('probeDirectorySymlinks on this host', () => {
  it('agrees with an independent symlink attempt and leaves nothing behind', async () => {
    const supported = await probeDirectorySymlinks({ tmpDir: base });
    expect(supported).toBe(await canCreateDirectorySymlink(base));
    expect(await readdir(base)).toEqual([]);
  });

  it('returns false and creates nothing when the temp root does not exist', async () => {
    expect(await probeDirectorySymlinks({ tmpDir: path.join(base, 'missing') })).toBe(false);
    expect(await readdir(base)).toEqual([]);
  });
});
