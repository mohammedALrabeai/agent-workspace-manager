/**
 * File-based backups (ADR-0004, DATA_STORAGE_MODEL):
 *
 *   <dataRoot>/backups/<id>/files/<root index>/<root name>/...  copies (folders 0700, files keep their mode)
 *   <dataRoot>/backups/<id>/manifest.json                         written LAST, atomically and exclusively
 *   <dataRoot>/backups/<id>/in-progress.json                      { pid, startedAt } while the copy runs
 *
 * create():
 *  - every requested path must be absolute; a missing path simply contributes nothing;
 *  - links are never followed: a requested link or a link met while walking a directory is recorded in
 *    manifest.links with its raw target; files are copied with the FileSystem port (which refuses link
 *    sources) and hashed after copying (SHA-256 + size of what is really in the backup);
 *  - credential material is never copied: isSensitiveRelativePath is applied to every path segment below a
 *    requested directory, to the name of a requested file/link and to the raw target of every link. Only
 *    the NUMBER of excluded entries is recorded (in the description); their names are never written;
 *  - more than maxTotalBytes (default 2 GiB) aborts with AWM-BAK-001; any failure removes the partial
 *    backup folder through removeOwned (owned root <dataRoot>/backups);
 *  - requested paths may not overlap the backups folder or the quarantine (AWM-VAL-001).
 * A folder without manifest.json is an incomplete backup: list()/get() ignore it and applyRetention()
 * removes it once nobody is writing it (not active here; creator pid dead, this process, or stale marker).
 *
 * restore(): verifies the selected backup files first (AWM-BAK-002, nothing is touched), then restores
 * recorded directories (parents first), files and links. A differing current entry is moved to
 * <dataRoot>/quarantine/restore-<id>/ first (preserveCurrent, default true); with preserveCurrent false a
 * regular file is overwritten in place and any other occupant is skipped. Files are never written through
 * a link that replaced a recorded directory. Entries a legitimate manifest cannot contain (inside the
 * extension's backups/quarantine folders, or naming credential material) are refused. Per-entry failures
 * and refusals are reported in `skipped`.
 * One instance per process is expected (incomplete-backup ownership is tracked in memory).
 */
import * as path from 'node:path';

