/**
 * Git facts read from files only (no git process, no network):
 *  - kind 'main':     <folder>/.git is a git directory (or a repository kept elsewhere, see below);
 *  - kind 'worktree': <folder>/.git is a "gitdir: <path>" file of a linked worktree registered by git;
 *  - kind 'none':     no usable git metadata;
 *  - commonDir:  canonical path of the repository's shared git directory (the same for every worktree);
 *  - remoteHash: SHA-256 of the normalized `remote.origin.url` (the URL itself is never kept).
 *
 * Workspace content is untrusted (any cloned repository can contain any `.git` file), therefore:
 *  - every file is read with one bounded (< 64 KiB), no-follow read; larger, binary, linked or malformed
 *    files mean "no git facts", never an exception;
 *  - a `.git` link is followed only when its target stays inside the folder;
 *  - a pointer to a git directory elsewhere is accepted only when that directory points back at this
 *    folder: git's `gitdir` back-reference inside `<common dir>/worktrees/<id>/` for linked worktrees,
 *    `core.worktree` for submodules and `--separate-git-dir` repositories. A repository therefore cannot
 *    pose as a worktree of another repository to inherit that repository's account binding;
 *  - on Windows, pointers to device paths, or to UNC paths outside the folder's own \\server\share, are
 *    refused before any file-system access (resolving them would contact that server and could leak
 *    NTLM credentials);
 *  - config `[include]` files, `insteadOf` rewrites and GIT_* environment variables are ignored.
 */
import type * as nodePath from 'node:path';

import { isFullyQualifiedPath } from '../../adapters/platforms/path-service';
import type { PathService, PlatformId } from '../../adapters/platforms/types';
import { AwmError, isAwmError, toAwmError } from '../../core/errors';
import { NULL_LOGGER, type Logger } from '../../core/logger';
import type { GitFingerprint } from '../../domain/workspace';
import type { FileSystem } from '../../infrastructure/fs/types';
import { configValues, parseGitConfig, type GitConfigEntry } from './git-config';
import { remoteHashOf } from './remote-url';
import type { GitFingerprintReader } from './types';
import { pathLibrary } from './workspace-identity';

/** Upper bound of every read; metadata files of this size or larger are treated as malformed. */
export const GIT_METADATA_READ_LIMIT = 64 * 1024;

/** git writes exactly this prefix and nothing else into a gitfile (setup.c, read_gitfile_gently). */
const GITDIR_PREFIX = 'gitdir: ';
// eslint-disable-next-line no-control-regex -- rejecting control characters is the purpose of this pattern
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
/** "C:repo" is relative to the current directory of drive C: and has no meaning in a git file. */
const WINDOWS_DRIVE_RELATIVE = /^[A-Za-z]:(?![\\/])/;
/** "\\server\share" of a resolved Windows path (separators are backslashes after path.win32.resolve). */
const WINDOWS_UNC_ROOT = /^\\\\([^\\]+)\\([^\\]*)/;
const WINDOWS_DEVICE_NAMESPACES: ReadonlySet<string> = new Set(['.', '?']);

const NO_GIT: GitFingerprint = Object.freeze({ kind: 'none' });
const UTF8 = new TextDecoder('utf-8', { fatal: true });

/** File-system operations the reader needs; all I/O goes through the FileSystem port. */
export type GitMetadataFileSystem = Pick<FileSystem, 'lstat' | 'stat' | 'realpath' | 'readRange'>;

export interface FileGitFingerprintReaderOptions {
  readonly fs: GitMetadataFileSystem;
  /** Platform rules (path syntax, containment, identity keys); the reader performs no I/O through it. */
  readonly paths: PathService;
  readonly logger?: Logger;
}

/** Strict UTF-8 without NUL bytes; undefined for binary content. A leading BOM is dropped. */
function decodeText(bytes: Uint8Array): string | undefined {
  try {
    const text = UTF8.decode(bytes);
    return text.includes('\u0000') ? undefined : text;
  } catch {
    return undefined;
  }
}

/** A non-empty path on one line without control characters, or undefined. */
export function pointerValue(value: string): string | undefined {
  return value.length > 0 && !CONTROL_CHARACTERS.test(value) ? value : undefined;
}

