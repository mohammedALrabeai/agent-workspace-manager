/**
 * PathService for macOS, Windows and Linux.
 *
 * Lexical rules (separators, roots, case folding, "~") follow the platform the service is created for
 * (`path.win32` or `path.posix`), never the host, so Windows behaviour is testable on macOS and Linux.
 * File-system access is limited to `realpath` and `lstat`, both injectable: the service never writes
 * and never lists a directory. Every path it returns is Unicode NFC.
 */
import { lstat as nodeLstat, realpath as nodeRealpath } from 'node:fs/promises';
import * as os from 'node:os';
import * as nodePath from 'node:path';

import { AwmError, toAwmError } from '../../core/errors';
import { NULL_LOGGER, type Logger } from '../../core/logger';
import type { PathService, PlatformId, PlatformInfo } from './types';

/** Device + inode (file index on Windows) identity of a directory entry, as reported by `lstat`. */
export interface FileIdentity {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
}

/** Resolves every link of an existing path (realpath.native semantics); rejects with a Node errno error. */
export type RealpathFn = (path: string) => Promise<string>;

/**
 * `lstat` semantics: identifies the entry at `path` itself and does NOT follow a final link (a link
 * named like the case-toggled spelling must not pass for the entry it points to). Rejects with a Node
 * errno error.
 */
export type StatFn = (path: string) => Promise<FileIdentity>;

export interface PathServiceOptions {
  readonly platform: PlatformInfo;
  /** Home directory override; defaults to os.homedir(). */
  readonly homeDir?: string;
  /** Defaults to fs.promises.realpath, which has realpath.native semantics. */
  readonly realpath?: RealpathFn;
  /** Defaults to fs.promises.lstat with bigint identities (NTFS file ids exceed 2^53). */
  readonly stat?: StatFn;
  readonly logger?: Logger;
}

/** Lexical conventions of one platform. */
interface PathRules {
  readonly platform: PlatformId;
  readonly lib: nodePath.PlatformPath;
  readonly sep: string;
  readonly windows: boolean;
  /**
   * Case behaviour assumed without probing: comparisons (isInside, toDisplayPath) fold case, and an
   * inconclusive case-sensitivity probe reports "not case-sensitive" (Windows, macOS). Linux is
   * case-sensitive.
   */
  readonly caseInsensitive: boolean;
  /** Characters that may follow "~" in a home-relative path. */
  readonly tildeSeparators: readonly string[];
}

const RULES: Readonly<Record<PlatformId, PathRules>> = {
  win32: {
    platform: 'win32',
    lib: nodePath.win32,
    sep: '\\',
    windows: true,
    caseInsensitive: true,
    tildeSeparators: ['/', '\\'],
  },
  darwin: {
    platform: 'darwin',
    lib: nodePath.posix,
    sep: '/',
    windows: false,
    caseInsensitive: true,
    tildeSeparators: ['/'],
  },
  linux: {
    platform: 'linux',
    lib: nodePath.posix,
    sep: '/',
    windows: false,
    caseInsensitive: false,
    tildeSeparators: ['/'],
  },
};

/** "\\?\" or "\\?\UNC\" (matched after "/" was converted to "\"). */
const WIN32_LONG_PATH_PREFIX = /^\\\\\?\\(UNC\\)?/i;
const WIN32_DRIVE_ROOT = /^[A-Za-z]:\\/;
const WIN32_LOWER_CASE_DRIVE = /^[a-z]:/;
/** "\\server\share" plus the separator that follows it, if any. */
const WIN32_UNC_ROOT = /^\\\\[^\\]+\\[^\\]+\\?/;
const ASCII_LETTER = /[A-Za-z]/;
const ASCII_LETTERS = /[A-Za-z]/g;

const defaultRealpath: RealpathFn = (path) => nodeRealpath(path);
const defaultStat: StatFn = (path) => nodeLstat(path, { bigint: true });

/** Node errno code ("ENOENT", "EPERM", ...) carried by a thrown value, if any. */
export function errnoOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

function isMissing(error: unknown): boolean {
  const code = errnoOf(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function invalidPath(reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { reason } });
}

function assertPathText(value: string): void {
  if (value.length === 0) throw invalidPath('empty');
  if (value.includes('\0')) throw invalidPath('nul-byte');
}

function assertFullyQualified(value: string, rules: PathRules): void {
  assertPathText(value);
  if (!isFullyQualified(value, rules)) throw invalidPath('not-absolute');
}