import { AwmError, isAwmError, toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type {
  BackupFileEntry,
  BackupKind,
  BackupLinkEntry,
  BackupManifest,
  SettingsSnapshotEntry,
} from '../../domain/transactions';
import { isProcessAlive } from '../../infrastructure/fs';
import type { DirEntry, FileStat, FileSystem } from '../../infrastructure/fs/types';
import { isUuid, type Clock, type IdGenerator } from '../../shared/clock';
import { isSensitiveRelativePath } from '../../shared/sensitive-files';
import {
  isSameOrInside,
  pathKey,
  Quarantine,
  requireAbsolutePath,
  samePath,
} from '../recovery/quarantine';
import type {
  BackupRequest,
  BackupService,
  BackupSummary,
  BackupVerification,
  RestoreGuard,
  RestoreOptions,
  RestoreReport,
  RetentionPolicy,
} from './types';

/** Default {@link BackupRequest.maxTotalBytes}: 2 GiB. */
export const DEFAULT_MAX_BACKUP_BYTES = 2 * 1024 ** 3;
/** An incomplete backup whose marker is older than this is removable even if its pid is alive again. */
export const DEFAULT_INCOMPLETE_BACKUP_STALE_MS = 24 * 60 * 60 * 1000;
/**
 * A backup folder without a marker is abandoned only when it is older than this: every backup is
 * marker-less for the instant between creating its folder and writing the marker, and another window's
 * retention must not take that instant for an abandoned backup.
 */
export const MARKERLESS_BACKUP_GRACE_MS = 5 * 60 * 1000;
/** Folder in the data root in which a restore stages the file it is about to put in place. */
export const RESTORE_STAGING_DIRECTORY = 'restore-staging';

const BACKUPS_DIRECTORY = 'backups';
const FILES_DIRECTORY = 'files';
const MANIFEST_FILE = 'manifest.json';
const MARKER_FILE = 'in-progress.json';
const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const MAX_MARKER_BYTES = 4096;
const MAX_DESCRIPTION_LENGTH = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SHA256_HEX = /^[0-9a-f]{64}$/;
/** Machine-readable operation ids such as "history.share". */
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const BACKUP_KINDS: readonly BackupKind[] = ['automatic', 'manual'];
const SETTINGS_SCOPES: readonly SettingsSnapshotEntry['scope'][] = [
  'global',
  'workspace',
  'workspaceFolder',
];
const LINK_TYPES: readonly BackupLinkEntry['linkType'][] = ['symlink', 'junction'];

export interface FileBackupServiceDeps {
  readonly fs: FileSystem;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Absolute extension data root; backups live in <dataRoot>/backups. */
  readonly dataRoot: string;
  readonly logger: Logger;
  /** Platform whose case-folding and manifest path rules apply (default: the host). Paths are validated with host rules. */
  readonly platform?: NodeJS.Platform;
  /** Where restore moves differing current entries (default: <dataRoot>/quarantine). */
  readonly quarantine?: Quarantine;
  /** PID recorded in the in-progress marker (default: process.pid). */
  readonly pid?: number;
  /** Liveness probe for marker owners (default: signal-0 probe). */
  readonly isPidAlive?: (pid: number) => boolean;
  /** Owners of files that must be restored under their own protection (e.g. the registry lock). */
  readonly restoreGuards?: readonly RestoreGuard[];
  /** See {@link DEFAULT_INCOMPLETE_BACKUP_STALE_MS}. */
  readonly incompleteStaleAfterMs?: number;
}

interface BackupPlan {
  readonly kind: BackupKind;
  readonly operation: string;
  readonly description: string;
  readonly paths: readonly string[];
  readonly settings: readonly SettingsSnapshotEntry[];
  readonly transactionId: string | undefined;
  readonly maxTotalBytes: number;
}

type FolderState =
  | { readonly id: string; readonly state: 'complete'; readonly manifest: BackupManifest }
  | { readonly id: string; readonly state: 'incomplete' }
  | { readonly id: string; readonly state: 'corrupt' };

interface Marker {
  readonly pid: number;
  readonly startedAt: string;
}

interface Selection {
  readonly files: readonly BackupFileEntry[];
  readonly links: readonly BackupLinkEntry[];
  /** Recorded directories to restore, parents first. */
  readonly directories: readonly string[];
  /** Keys of every directory recorded in the manifest. */
  readonly recordedDirectories: ReadonlySet<string>;
  /** Entries refused because they point into the extension's own backups/quarantine folders. */
  readonly refused: readonly string[];
}

interface FileCheck {
  readonly missing: string[];
  readonly mismatched: string[];
}

/** Mutable state of one create() run. */
class Snapshot {
  readonly files: BackupFileEntry[] = [];
  readonly links: BackupLinkEntry[] = [];
  readonly directories: string[] = [];
  excluded = 0;
  private totalBytes = 0;

  constructor(
    readonly filesRoot: string,
    private readonly maxTotalBytes: number,
  ) {}

  /** AWM-BAK-001 when `bytes` more would exceed the limit. */
  reserve(bytes: number): void {
    if (this.totalBytes + bytes > this.maxTotalBytes) {
      throw new AwmError('AWM-BAK-001', {
        details: { reason: 'size-limit', maxTotalBytes: this.maxTotalBytes },
      });
    }
  }

  add(bytes: number): void {
    this.reserve(bytes);
    this.totalBytes += bytes;
  }
}

/** Mutable state of one restore() run. */
class RestoreRun {
  restoredFiles = 0;
  restoredLinks = 0;
  readonly quarantined: string[] = [];
  readonly skipped: string[];
  /** Recorded directories confirmed to be real directories (not links) during this run. */
  readonly verifiedDirectories = new Set<string>();

  constructor(
    readonly preserveCurrent: boolean,
    readonly label: string,
    readonly recordedDirectories: ReadonlySet<string>,
    refused: readonly string[],
  ) {
    this.skipped = [...refused];
  }

  report(settings: readonly SettingsSnapshotEntry[]): RestoreReport {
    return {
      restoredFiles: this.restoredFiles,
      restoredLinks: this.restoredLinks,
      quarantined: [...this.quarantined],
      skipped: [...this.skipped],
      settings,
    };
  }
}

export class FileBackupService implements BackupService {
  readonly rootPath: string;
  private readonly fs: FileSystem;
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly logger: Logger;
  private readonly platform: NodeJS.Platform;
  private readonly quarantine: Quarantine;
  private readonly pid: number;
  private readonly isPidAlive: (pid: number) => boolean;
  private readonly incompleteStaleAfterMs: number;
  private readonly restoreGuards: readonly RestoreGuard[];
  private readonly stagingRoot: string;
  /** Backups this instance is writing right now (never removed by retention). */
  private readonly active = new Set<string>();

  constructor(deps: FileBackupServiceDeps) {
    this.platform = deps.platform ?? process.platform;
    const dataRoot = requireAbsolutePath(deps.dataRoot, 'dataRoot');
    this.rootPath = path.join(dataRoot, BACKUPS_DIRECTORY);
    this.stagingRoot = path.join(dataRoot, RESTORE_STAGING_DIRECTORY);
    this.fs = deps.fs;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.logger = deps.logger.child('backup');
    this.quarantine =
      deps.quarantine ??
      new Quarantine({
        fs: deps.fs,
        clock: deps.clock,
        ids: deps.ids,
        dataRoot,
        logger: deps.logger,
        platform: this.platform,
      });
    this.pid = requirePositiveInteger(deps.pid ?? process.pid, 'pid');
    this.isPidAlive = deps.isPidAlive ?? isProcessAlive;
    this.restoreGuards = deps.restoreGuards ?? [];
    this.incompleteStaleAfterMs = requirePositiveInteger(
      deps.incompleteStaleAfterMs ?? DEFAULT_INCOMPLETE_BACKUP_STALE_MS,
      'incompleteStaleAfterMs',
    );
  }

  // ----------------------------------------------------------------------------------------------
  // create
  // ----------------------------------------------------------------------------------------------

  async create(request: BackupRequest): Promise<BackupManifest> {
    const plan = this.planBackup(request);
    await this.refuseOverlaps(plan.paths);
    try {
      return await this.createFromPlan(plan);
    } catch (error) {
      throw backupFailed(error);
    }
  }

  private planBackup(request: BackupRequest): BackupPlan {
    if (typeof request !== 'object' || request === null) throw invalid('request', 'not-an-object');
    if (!isOneOf(request.kind, BACKUP_KINDS)) throw invalid('kind', 'invalid-kind');
    if (typeof request.operation !== 'string' || !IDENTIFIER.test(request.operation)) {
      throw invalid('operation', 'invalid-identifier');
    }
    if (
      typeof request.description !== 'string' ||
      request.description.length > MAX_DESCRIPTION_LENGTH
    ) {
      throw invalid('description', 'invalid-description');
    }
    if (!Array.isArray(request.paths)) throw invalid('paths', 'not-an-array');
    const transactionId = request.transactionId;
    if (
      transactionId !== undefined &&
      (typeof transactionId !== 'string' || !isUuid(transactionId))
    ) {
      throw invalid('transactionId', 'not-a-uuid');
    }
    return {
      kind: request.kind,
      operation: request.operation,
      description: request.description,
      paths: request.paths.map((requested) => this.requireBackupRoot(requested)),
      settings: requireSettings(request.settings),
      transactionId,
      maxTotalBytes: requirePositiveInteger(
        request.maxTotalBytes ?? DEFAULT_MAX_BACKUP_BYTES,
        'maxTotalBytes',
      ),
    };
  }

  private requireBackupRoot(value: unknown): string {
    const resolved = requireAbsolutePath(value, 'paths');
    if (path.dirname(resolved) === resolved) throw invalid('paths', 'filesystem-root');
    return resolved;
  }

  /**
   * A backup must never contain (or be inside) the backups folder - it would copy itself - nor the
   * quarantine, whose items restore() refuses to write back.
   */
  private async refuseOverlaps(paths: readonly string[]): Promise<void> {
    const roots: ReadonlyArray<readonly [string, string]> = [
      [await this.canonicalize(this.rootPath), 'overlaps-backups-root'],
      [await this.canonicalize(this.quarantine.rootPath), 'overlaps-quarantine-root'],
    ];
    for (const requested of paths) {
      // The entry itself is not resolved: a requested link stays a link and is never followed.
      const parent = await this.canonicalize(path.dirname(requested));
      const candidate = path.join(parent, path.basename(requested));
      for (const [root, reason] of roots) {
        if (
          isSameOrInside(candidate, root, this.platform) ||
          isSameOrInside(root, candidate, this.platform)
        ) {
          throw invalid('paths', reason);
        }
      }
    }
  }

  /** realpath of the longest resolvable prefix plus the remaining segments (never throws). */
  private async canonicalize(target: string): Promise<string> {
    try {
      return await this.fs.realpath(target);
    } catch {
      const parent = path.dirname(target);
      if (parent === target) return target;
      return path.join(await this.canonicalize(parent), path.basename(target));
    }
  }

  private async createFromPlan(plan: BackupPlan): Promise<BackupManifest> {
    await this.fs.mkdirp(this.rootPath, DIRECTORY_MODE);
    const id = this.newBackupId();
    await this.claimFolder(id);
    this.active.add(id);
    try {
      const snapshot = await this.snapshot(id, plan);
      const manifest = buildManifest(id, plan, snapshot, this.clock.now());
      await this.fs.writeTextAtomic(this.manifestPath(id), serialize(manifest), {
        mode: FILE_MODE,
        exclusive: true,
      });
      await this.removeMarker(id);
      this.logger.info('Backup created', {
        backupId: id,
        kind: manifest.kind,
        files: manifest.files.length,
        links: manifest.links.length,
        excluded: snapshot.excluded,
      });
      return manifest;
    } catch (error) {
      await this.discardFolder(id);
      throw error;
    } finally {
      this.active.delete(id);
    }
  }

  private newBackupId(): string {
    const id = this.ids.uuid();
    if (!isUuid(id)) {
      throw new AwmError('AWM-INT-001', { details: { reason: 'invalid-generated-id' } });
    }
    return id;
  }

  /** Never reuses a folder; the marker tells other processes that this backup is being written. */
  private async claimFolder(id: string): Promise<void> {
    if ((await this.fs.lstat(this.folderPath(id))) !== undefined) {
      throw new AwmError('AWM-BAK-001', { details: { reason: 'id-collision' } });
    }
    const marker: Marker = { pid: this.pid, startedAt: this.clock.now().toISOString() };
    try {
      await this.fs.writeTextAtomic(this.markerPath(id), serialize(marker), {
        mode: FILE_MODE,
        exclusive: true,
      });
    } catch (error) {
      await this.discardFolder(id);
      throw error;
    }
  }

  private async snapshot(id: string, plan: BackupPlan): Promise<Snapshot> {
    const snapshot = new Snapshot(this.filesRoot(id), plan.maxTotalBytes);
    await this.fs.mkdirp(snapshot.filesRoot, DIRECTORY_MODE);
    for (const [index, root] of plan.paths.entries()) {
      await this.snapshotRoot(snapshot, root, `${index}/${path.basename(root)}`);
    }
    return snapshot;
  }

  private async snapshotRoot(snapshot: Snapshot, root: string, relative: string): Promise<void> {
    const info = await this.fs.lstat(root);
    if (info === undefined) {
      this.logger.debug('A requested backup path does not exist; nothing to copy');
      return;
    }
    if (info.type === 'directory') {
      snapshot.directories.push(root);
      await this.walk(snapshot, root, relative);
      return;
    }
    // A requested file or link is judged by its own name: credential files are never backed up.
    if (isSensitiveRelativePath(path.basename(root))) {
      snapshot.excluded += 1;
      return;
    }
    await this.snapshotEntry(snapshot, root, relative, info.type);
  }

  /** Recursive walk that never follows links; sensitive names exclude the entry (and its subtree). */
  private async walk(snapshot: Snapshot, directory: string, relativeDir: string): Promise<void> {
    for (const entry of await this.fs.readdir(directory)) {
      if (isSensitiveRelativePath(entry.name)) {
        snapshot.excluded += 1;
        continue;
      }
      const child = path.join(directory, entry.name);
      const relative = `${relativeDir}/${entry.name}`;
      if (entry.type === 'directory') {
        snapshot.directories.push(child);
        await this.walk(snapshot, child, relative);
      } else {
        await this.snapshotEntry(snapshot, child, relative, entry.type);
      }
    }
  }

  private async snapshotEntry(
    snapshot: Snapshot,
    source: string,
    relative: string,
    type: FileStat['type'],
  ): Promise<void> {
    switch (type) {
      case 'file':
        await this.copyIntoBackup(snapshot, source, relative);
        return;
      case 'symlink':
      case 'junction':
        await this.recordLink(snapshot, source, type);
        return;
      case 'directory':
      case 'other':
        // Sockets, FIFOs and devices are never copied (nor an entry that changed type meanwhile).
        this.logger.debug('Skipped an entry that is not a regular file or link', { type });
        return;
    }
  }

  private async copyIntoBackup(
    snapshot: Snapshot,
    source: string,
    relative: string,
  ): Promise<void> {
    const before = await this.fs.lstat(source);
    if (before?.type !== 'file') {
      // Removed or replaced since it was listed: a link is recorded as a link, anything else skipped.
      if (before !== undefined) await this.snapshotEntry(snapshot, source, relative, before.type);
      return;
    }
    snapshot.reserve(before.sizeBytes);
    const destination = backupFilePath(snapshot.filesRoot, relative);
    await this.fs.mkdirp(path.dirname(destination), DIRECTORY_MODE);
    await this.fs.copyFile(source, destination);
    const copied = await this.fs.lstat(destination);
    if (copied?.type !== 'file') {
      throw new AwmError('AWM-FS-003', { details: { reason: 'copy-not-found' } });
    }
    snapshot.add(copied.sizeBytes);
    snapshot.files.push({
      relativePath: relative,
      originalPath: source,
      sha256: await this.fs.sha256File(destination),
      sizeBytes: copied.sizeBytes,
      mode: before.mode & 0o777,
    });
  }

  /** Records the raw target; a link that names credential material is excluded like the file itself. */
  private async recordLink(
    snapshot: Snapshot,
    source: string,
    type: 'symlink' | 'junction',
  ): Promise<void> {
    const target = await this.fs.readLink(source);
    if (isSensitiveRelativePath(target)) {
      snapshot.excluded += 1;
      return;
    }
    snapshot.links.push({ originalPath: source, target, linkType: type });
  }

  // ----------------------------------------------------------------------------------------------
  // list / get / verify
  // ----------------------------------------------------------------------------------------------

  async list(): Promise<readonly BackupSummary[]> {
    const folders = await this.scanFolders();
    return folders
      .flatMap((folder) => (folder.state === 'complete' ? [summarize(folder.manifest)] : []))
      .sort(newestFirst);
  }

  async get(id: string): Promise<BackupManifest> {
    const folder = await this.inspectFolder(requireBackupId(id));
    if (folder.state === 'complete') return folder.manifest;
    if (folder.state === 'incomplete') {
      throw new AwmError('AWM-BAK-003', { details: { backupId: folder.id } });
    }
    throw new AwmError('AWM-BAK-002', {
      details: { backupId: folder.id, reason: 'manifest-invalid' },
    });
  }

  async verify(id: string): Promise<BackupVerification> {
    const folder = await this.inspectFolder(requireBackupId(id));
    if (folder.state === 'incomplete') {
      throw new AwmError('AWM-BAK-003', { details: { backupId: folder.id } });
    }
    if (folder.state === 'corrupt') {
      return { id: folder.id, ok: false, missing: [], mismatched: [], manifestValid: false };
    }
    const check = await this.checkFiles(folder.id, folder.manifest.files);
    const ok = check.missing.length === 0 && check.mismatched.length === 0;
    return { id: folder.id, ok, ...check, manifestValid: true };
  }

  private async scanFolders(): Promise<FolderState[]> {
    let entries: readonly DirEntry[];
    try {
      entries = await this.fs.readdir(this.rootPath);
    } catch (error) {
      if (isAwmError(error) && error.code === 'AWM-FS-001') return [];
      throw error;
    }
    const folders: FolderState[] = [];
    for (const entry of entries) {
      if (entry.type === 'directory' && isUuid(entry.name)) {
        folders.push(await this.inspectFolder(entry.name));
      }
    }
    return folders;
  }

  /** 'incomplete' covers "no such folder" too; a folder or manifest that is a link is 'corrupt'. */
  private async inspectFolder(id: string): Promise<FolderState> {
    const folder = await this.fs.lstat(this.folderPath(id));
    if (folder === undefined) return { id, state: 'incomplete' };
    if (folder.type !== 'directory') return { id, state: 'corrupt' };
    const manifestInfo = await this.fs.lstat(this.manifestPath(id));
    if (manifestInfo === undefined) return { id, state: 'incomplete' };
    if (manifestInfo.type !== 'file') return { id, state: 'corrupt' };
    try {
      const text = await this.fs.readText(this.manifestPath(id), { maxBytes: MAX_MANIFEST_BYTES });
      const manifest = parseManifest(text, id, this.platform);
      if (manifest !== undefined) return { id, state: 'complete', manifest };
    } catch (error) {
      this.logger.warn('Could not read a backup manifest', {
        backupId: id,
        code: toAwmError(error).code,
      });
    }
    return { id, state: 'corrupt' };
  }

  /** Missing / not-a-regular-file / size or SHA-256 mismatch, per relative path. */
  private async checkFiles(id: string, files: readonly BackupFileEntry[]): Promise<FileCheck> {
    const check: FileCheck = { missing: [], mismatched: [] };
    for (const entry of files) {
      const file = backupFilePath(this.filesRoot(id), entry.relativePath);
      const info = await this.fs.lstat(file);
      if (info === undefined) check.missing.push(entry.relativePath);
      else if (!(await this.hasContent(file, info, entry)))
        check.mismatched.push(entry.relativePath);
    }
    return check;
  }

  private async hasContent(file: string, info: FileStat, entry: BackupFileEntry): Promise<boolean> {
    return (
      info.type === 'file' &&
      info.sizeBytes === entry.sizeBytes &&
      (await this.fs.sha256File(file)) === entry.sha256
    );
  }

  // ----------------------------------------------------------------------------------------------
  // restore
  // ----------------------------------------------------------------------------------------------

  async restore(id: string, options: RestoreOptions = {}): Promise<RestoreReport> {
    if (typeof options !== 'object' || options === null) throw invalid('options', 'not-an-object');
    const preserveCurrent = options.preserveCurrent ?? true;
    if (typeof preserveCurrent !== 'boolean') throw invalid('preserveCurrent', 'not-a-boolean');
    const manifest = await this.get(id);
    const selection = this.select(manifest, options.onlyPaths);
    const check = await this.checkFiles(manifest.id, selection.files);
    if (check.missing.length > 0 || check.mismatched.length > 0) {
      throw new AwmError('AWM-BAK-002', {
        details: {
          backupId: manifest.id,
          missing: check.missing.length,
          mismatched: check.mismatched.length,
        },
      });
    }
    const run = new RestoreRun(
      preserveCurrent,
      `restore-${manifest.id}`,
      selection.recordedDirectories,
      selection.refused,
    );
    const restoreEntries = async (): Promise<void> => {
      for (const directory of selection.directories) {
        await this.attempt(run, directory, () => this.restoreDirectory(run, directory));
      }
      for (const file of selection.files) {
        await this.attempt(run, file.originalPath, () => this.restoreFile(run, manifest.id, file));
      }
      for (const link of selection.links) {
        await this.attempt(run, link.originalPath, () => this.restoreLink(run, link));
      }
    };
    // A guard that refuses (throws before running the action) stops the whole restore: nothing was
    // written yet, and restoring the rest without the guarded file would be a half-applied restore.
    const guarded = this.restoreGuards
      .filter((guard) => selection.files.some((file) => guard.covers(file.originalPath)))
      .reduceRight<() => Promise<void>>((next, guard) => () => guard.run(next), restoreEntries);
    await guarded();
    this.logger.info('Backup restored', {
      backupId: manifest.id,
      files: run.restoredFiles,
      links: run.restoredLinks,
      quarantined: run.quarantined.length,
      skipped: run.skipped.length,
    });
    return run.report(manifest.settings);
  }

  private select(manifest: BackupManifest, onlyPaths: unknown): Selection {
    const filters = onlyPaths === undefined ? undefined : this.requirePathList(onlyPaths);
    const refused: string[] = [];
    const wanted = (target: string): boolean => {
      if (filters !== undefined && !filters.some((f) => isSameOrInside(target, f, this.platform))) {
        return false;
      }
      // A manifest can never legitimately point into our own folders (create() refuses them).
      if (this.isInsideOwnFolders(target)) {
        refused.push(target);
        return false;
      }
      return true;
    };
    // create() never records credential material, so such an entry can only come from tampering.
    const wantedEntry = (target: string, names: readonly string[]): boolean => {
      if (!wanted(target)) return false;
      if (!names.some((name) => isSensitiveRelativePath(name))) return true;
      refused.push(target);
      return false;
    };
    const recorded = new Map(
      manifest.directories.map((directory) => [pathKey(directory, this.platform), directory]),
    );
    const files = manifest.files.filter((file) =>
      wantedEntry(file.originalPath, [path.basename(file.originalPath)]),
    );
    const links = manifest.links.filter((link) =>
      wantedEntry(link.originalPath, [path.basename(link.originalPath), link.target]),
    );
    const directories = new Map<string, string>();
    for (const [key, directory] of recorded) if (wanted(directory)) directories.set(key, directory);
    for (const entry of [...files, ...links]) {
      this.addRecordedAncestors(entry.originalPath, recorded, directories);
    }
    return {
      files,
      links,
      directories: [...directories.values()].sort(parentsFirst),
      recordedDirectories: new Set(recorded.keys()),
      refused,
    };
  }

  private requirePathList(value: unknown): string[] {
    if (!Array.isArray(value)) throw invalid('onlyPaths', 'not-an-array');
    return (value as readonly unknown[]).map((entry) => requireAbsolutePath(entry, 'onlyPaths'));
  }

  private isInsideOwnFolders(target: string): boolean {
    return (
      isSameOrInside(target, this.rootPath, this.platform) ||
      isSameOrInside(target, this.quarantine.rootPath, this.platform)
    );
  }

  private addRecordedAncestors(
    target: string,
    recorded: ReadonlyMap<string, string>,
    selected: Map<string, string>,
  ): void {
    for (let directory = path.dirname(target); ; directory = path.dirname(directory)) {
      const key = pathKey(directory, this.platform);
      const match = recorded.get(key);
      if (match !== undefined && !this.isInsideOwnFolders(match)) selected.set(key, match);
      if (path.dirname(directory) === directory) return;
    }
  }

  private async attempt(run: RestoreRun, target: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      run.skipped.push(target);
      this.logger.warn('Could not restore a backup entry; it was skipped', {
        code: toAwmError(error).code,
      });
    }
  }

  private skip(run: RestoreRun, target: string, reason: string): void {
    run.skipped.push(target);
    this.logger.info('Skipped a backup entry during restore', { reason });
  }

  private async moveAside(run: RestoreRun, target: string): Promise<void> {
    const entry = await this.quarantine.moveIn(target, run.label);
    run.quarantined.push(entry.quarantinedPath);
  }

  private async restoreDirectory(run: RestoreRun, directory: string): Promise<void> {
    // Like files and links: never create directories through a link (or file) that replaced a recorded
    // ancestor — lstat/mkdirp resolve intermediate links and would write behind it.
    await this.requireRealRecordedAncestors(run, directory);
    const info = await this.fs.lstat(directory);
    if (info?.type === 'directory') return;
    if (info !== undefined) {
      if (!run.preserveCurrent) {
        this.skip(run, directory, 'occupied');
        return;
      }
      await this.moveAside(run, directory);
    }
    await this.fs.mkdirp(directory, DIRECTORY_MODE);
  }

  private async restoreFile(run: RestoreRun, id: string, entry: BackupFileEntry): Promise<void> {
    const target = entry.originalPath;
    const source = backupFilePath(this.filesRoot(id), entry.relativePath);
    const current = await this.fs.lstat(target);
    if (current !== undefined && (await this.hasContent(target, current, entry))) return;
    await this.requireRealRecordedAncestors(run, target);
    if (current !== undefined && !run.preserveCurrent) {
      if (current.type !== 'file') {
        this.skip(run, target, 'occupied');
        return;
      }
      // The caller explicitly opted out of preserving the current version.
      await this.fs.copyFile(source, target, true);
      run.restoredFiles += 1;
      return;
    }
    if (current !== undefined) {
      await this.replaceWithBackup(run, source, target);
      run.restoredFiles += 1;
      return;
    }
    await this.ensureParent(target);
    await this.fs.copyFile(source, target);
    run.restoredFiles += 1;
  }

  /**
   * Replaces an existing entry with the backup's file. The backup content is staged in the data root
   * first, so the target is absent only for the instant between two renames - not for the duration of a
   * copy, during which another window would see (and could act on) a missing file. The current entry
   * goes to the quarantine; nothing is overwritten (the final rename refuses an occupied name). The
   * staged copy is the extension's own file in its own folder and is removed when it was not published.
   */
  private async replaceWithBackup(run: RestoreRun, source: string, target: string): Promise<void> {
    await this.fs.mkdirp(this.stagingRoot, DIRECTORY_MODE);
    const staged = path.join(this.stagingRoot, this.ids.uuid());
    await this.fs.copyFile(source, staged);
    try {
      await this.moveAside(run, target);
      await this.fs.rename(staged, target);
    } catch (error) {
      await this.discardStaged(staged);
      throw error;
    }
  }

  private async discardStaged(staged: string): Promise<void> {
    try {
      if ((await this.fs.lstat(staged)) !== undefined) {
        await this.fs.removeOwned(staged, { roots: [this.stagingRoot] });
      }
    } catch (error) {
      this.logger.error('A staged restore copy could not be removed', error);
    }
  }

  private async restoreLink(run: RestoreRun, link: BackupLinkEntry): Promise<void> {
    const target = link.originalPath;
    const current = await this.fs.lstat(target);
    if (current !== undefined && isLinkType(current.type) && (await this.linkMatches(link))) return;
    const linkTarget = path.resolve(path.dirname(target), link.target);
    if ((await this.fs.stat(linkTarget))?.type !== 'directory') {
      // The port recreates directory links only; the recorded target must still be a directory.
      this.skip(run, target, 'link-target-unavailable');
      return;
    }
    await this.requireRealRecordedAncestors(run, target);
    if (current !== undefined) {
      if (!run.preserveCurrent) {
        this.skip(run, target, 'occupied');
        return;
      }
      await this.moveAside(run, target);
    }
    await this.ensureParent(target);
    await this.fs.createDirectoryLink(linkTarget, target);
    run.restoredLinks += 1;
  }

  private async linkMatches(link: BackupLinkEntry): Promise<boolean> {
    const raw = await this.fs.readLink(link.originalPath);
    if (raw === link.target) return true;
    const base = path.dirname(link.originalPath);
    return samePath(path.resolve(base, raw), path.resolve(base, link.target), this.platform);
  }

  /** Never write through a link (or into a file) that replaced a directory recorded in the backup. */
  private async requireRealRecordedAncestors(run: RestoreRun, target: string): Promise<void> {
    for (let directory = path.dirname(target); ; directory = path.dirname(directory)) {
      const key = pathKey(directory, this.platform);
      if (run.recordedDirectories.has(key) && !run.verifiedDirectories.has(key)) {
        const info = await this.fs.lstat(directory);
        if (info !== undefined && info.type !== 'directory') {
          throw new AwmError('AWM-FS-005', { details: { reason: 'recorded-directory-replaced' } });
        }
        if (info !== undefined) run.verifiedDirectories.add(key);
      }
      if (path.dirname(directory) === directory) return;
    }
  }

  private async ensureParent(target: string): Promise<void> {
    const parent = path.dirname(target);
    if ((await this.fs.lstat(parent)) === undefined) await this.fs.mkdirp(parent, DIRECTORY_MODE);
  }

  // ----------------------------------------------------------------------------------------------
  // retention
  // ----------------------------------------------------------------------------------------------

  async applyRetention(policy: RetentionPolicy): Promise<readonly string[]> {
    const { maxAutomaticBackups, maxAgeDays } = requirePolicy(policy);
    const folders = await this.scanFolders();
    const now = this.clock.now().getTime();
    const doomed = new Set(expiredAutomaticIds(folders, maxAutomaticBackups, maxAgeDays, now));
    for (const folder of folders) {
      if (folder.state === 'incomplete' && (await this.isAbandoned(folder.id, now))) {
        doomed.add(folder.id);
      }
    }
    for (const id of policy.protectedBackupIds ?? []) doomed.delete(id);
    const incomplete = new Set(
      folders.filter((folder) => folder.state === 'incomplete').map((folder) => folder.id),
    );
    const removed: string[] = [];
    for (const id of doomed) {
      // Earlier removals take time: an incomplete folder is looked at again right before it goes, so a
      // backup whose owner wrote its marker (or finished it) in the meantime is left alone.
      if (incomplete.has(id) && !(await this.isStillAbandoned(id))) continue;
      if (await this.removeQuietly(id)) removed.push(id);
    }
    if (removed.length > 0) {
      this.logger.info('Backup retention removed backups', { removed: removed.length });
    }
    return removed;
  }

  /** The second look of applyRetention: still no manifest, and still abandoned by the current time. */
  private async isStillAbandoned(id: string): Promise<boolean> {
    if ((await this.fs.lstat(this.manifestPath(id))) !== undefined) return false;
    return this.isAbandoned(id, this.clock.now().getTime());
  }

  private async isAbandoned(id: string, now: number): Promise<boolean> {
    if (this.active.has(id)) return false;
    // No marker FILE yet: maybe a brand-new backup. A marker that exists but cannot be understood is
    // never a backup in progress (markers are written atomically), so that one is abandoned.
    if ((await this.fs.lstat(this.markerPath(id))) === undefined) {
      return this.isOlderThanGrace(id, now);
    }
    const marker = await this.readMarker(id);
    if (marker === undefined || marker.pid === this.pid || !this.isPidAlive(marker.pid))
      return true;
    return now - Date.parse(marker.startedAt) >= this.incompleteStaleAfterMs;
  }

  /**
   * A folder without a marker: abandoned unless it is young. Another process may have created it a
   * moment ago and be about to write its marker (see MARKERLESS_BACKUP_GRACE_MS).
   */
  private async isOlderThanGrace(id: string, now: number): Promise<boolean> {
    const info = await this.fs.lstat(this.folderPath(id));
    if (info === undefined) return false; // gone meanwhile: nothing to remove
    return now - info.mtimeMs >= MARKERLESS_BACKUP_GRACE_MS;
  }

  private async readMarker(id: string): Promise<Marker | undefined> {
    try {
      return parseMarker(
        await this.fs.readText(this.markerPath(id), { maxBytes: MAX_MARKER_BYTES }),
      );
    } catch {
      return undefined;
    }
  }

  private async removeQuietly(id: string): Promise<boolean> {
    try {
      await this.fs.removeOwned(this.folderPath(id), { roots: [this.rootPath] });
      return true;
    } catch (error) {
      this.logger.error('Could not remove a backup during retention', error, { backupId: id });
      return false;
    }
  }

  // ----------------------------------------------------------------------------------------------
  // Paths and cleanup
  // ----------------------------------------------------------------------------------------------

  private folderPath(id: string): string {
    return path.join(this.rootPath, id);
  }

  private manifestPath(id: string): string {
    return path.join(this.folderPath(id), MANIFEST_FILE);
  }

  private markerPath(id: string): string {
    return path.join(this.folderPath(id), MARKER_FILE);
  }

  private filesRoot(id: string): string {
    return path.join(this.folderPath(id), FILES_DIRECTORY);
  }

  private async removeMarker(id: string): Promise<void> {
    try {
      await this.fs.removeOwned(this.markerPath(id), { roots: [this.rootPath] });
    } catch (error) {
      // Harmless: a complete backup is recognised by its manifest, not by the marker.
      this.logger.warn('Could not remove the in-progress marker of a backup', {
        backupId: id,
        code: toAwmError(error).code,
      });
    }
  }

  private async discardFolder(id: string): Promise<void> {
    try {
      await this.fs.removeOwned(this.folderPath(id), { roots: [this.rootPath] });
    } catch (error) {
      // Left as an incomplete backup (no manifest); retention removes it later.
      this.logger.error('Could not remove a partial backup', error, { backupId: id });
    }
  }
}

