/**
 * Executable discovery and validation. Only absolute, canonical paths to regular files that this process
 * may execute are ever handed to the process runner. PATH lookup never resolves empty or relative entries
 * (which would mean "the current directory"), so a workspace cannot plant an executable that we run.
 */
import { constants as fsConstants, promises as fsp } from 'node:fs';
import path from 'node:path';
import { AwmError, errnoOf, isAwmError, toAwmError } from '../../core/errors';

/** File-system operations needed to validate executables (injectable for tests). */
export interface ExecutableFileSystem {
  /** Resolves every link; rejects with a Node errno error when the path does not exist. */
  realpath(filePath: string): Promise<string>;
  /** Follows links. */
  stat(filePath: string): Promise<{ isFile(): boolean }>;
  /** Rejects when the access check fails (see `fs.promises.access`). */
  access(filePath: string, mode: number): Promise<void>;
}

export const nodeExecutableFileSystem: ExecutableFileSystem = {
  realpath: (filePath) => fsp.realpath(filePath),
  stat: (filePath) => fsp.stat(filePath),
  access: (filePath, mode) => fsp.access(filePath, mode),
};

/** Extensions CreateProcess can start directly (.com/.exe) or the runner starts through cmd.exe (.bat/.cmd). */
const WINDOWS_LAUNCHABLE_EXTENSIONS: readonly string[] = ['.com', '.exe', '.bat', '.cmd'];
const DEFAULT_PATHEXT: readonly string[] = ['.COM', '.EXE', '.BAT', '.CMD'];

/** Batch extension, ignoring the trailing dots and spaces that Windows strips from file names. */
const BATCH_FILE = /\.(?:bat|cmd)[. ]*$/i;
const WINDOWS_DRIVE_ROOTED = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_OR_DEVICE = /^[\\/]{2}[^\\/]/;

/** True for `.bat` / `.cmd` files, which Windows can only run through cmd.exe. */
export function isBatchFile(filePath: string): boolean {
  return BATCH_FILE.test(filePath);
}

/**
 * Absolute path that does not depend on the current directory or drive. On Windows this requires a drive
 * root (C:\) or a UNC/device prefix; rooted paths without a drive (\tools) and drive-relative paths
 * (C:tools) are rejected.
 */
export function isFullyQualifiedPath(candidate: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') {
    return WINDOWS_DRIVE_ROOTED.test(candidate) || WINDOWS_UNC_OR_DEVICE.test(candidate);
  }
  return candidate.startsWith('/');
}

/**
 * True when a Windows path names an alternate data stream (a colon after the drive designator), which
 * could otherwise disguise a batch file as something else.
 */
export function hasAlternateDataStream(candidate: string): boolean {
  const withoutPrefix = candidate.replace(/^[\\/]{2}[?.][\\/]/, '');
  return withoutPrefix.replace(/^[A-Za-z]:/, '').includes(':');
}

/** Reads an environment variable; names are case-insensitive on Windows. */
export function getEnvVariable(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== 'win32') return Object.hasOwn(env, name) ? env[name] : undefined;
  const wanted = name.toUpperCase();
  const key = Object.keys(env).find(
    (candidate) => candidate.toUpperCase() === wanted && env[candidate] !== undefined,
  );
  return key === undefined ? undefined : env[key];
}

