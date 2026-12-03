/**
 * File-backed registry store (ADR-0003), implementing {@link RegistryStore}.
 *
 * Files in the data root (directory mode 0o700):
 *  - registry.json                      the document (mode 0o600, always replaced atomically);
 *  - registry.lock                      cross-process lock held while writing or preserving a bad file;
 *  - registry.corrupt-<fileStamp>.json  a corrupt or invalid document, renamed aside and never deleted.
 *
 * Reads are served from a cache. update() takes the lock, re-reads the file, applies the pure mutation,
 * validates the result (validateRegistry) and atomically writes it with revision + 1 and updatedAt from
 * the clock - or writes nothing when the mutation changed nothing. Revision, updatedAt and
 * schemaVersion are managed here: whatever the mutation puts there is ignored. The document is
 * validated again in the form it is written in, so the store never writes what it could not read back.
 *
 * Optimistic revision check: right before the file is replaced it is read once more. If it no longer
 * holds the document the mutation was applied to - a writer got past the lock (a lock taken over as
 * stale while its holder slept, a holder in another pid namespace whose pid looks dead) or wrote
 * without it - the mutation is applied again to the new content (mutations are pure and may be
 * retried); after MAX_UPDATE_ATTEMPTS rounds update() fails with AWM-CONC-001 and writes nothing. A
 * newer-schema file found by the check is never overwritten.
 *
 * Bad files:
 *  - Corrupt JSON or invalid content is re-checked under the lock (another window may have replaced
 *    the file meanwhile), renamed aside, logged and reported through `lastLoadError`; the store then
 *    continues with an empty registry. A bad file that cannot be renamed aside is never overwritten:
 *    the read or update fails instead.
 *  - A newer schemaVersion makes the store read-only: the document is served as an empty registry,
 *    update() throws AWM-CFG-004 { reason: 'newer-schema' } and the file is never written. The store
 *    leaves read-only mode by itself once the file holds a supported schema again.
 *  - The same holds for a file of the CURRENT schemaVersion whose only problems are fields or enum
 *    values this build does not know (details.unknownContent): windows of different extension versions
 *    share the file during an update, so such content is a newer build's data - it is neither stripped
 *    by the next write nor moved aside as corrupt.
 *  - Read failures (permissions, oversized file) are propagated and never taken for corruption, so a
 *    file that cannot be read is never replaced.
 *
 * Change detection: an unref'd timer compares the file's stat signature (mtime, size, inode) every
 * pollIntervalMs and re-arms itself after each round; on a difference the file is re-read and
 * onDidChange fires when the document differs from the cached one in revision or content (own updates
 * fire it as well). Loads, polls and updates of one instance run one at a time, in call order; the file
 * lock serializes writers across instances, windows and processes. Documents handed out are frozen.
 */
import * as path from 'node:path';

import { AwmError, isAwmError } from '../../core/errors';
import { Emitter, type Event } from '../../core/events';
import type { Logger } from '../../core/logger';
import {
  REGISTRY_SCHEMA_VERSION,
  emptyRegistry,
  type RegistryDocument,
  type RegistryMutation,
} from '../../domain/registry';
import { fileStamp, type Clock } from '../../shared/clock';
import type { FileStat, FileSystem } from '../fs/types';
import { registryProblemOf, validateRegistry } from './registry-schema';
import type { FileLock, RegistryStore } from './types';

export const DEFAULT_REGISTRY_POLL_INTERVAL_MS = 2_000;
export const REGISTRY_FILE_NAME = 'registry.json';
export const REGISTRY_LOCK_FILE_NAME = 'registry.lock';

const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;
/** Permission bits for group and others; the data root must have none of them (POSIX). */
const GROUP_AND_OTHER_BITS = 0o077;
/** Larger setTimeout delays overflow and fire after 1 ms. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;
/** Names tried for a corrupt copy when several are preserved within the same millisecond. */
const MAX_PRESERVE_ATTEMPTS = 20;
/** Rounds of an update whose file keeps changing between the read and the write (see the check). */
const MAX_UPDATE_ATTEMPTS = 5;
const MAX_LOGGED_WARNINGS = 20;
const UTF8_BOM = '\uFEFF';