// ------------------------------------------------------------------------------------------------
// Pure helpers
// ------------------------------------------------------------------------------------------------

function invalid(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

function backupFailed(error: unknown): AwmError {
  if (isAwmError(error) && error.code === 'AWM-BAK-001') return error;
  return new AwmError('AWM-BAK-001', {
    cause: error,
    details: { reason: 'snapshot-failed', code: toAwmError(error).code },
  });
}

/** Backup ids are UUIDs: checked before any path is built, so "../x" never reaches the disk. */
function requireBackupId(value: unknown): string {
  if (typeof value !== 'string' || !isUuid(value)) throw invalid('backupId', 'not-a-uuid');
  return value;
}

function requirePositiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw invalid(field, 'not-a-positive-integer');
  return value;
}

function requirePolicy(policy: RetentionPolicy): RetentionPolicy {
  if (typeof policy !== 'object' || policy === null) throw invalid('policy', 'not-an-object');
  requirePositiveInteger(policy.maxAutomaticBackups, 'maxAutomaticBackups');
  if (
    policy.protectedBackupIds !== undefined &&
    (!Array.isArray(policy.protectedBackupIds) ||
      !policy.protectedBackupIds.every((id) => typeof id === 'string'))
  ) {
    throw invalid('protectedBackupIds', 'not-a-string-array');
  }
  if (!Number.isSafeInteger(policy.maxAgeDays) || policy.maxAgeDays < 0) {
    throw invalid('maxAgeDays', 'not-a-non-negative-integer');
  }
  return policy;
}

