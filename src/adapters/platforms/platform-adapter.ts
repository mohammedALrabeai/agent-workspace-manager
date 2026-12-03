/**
 * PlatformAdapter for macOS, Windows and Linux: Claude Code executable names and install locations,
 * default directories, link capabilities and PATH conventions. Rules follow the `platform` option
 * (default: the host), so every platform's behaviour is testable on any machine.
 */
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import * as os from 'node:os';
import * as nodePath from 'node:path';

import { AwmError } from '../../core/errors';
import { NULL_LOGGER, type Logger } from '../../core/logger';
import {
  createPathService,
  errnoOf,
  isFullyQualifiedPath,
  type RealpathFn,
  type StatFn,
} from './path-service';
import type { LinkCapabilities, PlatformAdapter, PlatformId, PlatformInfo } from './types';

type Environment = Readonly<Record<string, string | undefined>>;

export interface PlatformAdapterOptions {
  /** Platform whose rules apply; defaults to the host. Path rules follow this value, not the host. */
  readonly platform?: PlatformId;
  /** Defaults to os.arch(). */
  readonly arch?: string;
  /** Defaults to os.release(). */
  readonly release?: string;
  /** Defaults to os.homedir(). */
  readonly homeDir?: string;
  /** Environment holding %USERPROFILE% and %APPDATA% (Windows); defaults to process.env. */
  readonly env?: Environment;
  /** Native realpath used by the path service; defaults to fs.promises.realpath. */
  readonly realpath?: RealpathFn;
  /**
   * Entry lookup used by the case-sensitivity probe, with lstat semantics (must not follow a final
   * link); defaults to fs.promises.lstat (bigint).
   */
  readonly stat?: StatFn;
  /** Windows only: decides whether directory symlinks work without elevation. */
  readonly probeDirectorySymlinks?: () => Promise<boolean>;
  readonly logger?: Logger;
}

/** File-system operations used by the directory-symlink probe (injectable for tests). */
export interface LinkProbeFileSystem {
  mkdtemp(prefix: string): Promise<string>;
  mkdir(path: string): Promise<unknown>;
  symlink(target: string, path: string, type: 'dir'): Promise<void>;
  rm(path: string, options: { readonly recursive: true; readonly force: true }): Promise<void>;
}

export interface DirectorySymlinkProbeOptions {
  /** Parent of the probe's fresh temporary directory; defaults to os.tmpdir(). */
  readonly tmpDir?: string;
  readonly fs?: LinkProbeFileSystem;
  readonly logger?: Logger;
}

const POSIX_EXECUTABLES: readonly string[] = Object.freeze(['claude']);
const WIN32_EXECUTABLES: readonly string[] = Object.freeze(['claude.exe', 'claude.cmd']);
const POSIX_LINKS: LinkCapabilities = Object.freeze({ symlinks: true, junctions: false });
const NODE_LINK_PROBE_FS: LinkProbeFileSystem = { mkdtemp, mkdir, symlink, rm };

/** Maps a Node platform name to a supported PlatformId (AWM-CMP-006 otherwise). */
export function toPlatformId(value: string): PlatformId {
  if (value === 'darwin' || value === 'win32' || value === 'linux') return value;
  throw new AwmError('AWM-CMP-006', { details: { platform: value } });
}

/** Windows environment names are case-insensitive: finds the key actually used for `name`. */
function findEnvKey(env: Environment, name: string): string | undefined {
  const pattern = new RegExp(`^${name}$`, 'i');
  const keys = Object.keys(env).filter((key) => pattern.test(key));
  return keys.find((key) => env[key] !== undefined) ?? keys[0];
}

/** A fully qualified directory from a Windows environment variable, if usable. */
function windowsEnvDir(env: Environment, name: string): string | undefined {
  const key = findEnvKey(env, name);
  const value = key === undefined ? undefined : env[key];
  return value !== undefined && isFullyQualifiedPath('win32', value) ? value : undefined;
}

function windowsInstallCandidates(home: string, env: Environment): readonly string[] {
  const profile = windowsEnvDir(env, 'USERPROFILE') ?? home;
  const appData = windowsEnvDir(env, 'APPDATA') ?? nodePath.win32.join(home, 'AppData', 'Roaming');
  return [
    // Native installer (install.ps1): %USERPROFILE%\.local\bin\claude.exe.
    nodePath.win32.join(profile, '.local', 'bin', 'claude.exe'),
    // npm global install with the default prefix %APPDATA%\npm, which creates a .cmd shim.
    nodePath.win32.join(appData, 'npm', 'claude.cmd'),
  ];
}

function macInstallCandidates(home: string): readonly string[] {
  return [
    // Native installer (install.sh): ~/.local/bin/claude.
    nodePath.posix.join(home, '.local', 'bin', 'claude'),
    // Legacy local install (`claude migrate-installer`). Only this executable path is listed; the
    // ~/.claude/local directory is never read.
    nodePath.posix.join(home, '.claude', 'local', 'claude'),
    // Homebrew on Apple silicon.
    '/opt/homebrew/bin/claude',
    // Homebrew on Intel Macs.
    '/usr/local/bin/claude',
    // npm global install with a user-level prefix (npm config set prefix ~/.npm-global).
    nodePath.posix.join(home, '.npm-global', 'bin', 'claude'),
  ];
}