export interface FileRegistryStoreDeps {
  readonly fs: FileSystem;
  readonly lock: FileLock;
  readonly clock: Clock;
  /** Absolute path of the extension's data root; created (and kept) with mode 0o700. */
  readonly dataRoot: string;
  readonly logger: Logger;
  /** Interval of the cross-window change detection (default 2000 ms). */
  readonly pollIntervalMs?: number;
  /** Platform whose absolute-path and permission rules apply (default: the host). */
  readonly platform?: NodeJS.Platform;
}

/** Stat identity of the registry file; an atomic replace always changes it. */
interface FileSignature {
  readonly mtimeMs: number;
  readonly sizeBytes: number;
  readonly ino: number;
}

/** Equals no signature (NaN), so the next poll re-reads the file. */
const UNKNOWN_SIGNATURE: FileSignature = { mtimeMs: Number.NaN, sizeBytes: -1, ino: -1 };

/** What the file held when it was read. */
type Snapshot =
  | { readonly kind: 'missing' }
  | {
      readonly kind: 'valid';
      readonly document: RegistryDocument;
      readonly warnings: readonly string[];
      readonly signature: FileSignature;
    }
  | { readonly kind: 'newer-schema'; readonly error: AwmError; readonly signature: FileSignature }
  | { readonly kind: 'corrupt'; readonly error: AwmError; readonly signature: FileSignature };

/** A snapshot after a corrupt file was dealt with (renamed aside, so the file is missing). */
type SettledSnapshot = Exclude<Snapshot, { readonly kind: 'corrupt' }>;

/** A snapshot an update may be based on (a newer-schema file is never replaced). */
type WritableSnapshot = Extract<Snapshot, { readonly kind: 'missing' | 'valid' }>;

interface CacheEntry {
  readonly document: RegistryDocument;
  /** Signature of the file the document was read from or written to; undefined: there was no file. */
  readonly signature: FileSignature | undefined;
}

export class FileRegistryStore implements RegistryStore {
  readonly filePath: string;
  readonly onDidChange: Event<RegistryDocument>;
  private readonly dataRoot: string;
  private readonly lockPath: string;
  private readonly pollIntervalMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly logger: Logger;
  private readonly emitter = new Emitter<RegistryDocument>();
  private cache: CacheEntry | undefined;
  private queue: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private dataRootReady = false;
  private readOnlyMode = false;
  private loadError: AwmError | undefined;
  private loggedWarnings = '';
  private lastPollFailure: string | undefined;

  constructor(private readonly deps: FileRegistryStoreDeps) {
    this.dataRoot = requireAbsolutePath(deps.dataRoot);
    this.pollIntervalMs = requirePollInterval(
      deps.pollIntervalMs ?? DEFAULT_REGISTRY_POLL_INTERVAL_MS,
    );
    this.platform = deps.platform ?? process.platform;
    this.logger = deps.logger.child('registry');
    this.filePath = path.join(this.dataRoot, REGISTRY_FILE_NAME);
    this.lockPath = path.join(this.dataRoot, REGISTRY_LOCK_FILE_NAME);
    this.onDidChange = this.emitter.event;
    this.schedulePoll();
  }

  /** True while the file holds a newer schema or newer content: nothing is written meanwhile. */
  get readOnly(): boolean {
    return this.readOnlyMode;
  }

  /**
   * The latest problem met while loading (AWM-CFG-004): a corrupt or invalid file that was preserved
   * (details.preservedAs names the copy; kept for the lifetime of the store so it can be reported) or
   * a newer schema (cleared when the file is supported again).
   */
  get lastLoadError(): AwmError | undefined {
    return this.loadError;
  }

  async read(): Promise<RegistryDocument> {
    const entry = this.cache ?? (await this.exclusive(() => this.loadIfUncached()));
    return entry.document;
  }

