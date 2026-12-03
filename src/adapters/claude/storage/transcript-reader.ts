/**
 * BoundedTranscriptReader: session metadata from a Claude Code transcript without ever reading the whole
 * file (docs/research/SESSION_STORAGE_RESEARCH.md §3.2, §7.1; ADR-0011):
 *  - the file name must be "<uuid>.jsonl": the session id is validated before any path is built from it;
 *  - the folder holding the transcript must be a real directory and the transcript a regular file; links
 *    and junctions are refused with AWM-FS-005 before anything is read (callers record an anomaly);
 *  - only a head and a tail window (default 64 KiB each) are read, both with O_NOFOLLOW, and the file is
 *    read in one piece only when it is not larger than the two windows together;
 *  - the `<id>/custom-title.json` sidecar is read only when it is a regular file of at most 16 KiB inside a
 *    real session folder;
 *  - prompt previews (first prompt and `last-prompt`) are extracted only when `previews` is enabled, the
 *    privacy setting of TranscriptReadOptions; titles, summary and tag are always derived;
 *  - ownership facts come from both windows: the last `session-owner` identity, the union of its
 *    restriction markers and the union of the organizations named by `hybrid-organization` records;
 *  - results are kept in an LRU cache (2000 entries) and reused only while the file's (dev, ino, size,
 *    mtime) is unchanged; the sidecar title is looked up on every read because it changes independently.
 * Strings taken from transcripts are length-limited and never logged; log entries carry codes and counts.
 * Like every Node.js reader, the checks cannot exclude a parent folder being swapped for a link between the
 * folder check and the open (no openat in Node.js); NodeFileSystem's handle identity check narrows it.
 */
import * as nodePath from 'node:path';

import { AwmError, toAwmError } from '../../../core/errors';
import { NULL_LOGGER, type Logger } from '../../../core/logger';
import type { FileStat, FileSystem } from '../../../infrastructure/fs/types';
import type { TranscriptMetadata, TranscriptReadOptions, TranscriptReader } from '../types';
import {
  entryKindOf,
  requireSessionFolder,
  requireTranscriptFile,
  sessionNotFound,
  type EntryKind,
} from './fs-entries';
import { LruCache } from './lru-cache';
import { CUSTOM_TITLE_SIDECAR_NAME, sessionIdOfTranscriptFileName } from './names';
import { sidecarCustomTitle } from './transcript-fields';
import { scanTranscript, toTranscriptMetadata, type TranscriptScan } from './transcript-scan';

/** Bytes per head/tail window (the official lister uses 64 KiB as well). */
export const DEFAULT_TRANSCRIPT_WINDOW_BYTES = 64 * 1024;
/** Upper bound for a caller-supplied window, so a window can never become a whole-file read. */
export const MAX_TRANSCRIPT_WINDOW_BYTES = 1024 * 1024;
/** The custom-title sidecar is a tiny JSON document; larger files are ignored. */
export const CUSTOM_TITLE_SIDECAR_MAX_BYTES = 16 * 1024;
export const DEFAULT_TRANSCRIPT_CACHE_ENTRIES = 2000;

export interface BoundedTranscriptReaderOptions {
  readonly fs: FileSystem;
  /** Path syntax of the transcript paths (default: the host platform). */
  readonly platform?: NodeJS.Platform;
  readonly logger?: Logger;
  /** Maximum number of cached results (default 2000). */
  readonly cacheEntries?: number;
}

interface TranscriptTarget {
  readonly filePath: string;
  /** Folder holding the transcript: `<configDir>/projects/<encoded-cwd>`. */
  readonly folder: string;
  readonly sessionId: string;
}

interface CachedScan {
  /** dev:ino:size:mtimeMs of the transcript when it was scanned. */
  readonly identity: string;
  readonly scan: TranscriptScan;
}

export class BoundedTranscriptReader implements TranscriptReader {
  private readonly fs: FileSystem;
  private readonly path: nodePath.PlatformPath;
  private readonly logger: Logger;
  private readonly cache: LruCache<string, CachedScan>;

  constructor(options: BoundedTranscriptReaderOptions) {
    this.fs = options.fs;
    this.path =
      (options.platform ?? process.platform) === 'win32' ? nodePath.win32 : nodePath.posix;
    this.logger = options.logger ?? NULL_LOGGER;
    this.cache = new LruCache(options.cacheEntries ?? DEFAULT_TRANSCRIPT_CACHE_ENTRIES);
  }