/** Path of a gitfile ("gitdir: <path>", trailing CR/LF ignored as git does); undefined otherwise. */
export function parseGitFile(text: string): string | undefined {
  const content = text.replace(/[\r\n]+$/, '');
  return content.startsWith(GITDIR_PREFIX)
    ? pointerValue(content.slice(GITDIR_PREFIX.length))
    : undefined;
}

function windowsUncRoot(
  path: string,
): { readonly server: string; readonly share: string } | undefined {
  const match = WINDOWS_UNC_ROOT.exec(path);
  return match === null
    ? undefined
    : { server: (match[1] ?? '').toLowerCase(), share: (match[2] ?? '').toLowerCase() };
}

/** Drive paths are fine; UNC paths only on the same server and share as `base`; device paths never. */
function isSafeWindowsTarget(resolved: string, base: string): boolean {
  if (!resolved.startsWith('\\\\')) return true;
  const target = windowsUncRoot(resolved);
  if (target === undefined || WINDOWS_DEVICE_NAMESPACES.has(target.server)) return false;
  const origin = windowsUncRoot(base);
  return origin !== undefined && origin.server === target.server && origin.share === target.share;
}

/**
 * Resolves a path found in git metadata (absolute, or relative to `base`) under the rules of
 * `platform`. Undefined when the path must not be touched (see the module comment).
 */
export function resolvePointer(
  base: string,
  pointer: string,
  platform: PlatformId,
): string | undefined {
  if (platform !== 'win32') return pathLibrary(platform).resolve(base, pointer);
  if (WINDOWS_DRIVE_RELATIVE.test(pointer)) return undefined;
  const resolved = pathLibrary(platform).resolve(base, pointer);
  return isSafeWindowsTarget(resolved, base) ? resolved : undefined;
}

function firstValue(
  config: readonly GitConfigEntry[] | undefined,
  section: string,
  subsection: string | undefined,
  name: string,
): string | undefined {
  return config === undefined ? undefined : configValues(config, section, subsection, name)[0];
}

/** git uses the last value of single-valued variables such as core.worktree. */
function lastValue(
  config: readonly GitConfigEntry[] | undefined,
  section: string,
  name: string,
): string | undefined {
  return config === undefined ? undefined : configValues(config, section, undefined, name).at(-1);
}

export class FileGitFingerprintReader implements GitFingerprintReader {
  private readonly fs: GitMetadataFileSystem;
  private readonly paths: PathService;
  private readonly platform: PlatformId;
  private readonly lib: nodePath.PlatformPath;
  private readonly logger: Logger;

  constructor(options: FileGitFingerprintReaderOptions) {
    this.fs = options.fs;
    this.paths = options.paths;
    this.platform = options.paths.platform.id;
    this.lib = pathLibrary(this.platform);
    this.logger = (options.logger ?? NULL_LOGGER).child('git');
  }

  /** Git facts of `folder` (absolute, ideally canonical). Never throws because of folder content. */
  async read(folder: string): Promise<GitFingerprint> {
    if (!isFullyQualifiedPath(this.platform, folder)) {
      throw new AwmError('AWM-VAL-001', { details: { field: 'folder', reason: 'not-absolute' } });
    }
    try {
      return (await this.inspectFolder(folder)) ?? NO_GIT;
    } catch (error) {
      this.logger.debug('Git metadata could not be read; no git facts are used', {
        code: toAwmError(error).code,
      });
      return NO_GIT;
    }
  }

  /** Works on the folder's real path, like git (relative pointers resolve against the physical path). */
  private async inspectFolder(folder: string): Promise<GitFingerprint | undefined> {
    const realFolder = await this.realpathIfExists(folder);
    if (realFolder === undefined) return undefined;
    const dotGit = this.lib.join(realFolder, '.git');
    const entry = await this.fs.lstat(dotGit);
    switch (entry?.type) {
      case 'directory':
        return this.readRepository(dotGit);
      case 'file':
        return this.readGitFile(realFolder, dotGit);
      case 'symlink':
      case 'junction':
        return this.readLinkedDotGit(realFolder, dotGit);
      case 'other':
      case undefined:
        return undefined;
    }
  }