  update(mutation: RegistryMutation): Promise<RegistryDocument> {
    return this.exclusive(() =>
      this.deps.lock.withLock(this.lockPath, () => this.updateLocked(mutation)),
    );
  }

  /**
   * Runs `action` - an operation that replaces the registry file from outside, such as restoring a
   * backup - while this store holds its queue and the cross-process registry lock, then re-reads the
   * file. No window can write the registry meanwhile, so a writer cannot create a fresh file in the gap
   * the replacement opens. Refused with AWM-CFG-004 while the file belongs to a newer version of the
   * extension: this build never replaces such a file.
   */
  replaceExclusively<T>(action: () => Promise<T>): Promise<T> {
    return this.exclusive(() =>
      this.deps.lock.withLock(this.lockPath, async () => {
        const before = await this.readSnapshot();
        if (before.kind === 'newer-schema') {
          this.adopt(before);
          throw before.error;
        }
        try {
          return await action();
        } finally {
          await this.reloadAfterReplacement();
        }
      }),
    );
  }

  /** Never rejects: a file that cannot be read now is read again by the next read() or poll. */
  private async reloadAfterReplacement(): Promise<void> {
    try {
      this.adopt(await this.readSettledSnapshot());
    } catch (error) {
      this.cache = undefined;
      this.logger.error('Registry file could not be re-read after it was replaced', error);
    }
  }

  /** Re-reads the file now if its stat signature changed (the poll does this every interval). */
  checkForChanges(): Promise<void> {
    return this.exclusive(() => this.refreshIfChanged());
  }

  /** Stops change detection and onDidChange; read() and update() keep working. */
  dispose(): void {
    this.disposed = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.emitter.dispose();
  }

  // ----------------------------------------------------------------------------------------------
  // Loading
  // ----------------------------------------------------------------------------------------------

  private async loadIfUncached(): Promise<CacheEntry> {
    return this.cache ?? (await this.load());
  }

  /** Reads the file and caches the result; a corrupt file is dealt with under the lock. */
  private async load(): Promise<CacheEntry> {
    const snapshot = await this.readSnapshot();
    const settled =
      snapshot.kind === 'corrupt'
        ? await this.deps.lock.withLock(this.lockPath, () => this.readSettledSnapshot())
        : snapshot;
    return this.adopt(settled);
  }

  private async refreshIfChanged(): Promise<void> {
    const cached = this.cache;
    if (cached !== undefined && sameSignature(cached.signature, await this.currentSignature())) {
      return;
    }
    await this.load();
  }

  /** Must run under the lock: re-reads the file and renames it aside if it is (still) corrupt. */
  private async readSettledSnapshot(): Promise<SettledSnapshot> {
    const snapshot = await this.readSnapshot();
    if (snapshot.kind !== 'corrupt') return snapshot;
    await this.preserveCorruptFile(snapshot.error);
    return { kind: 'missing' };
  }

  /** Reads, parses and validates the file as it is now. */
  private async readSnapshot(): Promise<Snapshot> {
    // The signature is taken BEFORE the content: a write racing with this read then shows up as a
    // signature difference at the next poll instead of being missed.
    const signature = await this.currentSignature();
    if (signature === undefined) return { kind: 'missing' };
    const text = await this.readFileText();
    return text === undefined ? { kind: 'missing' } : this.interpret(text, signature);
  }

  private async readFileText(): Promise<string | undefined> {
    try {
      return await this.deps.fs.readText(this.filePath);
    } catch (error) {
      if (isAwmError(error) && error.code === 'AWM-FS-001') return undefined; // removed since stat
      throw error;
    }
  }