function linuxInstallCandidates(home: string): readonly string[] {
  return [
    // Native installer (install.sh): ~/.local/bin/claude.
    nodePath.posix.join(home, '.local', 'bin', 'claude'),
    // Legacy local install (`claude migrate-installer`). Only this executable path is listed; the
    // ~/.claude/local directory is never read.
    nodePath.posix.join(home, '.claude', 'local', 'claude'),
    // npm global install with a user-level prefix (npm config set prefix ~/.npm-global).
    nodePath.posix.join(home, '.npm-global', 'bin', 'claude'),
    // Distribution packages.
    '/usr/bin/claude',
    // Manual installs and npm's default global prefix /usr/local.
    '/usr/local/bin/claude',
  ];
}

function installCandidates(
  platform: PlatformId,
  home: string,
  env: Environment,
): readonly string[] {
  switch (platform) {
    case 'win32':
      return windowsInstallCandidates(home, env);
    case 'darwin':
      return macInstallCandidates(home);
    case 'linux':
      return linuxInstallCandidates(home);
  }
}

async function createScratchDir(
  fs: LinkProbeFileSystem,
  tmpDir: string,
  logger: Logger,
): Promise<string | undefined> {
  try {
    return await fs.mkdtemp(nodePath.join(tmpDir, 'awm-link-probe-'));
  } catch (error) {
    logger.debug('Link probe could not create a temporary directory', { errno: errnoOf(error) });
    return undefined;
  }
}

async function createDirectorySymlink(
  fs: LinkProbeFileSystem,
  scratch: string,
  logger: Logger,
): Promise<boolean> {
  const target = nodePath.join(scratch, 'target');
  try {
    await fs.mkdir(target);
    await fs.symlink(target, nodePath.join(scratch, 'link'), 'dir');
    return true;
  } catch (error) {
    logger.debug('Directory symlink could not be created', { errno: errnoOf(error) });
    return false;
  }
}

async function removeScratchDir(
  fs: LinkProbeFileSystem,
  scratch: string,
  logger: Logger,
): Promise<void> {
  try {
    // eslint-disable-next-line no-restricted-syntax -- removes only the directory mkdtemp created for this probe a moment ago (it holds nothing but the probe's own empty target dir and link; rm never follows the link). Adapters cannot use the infrastructure/fs safe-remove helpers.
    await fs.rm(scratch, { recursive: true, force: true });
  } catch (error) {
    logger.warn('Link probe could not remove its temporary directory', { errno: errnoOf(error) });
  }
}

/**
 * Real host probe: creates a directory symlink inside a fresh temporary directory, then removes that
 * directory. True when the symlink could be created (on Windows: Developer Mode or elevation).
 * Uses the host's path rules because it performs real I/O.
 */
export async function probeDirectorySymlinks(
  options: DirectorySymlinkProbeOptions = {},
): Promise<boolean> {
  const fs = options.fs ?? NODE_LINK_PROBE_FS;
  const logger = options.logger ?? NULL_LOGGER;
  const scratch = await createScratchDir(fs, options.tmpDir ?? os.tmpdir(), logger);
  if (scratch === undefined) return false;
  try {
    return await createDirectorySymlink(fs, scratch, logger);
  } finally {
    await removeScratchDir(fs, scratch, logger);
  }
}

async function detectLinkCapabilities(
  platform: PlatformId,
  probe: () => Promise<boolean>,
  logger: Logger,
): Promise<LinkCapabilities> {
  if (platform !== 'win32') return POSIX_LINKS;
  const symlinks = await probe().catch((error: unknown) => {
    logger.warn('Directory symlink probe failed', { errno: errnoOf(error) });
    return false;
  });
  logger.debug('Detected Windows link capabilities', { symlinks });
  return Object.freeze({ symlinks, junctions: true });
}

/** Creates the PlatformAdapter for `options.platform` (default: the host). */
export function createPlatformAdapter(options: PlatformAdapterOptions = {}): PlatformAdapter {
  const info: PlatformInfo = Object.freeze({
    id: options.platform ?? toPlatformId(process.platform),
    arch: options.arch ?? os.arch(),
    release: options.release ?? os.release(),
  });
  const logger = options.logger ?? NULL_LOGGER;
  const env = options.env ?? process.env;
  const paths = createPathService({
    platform: info,
    homeDir: options.homeDir,
    realpath: options.realpath,
    stat: options.stat,
    logger: logger.child('paths'),
  });
  const lib = info.id === 'win32' ? nodePath.win32 : nodePath.posix;
  const inHome = (name: string): string => lib.join(paths.homeDir(), name);
  const probe = options.probeDirectorySymlinks ?? (() => probeDirectorySymlinks({ logger }));
  let links: Promise<LinkCapabilities> | undefined;
  return {
    info,
    paths,
    claudeExecutableNames: () => (info.id === 'win32' ? WIN32_EXECUTABLES : POSIX_EXECUTABLES),
    claudeInstallCandidates: () => installCandidates(info.id, paths.homeDir(), env),
    defaultClaudeConfigDir: () => inHome('.claude'),
    defaultClaudeGlobalConfigFile: () => inHome('.claude.json'),
    dataRoot: () => inHome('.agent-workspace-manager'),
    defaultAccountsRoot: () => inHome('.claude-clients'),
    linkCapabilities: () => (links ??= detectLinkCapabilities(info.id, probe, logger)),
    pathEnvKey: (environment) =>
      info.id === 'win32' ? (findEnvKey(environment, 'PATH') ?? 'Path') : 'PATH',
  };
}