  /** A `.git` link is followed only when its target stays inside the folder. */
  private async readLinkedDotGit(
    realFolder: string,
    dotGit: string,
  ): Promise<GitFingerprint | undefined> {
    const target = await this.realpathIfExists(dotGit);
    if (target === undefined) return undefined;
    if (!this.paths.isInside(target, realFolder) || this.sameEntry(target, realFolder)) {
      this.logger.debug('A .git link that leaves the folder is ignored');
      return undefined;
    }
    const info = await this.fs.stat(target);
    if (info?.type === 'directory') return this.readRepository(target);
    return info?.type === 'file' ? this.readGitFile(realFolder, target) : undefined;
  }

  /** <folder>/.git directory: a main checkout whose common dir is that directory. */
  private async readRepository(gitDir: string): Promise<GitFingerprint | undefined> {
    if (!(await this.isRepositoryDir(gitDir))) return undefined;
    const commonDir = await this.realpath(gitDir);
    return this.fingerprint('main', commonDir, await this.readConfig(commonDir));
  }

  /** <folder>/.git file: a linked worktree, or a repository kept elsewhere (submodule, separate git dir). */
  private async readGitFile(
    realFolder: string,
    gitFile: string,
  ): Promise<GitFingerprint | undefined> {
    const text = await this.readSmallText(gitFile);
    const pointer = text === undefined ? undefined : parseGitFile(text);
    const target =
      pointer === undefined ? undefined : resolvePointer(realFolder, pointer, this.platform);
    const gitDir = target === undefined ? undefined : await this.existingDirectory(target);
    if (gitDir === undefined) return undefined;
    const realGitFile = await this.realpath(gitFile);
    // Like git: a `commondir` file marks a linked worktree's admin directory; a complete repository is a
    // separate git dir; anything else can only be an admin directory without `commondir`.
    if (await this.hasCommonDirFile(gitDir)) return this.readLinkedWorktree(gitDir, realGitFile);
    if (await this.isRepositoryDir(gitDir)) return this.readSeparateGitDir(gitDir, realFolder);
    return this.readLinkedWorktree(gitDir, realGitFile);
  }

  private async hasCommonDirFile(gitDir: string): Promise<boolean> {
    return (await this.fs.lstat(this.lib.join(gitDir, 'commondir'))) !== undefined;
  }

  /**
   * Linked worktree: git keeps its administrative files in <common dir>/worktrees/<id>/ - `HEAD`,
   * `commondir` (normally "../..") and `gitdir` (the worktree's .git file). Accepted only in that layout
   * and only when `gitdir` points back at this folder's .git file.
   */
  private async readLinkedWorktree(
    adminDir: string,
    realGitFile: string,
  ): Promise<GitFingerprint | undefined> {
    const commonDir = await this.commonDirOf(adminDir);
    if (commonDir === undefined) return undefined;
    const registered =
      (await this.hasHead(adminDir)) &&
      (await this.hasObjectStore(commonDir)) &&
      (await this.pointsBackTo(adminDir, realGitFile));
    if (!registered) {
      this.logger.debug('A gitdir pointer without a matching registered worktree is ignored');
      return undefined;
    }
    return this.fingerprint('worktree', commonDir, await this.readConfig(commonDir));
  }

  /**
   * The common dir is <admin dir>/../.. (git's layout); a `commondir` file, when present, must name the
   * same directory. This is what keeps a forged admin directory from claiming another repository.
   */
  private async commonDirOf(adminDir: string): Promise<string | undefined> {
    const worktreesDir = this.lib.dirname(adminDir);
    if (this.lib.basename(worktreesDir) !== 'worktrees') return undefined;
    const expected = await this.realpathIfExists(this.lib.dirname(worktreesDir));
    if (expected === undefined || !(await this.hasCommonDirFile(adminDir))) return expected;
    const declared = await this.readPointerFile(this.lib.join(adminDir, 'commondir'), adminDir);
    return declared !== undefined && this.sameEntry(declared, expected) ? expected : undefined;
  }

  private async pointsBackTo(adminDir: string, realGitFile: string): Promise<boolean> {
    // Relative back-references (worktree.useRelativePaths) are relative to the admin directory.
    const target = await this.readPointerFile(this.lib.join(adminDir, 'gitdir'), adminDir);
    return target !== undefined && this.sameEntry(target, realGitFile);
  }