  /**
   * Metadata of the transcript at `filePath` (absolute, "<uuid>.jsonl"). AWM-VAL-001 for any other path or
   * an invalid window size; AWM-FS-005 when the transcript or its folder is a link; AWM-SES-001 when it is
   * missing; AWM-FS-002 when it is not a regular file or cannot be read.
   */
  async read(filePath: string, options: TranscriptReadOptions): Promise<TranscriptMetadata> {
    const windowBytes = windowBytesOf(options.windowBytes);
    const target = this.targetOf(filePath);
    await requireSessionFolder(this.fs, target.folder);
    const stat = await requireTranscriptFile(this.fs, target.filePath);
    const previews = options.previews === true;
    const scan = await this.cachedScan(target.filePath, stat, windowBytes, previews);
    const sidecarTitle =
      scan.tail.customTitle === undefined ? await this.sidecarTitle(target) : undefined;
    return toTranscriptMetadata(target.sessionId, scan, sidecarTitle);
  }

  private targetOf(filePath: string): TranscriptTarget {
    const sessionId =
      typeof filePath === 'string' && this.path.isAbsolute(filePath)
        ? sessionIdOfTranscriptFileName(this.path.basename(filePath))
        : undefined;
    if (sessionId === undefined) {
      throw new AwmError('AWM-VAL-001', {
        details: { field: 'transcriptPath', reason: 'not-a-transcript-path' },
      });
    }
    return { filePath, folder: this.path.dirname(filePath), sessionId };
  }

  private async cachedScan(
    filePath: string,
    stat: FileStat,
    windowBytes: number,
    previews: boolean,
  ): Promise<TranscriptScan> {
    const key = `${previews ? 'previews' : 'plain'}:${windowBytes}:${filePath}`;
    const identity = `${stat.dev}:${stat.ino}:${stat.sizeBytes}:${stat.mtimeMs}`;
    const cached = this.cache.get(key);
    if (cached?.identity === identity) return cached.scan;
    const scan = await this.scan(filePath, stat.sizeBytes, windowBytes, previews);
    this.cache.set(key, { identity, scan });
    if (scan.invalidLines > 0) {
      this.logger.debug('Transcript has unparseable lines', {
        invalidLines: scan.invalidLines,
        health: scan.health,
      });
    }
    return scan;
  }

  /** One read when the file fits in two windows, otherwise exactly one head and one tail window. */
  private async scan(
    filePath: string,
    sizeBytes: number,
    windowBytes: number,
    previews: boolean,
  ): Promise<TranscriptScan> {
    if (sizeBytes <= 2 * windowBytes) {
      const text = await this.readWindow(filePath, 0, sizeBytes);
      return scanTranscript({ text, atStart: true, atEnd: true }, undefined, previews);
    }
    const head = await this.readWindow(filePath, 0, windowBytes);
    const tail = await this.readWindow(filePath, sizeBytes - windowBytes, windowBytes);
    return scanTranscript(
      { text: head, atStart: true, atEnd: false },
      { text: tail, atStart: false, atEnd: true },
      previews,
    );
  }

  /** A bounded O_NOFOLLOW read; a transcript that vanished since the check is AWM-SES-001. */
  private async readWindow(filePath: string, position: number, length: number): Promise<string> {
    if (length === 0) return '';
    try {
      const bytes = await this.fs.readRange(filePath, position, length, { noFollow: true });
      return bytes.toString('utf8');
    } catch (error) {
      const failure = toAwmError(error, 'AWM-FS-002');
      throw failure.code === 'AWM-FS-001'
        ? sessionNotFound('transcript-vanished', failure)
        : failure;
    }
  }

  /** Title of `<folder>/<id>/custom-title.json`; any problem means "no sidecar title". */
  private async sidecarTitle(target: TranscriptTarget): Promise<string | undefined> {
    const sessionFolder = this.path.join(target.folder, target.sessionId);
    const file = this.path.join(sessionFolder, CUSTOM_TITLE_SIDECAR_NAME);
    try {
      const folderKind = entryKindOf(await this.fs.lstat(sessionFolder));
      if (folderKind !== 'directory') return this.sidecarSkipped(folderKind);
      const stat = await this.fs.lstat(file);
      if (stat?.type !== 'file') return this.sidecarSkipped(entryKindOf(stat));
      if (stat.sizeBytes > CUSTOM_TITLE_SIDECAR_MAX_BYTES) return this.sidecarSkipped('too-large');
      const bytes = await this.fs.readRange(file, 0, CUSTOM_TITLE_SIDECAR_MAX_BYTES, {
        noFollow: true,
      });
      return sidecarCustomTitle(bytes.toString('utf8'));
    } catch (error) {
      this.logger.debug('Custom title sidecar is not readable', { code: toAwmError(error).code });
      return undefined;
    }
  }

  /** A missing sidecar is normal; links, oversized files and special files are noted (no path logged). */
  private sidecarSkipped(reason: EntryKind | 'too-large'): undefined {
    if (reason !== 'missing') this.logger.debug('Custom title sidecar ignored', { reason });
    return undefined;
  }
}

function windowBytesOf(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TRANSCRIPT_WINDOW_BYTES;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TRANSCRIPT_WINDOW_BYTES) {
    throw new AwmError('AWM-VAL-001', {
      details: { field: 'windowBytes', reason: 'out-of-range' },
    });
  }
  return value;
}