/** Converts "/" to "\" and strips the "\\?\" / "\\?\UNC\" long-path prefix. */
function unifyWin32(value: string): string {
  const unified = value.replace(/\//g, '\\');
  const prefix = WIN32_LONG_PATH_PREFIX.exec(unified);
  if (prefix === null) return unified;
  const rest = unified.slice(prefix[0].length);
  return prefix[1] === undefined ? rest : `\\\\${rest}`;
}

/** Length of the root ("/", "C:\" or "\\server\share\"); 0 for relative or incomplete paths. */
function rootLength(value: string, rules: PathRules): number {
  if (!rules.windows) return value.startsWith('/') ? 1 : 0;
  if (WIN32_DRIVE_ROOT.test(value)) return 3;
  return WIN32_UNC_ROOT.exec(value)?.[0].length ?? 0;
}

/** Absolute and independent of any current directory or current drive ("C:x" and "\x" are not). */
function isFullyQualified(value: string, rules: PathRules): boolean {
  if (value.length === 0 || value.includes('\0')) return false;
  return rootLength(rules.windows ? unifyWin32(value) : value, rules) > 0;
}

/** True when `value` is a fully qualified absolute path under the rules of `platform`. */
export function isFullyQualifiedPath(platform: PlatformId, value: string): boolean {
  return isFullyQualified(value, RULES[platform]);
}

function trimTrailingSeparator(value: string, rules: PathRules): string {
  return value.length > rootLength(value, rules) && value.endsWith(rules.sep)
    ? value.slice(0, -1)
    : value;
}

/** I/O-free normalization: separators, ".", "..", long-path prefix, drive letter, trailing separator. */
function normalizeSyntax(value: string, rules: PathRules): string {
  if (!rules.windows) return trimTrailingSeparator(rules.lib.normalize(value), rules);
  const normalized = rules.lib.normalize(unifyWin32(value));
  const withDrive = WIN32_LOWER_CASE_DRIVE.test(normalized)
    ? normalized.charAt(0).toUpperCase() + normalized.slice(1)
    : normalized;
  return trimTrailingSeparator(withDrive, rules);
}

/** normalizeSyntax + Unicode NFC (macOS reports NFD names, e.g. for Arabic or accented letters). */
function normalizeLexically(value: string, rules: PathRules): string {
  return normalizeSyntax(value, rules).normalize('NFC');
}

interface SplitPath {
  readonly root: string;
  readonly segments: readonly string[];
}

function splitPath(normalized: string, rules: PathRules): SplitPath {
  const length = rootLength(normalized, rules);
  return {
    root: normalized.slice(0, length),
    segments: normalized
      .slice(length)
      .split(rules.sep)
      .filter((segment) => segment.length > 0),
  };
}

function caseFolder(rules: PathRules): (value: string) => string {
  return rules.caseInsensitive ? (value) => value.toLowerCase() : (value) => value;
}

/** Segment-aware "same path or inside it" on split paths ("/a/bc" does not start with "/a/b"). */
function startsWithPath(
  path: SplitPath,
  prefix: SplitPath,
  fold: (value: string) => string,
): boolean {
  if (fold(path.root) !== fold(prefix.root)) return false;
  if (path.segments.length < prefix.segments.length) return false;
  // Segments never contain NUL (validated), so joining with it compares segment by segment.
  const head = path.segments.slice(0, prefix.segments.length);
  return fold(head.join('\0')) === fold(prefix.segments.join('\0'));
}

function isInsidePath(child: string, parent: string, rules: PathRules): boolean {
  if (!isFullyQualified(child, rules) || !isFullyQualified(parent, rules)) return false;
  return startsWithPath(
    splitPath(normalizeLexically(child, rules), rules),
    splitPath(normalizeLexically(parent, rules), rules),
    caseFolder(rules),
  );
}

function toPathKey(canonicalPath: string, caseSensitive: boolean, rules: PathRules): string {
  const normalized = normalizeLexically(canonicalPath, rules);
  return caseSensitive ? normalized : normalized.toLowerCase().normalize('NFC');
}

function toDisplay(value: string, home: string | undefined, rules: PathRules): string {
  if (home === undefined || !isFullyQualified(value, rules)) return value;
  const target = splitPath(normalizeLexically(value, rules), rules);
  const base = splitPath(home, rules);
  // A home at a volume root would turn every path into "~/..."; such homes are not abbreviated.
  if (base.segments.length === 0 || !startsWithPath(target, base, caseFolder(rules))) return value;
  return ['~', ...target.segments.slice(base.segments.length)].join(rules.sep);
}

function expandTilde(input: string, rules: PathRules, homeDir: () => string): string {
  if (!input.startsWith('~')) return input;
  if (input.length === 1) return homeDir();
  // "~user" is never expanded: other accounts' home folders are not ours to resolve.
  if (!rules.tildeSeparators.includes(input.charAt(1))) throw invalidPath('unsupported-tilde');
  return rules.lib.join(homeDir(), input.slice(2));
}

function expandUserInput(input: string, rules: PathRules, homeDir: () => string): string {
  assertPathText(input);
  const expanded = expandTilde(input, rules, homeDir);
  if (!isFullyQualified(expanded, rules)) throw invalidPath('not-absolute');
  return normalizeLexically(expanded, rules);
}

function systemHomeDir(): string {
  try {
    return os.homedir();
  } catch (error) {
    throw new AwmError('AWM-VAL-001', { cause: error, details: { reason: 'home-unavailable' } });
  }
}

function readHomeDir(override: string | undefined, rules: PathRules): string {
  const home = override ?? systemHomeDir();
  if (!isFullyQualified(home, rules)) throw invalidPath('home-not-absolute');
  return normalizeLexically(home, rules);
}

function tryHomeDir(homeDir: () => string): string | undefined {
  try {
    return homeDir();
  } catch {
    return undefined;
  }
}

interface PathIo {
  readonly realpath: RealpathFn;
  readonly stat: StatFn;
}

function realpathFailure(cause: unknown): AwmError {
  const mapped = toAwmError(cause, 'AWM-FS-002');
  return new AwmError(mapped.code, {
    cause,
    details: { ...mapped.details, operation: 'realpath' },
  });
}

/**
 * Resolves `candidate` natively. When it does not exist, resolves its deepest existing ancestor and
 * appends the missing segments, so deleted or moved folders still map to a stable path. Any failure
 * other than "missing" (permission, link loop, I/O) is surfaced rather than skipped.
 */
async function resolveExisting(
  candidate: string,
  missing: readonly string[],
  rules: PathRules,
  io: PathIo,
): Promise<string> {
  let real: string;
  try {
    real = await io.realpath(candidate);
  } catch (error) {
    if (!isMissing(error)) throw realpathFailure(error);
    const parent = rules.lib.dirname(candidate);
    if (parent === candidate) return rules.lib.join(candidate, ...missing);
    return resolveExisting(parent, [rules.lib.basename(candidate), ...missing], rules, io);
  }
  return rules.lib.join(normalizeSyntax(real, rules), ...missing);
}

async function canonicalizePath(input: string, rules: PathRules, io: PathIo): Promise<string> {
  assertFullyQualified(input, rules);
  // Resolve the spelling as given (Linux treats NFC and NFD names as different entries).
  const resolved = await resolveExisting(normalizeSyntax(input, rules), [], rules, io);
  return normalizeLexically(resolved, rules);
}

interface ProbeContext {
  readonly rules: PathRules;
  readonly io: PathIo;
  readonly logger: Logger;
  /** Verdicts keyed by volume (the `dev` of the probed path). */
  readonly verdicts: Map<string, boolean>;
}

interface ExistingPath {
  readonly path: string;
  readonly identity: FileIdentity;
}

async function tryStat(path: string, io: PathIo): Promise<FileIdentity | undefined> {
  try {
    return await io.stat(path);
  } catch {
    return undefined;
  }
}

async function findExisting(
  candidate: string,
  ctx: ProbeContext,
): Promise<ExistingPath | undefined> {
  const identity = await tryStat(candidate, ctx.io);
  if (identity !== undefined) return { path: candidate, identity };
  const parent = ctx.rules.lib.dirname(candidate);
  return parent === candidate ? undefined : findExisting(parent, ctx);
}

function toggleAsciiCase(name: string): string {
  return name.replace(ASCII_LETTERS, (letter) =>
    letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase(),
  );
}

function hasKnownInode(identity: FileIdentity): boolean {
  // Some network and FUSE file systems report 0 for every file, which makes identities meaningless.
  return String(identity.ino) !== '0';
}

function isSameEntry(a: FileIdentity, b: FileIdentity): boolean {
  return String(a.dev) === String(b.dev) && String(a.ino) === String(b.ino);
}

/** True when `entry` still exists with the identity it had when it was first looked up. */
async function isUnchanged(entry: ExistingPath, io: PathIo): Promise<boolean> {
  const current = await tryStat(entry.path, io);
  return current !== undefined && isSameEntry(current, entry.identity);
}

/**
 * True/false when the toggled spelling answers the question; undefined when it cannot. Identities
 * come from lstat, so a link named like the toggled spelling counts as another entry. "Case-sensitive"
 * is only trusted when `original` is still there, unchanged, after the toggled lookup: deleting or
 * replacing it in between would otherwise fake that answer, and verdicts are cached per volume.
 */
async function compareToggledCase(
  toggledPath: string,
  original: ExistingPath,
  io: PathIo,
): Promise<boolean | undefined> {
  let toggled: FileIdentity;
  try {
    toggled = await io.stat(toggledPath);
  } catch (error) {
    if (!isMissing(error)) return undefined;
    // The entry exists, yet its case-toggled spelling is not found: names are case-sensitive.
    return (await isUnchanged(original, io)) ? true : undefined;
  }
  if (!hasKnownInode(original.identity) || !hasKnownInode(toggled)) return undefined;
  if (isSameEntry(original.identity, toggled)) return false;
  return (await isUnchanged(original, io)) ? true : undefined;
}

/**
 * Looks up the nearest name that contains an ASCII letter again with those letters' case toggled,
 * in a parent directory on the same volume. Only `lstat` is used: nothing is created or listed.
 */
async function probeVolume(
  candidate: ExistingPath,
  volume: string,
  ctx: ProbeContext,
): Promise<boolean | undefined> {
  const { lib } = ctx.rules;
  const parent = lib.dirname(candidate.path);
  if (parent === candidate.path) return undefined;
  const parentIdentity = await tryStat(parent, ctx.io);
  // A parent on another volume makes `candidate` a mount point: that other volume resolves its name.
  if (parentIdentity === undefined || String(parentIdentity.dev) !== volume) return undefined;
  const name = lib.basename(candidate.path);
  if (!ASCII_LETTER.test(name)) {
    return probeVolume({ path: parent, identity: parentIdentity }, volume, ctx);
  }
  return compareToggledCase(lib.join(parent, toggleAsciiCase(name)), candidate, ctx.io);
}

function fallbackVerdict(reason: string, ctx: ProbeContext): boolean {
  const caseSensitive = !ctx.rules.caseInsensitive;
  ctx.logger.debug('Case sensitivity probe was inconclusive; using the platform default', {
    reason,
    platform: ctx.rules.platform,
    caseSensitive,
  });
  return caseSensitive;
}

async function probeCaseSensitivity(input: string, ctx: ProbeContext): Promise<boolean> {
  assertFullyQualified(input, ctx.rules);
  // Links are resolved first so the probe runs on the volume that actually holds the path.
  const start = await canonicalizePath(input, ctx.rules, ctx.io).catch((error: unknown) => {
    ctx.logger.debug('Case sensitivity probe uses the unresolved path', {
      code: toAwmError(error).code,
    });
    return normalizeLexically(input, ctx.rules);
  });
  const existing = await findExisting(start, ctx);
  if (existing === undefined) return fallbackVerdict('no-existing-ancestor', ctx);
  const volume = String(existing.identity.dev);
  const cached = ctx.verdicts.get(volume);
  if (cached !== undefined) return cached;
  const verdict = await probeVolume(existing, volume, ctx);
  if (verdict === undefined) return fallbackVerdict('inconclusive', ctx);
  ctx.verdicts.set(volume, verdict);
  ctx.logger.debug('Probed file system case sensitivity', { caseSensitive: verdict });
  return verdict;
}

/**
 * Creates the PathService for `options.platform`.
 *
 * - canonicalize: fully qualified input only; native realpath of the deepest existing ancestor plus
 *   the missing tail; Windows drive letter upper-cased, "\\?\" removed; NFC.
 * - isCaseSensitive: lstat-only probe, cached per volume (`dev`); platform default when
 *   inconclusive (Windows and macOS: false, Linux: true).
 * - toKey / isInside / toDisplayPath: pure; isInside and toDisplayPath fold case on Windows and macOS.
 */
export function createPathService(options: PathServiceOptions): PathService {
  const rules = RULES[options.platform.id];
  const io: PathIo = {
    realpath: options.realpath ?? defaultRealpath,
    stat: options.stat ?? defaultStat,
  };
  const probe: ProbeContext = {
    rules,
    io,
    logger: options.logger ?? NULL_LOGGER,
    verdicts: new Map(),
  };
  const homeDir = (): string => readHomeDir(options.homeDir, rules);
  return {
    platform: options.platform,
    homeDir,
    isCaseSensitive: (path) => probeCaseSensitivity(path, probe),
    canonicalize: (path) => canonicalizePath(path, rules, io),
    toKey: (canonicalPath, caseSensitive) => toPathKey(canonicalPath, caseSensitive, rules),
    isInside: (child, parent) => isInsidePath(child, parent, rules),
    expandUserPath: (input) => expandUserInput(input, rules, homeDir),
    toDisplayPath: (path) => toDisplay(path, tryHomeDir(homeDir), rules),
  };
}