  /**
   * Submodules and `git init --separate-git-dir` keep a complete repository (checked by the caller)
   * elsewhere and record its working tree in core.worktree (relative to the git dir); the folder must be
   * that working tree.
   */
  private async readSeparateGitDir(
    gitDir: string,
    realFolder: string,
  ): Promise<GitFingerprint | undefined> {
    const config = await this.readConfig(gitDir);
    const declared = lastValue(config, 'core', 'worktree');
    const worktree = declared === undefined ? undefined : pointerValue(declared);
    const target =
      worktree === undefined ? undefined : resolvePointer(gitDir, worktree, this.platform);
    const realTarget = target === undefined ? undefined : await this.realpathIfExists(target);
    if (realTarget === undefined || !this.sameEntry(realTarget, realFolder)) {
      this.logger.debug('A gitdir pointer to a repository of another working tree is ignored');
      return undefined;
    }
    return this.fingerprint('main', gitDir, config);
  }

  private fingerprint(
    kind: 'main' | 'worktree',
    commonDir: string,
    config: readonly GitConfigEntry[] | undefined,
  ): GitFingerprint {
    const url = firstValue(config, 'remote', 'origin', 'url');
    const remoteHash = url === undefined ? undefined : remoteHashOf(url);
    return remoteHash === undefined ? { kind, commonDir } : { kind, commonDir, remoteHash };
  }

  private async readConfig(gitDir: string): Promise<readonly GitConfigEntry[] | undefined> {
    const text = await this.readSmallText(this.lib.join(gitDir, 'config'));
    return text === undefined ? undefined : parseGitConfig(text);
  }

  /** git's is_git_directory(): HEAD plus the objects/ and refs/ directories. */
  private async isRepositoryDir(dir: string): Promise<boolean> {
    return (await this.hasHead(dir)) && (await this.hasObjectStore(dir));
  }

  private async hasHead(dir: string): Promise<boolean> {
    const head = await this.fs.lstat(this.lib.join(dir, 'HEAD'));
    return head?.type === 'file' || head?.type === 'symlink';
  }

  private async hasObjectStore(dir: string): Promise<boolean> {
    const [objects, refs] = await Promise.all([
      this.fs.stat(this.lib.join(dir, 'objects')),
      this.fs.stat(this.lib.join(dir, 'refs')),
    ]);
    return objects?.type === 'directory' && refs?.type === 'directory';
  }

  /** Real path named by a one-line pointer file (`commondir`, `gitdir`), relative to `base`. */
  private async readPointerFile(file: string, base: string): Promise<string | undefined> {
    const text = await this.readSmallText(file);
    const pointer = text === undefined ? undefined : pointerValue(text.trimEnd());
    const target = pointer === undefined ? undefined : resolvePointer(base, pointer, this.platform);
    return target === undefined ? undefined : this.realpathIfExists(target);
  }

  private async existingDirectory(target: string): Promise<string | undefined> {
    const real = await this.realpathIfExists(target);
    if (real === undefined) return undefined;
    return (await this.fs.stat(real))?.type === 'directory' ? real : undefined;
  }

  /** Text of a small regular file read without following links; undefined when unusable. */
  private async readSmallText(file: string): Promise<string | undefined> {
    let bytes: Buffer;
    try {
      bytes = await this.fs.readRange(file, 0, GIT_METADATA_READ_LIMIT, { noFollow: true });
    } catch (error) {
      this.logger.debug('Git metadata file skipped', { code: toAwmError(error).code });
      return undefined;
    }
    return bytes.length >= GIT_METADATA_READ_LIMIT ? undefined : decodeText(bytes);
  }

  private async realpath(target: string): Promise<string> {
    return (await this.fs.realpath(target)).normalize('NFC');
  }

  private async realpathIfExists(target: string): Promise<string | undefined> {
    try {
      return await this.realpath(target);
    } catch (error) {
      if (isAwmError(error) && error.code === 'AWM-FS-001') return undefined;
      throw error;
    }
  }

  /** Both arguments are real paths: equal entries have equal (lexically normalized) spellings. */
  private sameEntry(a: string, b: string): boolean {
    return this.paths.toKey(a, true) === this.paths.toKey(b, true);
  }
}
