/**
 * In-memory stand-in for the four FileSystem operations the git fingerprint reader uses, with the path
 * rules of a chosen platform (Windows by default), so Windows layouts (drive letters, forward-slash git
 * pointers, UNC shares) are testable on any host. It records every path it is asked about, which lets
 * security tests prove that refused locations are never touched.
 */
import * as nodePath from 'node:path';

import { AwmError } from '../../../../src/core/errors';
import type { FileStat, ReadRangeOptions } from '../../../../src/infrastructure/fs/types';
import type { GitMetadataFileSystem } from '../../../../src/modules/workspaces/git-fingerprint';

type MemoryEntry =
  | { readonly type: 'directory' }
  | { readonly type: 'file'; readonly data: Buffer }
  | { readonly type: 'symlink'; readonly target: string }
  | { readonly type: 'other' };

interface Stored {
  /** Spelling as created (what realpath reports). */
  readonly path: string;
  readonly entry: MemoryEntry;
}

const MAX_LINK_DEPTH = 40;

export class MemoryGitFs implements GitMetadataFileSystem {
  /** Every path passed to any operation, in call order. */
  readonly touched: string[] = [];
  readonly reads: Array<{
    readonly path: string;
    readonly length: number;
    readonly noFollow: boolean;
  }> = [];
  private readonly entries = new Map<string, Stored>();

  constructor(
    private readonly lib: nodePath.PlatformPath = nodePath.win32,
    private readonly foldCase = true,
  ) {}

  directory(path: string): this {
    return this.put(path, { type: 'directory' });
  }

  file(path: string, content: string | Buffer): this {
    return this.put(path, { type: 'file', data: Buffer.from(content) });
  }

  link(path: string, target: string): this {
    return this.put(path, { type: 'symlink', target });
  }

  other(path: string): this {
    return this.put(path, { type: 'other' });
  }

  async lstat(path: string): Promise<FileStat | undefined> {
    this.touched.push(path);
    const hit = this.resolve(path, false);
    return hit === undefined ? undefined : statOf(hit.entry);
  }

  async stat(path: string): Promise<FileStat | undefined> {
    this.touched.push(path);
    const hit = this.resolve(path, true);
    return hit === undefined ? undefined : statOf(hit.entry);
  }

  async realpath(path: string): Promise<string> {
    this.touched.push(path);
    const hit = this.resolve(path, true);
    if (hit === undefined) throw new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    return hit.path;
  }

  async readRange(
    path: string,
    position: number,
    length: number,
    options: ReadRangeOptions = {},
  ): Promise<Buffer> {
    this.touched.push(path);
    this.reads.push({ path, length, noFollow: options.noFollow === true });
    const own = this.resolve(path, false);
    if (own === undefined) throw new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    if (options.noFollow === true && own.entry.type === 'symlink') {
      throw new AwmError('AWM-FS-005', { details: { reason: 'link-refused' } });
    }
    const hit = this.resolve(path, true);
    if (hit?.entry.type !== 'file') {
      throw new AwmError('AWM-FS-002', { details: { reason: 'not-a-regular-file' } });
    }
    return Buffer.from(hit.entry.data.subarray(position, position + length));
  }

  private key(path: string): string {
    const normalized = this.trim(this.lib.normalize(path));
    return this.foldCase ? normalized.toLowerCase() : normalized;
  }

  private trim(path: string): string {
    const root = this.lib.parse(path).root;
    return path.length > root.length ? path.replace(/[\\/]+$/, '') : path;
  }

  private put(path: string, entry: MemoryEntry): this {
    const normalized = this.trim(this.lib.normalize(path));
    const parent = this.lib.dirname(normalized);
    if (parent !== normalized && !this.entries.has(this.key(parent))) this.directory(parent);
    this.entries.set(this.key(normalized), { path: normalized, entry });
    return this;
  }

  /** Resolves links in every segment; the last one too when `followLast`. */
  private resolve(path: string, followLast: boolean, depth = 0): Stored | undefined {
    if (depth > MAX_LINK_DEPTH) throw new AwmError('AWM-FS-006', { details: { errno: 'ELOOP' } });
    const normalized = this.trim(this.lib.normalize(path));
    const root = this.lib.parse(normalized).root;
    const segments = normalized
      .slice(root.length)
      .split(/[\\/]+/)
      .filter(Boolean);
    let current: Stored = this.entries.get(this.key(root)) ?? {
      path: root,
      entry: { type: 'directory' },
    };
    for (const [index, segment] of segments.entries()) {
      const hit = this.entries.get(this.key(this.lib.join(current.path, segment)));
      if (hit === undefined) return undefined;
      const isLast = index === segments.length - 1;
      if (hit.entry.type === 'symlink' && (!isLast || followLast)) {
        const target = this.lib.resolve(this.lib.dirname(hit.path), hit.entry.target);
        const resolved = this.resolve(target, true, depth + 1);
        if (resolved === undefined) return undefined;
        current = resolved;
      } else {
        current = hit;
      }
    }
    return current;
  }
}

function statOf(entry: MemoryEntry): FileStat {
  return {
    type: entry.type,
    sizeBytes: entry.type === 'file' ? entry.data.length : 0,
    mtimeMs: 0,
    birthtimeMs: 0,
    mode: 0o644,
    dev: 1,
    ino: 0,
  };
}
