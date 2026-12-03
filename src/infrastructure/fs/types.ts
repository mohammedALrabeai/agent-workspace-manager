/**
 * File-system port. All product code performs I/O through this interface so that:
 *  - writes are atomic (temp file + fsync + rename),
 *  - reads are bounded (no unbounded reads of conversation files),
 *  - links are never followed implicitly when inspecting/removing,
 *  - deletion is only possible inside directories owned by the extension.
 *
 * Behaviour guaranteed by the implementation (NodeFileSystem):
 *  - every path argument must be absolute, otherwise AWM-VAL-001;
 *  - exists() does NOT follow links (a dangling link exists);
 *  - rename() never replaces an existing destination (AWM-FS-010) and reports EXDEV as AWM-FS-003 with
 *    details.reason 'cross-device' (callers must not fall back to copy + delete);
 *  - removeOwned() requires the path to be strictly inside an owned root (segment-aware, case-insensitive
 *    on win32/darwin); a root that is itself a link is refused (AWM-FS-005);
 *  - known TOCTOU windows (no openat in Node) are documented in the implementation.
 */

export interface FileStat {
  readonly type: 'file' | 'directory' | 'symlink' | 'junction' | 'other';
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly birthtimeMs: number;
  readonly mode: number;
  /** Device + inode identity when available (0 when unknown, e.g. some Windows cases). */
  readonly dev: number;
  readonly ino: number;
}

export interface DirEntry {
  readonly name: string;
  readonly type: FileStat['type'];
}

export interface ReadTextOptions {
  /** Refuse to read files larger than this (default 5 MiB). */
  readonly maxBytes?: number;
}

export interface ReadRangeOptions {
  /**
   * Refuse symbolic links/junctions (O_NOFOLLOW on POSIX; lstat check before open on Windows) and
   * require a regular file. Use for Claude Code transcripts, which the official tooling also opens with
   * O_NOFOLLOW. Violations raise AWM-FS-005.
   */
  readonly noFollow?: boolean;
}

export interface WriteOptions {
  /** POSIX mode for newly created files (default 0o600). */
  readonly mode?: number;
  /** Fail instead of replacing an existing file. */
  readonly exclusive?: boolean;
}

export interface CopyDirOptions {
  /** Return false to skip a path (relative to the source root, forward slashes). */
  readonly filter?: (relativePath: string, entry: DirEntry) => boolean;
  /** Never overwrite existing destination files (default true). */
  readonly noOverwrite?: boolean;
}

export interface CopyReport {
  readonly filesCopied: number;
  readonly bytesCopied: number;
  readonly skipped: readonly string[];
}

/** Directories the extension owns; safe-remove refuses anything outside them. */
export interface OwnedRoots {
  readonly roots: readonly string[];
}

export interface FileSystem {
  readText(path: string, options?: ReadTextOptions): Promise<string>;
  /** Reads at most `length` bytes starting at `position` (for head/tail metadata reads). */
  readRange(
    path: string,
    position: number,
    length: number,
    options?: ReadRangeOptions,
  ): Promise<Buffer>;
  writeTextAtomic(path: string, text: string, options?: WriteOptions): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** Follows links. Undefined when the path does not exist. */
  stat(path: string): Promise<FileStat | undefined>;
  /** Does not follow links. Undefined when the path does not exist. */
  lstat(path: string): Promise<FileStat | undefined>;
  realpath(path: string): Promise<string>;
  readdir(path: string): Promise<readonly DirEntry[]>;
  mkdirp(path: string, mode?: number): Promise<void>;
  /** Copies one file; fails with AWM-FS-010 when the destination exists unless overwrite is true. */
  copyFile(source: string, destination: string, overwrite?: boolean): Promise<void>;
  copyDir(source: string, destination: string, options?: CopyDirOptions): Promise<CopyReport>;
  /** Same-volume rename; falls back to copy+verify+remove-owned only when allowed by the caller. */
  rename(source: string, destination: string): Promise<void>;
  /** Creates a directory link (symlink on POSIX, junction on Windows unless symlinks are allowed). */
  createDirectoryLink(target: string, linkPath: string): Promise<'symlink' | 'junction'>;
  /** Reads a link target without following it. */
  readLink(path: string): Promise<string>;
  /** Removes a link itself (never its target). Refuses when the path is not a link. */
  removeLink(path: string): Promise<void>;
  /** Removes a file or directory tree strictly inside one of the owned roots. */
  removeOwned(path: string, owned: OwnedRoots): Promise<void>;
  sha256File(path: string): Promise<string>;
  chmod(path: string, mode: number): Promise<void>;
  /**
   * Sets access/modification times WITHOUT following links (lutimes). Used after importing a session
   * copy so Claude Code's age-based retention sweep does not delete it immediately (ADR-0011).
   */
  setTimes(path: string, accessed: Date, modified: Date): Promise<void>;
}
