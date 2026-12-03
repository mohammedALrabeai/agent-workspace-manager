/**
 * Node.js implementation of the {@link FileSystem} port (contract in ./types.ts).
 *
 * Guarantees:
 *  - Every path argument must be absolute (AWM-VAL-001 otherwise), so behaviour never depends on the
 *    extension host's working directory. Paths are normalized with `path.resolve` before use.
 *  - Reads are bounded: `readText` refuses files above `maxBytes`, `readRange` never reads past `length`.
 *  - Writes are atomic: temp file in the destination directory + fsync + rename + directory fsync.
 *  - Links are never followed when inspecting (`lstat`, `readdir`, `exists`), copying or removing.
 *  - Nothing is ever silently replaced: `copyFile`, `copyDir` and `rename` refuse existing destinations
 *    unless the caller explicitly allows overwriting (copy only).
 *  - Whole entries are deleted only by `removeOwned`, strictly inside canonical owned roots.
 *  - Node errors are mapped to AwmError codes (see `toAwmError`); error details never contain paths.
 *
 * Platform rules (junctions, `\\?\` prefixes, rmdir for Windows directory links, chmod, transient
 * Windows rename errors, case-insensitive comparisons) follow the injected `platform`, so every branch
 * is unit-testable on any host. Path manipulation always uses the host `node:path`, because the paths
 * handed to Node APIs are host paths.
 */
import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants, createReadStream, type Dirent, type Stats } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { AwmError, errnoOf, toAwmError } from '../../core/errors';
import type {
  CopyDirOptions,
  CopyReport,
  DirEntry,
  FileStat,
  FileSystem,
  OwnedRoots,
  ReadRangeOptions,
  ReadTextOptions,
  WriteOptions,
} from './types';

/** Default cap of {@link NodeFileSystem.readText} (5 MiB). */
export const DEFAULT_MAX_READ_BYTES = 5 * 1024 * 1024;

/** errno codes; `undefined` (an error without a code) is simply never a member. */
type ErrnoSet = ReadonlySet<string | undefined>;

const DEFAULT_FILE_MODE = 0o600;
const DEFAULT_DIRECTORY_MODE = 0o700;
const READ_CHUNK_BYTES = 64 * 1024;
/** Keeps temp names well below NAME_MAX (255 bytes) even for long multi-byte destination names. */
const TEMP_NAME_MAX_CHARS = 48;
/** Windows: anti-virus scanners and indexers briefly hold files, making rename/rm fail transiently. */
const WINDOWS_TRANSIENT_ERRORS: ErrnoSet = new Set(['EPERM', 'EACCES', 'EBUSY']);
/** Up to 6 attempts, waiting 10, 20, 40, 80 and 160 ms in between (about 0.3 s in total). */
const WINDOWS_RENAME_ATTEMPTS = 6;
const WINDOWS_RENAME_BASE_DELAY_MS = 10;
const WINDOWS_RM_RETRIES = 3;
/** The volume cannot fsync a directory (Windows, some network/FUSE file systems): the rename already happened. */
const IGNORABLE_DIRECTORY_SYNC_ERRORS: ErrnoSet = new Set([
  'EISDIR',
  'EPERM',
  'EACCES',
  'EINVAL',
  'ENOTSUP',
  'EOPNOTSUPP',
]);
/** The volume does not support hard links (FAT/exFAT, some network shares). */
const HARD_LINKS_UNSUPPORTED: ErrnoSet = new Set([
  'EPERM',
  'ENOTSUP',
  'EOPNOTSUPP',
  'ENOSYS',
  'EISDIR',
]);
/** Directory links cannot be created here (mapped to AWM-FS-007). */
const DIRECTORY_LINKS_UNSUPPORTED: ErrnoSet = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);
/** rmdir refused an entry that is not a directory (libuv's Windows rmdir reports ENOENT for it). */
const RMDIR_NOT_A_DIRECTORY: ErrnoSet = new Set(['ENOTDIR', 'ENOENT']);
/** Separators of the paths Node works with on this host ("\\" and "/" on Windows, "/" elsewhere). */
const HOST_SEPARATORS = path.sep === '\\' ? /[\\/]+/ : /\/+/;

export interface NodeFileSystemOptions {
  /** Platform whose rules apply (default: the host). Injected so platform branches are testable anywhere. */
  readonly platform?: NodeJS.Platform;
}

/** Canonical form of a path: realpath of the longest existing prefix plus the missing segments. */
interface CanonicalPath {
  readonly path: string;
  /** False when some segment did not exist (the path was completed lexically). */
  readonly exists: boolean;
}