  private interpret(text: string, signature: FileSignature): Snapshot {
    const parsed = parseJson(text);
    if (!parsed.ok) {
      // No cause: the SyntaxError message quotes file content.
      const error = new AwmError('AWM-CFG-004', {
        details: { reason: 'invalid', problem: 'json-syntax' },
      });
      return { kind: 'corrupt', error, signature };
    }
    try {
      const { document, warnings } = validateRegistry(parsed.value, {
        platform: this.platform,
        // Content only a newer build knows makes the store read-only; it is never stripped or moved.
        unknownContent: 'refuse',
      });
      return { kind: 'valid', document: freezeDeep(document), warnings, signature };
    } catch (error) {
      const problem = registryProblemOf(error);
      if (problem === undefined || !isAwmError(error)) throw error;
      if (problem === 'newer-schema') return { kind: 'newer-schema', error, signature };
      return { kind: 'corrupt', error, signature };
    }
  }

  /** Makes a snapshot the cached state; onDidChange fires when the document differs. */
  private adopt(snapshot: SettledSnapshot): CacheEntry {
    switch (snapshot.kind) {
      case 'valid':
        this.leaveReadOnly();
        this.logWarnings(snapshot.warnings);
        return this.replaceCache({ document: snapshot.document, signature: snapshot.signature });
      case 'missing':
        this.leaveReadOnly();
        return this.replaceCache({ document: this.emptyDocument(), signature: undefined });
      case 'newer-schema':
        this.enterReadOnly(snapshot.error);
        return this.replaceCache({ document: this.emptyDocument(), signature: snapshot.signature });
    }
  }

  /** An unchanged document keeps its identity (only the signature is updated) and fires nothing. */
  private replaceCache(next: CacheEntry): CacheEntry {
    const previous = this.cache;
    if (previous !== undefined && !documentChanged(previous.document, next.document)) {
      this.cache = { document: previous.document, signature: next.signature };
      return this.cache;
    }
    this.cache = next;
    if (previous !== undefined) this.emitter.fire(next.document);
    return next;
  }

  // ----------------------------------------------------------------------------------------------
  // Updating
  // ----------------------------------------------------------------------------------------------

  private async updateLocked(mutation: RegistryMutation): Promise<RegistryDocument> {
    for (let attempt = 1; ; attempt += 1) {
      const snapshot = await this.readSettledSnapshot();
      const current = this.adopt(snapshot);
      if (snapshot.kind === 'newer-schema') throw snapshot.error;
      const next = this.applyMutation(mutation, current.document);
      if (next === undefined) return current.document;
      if (await this.unchangedSince(snapshot)) {
        return await this.write(next, current.document.revision);
      }
      if (attempt >= MAX_UPDATE_ATTEMPTS) {
        throw new AwmError('AWM-CONC-001', {
          details: { reason: 'changed-during-update', attempts: attempt },
        });
      }
      this.logger.warn('Registry file changed while an update was applied; applying it again', {
        attempt,
      });
    }
  }

  /** Optimistic check: true while the file still holds the document `base` was read as. */
  private async unchangedSince(base: WritableSnapshot): Promise<boolean> {
    const now = await this.readSnapshot();
    if (base.kind === 'missing') return now.kind === 'missing';
    return now.kind === 'valid' && !documentChanged(base.document, now.document);
  }

  /** The validated result of the mutation; undefined when it changes nothing. */
  private applyMutation(
    mutation: RegistryMutation,
    current: RegistryDocument,
  ): RegistryDocument | undefined {
    const mutated: unknown = mutation(current);
    const candidate = this.validateCandidate({
      ...(typeof mutated === 'object' && mutated !== null ? mutated : {}),
      schemaVersion: REGISTRY_SCHEMA_VERSION,
      revision: current.revision,
      updatedAt: current.updatedAt,
    });
    return documentChanged(current, candidate) ? candidate : undefined;
  }

  /** Validates a mutation result; an invalid one is the caller's error (AWM-VAL-001). */
  private validateCandidate(candidate: unknown): RegistryDocument {
    try {
      const { document, warnings } = validateRegistry(candidate, { platform: this.platform });
      this.logWarnings(warnings);
      return document;
    } catch (error) {
      if (!isAwmError(error) || registryProblemOf(error) === undefined) throw error;
      throw new AwmError('AWM-VAL-001', {
        cause: error,
        details: { ...error.details, reason: 'invalid-registry-update' },
      });
    }
  }

