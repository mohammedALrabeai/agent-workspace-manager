/**
 * In-memory FileSystem for the account and sign-in tests. Path rules are POSIX or Windows whatever the
 * host is, so Windows behaviour is testable everywhere. stat/lstat/readdir/realpath/mkdirp/chmod behave
 * like NodeFileSystem (links followed or not, AwmError codes). Content reads work so tests can spy on
 * them; every mutating operation the account module must never use (writing files, copying, renaming,
 * linking, deleting) is recorded in `forbiddenCalls` and throws.
 */
import * as nodePath from 'node:path';

import type { FileIdentity, RealpathFn, StatFn } from '../../../../../src/adapters/platforms';
import { AwmError } from '../../../../../src/core/errors';
import type {
  CopyReport,
  DirEntry,
  FileStat,
  FileSystem,
} from '../../../../../src/infrastructure/fs/types';

type EntryKind = 'file' | 'directory' | 'symlink';

interface Entry {
  /** Spelling used when the entry was created (what readdir and realpath report). */
  readonly path: string;
  readonly kind: EntryKind;
  mode: number;
  readonly ino: number;
  readonly content: string;
  readonly target: string;
}

const MAX_LINK_DEPTH = 32;
const TYPE_BITS: Readonly<Record<EntryKind, number>> = {
  file: 0o100000,
  directory: 0o040000,
  symlink: 0o120000,
};

export interface MemoryFileSystemOptions {
  readonly platform?: 'posix' | 'win32';
  /** Names are looked up case-insensitively (default: true for win32). */
  readonly caseInsensitive?: boolean;
}

export function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

export class MemoryFileSystem implements FileSystem {
  readonly lib: nodePath.PlatformPath;
  readonly forbiddenCalls: string[] = [];
  private readonly caseInsensitive: boolean;
  private readonly entries = new Map<string, Entry>();
  private nextIno = 2;

  constructor(options: MemoryFileSystemOptions = {}) {
    this.lib = options.platform === 'win32' ? nodePath.win32 : nodePath.posix;
    this.caseInsensitive = options.caseInsensitive ?? options.platform === 'win32';
  }

  // ---------------------------------------------------------------------------------------------
  // Test setup
  // ---------------------------------------------------------------------------------------------

  addDirectory(path: string, mode = 0o755): this {
    this.makeDirectories(path, mode);
    return this;
  }

  addFile(path: string, content = '', mode = 0o600): this {
    this.makeDirectories(this.lib.dirname(path), 0o755);
    this.put(path, 'file', mode, content, '');
    return this;
  }

  addSymlink(path: string, target: string): this {
    this.makeDirectories(this.lib.dirname(path), 0o755);
    this.put(path, 'symlink', 0o777, '', target);
    return this;
  }

  /** Simulates the user deleting an entry (and everything below it). */
  deleteTree(path: string): void {
    const prefix = this.key(this.normalize(path));
    for (const key of [...this.entries.keys()]) {
      if (key === prefix || key.startsWith(prefix + this.lib.sep)) this.entries.delete(key);
    }
  }

  modeOf(path: string): number | undefined {
    const real = this.resolve(path, true);
    return real === undefined ? undefined : this.entryAt(real)?.mode;
  }

  contentOf(path: string): string | undefined {
    const real = this.resolve(path, true);
    return real === undefined ? undefined : this.entryAt(real)?.content;
  }

  /** realpath for createPlatformAdapter: rejects with Node errno errors like fs.promises.realpath. */
  readonly nodeRealpath: RealpathFn = async (path) => {
    const real = this.resolve(path, true);
    if (real === undefined) throw errnoError('ENOENT');
    return real;
  };

  /** lstat-style identity lookup for the case-sensitivity probe of the path service. */
  readonly nodeStat: StatFn = async (path): Promise<FileIdentity> => {
    const real = this.resolve(path, false);
    const entry = real === undefined ? undefined : this.entryAt(real);
    if (entry === undefined) throw errnoError('ENOENT');
    return { dev: 1, ino: entry.ino };
  };

  // ---------------------------------------------------------------------------------------------
  // FileSystem: inspection
  // ---------------------------------------------------------------------------------------------

  async stat(path: string): Promise<FileStat | undefined> {
    const real = this.resolve(this.absolute(path), true);
    const entry = real === undefined ? undefined : this.entryAt(real);
    return entry === undefined ? undefined : this.toStat(entry);
  }

  async lstat(path: string): Promise<FileStat | undefined> {
    const real = this.resolve(this.absolute(path), false);
    const entry = real === undefined ? undefined : this.entryAt(real);
    return entry === undefined ? undefined : this.toStat(entry);
  }

  async exists(path: string): Promise<boolean> {
    return (await this.lstat(path)) !== undefined;
  }

  async realpath(path: string): Promise<string> {
    const real = this.resolve(this.absolute(path), true);
    if (real === undefined) throw new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    return real;
  }

  async readdir(path: string): Promise<readonly DirEntry[]> {
    const real = this.resolve(this.absolute(path), true);
    const directory = real === undefined ? undefined : this.entryAt(real);
    if (real === undefined || directory === undefined) {
      throw new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    }
    if (directory.kind !== 'directory') {
      throw new AwmError('AWM-FS-002', { details: { errno: 'ENOTDIR' } });
    }
    const parent = this.key(real);
    return [...this.entries.values()]
      .filter((entry) => this.key(this.lib.dirname(entry.path)) === parent)
      .map((entry) => ({ name: this.lib.basename(entry.path), type: entry.kind }))
      .sort((a, b) => Number(a.name > b.name) - Number(a.name < b.name));
  }

  async readText(path: string): Promise<string> {
    return this.fileAt(path).content;
  }