interface CanonicalRoot {
  readonly path: string;
  /** Device/inode of the root directory; undefined when the root does not exist yet. */
  readonly identity: FileIdentity | undefined;
}

interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
}

interface TreeCopyOptions {
  readonly filter: CopyDirOptions['filter'];
  readonly noOverwrite: boolean;
}

interface CopyTally {
  filesCopied: number;
  bytesCopied: number;
  readonly skipped: string[];
}

export class NodeFileSystem implements FileSystem {
  private readonly isWindows: boolean;
  /** Path identity is case-insensitive on the default volumes of Windows and macOS. */
  private readonly foldsCase: boolean;

  constructor(options: NodeFileSystemOptions = {}) {
    const platform = options.platform ?? process.platform;
    this.isWindows = platform === 'win32';
    this.foldsCase = platform === 'win32' || platform === 'darwin';
  }

  /** UTF-8 text of a regular file (a BOM is preserved); AWM-FS-008 above `maxBytes` (default 5 MiB). */
  async readText(filePath: string, options: ReadTextOptions = {}): Promise<string> {
    const target = requireAbsolutePath(filePath);
    const maxBytes = requireByteCount(options.maxBytes ?? DEFAULT_MAX_READ_BYTES);
    try {
      const info = await fsp.stat(target);
      requireRegularFile(info);
      if (info.size > maxBytes) throw fileTooLarge(info.size, maxBytes);
      // One byte past the cap is requested so that a file that grew after stat() is still refused.
      const content = await withReadHandle(target, (handle) => readUpTo(handle, 0, maxBytes + 1));
      if (content.length > maxBytes) throw fileTooLarge(content.length, maxBytes);
      return content.toString('utf8');
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-002');
    }
  }

  /** At most `length` bytes from `position`, clamped to the current file size. */
  async readRange(
    filePath: string,
    position: number,
    length: number,
    options: ReadRangeOptions = {},
  ): Promise<Buffer> {
    const target = requireAbsolutePath(filePath);
    requireByteCount(position);
    requireByteCount(length);
    const noFollow = options.noFollow === true;
    try {
      // With noFollow: refuse links up front (lstat), open with O_NOFOLLOW where the OS supports it, and
      // check that the opened handle is the same regular file (closes the swap window between the checks).
      const before = noFollow ? await fsp.lstat(target) : await fsp.stat(target);
      if (noFollow && before.isSymbolicLink()) throw linkRefused();
      requireRegularFile(before);
      const flags =
        noFollow && !this.isWindows && fsConstants.O_NOFOLLOW !== undefined
          ? fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW
          : 'r';
      return await withReadHandle(
        target,
        async (handle) => {
          const opened = await handle.stat();
          if (
            noFollow &&
            (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev)
          ) {
            throw linkRefused();
          }
          return readUpTo(handle, position, Math.min(length, Math.max(0, opened.size - position)));
        },
        flags,
      );
    } catch (error) {
      if (noFollow && errnoOf(error) === 'ELOOP') throw linkRefused();
      throw toAwmError(error, 'AWM-FS-002');
    }
  }