  private async write(next: RegistryDocument, baseRevision: number): Promise<RegistryDocument> {
    // Validated as written: a revision past the largest safe integer or a clock outside the ISO-8601
    // range would otherwise produce a file every window takes for corrupt and moves aside.
    const saved = freezeDeep(
      this.validateCandidate({
        ...next,
        revision: baseRevision + 1,
        updatedAt: this.deps.clock.now().toISOString(),
      }),
    );
    await this.ensureDataRoot();
    await this.deps.fs.writeTextAtomic(this.filePath, serialize(saved), { mode: FILE_MODE });
    this.replaceCache({ document: saved, signature: await this.signatureAfterWrite() });
    return saved;
  }

  /** Creates the data root (0o700) once and removes group/other permissions from an existing one. */
  private async ensureDataRoot(): Promise<void> {
    if (this.dataRootReady) return;
    await this.deps.fs.mkdirp(this.dataRoot, DIRECTORY_MODE);
    if (this.platform !== 'win32') {
      const info = await this.deps.fs.stat(this.dataRoot);
      if (info !== undefined && (info.mode & GROUP_AND_OTHER_BITS) !== 0) {
        await this.deps.fs.chmod(this.dataRoot, DIRECTORY_MODE);
      }
    }
    this.dataRootReady = true;
  }

  // ----------------------------------------------------------------------------------------------
  // Bad files and read-only mode
  // ----------------------------------------------------------------------------------------------

  /** Renames the corrupt file aside (it is never deleted), then records and logs the problem. */
  private async preserveCorruptFile(problem: AwmError): Promise<void> {
    const preservedAs = await this.renameCorruptFile();
    if (preservedAs === undefined) return; // removed meanwhile: there is nothing left to preserve
    const error = new AwmError('AWM-CFG-004', {
      cause: problem,
      details: { ...problem.details, preservedAs },
    });
    this.loadError = error;
    this.logger.error(
      'Registry file was corrupt or invalid; it was preserved and an empty registry is used',
      error,
    );
  }

  /** Name of the preserved copy; undefined when the file disappeared before it could be moved. */
  private async renameCorruptFile(): Promise<string | undefined> {
    const stamp = fileStamp(this.deps.clock.now());
    for (let attempt = 1; attempt <= MAX_PRESERVE_ATTEMPTS; attempt += 1) {
      const name = `registry.corrupt-${stamp}${attempt === 1 ? '' : `-${attempt}`}.json`;
      try {
        await this.deps.fs.rename(this.filePath, path.join(this.dataRoot, name));
        return name;
      } catch (error) {
        const code = isAwmError(error) ? error.code : undefined;
        if (code === 'AWM-FS-001') return undefined;
        if (code !== 'AWM-FS-010') throw error; // AWM-FS-010: that name is taken, try the next one
      }
    }
    throw new AwmError('AWM-FS-010', { details: { reason: 'corrupt-copy-names-exhausted' } });
  }

  private enterReadOnly(error: AwmError): void {
    if (!this.readOnlyMode) {
      this.logger.warn(
        'Registry file was written by a newer version; the registry is read-only until the extension is updated',
        {
          schemaVersion: error.details.schemaVersion,
          unknownContent: error.details.unknownContent === true,
        },
      );
    }
    this.readOnlyMode = true;
    this.loadError = error;
  }

  private leaveReadOnly(): void {
    if (!this.readOnlyMode) return;
    this.readOnlyMode = false;
    if (registryProblemOf(this.loadError) === 'newer-schema') this.loadError = undefined;
    this.logger.info('Registry file uses a supported schema again; leaving read-only mode');
  }