function requireSettings(value: unknown): SettingsSnapshotEntry[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalid('settings', 'not-an-array');
  return (value as readonly unknown[]).map((entry) => {
    const parsed = parseSettingsEntry(entry);
    if (parsed === undefined) throw invalid('settings', 'invalid-entry');
    try {
      JSON.stringify(parsed.value);
    } catch {
      throw invalid('settings', 'not-serializable');
    }
    return parsed;
  });
}

function buildManifest(
  id: string,
  plan: BackupPlan,
  snapshot: Snapshot,
  now: Date,
): BackupManifest {
  return {
    schemaVersion: 1,
    id,
    kind: plan.kind,
    operation: plan.operation,
    createdAt: now.toISOString(),
    description: describeExclusions(plan.description, snapshot.excluded),
    files: snapshot.files,
    links: snapshot.links,
    directories: snapshot.directories,
    settings: plan.settings,
    ...(plan.transactionId === undefined ? {} : { transactionId: plan.transactionId }),
  };
}

/** Only the number of excluded entries is recorded; their names never are. */
function describeExclusions(description: string, excluded: number): string {
  if (excluded === 0) return description;
  return `${description} (${excluded} sensitive ${excluded === 1 ? 'item' : 'items'} excluded)`;
}

function serialize(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function backupFilePath(filesRoot: string, relativePath: string): string {
  return path.join(filesRoot, ...relativePath.split('/'));
}

function summarize(manifest: BackupManifest): BackupSummary {
  return {
    id: manifest.id,
    kind: manifest.kind,
    operation: manifest.operation,
    description: manifest.description,
    createdAt: manifest.createdAt,
    fileCount: manifest.files.length,
    totalBytes: manifest.files.reduce((sum, file) => sum + file.sizeBytes, 0),
  };
}

function newestFirst(
  a: { readonly createdAt: string; readonly id: string },
  b: { readonly createdAt: string; readonly id: string },
): number {
  const byTime = Date.parse(b.createdAt) - Date.parse(a.createdAt);
  if (byTime !== 0) return byTime;
  return Number(b.id > a.id) - Number(b.id < a.id);
}

function depthOf(target: string): number {
  return target.split(/[\\/]+/).filter((segment) => segment.length > 0).length;
}

function parentsFirst(a: string, b: string): number {
  return depthOf(a) - depthOf(b) || Number(a > b) - Number(a < b);
}

function isLinkType(type: FileStat['type']): boolean {
  return type === 'symlink' || type === 'junction';
}

/** Automatic backups beyond the newest `max`, plus those older than `maxAgeDays` (when > 0). */
function expiredAutomaticIds(
  folders: readonly FolderState[],
  max: number,
  maxAgeDays: number,
  now: number,
): string[] {
  const automatic = folders
    .flatMap((folder) =>
      folder.state === 'complete' && folder.manifest.kind === 'automatic' ? [folder.manifest] : [],
    )
    .sort(newestFirst);
  const cutoff = maxAgeDays > 0 ? now - maxAgeDays * DAY_MS : Number.NEGATIVE_INFINITY;
  return automatic
    .filter((manifest, index) => index >= max || Date.parse(manifest.createdAt) < cutoff)
    .map((manifest) => manifest.id);
}

// ------------------------------------------------------------------------------------------------
// Manifest / marker parsing (strict; anything unexpected makes the document invalid)
// ------------------------------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0');
}