  /** Streaming SHA-256 (hex) of a regular file. */
  async sha256File(filePath: string): Promise<string> {
    const target = requireAbsolutePath(filePath);
    try {
      requireRegularFile(await fsp.stat(target));
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(target) as AsyncIterable<Buffer>)
        hash.update(chunk);
      return hash.digest('hex');
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-002');
    }
  }

  /** True when an entry exists at the path; links are not followed (a dangling link exists). */
  async exists(target: string): Promise<boolean> {
    return (await this.lstat(target)) !== undefined;
  }

  async stat(target: string): Promise<FileStat | undefined> {
    return await inspect(requireAbsolutePath(target), (resolved) => fsp.stat(resolved));
  }

  async lstat(target: string): Promise<FileStat | undefined> {
    return await inspect(requireAbsolutePath(target), (resolved) => fsp.lstat(resolved));
  }

  /** Native realpath (fs.promises.realpath has fs.realpath.native semantics); `\\?\` stripped on Windows. */
  async realpath(target: string): Promise<string> {
    const resolved = requireAbsolutePath(target);
    try {
      return this.fromNativePath(await fsp.realpath(resolved));
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-002');
    }
  }

  /** Entries sorted by name; links (including junctions) are reported as 'symlink' and never followed. */
  async readdir(target: string): Promise<readonly DirEntry[]> {
    const directory = requireAbsolutePath(target);
    try {
      const entries = await fsp.readdir(directory, { withFileTypes: true });
      return entries
        .map((entry) => ({ name: entry.name, type: entryType(entry) }))
        .sort(compareByName);
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-002');
    }
  }

  /** Reads a link target without following it; AWM-VAL-001 when the path is not a link. */
  async readLink(linkPath: string): Promise<string> {
    const link = requireAbsolutePath(linkPath);
    try {
      return this.fromNativePath(await fsp.readlink(link));
    } catch (error) {
      if (errnoOf(error) === 'EINVAL') {
        throw new AwmError('AWM-VAL-001', {
          cause: error,
          details: { errno: 'EINVAL', reason: 'not-a-link' },
        });
      }
      throw toAwmError(error, 'AWM-FS-002');
    }
  }

  /**
   * Atomic replace (or exclusive create) of a text file. Missing parents are created with mode 0o700;
   * the file gets `mode` (default 0o600, subject to the process umask).
   *
   * Replace: the text is written to `.<name>.<random>.tmp` in the destination directory, fsynced and
   * renamed over the destination (a link at the destination is replaced, never written through).
   * Exclusive: the fsynced temp file is published with link(temp, destination), which fails atomically
   * with EEXIST when anything (even a dangling link) is there, so readers never see partial content; the
   * temp name is removed afterwards in every case. On volumes without hard links the destination is
   * created directly with O_CREAT|O_EXCL ('wx'): still exclusive and durable, not atomic for readers.
   * The temp file is removed on any failure; the directory is fsynced afterwards (best effort).
   */
  async writeTextAtomic(filePath: string, text: string, options: WriteOptions = {}): Promise<void> {
    const destination = requireAbsolutePath(filePath);
    const mode = requireMode(options.mode ?? DEFAULT_FILE_MODE);
    const directory = path.dirname(destination);
    try {
      await fsp.mkdir(directory, { recursive: true, mode: DEFAULT_DIRECTORY_MODE });
      const data = Buffer.from(text, 'utf8');
      if (options.exclusive === true) await publishExclusive(destination, data, mode);
      else await this.publishReplacing(destination, data, mode);
      await syncDirectory(directory);
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  async mkdirp(target: string, mode: number = DEFAULT_DIRECTORY_MODE): Promise<void> {
    const directory = requireAbsolutePath(target);
    requireMode(mode);
    try {
      await fsp.mkdir(directory, { recursive: true, mode });
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  /**
   * Copies one regular file and keeps its permission bits. Refuses link sources (AWM-FS-005) and, when
   * overwriting, link destinations (writing through them would modify their target).
   */
  async copyFile(source: string, destination: string, overwrite = false): Promise<void> {
    const from = requireAbsolutePath(source);
    const to = requireAbsolutePath(destination);
    try {
      const info = await lstatCopySource(from);
      if (overwrite && (await lstatOrUndefined(to))?.isSymbolicLink() === true) {
        throw new AwmError('AWM-FS-005', { details: { reason: 'destination-is-link' } });
      }
      await fsp.copyFile(from, to, overwrite ? 0 : fsConstants.COPYFILE_EXCL);
      await this.applyMode(to, info.mode);
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  /**
   * Recursive copy that never follows links. Skipped entries are reported as "link:<rel>" (links),
   * "exists:<rel>" (destination kept: existing file with noOverwrite, or a file/link where a directory
   * or file had to go) and "other:<rel>" (sockets, FIFOs, devices). Entries rejected by `filter` are
   * skipped silently. Created directories get mode 0o700; files keep their permission bits.
   */
  async copyDir(
    source: string,
    destination: string,
    options: CopyDirOptions = {},
  ): Promise<CopyReport> {
    const from = requireAbsolutePath(source);
    const to = requireAbsolutePath(destination);
    try {
      await requireCopyableDirectory(from);
      await this.refuseDestinationInsideSource(from, to);
      await prepareDestinationRoot(to);
      const tally: CopyTally = { filesCopied: 0, bytesCopied: 0, skipped: [] };
      const treeOptions = { filter: options.filter, noOverwrite: options.noOverwrite ?? true };
      await this.copyTree(from, to, '', treeOptions, tally);
      return tally;
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  /**
   * Same-volume rename. Refuses to replace an existing destination (AWM-FS-010; a case-only rename of
   * the same entry is allowed) because rename(2) would silently delete it. EXDEV is reported as
   * AWM-FS-003 with details.reason 'cross-device' so the caller can decide on copy + verify + remove.
   * The existence check is not atomic with respect to concurrent creators of the destination.
   */
  async rename(source: string, destination: string): Promise<void> {
    const from = requireAbsolutePath(source);
    const to = requireAbsolutePath(destination);
    try {
      await refuseOccupiedDestination(from, to);
      await this.renameEntry(from, to);
    } catch (error) {
      if (errnoOf(error) === 'EXDEV') {
        throw new AwmError('AWM-FS-003', {
          cause: error,
          details: { errno: 'EXDEV', reason: 'cross-device' },
        });
      }
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  /**
   * Creates a link to an existing directory: a directory symlink on POSIX, a junction on Windows
   * (junctions need no privilege; their target is absolute). AWM-FS-010 when `linkPath` exists and
   * AWM-FS-007 when the volume cannot hold such links.
   */
  async createDirectoryLink(target: string, linkPath: string): Promise<'symlink' | 'junction'> {
    const resolvedTarget = requireAbsolutePath(target);
    const link = requireAbsolutePath(linkPath);
    try {
      if (!(await fsp.stat(resolvedTarget)).isDirectory())
        throw invalid('link-target-not-directory');
      if ((await lstatOrUndefined(link)) !== undefined) {
        throw new AwmError('AWM-FS-010', { details: { reason: 'link-path-exists' } });
      }
      const kind = this.isWindows ? 'junction' : 'symlink';
      await createLink(resolvedTarget, link, kind);
      return kind;
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  /** Removes a link itself, never its target; AWM-VAL-001 when the path is not a link. */
  async removeLink(linkPath: string): Promise<void> {
    const link = requireAbsolutePath(linkPath);
    try {
      if (!(await fsp.lstat(link)).isSymbolicLink()) throw invalid('not-a-link');
      await this.removeLinkEntry(link);
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  /**
   * Removes a file, directory tree or link that lies STRICTLY inside one of the owned roots.
   *  - The path's parent is canonicalized (realpath) and the basename appended, so links in the
   *    path's ancestors cannot redirect the deletion; roots are canonicalized too.
   *  - Containment is segment-aware ("/owned" never contains "/owned-evil"); a root itself is refused.
   *    On Windows/macOS names are compared case-insensitively; a match that differs only by case is
   *    accepted only after confirming the matched ancestor IS the root (same device + inode), which keeps
   *    case-sensitive volumes safe.
   *  - Roots must not be links (AWM-FS-005) or a file-system root (AWM-VAL-001); roots that do not exist
   *    yet own nothing on disk but still classify paths.
   *  - A link is removed as a link (its target is untouched); directory trees are removed with fs.rm,
   *    which deletes nested links without following them.
   *  - Idempotent: removing a missing path inside a root succeeds without touching the file system.
   * Refusals are AWM-FS-004. Not hardened against concurrent replacement of ancestors (Node offers no
   * openat-style API); the extension's owned directories are private (0o700).
   */
  async removeOwned(target: string, owned: OwnedRoots): Promise<void> {
    const resolved = requireAbsolutePath(target);
    const rootPaths = owned.roots.map((root) => requireAbsolutePath(root));
    try {
      const roots = await Promise.all(rootPaths.map((root) => this.canonicalRoot(root)));
      const candidate = await this.canonicalCandidate(resolved);
      if (!(await this.isOwned(candidate.path, roots))) {
        throw new AwmError('AWM-FS-004', { details: { reason: 'outside-owned-roots' } });
      }
      // A missing parent means nothing can exist at the path: do not touch the file system at all.
      if (candidate.exists) await this.removeEntry(candidate.path);
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  /** Sets access/modification times without following links (lutimes). */
  async setTimes(target: string, accessed: Date, modified: Date): Promise<void> {
    const resolved = requireAbsolutePath(target);
    requireTime(accessed);
    requireTime(modified);
    try {
      await fsp.lutimes(resolved, accessed, modified);
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  /**
   * POSIX chmod. Documented no-op on Windows, which has no POSIX permission bits (fs.chmod would only
   * toggle the read-only attribute); the path must still exist there so errors stay consistent.
   */
  async chmod(target: string, mode: number): Promise<void> {
    const resolved = requireAbsolutePath(target);
    requireMode(mode);
    try {
      if (this.isWindows) await fsp.stat(resolved);
      else await fsp.chmod(resolved, mode);
    } catch (error) {
      throw toAwmError(error, 'AWM-FS-003');
    }
  }

  private fromNativePath(value: string): string {
    return this.isWindows ? stripWindowsNamespacePrefix(value) : value;
  }

  private async publishReplacing(
    destination: string,
    data: Uint8Array,
    mode: number,
  ): Promise<void> {
    const temp = tempPathFor(destination);
    try {
      await writeNewFile(temp, data, mode);
      await this.renameEntry(temp, destination);
    } catch (error) {
      await removeQuietly(temp);
      throw error;
    }
  }

  /** rename(2), retried briefly on Windows while another process (anti-virus, indexer) holds the file. */
  private async renameEntry(from: string, to: string): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await fsp.rename(from, to);
        return;
      } catch (error) {
        if (!this.isTransientWindowsError(error) || attempt >= WINDOWS_RENAME_ATTEMPTS) throw error;
        await delay(WINDOWS_RENAME_BASE_DELAY_MS * 2 ** (attempt - 1));
      }
    }
  }

  private isTransientWindowsError(error: unknown): boolean {
    return this.isWindows && WINDOWS_TRANSIENT_ERRORS.has(errnoOf(error));
  }

  /** Keeps the permission bits of a copied file (setuid/setgid/sticky dropped). No-op on Windows. */
  private async applyMode(target: string, mode: number): Promise<void> {
    if (!this.isWindows) await fsp.chmod(target, mode & 0o777);
  }

  private async copyTree(
    sourceDir: string,
    targetDir: string,
    relativeDir: string,
    options: TreeCopyOptions,
    tally: CopyTally,
  ): Promise<void> {
    for (const entry of await this.readdir(sourceDir)) {
      const relativePath = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`;
      if (options.filter !== undefined && !options.filter(relativePath, entry)) continue;
      const from = path.join(sourceDir, entry.name);
      const to = path.join(targetDir, entry.name);
      if (entry.type === 'directory')
        await this.copyChildDirectory(from, to, relativePath, options, tally);
      else if (entry.type === 'file')
        await this.copyChildFile(from, to, relativePath, options, tally);
      else tally.skipped.push(`${entry.type === 'other' ? 'other' : 'link'}:${relativePath}`);
    }
  }

  private async copyChildDirectory(
    from: string,
    to: string,
    relativePath: string,
    options: TreeCopyOptions,
    tally: CopyTally,
  ): Promise<void> {
    const existing = await lstatOrUndefined(to);
    if (existing === undefined) {
      await fsp.mkdir(to, { mode: DEFAULT_DIRECTORY_MODE });
    } else if (!existing.isDirectory()) {
      // A file or link occupies the destination: never replace it and never write through a link.
      tally.skipped.push(`exists:${relativePath}`);
      return;
    }
    await this.copyTree(from, to, relativePath, options, tally);
  }

  private async copyChildFile(
    from: string,
    to: string,
    relativePath: string,
    options: TreeCopyOptions,
    tally: CopyTally,
  ): Promise<void> {
    // Re-checked without following links: the entry may have been replaced since it was listed.
    const info = await fsp.lstat(from);
    if (!info.isFile()) {
      tally.skipped.push(`${info.isSymbolicLink() ? 'link' : 'other'}:${relativePath}`);
      return;
    }
    if (!(await this.copyTreeFile(from, to, info.mode, options.noOverwrite))) {
      tally.skipped.push(`exists:${relativePath}`);
      return;
    }
    tally.filesCopied += 1;
    tally.bytesCopied += info.size;
  }

  /** Copies one file of a tree; false when the destination exists and must be kept. */
  private async copyTreeFile(
    from: string,
    to: string,
    mode: number,
    noOverwrite: boolean,
  ): Promise<boolean> {
    if (!noOverwrite) {
      const existing = await lstatOrUndefined(to);
      // Overwrite regular files only: never write through a link or over a directory.
      if (existing !== undefined && !existing.isFile()) return false;
    }
    try {
      await fsp.copyFile(from, to, noOverwrite ? fsConstants.COPYFILE_EXCL : 0);
    } catch (error) {
      if (errnoOf(error) === 'EEXIST') return false;
      throw error;
    }
    await this.applyMode(to, mode);
    return true;
  }

  private async refuseDestinationInsideSource(source: string, destination: string): Promise<void> {
    const canonicalSource = await this.canonicalize(source);
    const canonicalDestination = await this.canonicalize(destination);
    // Folding case here can only cause extra refusals, which is the safe direction.
    if (
      containment(canonicalDestination.path, canonicalSource.path, this.foldsCase) !== 'outside'
    ) {
      throw invalid('destination-inside-source');
    }
  }

  /** Canonicalizes a path whose trailing segments may not exist yet (they are appended lexically). */
  private async canonicalize(target: string): Promise<CanonicalPath> {
    try {
      return { path: this.fromNativePath(await fsp.realpath(target)), exists: true };
    } catch (error) {
      const parent = path.dirname(target);
      if (!isMissing(error) || parent === target) throw error;
      const canonicalParent = await this.canonicalize(parent);
      return { path: path.join(canonicalParent.path, path.basename(target)), exists: false };
    }
  }

  /** Canonical parent + basename: the entry itself is never resolved (a link stays a link). */
  private async canonicalCandidate(target: string): Promise<CanonicalPath> {
    const parent = path.dirname(target);
    // A file-system root has no parent; containment refuses it because it is inside nothing.
    if (parent === target) return { path: target, exists: true };
    const canonicalParent = await this.canonicalize(parent);
    return {
      path: path.join(canonicalParent.path, path.basename(target)),
      exists: canonicalParent.exists,
    };
  }

  private async canonicalRoot(root: string): Promise<CanonicalRoot> {
    const info = await lstatOrUndefined(root);
    if (info?.isSymbolicLink() === true) {
      throw new AwmError('AWM-FS-005', { details: { reason: 'owned-root-is-link' } });
    }
    const canonical = await this.canonicalize(root);
    if (path.dirname(canonical.path) === canonical.path)
      throw invalid('owned-root-is-filesystem-root');
    return {
      path: canonical.path,
      identity: info === undefined ? undefined : { dev: info.dev, ino: info.ino },
    };
  }

  private async isOwned(candidate: string, roots: readonly CanonicalRoot[]): Promise<boolean> {
    for (const root of roots) {
      if (await this.isStrictlyInsideRoot(candidate, root)) return true;
    }
    return false;
  }

  private async isStrictlyInsideRoot(candidate: string, root: CanonicalRoot): Promise<boolean> {
    if (containment(candidate, root.path, false) === 'inside') return true;
    if (!this.foldsCase || containment(candidate, root.path, true) !== 'inside') return false;
    // Same spelling ignoring case: accept only if that ancestor really is the root directory.
    const ancestor = ancestorWithSegmentsOf(candidate, root.path);
    return hasIdentity(await lstatOrUndefined(ancestor), root.identity);
  }

  private async removeEntry(target: string): Promise<void> {
    const info = await lstatOrUndefined(target);
    if (info === undefined) return;
    if (info.isSymbolicLink()) {
      await this.removeLinkEntry(target);
      return;
    }
    // eslint-disable-next-line no-restricted-syntax -- the one sanctioned delete: the target was verified to be strictly inside a canonical owned root, and fs.rm removes nested links without following them.
    await fsp.rm(target, {
      recursive: info.isDirectory(),
      force: true,
      maxRetries: this.isWindows ? WINDOWS_RM_RETRIES : 0,
    });
  }

  /**
   * Deletes a link entry. POSIX: unlink(2) never touches the target. Windows: a directory symlink or
   * junction is a directory entry carrying a reparse point; rmdir (RemoveDirectoryW) deletes that reparse
   * point only - documented to remove junctions "regardless of the contents of the target" and to remove
   * the symbolic link, "not the target" - and it can never recurse. When the entry itself is not a
   * directory (e.g. a file symlink whose target is a directory) rmdir refuses it - with ENOTDIR, or with
   * ENOENT in libuv's Windows rmdir - and the link is unlinked instead.
   */
  private async removeLinkEntry(link: string): Promise<void> {
    if (this.isWindows && (await pointsToDirectory(link))) {
      try {
        // eslint-disable-next-line no-restricted-syntax -- removes only a Windows directory link/junction entry (never its target, never recursive); see the method comment.
        await fsp.rmdir(link);
        return;
      } catch (error) {
        if (!RMDIR_NOT_A_DIRECTORY.has(errnoOf(error))) throw error;
      }
    }
    await fsp.unlink(link);
  }
}

/**
 * Removes the Win32 namespace prefix from a native path: `\\?\C:\x` and `\??\C:\x` become `C:\x`,
 * `\\?\UNC\server\share` becomes `\\server\share`. Volume-GUID paths have no other spelling and are kept.
 */
export function stripWindowsNamespacePrefix(value: string): string {
  const match = /^(?:\\\\\?\\|\\\?\?\\)(.*)$/s.exec(value);
  const rest = match?.[1];
  if (rest === undefined) return value;
  if (/^UNC\\/i.test(rest)) return `\\\\${rest.slice(4)}`;
  return /^[A-Za-z]:(?:[\\/]|$)/.test(rest) ? rest : value;
}

function requireAbsolutePath(value: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.includes('\0') ||
    !path.isAbsolute(value)
  ) {
    throw invalid('path-not-absolute');
  }
  return path.resolve(value);
}

function requireByteCount(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw invalid('invalid-byte-count');
  return value;
}

function requireMode(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 0o7777) throw invalid('invalid-mode');
  return value;
}

function requireTime(value: Date): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw invalid('invalid-time');
  return value;
}

function linkRefused(): AwmError {
  return new AwmError('AWM-FS-005', { details: { reason: 'link-refused' } });
}

function requireRegularFile(info: Stats): void {
  if (!info.isFile())
    throw new AwmError('AWM-FS-002', { details: { reason: 'not-a-regular-file' } });
}

function invalid(reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { reason } });
}

function fileTooLarge(sizeBytes: number, maxBytes: number): AwmError {
  return new AwmError('AWM-FS-008', { details: { sizeBytes, maxBytes } });
}

/** ENOTDIR: a parent segment is a file, so the path cannot exist either. */
function isMissing(error: unknown): boolean {
  const code = errnoOf(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function entryType(entry: Stats | Dirent): FileStat['type'] {
  if (entry.isSymbolicLink()) return 'symlink';
  if (entry.isDirectory()) return 'directory';
  return entry.isFile() ? 'file' : 'other';
}

function toFileStat(info: Stats): FileStat {
  return {
    type: entryType(info),
    sizeBytes: info.size,
    mtimeMs: info.mtimeMs,
    birthtimeMs: info.birthtimeMs,
    mode: info.mode,
    dev: info.dev,
    ino: info.ino,
  };
}

/** Code-unit order: deterministic on every platform and locale (names in one directory are unique). */
function compareByName(a: DirEntry, b: DirEntry): number {
  return Number(a.name > b.name) - Number(a.name < b.name);
}

async function inspect(
  target: string,
  probe: (resolved: string) => Promise<Stats>,
): Promise<FileStat | undefined> {
  try {
    return toFileStat(await probe(target));
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw toAwmError(error, 'AWM-FS-002');
  }
}

async function lstatOrUndefined(target: string): Promise<Stats | undefined> {
  try {
    return await fsp.lstat(target);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function pointsToDirectory(link: string): Promise<boolean> {
  try {
    return (await fsp.stat(link)).isDirectory();
  } catch {
    return false; // dangling or unreadable target: treat as a file link
  }
}

function hasIdentity(info: Stats | undefined, identity: FileIdentity | undefined): boolean {
  if (info === undefined || identity === undefined || identity.ino === 0) return false;
  return info.dev === identity.dev && info.ino === identity.ino;
}

async function withReadHandle<T>(
  filePath: string,
  use: (handle: fsp.FileHandle) => Promise<T>,
  flags: string | number = 'r',
): Promise<T> {
  const handle = await fsp.open(filePath, flags);
  try {
    return await use(handle);
  } finally {
    await handle.close();
  }
}

/** Reads from `position` until EOF or `limit` bytes; never reads more than `limit` bytes. */
async function readUpTo(handle: fsp.FileHandle, position: number, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  while (total < limit) {
    const chunk = Buffer.alloc(Math.min(READ_CHUNK_BYTES, limit - total));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, position + total);
    if (bytesRead === 0) break;
    chunks.push(chunk.subarray(0, bytesRead));
    total += bytesRead;
  }
  return Buffer.concat(chunks, total);
}

function tempPathFor(destination: string): string {
  const name = Array.from(path.basename(destination)).slice(0, TEMP_NAME_MAX_CHARS).join('');
  return path.join(path.dirname(destination), `.${name}.${randomBytes(6).toString('hex')}.tmp`);
}

/** Creates `filePath` exclusively ('wx'), writes and fsyncs it; removes the partial file on failure. */
async function writeNewFile(filePath: string, data: Uint8Array, mode: number): Promise<void> {
  const handle = await fsp.open(filePath, 'wx', mode);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await removeQuietly(filePath);
    throw error;
  }
  await handle.close();
}

async function publishExclusive(
  destination: string,
  data: Uint8Array,
  mode: number,
): Promise<void> {
  const temp = tempPathFor(destination);
  try {
    await writeNewFile(temp, data, mode);
    await linkExclusive(temp, destination, data, mode);
  } finally {
    await removeQuietly(temp);
  }
}

async function linkExclusive(
  temp: string,
  destination: string,
  data: Uint8Array,
  mode: number,
): Promise<void> {
  try {
    await fsp.link(temp, destination);
  } catch (error) {
    if (!HARD_LINKS_UNSUPPORTED.has(errnoOf(error))) throw error;
    await writeNewFile(destination, data, mode);
  }
}

async function removeQuietly(filePath: string): Promise<void> {
  await fsp.unlink(filePath).catch(() => undefined);
}

async function syncDirectory(directory: string): Promise<void> {
  try {
    const handle = await fsp.open(directory, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!IGNORABLE_DIRECTORY_SYNC_ERRORS.has(errnoOf(error))) throw error;
  }
}

async function lstatCopySource(source: string): Promise<Stats> {
  const info = await fsp.lstat(source);
  if (info.isSymbolicLink())
    throw new AwmError('AWM-FS-005', { details: { reason: 'source-is-link' } });
  if (!info.isFile()) throw invalid('source-not-a-file');
  return info;
}

async function requireCopyableDirectory(source: string): Promise<void> {
  const info = await fsp.lstat(source);
  if (info.isSymbolicLink())
    throw new AwmError('AWM-FS-005', { details: { reason: 'source-is-link' } });
  if (!info.isDirectory()) throw invalid('source-not-a-directory');
}

/** Creates the destination root (0o700) or reuses an existing real directory; never a link. */
async function prepareDestinationRoot(destination: string): Promise<void> {
  const existing = await lstatOrUndefined(destination);
  if (existing === undefined) {
    await fsp.mkdir(destination, { recursive: true, mode: DEFAULT_DIRECTORY_MODE });
    return;
  }
  if (existing.isSymbolicLink()) {
    throw new AwmError('AWM-FS-005', { details: { reason: 'destination-is-link' } });
  }
  if (!existing.isDirectory()) {
    throw new AwmError('AWM-FS-010', { details: { reason: 'destination-not-a-directory' } });
  }
}

/**
 * Refuses an occupied destination unless it is the source entry itself (a case-only rename on a
 * case-insensitive volume). Another hard link of the same file is a different entry: rename(2) between
 * two names of one file succeeds without doing anything, so it is refused too. Same identity counts as
 * the same entry only for directories (never hard-linked) and files with a single link; a case-only
 * rename of a file that has several hard links is therefore refused as well (the safe direction).
 */
async function refuseOccupiedDestination(from: string, to: string): Promise<void> {
  const existing = await lstatOrUndefined(to);
  if (existing === undefined) return;
  const source = await fsp.lstat(from);
  const sameEntry =
    hasIdentity(existing, { dev: source.dev, ino: source.ino }) &&
    (existing.isDirectory() || existing.nlink === 1);
  if (!sameEntry) throw new AwmError('AWM-FS-010', { details: { reason: 'destination-exists' } });
}

async function createLink(
  target: string,
  link: string,
  kind: 'symlink' | 'junction',
): Promise<void> {
  try {
    await fsp.symlink(target, link, kind === 'junction' ? 'junction' : 'dir');
  } catch (error) {
    const code = errnoOf(error);
    if (DIRECTORY_LINKS_UNSUPPORTED.has(code)) {
      throw new AwmError('AWM-FS-007', { cause: error, details: { errno: code } });
    }
    throw error;
  }
}

/** Segment-wise comparison of canonical paths (never a raw string-prefix test). */
function containment(
  child: string,
  root: string,
  foldCase: boolean,
): 'same' | 'inside' | 'outside' {
  const childSegments = segmentsOf(child, foldCase);
  const rootSegments = segmentsOf(root, foldCase);
  if (childSegments.length < rootSegments.length) return 'outside';
  if (!rootSegments.every((segment, index) => childSegments[index] === segment)) return 'outside';
  return childSegments.length === rootSegments.length ? 'same' : 'inside';
}

/**
 * Segments of a canonical HOST path. The separators are the host's, whatever platform rules were
 * injected: these are the paths handed to Node, and a POSIX file name may contain a backslash.
 */
function segmentsOf(value: string, foldCase: boolean): string[] {
  const segments = value.split(HOST_SEPARATORS).filter((segment) => segment.length > 0);
  return foldCase ? segments.map((segment) => segment.toLowerCase()) : segments;
}

/** The ancestor of `candidate` that has as many segments as `root`. */
function ancestorWithSegmentsOf(candidate: string, root: string): string {
  let ancestor = candidate;
  const extra = segmentsOf(candidate, false).length - segmentsOf(root, false).length;
  for (let step = 0; step < extra; step += 1) ancestor = path.dirname(ancestor);
  return ancestor;
}