  /** Logs validation warnings, once per distinct set (the same document is re-read repeatedly). */
  private logWarnings(warnings: readonly string[]): void {
    const key = warnings.join('\n');
    if (key === this.loggedWarnings) return;
    this.loggedWarnings = key;
    for (const warning of warnings.slice(0, MAX_LOGGED_WARNINGS)) {
      this.logger.warn('Registry validation warning', { warning });
    }
    if (warnings.length > MAX_LOGGED_WARNINGS) {
      this.logger.warn('Further registry validation warnings were not logged', {
        count: warnings.length - MAX_LOGGED_WARNINGS,
      });
    }
  }

  // ----------------------------------------------------------------------------------------------
  // Polling and plumbing
  // ----------------------------------------------------------------------------------------------

  private schedulePoll(): void {
    if (this.disposed) return;
    const timer = setTimeout(() => void this.poll(), this.pollIntervalMs);
    timer.unref();
    this.timer = timer;
  }

  /** One change-detection round; never rejects. */
  private async poll(): Promise<void> {
    try {
      await this.checkForChanges();
      this.lastPollFailure = undefined;
    } catch (error) {
      this.reportPollFailure(error);
    }
    this.schedulePoll();
  }

  /** Logs a failed poll once per distinct error code (polls repeat every few seconds). */
  private reportPollFailure(error: unknown): void {
    const code = isAwmError(error) ? error.code : 'unexpected';
    if (code === this.lastPollFailure) return;
    this.lastPollFailure = code;
    this.logger.error('Could not check the registry file for changes', error);
  }

  private async currentSignature(): Promise<FileSignature | undefined> {
    const info = await this.deps.fs.stat(this.filePath);
    return info === undefined ? undefined : signatureOf(info);
  }

  /** The written file's signature; unknown (forcing a re-read at the next poll) if stat fails. */
  private async signatureAfterWrite(): Promise<FileSignature> {
    try {
      return (await this.currentSignature()) ?? UNKNOWN_SIGNATURE;
    } catch (error) {
      this.logger.debug('Could not stat the registry file after writing it', {
        code: isAwmError(error) ? error.code : 'unexpected',
      });
      return UNKNOWN_SIGNATURE;
    }
  }

  private emptyDocument(): RegistryDocument {
    return freezeDeep(emptyRegistry(this.deps.clock.now().toISOString()));
  }

  /** Runs the tasks of this instance one at a time, in call order. */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.then(ignore, ignore);
    return result;
  }
}

function serialize(document: RegistryDocument): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

/** True when the documents differ in revision or content; a different updatedAt alone is no change. */
function documentChanged(a: RegistryDocument, b: RegistryDocument): boolean {
  return a.revision !== b.revision || contentKey(a) !== contentKey(b);
}

function contentKey(document: RegistryDocument): string {
  return JSON.stringify({ ...document, revision: 0, updatedAt: '' });
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    const value: unknown = JSON.parse(text.startsWith(UTF8_BOM) ? text.slice(1) : text);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

function signatureOf(info: FileStat): FileSignature {
  return { mtimeMs: info.mtimeMs, sizeBytes: info.sizeBytes, ino: info.ino };
}

function sameSignature(a: FileSignature | undefined, b: FileSignature | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.mtimeMs === b.mtimeMs && a.sizeBytes === b.sizeBytes && a.ino === b.ino;
}

/** Freezes a JSON-like value and everything inside it. */
function freezeDeep<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value) as unknown[]) freezeDeep(child);
  }
  return value;
}

function requireAbsolutePath(value: string): string {
  if (typeof value !== 'string' || value.includes('\0') || !path.isAbsolute(value)) {
    throw new AwmError('AWM-VAL-001', { details: { field: 'dataRoot', reason: 'not-absolute' } });
  }
  return path.resolve(value);
}

function requirePollInterval(value: number): number {
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TIMER_DELAY_MS) {
    throw new AwmError('AWM-VAL-001', {
      details: { field: 'pollIntervalMs', reason: 'out-of-range' },
    });
  }
  return value;
}

function ignore(): void {
  // Settles the queue regardless of the outcome of the previous task.
}
