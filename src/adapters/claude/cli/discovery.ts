/**
 * Claude Code CLI discovery (ADR-0013). Candidates, in order:
 *   1. the machine-scoped setting `claude.executablePath` — when it is set but unusable it is reported
 *      with its error and NOTHING is selected (never a silent fallback to another binary);
 *   2. PATH (absolute entries only, platform executable names);
 *   3. the platform's well-known install locations (missing ones are skipped);
 *   4. the official extension's bundled binary, when provided.
 * Every candidate is validated (absolute regular executable file, canonical path), deduplicated by its
 * canonical path, and probed with `--version` against the extension's empty probe folder (ADR-0012).
 * Selection: the setting when valid, otherwise the highest version (ties keep discovery order).
 */
import { toAwmError, type AwmError } from '../../../core/errors';
import type { Logger } from '../../../core/logger';
import {
  findOnPath,
  nodeExecutableFileSystem,
  validateExecutable,
  type ExecutableFileSystem,
  type ProcessResult,
  type ProcessRunner,
  type ProcessSpec,
} from '../../../infrastructure/process';
import type { PlatformAdapter, PlatformId } from '../../platforms';
import type {
  ClaudeExecutableCandidate,
  ClaudeInstallation,
  ClaudeVersion,
  DiscoveryOptions,
  ExecutableSource,
} from '../types';
import { buildAccountEnvironment, toProcessEnv, type HostEnvironment } from './environment';
import { mapLaunchFailure } from './launch-safety';
import { compareVersions, parseClaudeVersion } from './version';

export const VERSION_PROBE_ARGS: readonly string[] = Object.freeze(['--version']);
export const VERSION_PROBE_TIMEOUT_MS = 15_000;
export const VERSION_PROBE_MAX_OUTPUT_BYTES = 64 * 1024;

export type DiscoveryPlatform = Pick<
  PlatformAdapter,
  'info' | 'paths' | 'claudeExecutableNames' | 'claudeInstallCandidates'
>;

export interface DiscoveryDeps {
  readonly platform: DiscoveryPlatform;
  readonly runner: ProcessRunner;
  /** The extension's own empty config folder: CLAUDE_CONFIG_DIR and cwd of every probe. */
  readonly probeDir: string;
  /** Environment the probes inherit; also the PATH source when DiscoveryOptions.env is absent. */
  readonly hostEnv: HostEnvironment;
  readonly logger: Logger;
  /** File-system access of executable validation (default: Node). */
  readonly executableFileSystem?: ExecutableFileSystem;
}

interface Context {
  readonly deps: DiscoveryDeps;
  readonly platformId: PlatformId;
  readonly fileSystem: ExecutableFileSystem;
}

const DEFAULT_ACCOUNT = Object.freeze({ kind: 'default' as const });

/** Install-location source of a well-known candidate path (see PlatformAdapter.claudeInstallCandidates). */
export function installSource(candidatePath: string, platform: PlatformId): ExecutableSource {
  const path = candidatePath.replace(/\\/g, '/').toLowerCase();
  if (/\/\.local\/bin\/claude(\.exe)?$/.test(path)) return 'native-installer';
  if (/\/\.claude\/local\/claude(\.exe)?$/.test(path)) return 'legacy-local';
  if (/\/\.npm-global\/bin\/claude$/.test(path) || /\/npm\/claude\.cmd$/.test(path))
    return 'npm-global';
  if (path.startsWith('/opt/homebrew/') || path.startsWith('/home/linuxbrew/')) return 'homebrew';
  // Homebrew's prefix on Intel Macs; on Linux /usr/local/bin is a manual or system install.
  if (platform === 'darwin' && path === '/usr/local/bin/claude') return 'homebrew';
  return 'system';
}

/** A path option, or undefined when it is absent or blank. */
function pathOption(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}

function isMissing(error: AwmError): boolean {
  return error.code === 'AWM-CMP-001' && error.details.reason === 'not-found';
}

/** Validated canonical candidate, a failed candidate, or undefined for a missing well-known location. */
async function locate(
  path: string,
  source: ExecutableSource,
  skipMissing: boolean,
  ctx: Context,
): Promise<ClaudeExecutableCandidate | undefined> {
  try {
    return { path: await validateExecutable(path, ctx.platformId, ctx.fileSystem), source };
  } catch (error) {
    const failure = toAwmError(error);
    if (skipMissing && isMissing(failure)) return undefined;
    return { path, source, errorCode: failure.code };
  }
}

async function locateOnPath(
  env: HostEnvironment,
  ctx: Context,
): Promise<ClaudeExecutableCandidate | undefined> {
  try {
    const names = ctx.deps.platform.claudeExecutableNames();
    const found = await findOnPath(names, env, ctx.platformId, ctx.fileSystem);
    return found === undefined ? undefined : { path: found, source: 'path' };
  } catch (error) {
    ctx.deps.logger.warn('PATH lookup for the Claude CLI failed', { code: toAwmError(error).code });
    return undefined;
  }
}

async function locateOptional(
  path: string | undefined,
  source: ExecutableSource,
  ctx: Context,
): Promise<ClaudeExecutableCandidate | undefined> {
  return path === undefined ? undefined : locate(path, source, false, ctx);
}