/** Absolute and already normalized (what create() records): no ".", "..", or doubled separators. */
function isNormalizedAbsolute(value: unknown): value is string {
  return isNonEmptyText(value) && path.isAbsolute(value) && path.resolve(value) === value;
}

/**
 * "/"-separated path below files/: no empty, "." or ".." segment. Where "\" separates paths (Windows
 * hosts, or the injected win32 rules) "\" and ":" are refused inside segments as well.
 */
function isBackupRelativePath(value: unknown, platform: NodeJS.Platform): value is string {
  if (!isNonEmptyText(value)) return false;
  const windowsRules = platform === 'win32' || path.sep === '\\';
  return value
    .split('/')
    .every(
      (segment) =>
        segment.length > 0 &&
        segment !== '.' &&
        segment !== '..' &&
        !(windowsRules && /[\\:]/.test(segment)),
    );
}

function isByteCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isMode(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0o7777;
}

function parseList<T>(value: unknown, parse: (entry: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: T[] = [];
  for (const entry of value as readonly unknown[]) {
    const parsed = parse(entry);
    if (parsed === undefined) return undefined;
    result.push(parsed);
  }
  return result;
}

function parseFileEntry(value: unknown, platform: NodeJS.Platform): BackupFileEntry | undefined {
  if (!isRecord(value)) return undefined;
  const { relativePath, originalPath, sha256, sizeBytes, mode } = value;
  if (!isBackupRelativePath(relativePath, platform) || !isNormalizedAbsolute(originalPath)) {
    return undefined;
  }
  if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256) || !isByteCount(sizeBytes)) {
    return undefined;
  }
  if (mode !== undefined && !isMode(mode)) return undefined;
  return { relativePath, originalPath, sha256, sizeBytes, ...(mode === undefined ? {} : { mode }) };
}