/** Splits a Windows PATH value on `;` outside double quotes and removes the quotes (as cmd.exe does). */
function splitWindowsPathList(value: string): string[] {
  const entries: string[] = [];
  let current = '';
  let quoted = false;
  for (const char of value) {
    if (char === '"') {
      quoted = !quoted;
    } else if (char === ';' && !quoted) {
      entries.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  entries.push(current);
  return entries;
}

/**
 * Directories of a PATH value, in order. Empty and relative entries are dropped on purpose: they mean
 * "relative to the current directory", which may be an untrusted workspace. On Windows, malformed entries
 * naming an alternate data stream (a colon after the drive) are dropped too: every candidate built from
 * them would be refused, and that refusal must not abort the search of the remaining directories.
 */
export function splitSearchPath(value: string | undefined, platform: NodeJS.Platform): string[] {
  if (value === undefined) return [];
  if (platform !== 'win32') {
    return value
      .split(path.posix.delimiter)
      .filter((entry) => isFullyQualifiedPath(entry, platform));
  }
  return splitWindowsPathList(value).filter(
    (entry) => isFullyQualifiedPath(entry, platform) && !hasAlternateDataStream(entry),
  );
}

/**
 * PATHEXT extensions in their configured order, restricted to the ones the runner can start; falls back
 * to the Windows default when none is usable.
 */
export function windowsExecutableExtensions(pathext: string | undefined): string[] {
  const usable = (pathext ?? '')
    .split(';')
    .map((extension) => extension.trim())
    .filter((extension) => WINDOWS_LAUNCHABLE_EXTENSIONS.includes(extension.toLowerCase()));
  return usable.length > 0 ? usable : [...DEFAULT_PATHEXT];
}

function invalidExecutable(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

function unusableExecutable(reason: string, errno: string | undefined, cause?: unknown): AwmError {
  return new AwmError('AWM-CMP-001', { cause, details: { reason, errno } });
}

function assertExecutablePathSyntax(candidate: string, platform: NodeJS.Platform): void {
  if (candidate.includes('\0')) throw invalidExecutable('executable', 'nul-character');
  if (!isFullyQualifiedPath(candidate, platform)) {
    throw invalidExecutable('executable', 'not-absolute');
  }
  if (platform === 'win32' && hasAlternateDataStream(candidate)) {
    throw invalidExecutable('executable', 'alternate-data-stream');
  }
}

/** Runs a file-system probe, mapping errno failures to AWM-CMP-001 (anything else is unexpected). */
async function probe<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const errno = errnoOf(error);
    if (errno === undefined) throw toAwmError(error);
    const reason = errno === 'ENOENT' || errno === 'ENOTDIR' ? 'not-found' : 'inaccessible';
    throw unusableExecutable(reason, errno, error);
  }
}

async function assertLaunchable(
  canonical: string,
  platform: NodeJS.Platform,
  fileSystem: ExecutableFileSystem,
): Promise<void> {
  if (platform === 'win32') {
    const extension = path.win32.extname(canonical).toLowerCase();
    if (!WINDOWS_LAUNCHABLE_EXTENSIONS.includes(extension)) {
      throw unusableExecutable('not-executable', undefined);
    }
    return;
  }
  try {
    // X_OK checks the execute bit that applies to this process (for root: any execute bit).
    await fileSystem.access(canonical, fsConstants.X_OK);
  } catch (error) {
    const errno = errnoOf(error);
    // Like probe(): only an errno answer means "not executable"; anything else is unexpected.
    if (errno === undefined) throw toAwmError(error);
    throw unusableExecutable('not-executable', errno, error);
  }
}

/**
 * Validates an executable and returns its canonical absolute path (all links resolved).
 *  - AWM-VAL-001: the path is not absolute (fully qualified on Windows) or contains NUL / a data stream.
 *  - AWM-CMP-001: it does not exist, cannot be inspected, is not a regular file, or cannot be executed
 *    (no execute permission on POSIX; not .com/.exe/.bat/.cmd on Windows). `details.reason` says which.
 */
export async function validateExecutable(
  executablePath: string,
  platform: NodeJS.Platform,
  fileSystem: ExecutableFileSystem = nodeExecutableFileSystem,
): Promise<string> {
  assertExecutablePathSyntax(executablePath, platform);
  const canonical = await probe(() => fileSystem.realpath(executablePath));
  const stats = await probe(() => fileSystem.stat(canonical));
  if (!stats.isFile()) throw unusableExecutable('not-a-file', undefined);
  await assertLaunchable(canonical, platform, fileSystem);
  return canonical;
}

function assertPlainFileName(name: string, platform: NodeJS.Platform): void {
  const separator = platform === 'win32' ? /[\\/:]/ : /\//;
  if (name === '' || name === '.' || name === '..' || name.includes('\0') || separator.test(name)) {
    throw invalidExecutable('name', 'not-a-file-name');
  }
}

/** On Windows a name without extension is tried with each PATHEXT extension (never bare). */
function candidateFileNames(
  name: string,
  extensions: readonly string[],
  platform: NodeJS.Platform,
): string[] {
  if (platform !== 'win32' || path.win32.extname(name) !== '') return [name];
  return extensions.map((extension) => name + extension);
}

function* candidatePaths(
  directories: readonly string[],
  names: readonly string[],
  extensions: readonly string[],
  platform: NodeJS.Platform,
): Generator<string> {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  for (const directory of directories) {
    for (const name of names) {
      for (const fileName of candidateFileNames(name, extensions, platform)) {
        yield pathApi.join(directory, fileName);
      }
    }
  }
}

async function validateIfUsable(
  candidate: string,
  platform: NodeJS.Platform,
  fileSystem: ExecutableFileSystem,
): Promise<string | undefined> {
  try {
    return await validateExecutable(candidate, platform, fileSystem);
  } catch (error) {
    if (isAwmError(error) && error.code === 'AWM-CMP-001') return undefined;
    throw error;
  }
}

/**
 * Searches PATH like a shell would: directories in PATH order, then `names` in the given order, then (on
 * Windows, for names without extension) PATHEXT order. Returns the canonical path of the first candidate
 * that passes `validateExecutable`, or undefined. Empty and relative PATH entries are ignored.
 * Throws AWM-VAL-001 when a name is not a plain file name.
 */
export async function findOnPath(
  names: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  fileSystem: ExecutableFileSystem = nodeExecutableFileSystem,
): Promise<string | undefined> {
  names.forEach((name) => assertPlainFileName(name, platform));
  const directories = splitSearchPath(getEnvVariable(env, 'PATH', platform), platform);
  const extensions =
    platform === 'win32'
      ? windowsExecutableExtensions(getEnvVariable(env, 'PATHEXT', platform))
      : [];
  for (const candidate of candidatePaths(directories, names, extensions, platform)) {
    const match = await validateIfUsable(candidate, platform, fileSystem);
    if (match !== undefined) return match;
  }
  return undefined;
}