/** All candidates in ADR-0013 order (validated concurrently). */
async function locateAll(
  options: DiscoveryOptions,
  ctx: Context,
): Promise<ClaudeExecutableCandidate[]> {
  const installPaths = ctx.deps.platform.claudeInstallCandidates();
  const [fromSetting, fromPath, fromInstall, fromOfficial] = await Promise.all([
    locateOptional(pathOption(options.configuredPath), 'setting', ctx),
    locateOnPath(options.env ?? ctx.deps.hostEnv, ctx),
    Promise.all(
      installPaths.map((path) => locate(path, installSource(path, ctx.platformId), true, ctx)),
    ),
    locateOptional(pathOption(options.officialExtensionBinary), 'official-extension', ctx),
  ]);
  return [fromSetting, fromPath, ...fromInstall, fromOfficial].filter(isDefined);
}

/** Keeps the first candidate per canonical path (case folded where the platform default folds case). */
function dedupe(
  candidates: readonly ClaudeExecutableCandidate[],
  platform: DiscoveryPlatform,
): ClaudeExecutableCandidate[] {
  const caseSensitive = platform.info.id === 'linux';
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = platform.paths.toKey(candidate.path, caseSensitive);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function probeSpec(executable: string, env: ProcessSpec['env'], probeDir: string): ProcessSpec {
  return {
    executable,
    args: VERSION_PROBE_ARGS,
    env,
    envMode: 'inherit',
    cwd: probeDir,
    timeoutMs: VERSION_PROBE_TIMEOUT_MS,
    maxOutputBytes: VERSION_PROBE_MAX_OUTPUT_BYTES,
  };
}

function interpretProbe(
  candidate: ClaudeExecutableCandidate,
  result: ProcessResult,
): ClaudeExecutableCandidate {
  if (result.timedOut) return { ...candidate, errorCode: 'AWM-PROC-002' };
  if (result.exitCode !== 0) return { ...candidate, errorCode: 'AWM-PROC-003' };
  const version = parseClaudeVersion(result.stdout);
  // It ran, but did not identify itself as Claude Code in a known format.
  return version === undefined
    ? { ...candidate, errorCode: 'AWM-CMP-002' }
    : { ...candidate, version };
}

async function probe(
  candidate: ClaudeExecutableCandidate,
  env: ProcessSpec['env'],
  ctx: Context,
): Promise<ClaudeExecutableCandidate> {
  if (candidate.errorCode !== undefined) return candidate;
  try {
    const result = await ctx.deps.runner.run(probeSpec(candidate.path, env, ctx.deps.probeDir));
    return interpretProbe(candidate, result);
  } catch (error) {
    return { ...candidate, errorCode: mapLaunchFailure(error).code };
  }
}

function isUsable(candidate: ClaudeExecutableCandidate): boolean {
  return candidate.errorCode === undefined && candidate.version !== undefined;
}

/** First usable candidate with the highest version (a later candidate must be strictly newer). */
function highestVersion(
  candidates: readonly ClaudeExecutableCandidate[],
): ClaudeExecutableCandidate | undefined {
  let best:
    { readonly candidate: ClaudeExecutableCandidate; readonly version: ClaudeVersion } | undefined;
  for (const candidate of candidates) {
    const version = candidate.errorCode === undefined ? candidate.version : undefined;
    if (
      version !== undefined &&
      (best === undefined || compareVersions(version, best.version) > 0)
    ) {
      best = { candidate, version };
    }
  }
  return best?.candidate;
}

function select(
  candidates: readonly ClaudeExecutableCandidate[],
  settingConfigured: boolean,
): ClaudeInstallation {
  const frozen = Object.freeze(candidates.map((candidate) => Object.freeze(candidate)));
  if (settingConfigured) {
    const setting = frozen.find((candidate) => candidate.source === 'setting');
    return setting !== undefined && isUsable(setting)
      ? Object.freeze({ selected: setting, candidates: frozen, selectionReason: 'setting' })
      : Object.freeze({ candidates: frozen, selectionReason: 'none' });
  }
  const best = highestVersion(frozen);
  return best === undefined
    ? Object.freeze({ candidates: frozen, selectionReason: 'none' })
    : Object.freeze({ selected: best, candidates: frozen, selectionReason: 'highest-version' });
}

/**
 * Discovers, validates and probes Claude Code executables. Never rejects for an unusable candidate (it
 * is reported with its error code); rejects with AWM-VAL-001 only for an invalid probe folder.
 */
export async function discoverClaude(
  options: DiscoveryOptions,
  deps: DiscoveryDeps,
): Promise<ClaudeInstallation> {
  const platformId = deps.platform.info.id;
  const ctx: Context = {
    deps,
    platformId,
    fileSystem: deps.executableFileSystem ?? nodeExecutableFileSystem,
  };
  const { overlay } = buildAccountEnvironment(DEFAULT_ACCOUNT, deps.hostEnv, {
    purpose: 'probe',
    probeDir: deps.probeDir,
    platform: platformId,
  });
  const env = toProcessEnv(overlay);
  const located = dedupe(await locateAll(options, ctx), deps.platform);
  const probed = await Promise.all(located.map((candidate) => probe(candidate, env, ctx)));
  const installation = select(probed, pathOption(options.configuredPath) !== undefined);
  deps.logger.info('Claude CLI discovery finished', {
    candidates: probed.length,
    usable: probed.filter(isUsable).length,
    selectionReason: installation.selectionReason,
    selectedSource: installation.selected?.source,
    selectedVersion: installation.selected?.version?.raw,
  });
  return installation;
}