function parseLinkEntry(value: unknown): BackupLinkEntry | undefined {
  if (!isRecord(value)) return undefined;
  const { originalPath, target, linkType } = value;
  if (!isNormalizedAbsolute(originalPath) || !isNonEmptyText(target)) return undefined;
  return isOneOf(linkType, LINK_TYPES) ? { originalPath, target, linkType } : undefined;
}

function parseSettingsEntry(value: unknown): SettingsSnapshotEntry | undefined {
  if (!isRecord(value)) return undefined;
  const { section, key, scope } = value;
  if (!isNonEmptyText(section) || !isNonEmptyText(key) || !isOneOf(scope, SETTINGS_SCOPES)) {
    return undefined;
  }
  return { section, key, scope, value: value.value };
}

function parseManifest(
  text: string,
  id: string,
  platform: NodeJS.Platform,
): BackupManifest | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value.schemaVersion !== 1 || value.id !== id) return undefined;
  const { kind, operation, createdAt, description, transactionId } = value;
  if (!isOneOf(kind, BACKUP_KINDS) || !isNonEmptyText(operation) || !isTimestamp(createdAt)) {
    return undefined;
  }
  if (typeof description !== 'string') return undefined;
  if (transactionId !== undefined && typeof transactionId !== 'string') return undefined;
  const files = parseList(value.files, (entry) => parseFileEntry(entry, platform));
  const links = parseList(value.links, parseLinkEntry);
  const directories = parseList(value.directories, (entry) =>
    isNormalizedAbsolute(entry) ? entry : undefined,
  );
  const settings = parseList(value.settings, parseSettingsEntry);
  if (!files || !links || !directories || !settings) return undefined;
  if (new Set(files.map((file) => file.relativePath)).size !== files.length) return undefined;
  return {
    schemaVersion: 1,
    id,
    kind,
    operation,
    createdAt,
    description,
    files,
    links,
    directories,
    settings,
    ...(transactionId === undefined ? {} : { transactionId }),
  };
}

function parseMarker(text: string): Marker | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { pid, startedAt } = value;
  if (!isTimestamp(startedAt)) return undefined;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 1) return undefined;
  return { pid, startedAt };
}
