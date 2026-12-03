/**
 * In-memory FileSystem for the Claude storage tests: lets Windows paths, junctions and fault injection be
 * simulated on any host without touching the disk. Paths are exact keys (no normalization, no parent-link
 * resolution): tests build them with the same `path.win32`/`path.posix` rules as the code under test.
 * A link may name a target: `stat`, `realpath` and `readText` follow it (like Node.js), `lstat` and
 * `readRange(..., { noFollow: true })` do not. Only the read-side operations used by the storage adapter
 * are implemented; mutations are refused.
 */
import { AwmError } from '../../../src/core/errors';
import type {
  CopyReport,
  DirEntry,
  FileStat,
  FileSystem,
  ReadRangeOptions,
  ReadTextOptions,
} from '../../../src/infrastructure/fs/types';

interface MemoryEntry {
  readonly type: FileStat['type'];
  readonly content: Buffer;
  readonly mtimeMs: number;
  readonly ino: number;
  /** Link target (links only). */
  readonly target?: string;
}

const MAX_LINK_HOPS = 8;

export interface FileSystemCall {
  readonly op: 'lstat' | 'stat' | 'readRange' | 'readText' | 'realpath';
  readonly path: string;
  readonly position?: number;
  readonly length?: number;
}

export class MemoryFileSystem implements FileSystem {
  readonly calls: FileSystemCall[] = [];
  private readonly entries = new Map<string, MemoryEntry>();
  private nextIno = 100;
  /** Errors thrown by the next operation on a path (consumed once). */
  private readonly failures = new Map<string, Error>();

  file(path: string, content: string | Buffer, mtimeMs = 1_000): this {
    const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    return this.put(path, 'file', bytes, mtimeMs);
  }

  dir(path: string): this {
    return this.put(path, 'directory', Buffer.alloc(0), 1_000);
  }

  link(path: string, type: 'symlink' | 'junction' = 'symlink', target?: string): this {
    return this.put(path, type, Buffer.alloc(0), 1_000, target);
  }

  other(path: string): this {
    return this.put(path, 'other', Buffer.alloc(0), 1_000);
  }

  /** The next operation on `path` throws `error`. */
  failNext(path: string, error: Error): this {
    this.failures.set(path, error);
    return this;
  }

  callsFor(path: string): FileSystemCall[] {
    return this.calls.filter((call) => call.path === path);
  }

  async lstat(path: string): Promise<FileStat | undefined> {
    this.record({ op: 'lstat', path });
    const entry = this.entries.get(path);
    return entry === undefined ? undefined : toStat(entry);
  }

  async stat(path: string): Promise<FileStat | undefined> {
    this.record({ op: 'stat', path });
    const resolved = this.resolve(path);
    return resolved === undefined ? undefined : toStat(resolved.entry);
  }

  async exists(path: string): Promise<boolean> {
    return this.entries.has(path);
  }

  async readRange(
    path: string,
    position: number,
    length: number,
    options: ReadRangeOptions = {},
  ): Promise<Buffer> {
    this.record({ op: 'readRange', path, position, length });
    const entry = this.requireEntry(path);
    if (isLink(entry) && options.noFollow === true) {
      throw new AwmError('AWM-FS-005', { details: { reason: 'link-refused' } });
    }
    if (entry.type !== 'file')
      throw new AwmError('AWM-FS-002', { details: { reason: 'not-a-regular-file' } });
    return Buffer.from(entry.content.subarray(position, position + length));
  }

  async readText(path: string, options: ReadTextOptions = {}): Promise<string> {
    this.record({ op: 'readText', path });
    const entry = this.resolve(path)?.entry;
    if (entry === undefined) throw new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    if (entry.type !== 'file')
      throw new AwmError('AWM-FS-002', { details: { reason: 'not-a-regular-file' } });
    const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
    if (entry.content.length > maxBytes) {
      throw new AwmError('AWM-FS-008', { details: { sizeBytes: entry.content.length, maxBytes } });
    }
    return entry.content.toString('utf8');
  }

  async readdir(path: string): Promise<readonly DirEntry[]> {
    throw unsupported(`readdir ${path}`);
  }

  async realpath(path: string): Promise<string> {
    this.record({ op: 'realpath', path });
    const resolved = this.resolve(path);
    if (resolved === undefined) throw new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    return resolved.path;
  }

  async writeTextAtomic(path: string): Promise<void> {
    throw unsupported(`writeTextAtomic ${path}`);
  }

  async mkdirp(path: string): Promise<void> {
    throw unsupported(`mkdirp ${path}`);
  }

  async copyFile(source: string): Promise<void> {
    throw unsupported(`copyFile ${source}`);
  }

  async copyDir(source: string): Promise<CopyReport> {
    throw unsupported(`copyDir ${source}`);
  }

  async rename(source: string): Promise<void> {
    throw unsupported(`rename ${source}`);
  }

  async createDirectoryLink(target: string): Promise<'symlink' | 'junction'> {
    throw unsupported(`createDirectoryLink ${target}`);
  }

  async readLink(path: string): Promise<string> {
    throw unsupported(`readLink ${path}`);
  }

  async removeLink(path: string): Promise<void> {
    throw unsupported(`removeLink ${path}`);
  }

  async removeOwned(path: string): Promise<void> {
    throw unsupported(`removeOwned ${path}`);
  }

  async sha256File(path: string): Promise<string> {
    throw unsupported(`sha256File ${path}`);
  }

  async chmod(path: string): Promise<void> {
    throw unsupported(`chmod ${path}`);
  }

  async setTimes(path: string): Promise<void> {
    throw unsupported(`setTimes ${path}`);
  }

  private put(
    path: string,
    type: FileStat['type'],
    content: Buffer,
    mtimeMs: number,
    target?: string,
  ): this {
    this.entries.set(path, {
      type,
      content,
      mtimeMs,
      ino: this.nextIno++,
      ...(target === undefined ? {} : { target }),
    });
    return this;
  }

  /** Follows link targets (a link without a target, or a missing target, does not resolve). */
  private resolve(
    path: string,
  ): { readonly path: string; readonly entry: MemoryEntry } | undefined {
    let current = path;
    for (let hop = 0; hop <= MAX_LINK_HOPS; hop++) {
      const entry = this.entries.get(current);
      if (entry === undefined) return undefined;
      if (!isLink(entry)) return { path: current, entry };
      if (entry.target === undefined) return undefined;
      current = entry.target;
    }
    return undefined;
  }

  private record(call: FileSystemCall): void {
    this.calls.push(call);
    const failure = this.failures.get(call.path);
    if (failure !== undefined) {
      this.failures.delete(call.path);
      throw failure;
    }
  }

  private requireEntry(path: string): MemoryEntry {
    const entry = this.entries.get(path);
    if (entry === undefined) throw new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    return entry;
  }
}

function isLink(entry: MemoryEntry): boolean {
  return entry.type === 'symlink' || entry.type === 'junction';
}

function toStat(entry: MemoryEntry): FileStat {
  return {
    type: entry.type,
    sizeBytes: entry.content.length,
    mtimeMs: entry.mtimeMs,
    birthtimeMs: entry.mtimeMs,
    mode: entry.type === 'directory' ? 0o40700 : 0o100600,
    dev: 1,
    ino: entry.ino,
  };
}

function unsupported(operation: string): Error {
  return new Error(`MemoryFileSystem does not support ${operation}`);
}