  async readRange(path: string, position: number, length: number): Promise<Buffer> {
    return Buffer.from(this.fileAt(path).content).subarray(position, position + length);
  }

  // ---------------------------------------------------------------------------------------------
  // FileSystem: allowed mutations
  // ---------------------------------------------------------------------------------------------

  async mkdirp(path: string, mode = 0o700): Promise<void> {
    this.makeDirectories(this.absolute(path), mode);
  }

  async chmod(path: string, mode: number): Promise<void> {
    const real = this.resolve(this.absolute(path), true);
    const entry = real === undefined ? undefined : this.entries.get(this.key(real));
    if (entry === undefined) throw new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    entry.mode = mode & 0o7777;
  }

  // ---------------------------------------------------------------------------------------------
  // FileSystem: operations the account module must never use
  // ---------------------------------------------------------------------------------------------

  async writeTextAtomic(): Promise<void> {
    this.forbidden('writeTextAtomic');
  }

  async copyFile(): Promise<void> {
    this.forbidden('copyFile');
  }

  async copyDir(): Promise<CopyReport> {
    return this.forbidden('copyDir');
  }

  async rename(): Promise<void> {
    this.forbidden('rename');
  }

  async createDirectoryLink(): Promise<'symlink' | 'junction'> {
    return this.forbidden('createDirectoryLink');
  }

  async readLink(): Promise<string> {
    return this.forbidden('readLink');
  }

  async removeLink(): Promise<void> {
    this.forbidden('removeLink');
  }

  async removeOwned(): Promise<void> {
    this.forbidden('removeOwned');
  }

  async sha256File(): Promise<string> {
    return this.forbidden('sha256File');
  }

  async setTimes(): Promise<void> {
    this.forbidden('setTimes');
  }

  // ---------------------------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------------------------

  private forbidden(operation: string): never {
    this.forbiddenCalls.push(operation);
    throw new Error(`MemoryFileSystem: ${operation} must not be used here`);
  }

  private absolute(path: string): string {
    if (typeof path !== 'string' || !this.lib.isAbsolute(path)) {
      throw new AwmError('AWM-VAL-001', { details: { reason: 'not-absolute' } });
    }
    return this.normalize(path);
  }

  private normalize(path: string): string {
    const normalized = this.lib.normalize(path);
    const root = this.lib.parse(normalized).root;
    return normalized.length > root.length && normalized.endsWith(this.lib.sep)
      ? normalized.slice(0, -1)
      : normalized;
  }

  private key(path: string): string {
    return this.caseInsensitive ? path.toLowerCase() : path;
  }

  private isRoot(path: string): boolean {
    return this.lib.parse(path).root === path;
  }

  private entryAt(path: string): Entry | undefined {
    if (this.isRoot(path)) {
      return { path, kind: 'directory', mode: 0o755, ino: 1, content: '', target: '' };
    }
    return this.entries.get(this.key(path));
  }

  private fileAt(path: string): Entry {
    const real = this.resolve(this.absolute(path), true);
    const entry = real === undefined ? undefined : this.entryAt(real);
    if (entry === undefined) throw new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    if (entry.kind !== 'file') throw new AwmError('AWM-FS-002', { details: { errno: 'EISDIR' } });
    return entry;
  }

  /** Real path of `path` (links resolved; the final one only with `followLast`), or undefined. */
  private resolve(path: string, followLast: boolean, depth = 0): string | undefined {
    if (depth > MAX_LINK_DEPTH) throw new AwmError('AWM-FS-006', { details: { errno: 'ELOOP' } });
    const normalized = this.normalize(path);
    const root = this.lib.parse(normalized).root;
    const segments = normalized.slice(root.length).split(this.lib.sep).filter(Boolean);
    let current = root;
    for (const [index, segment] of segments.entries()) {
      const entry = this.entries.get(this.key(this.lib.join(current, segment)));
      if (entry === undefined) return undefined;
      const last = index === segments.length - 1;
      if (entry.kind === 'symlink' && (!last || followLast)) {
        const target = this.lib.isAbsolute(entry.target)
          ? entry.target
          : this.lib.join(current, entry.target);
        const resolved = this.resolve(target, true, depth + 1);
        if (resolved === undefined) return undefined;
        current = resolved;
      } else {
        if (!last && entry.kind !== 'directory') return undefined;
        current = entry.path;
      }
    }
    return current;
  }

  private put(path: string, kind: EntryKind, mode: number, content: string, target: string): void {
    const normalized = this.normalize(path);
    const parent = this.resolve(this.lib.dirname(normalized), true);
    if (parent === undefined) throw errnoError('ENOENT');
    const spelled = this.lib.join(parent, this.lib.basename(normalized));
    this.entries.set(this.key(spelled), {
      path: spelled,
      kind,
      mode,
      ino: this.nextIno++,
      content,
      target,
    });
  }

  private makeDirectories(path: string, mode: number): void {
    const normalized = this.normalize(path);
    const root = this.lib.parse(normalized).root;
    let current = root;
    for (const segment of normalized.slice(root.length).split(this.lib.sep).filter(Boolean)) {
      const next = this.lib.join(current, segment);
      const real = this.resolve(next, true);
      if (real === undefined) {
        this.put(next, 'directory', mode, '', '');
        current = this.resolve(next, true) ?? next;
        continue;
      }
      if (this.entryAt(real)?.kind !== 'directory') {
        throw new AwmError('AWM-FS-003', { details: { errno: 'ENOTDIR' } });
      }
      current = real;
    }
  }

  private toStat(entry: Entry): FileStat {
    return {
      type: entry.kind,
      sizeBytes: entry.content.length,
      mtimeMs: 0,
      birthtimeMs: 0,
      mode: TYPE_BITS[entry.kind] | entry.mode,
      dev: 1,
      ino: entry.ino,
    };
  }
}
