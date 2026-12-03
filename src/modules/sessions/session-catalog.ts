/**
 * FileSessionCatalog: read-only listing of the local Claude Code conversations of the workspace open in this
 * window (SESSION_MANAGEMENT_SPECIFICATION.md §1-§3, §6; SESSION_STORAGE_RESEARCH.md §3.2, §7.1).
 *
 * For every requested account (the caller already applied the history policy):
 *  - only the account's own `<configDir>/projects` folder is read, and nothing is ever written;
 *  - candidate project folders are the encoded names of the workspace folders (realpath + NFC + Claude
 *    Code's naming rule) plus, for names longer than 200 characters, every folder that starts with the
 *    200-character prefix (Claude Code finds long names by prefix as well);
 *  - every entry is inspected without following links: a linked `projects/` root, project folder or
 *    transcript is reported as an anomaly (display path, "~" for the home folder) and skipped, and so is
 *    any entry that cannot be read;
 *  - transcripts ("<uuid>.jsonl") are read with the bounded head/tail reader; subagent transcripts and
 *    files without real messages are hidden; damaged files are listed only with `includeUnhealthy`;
 *  - the RECORDED cwd decides membership: a session whose cwd is (or lies inside) a workspace folder is
 *    listed. A session in an exactly named folder whose cwd belongs elsewhere reveals a folder-name
 *    collision (Arabic or punctuation paths): it is excluded and the folder name is reported. A session
 *    without any recorded cwd is listed only from an exactly named folder;
 *  - the text filter matches title, preview, last prompt, branch and id case-insensitively; sessions are
 *    sorted newest first and capped per account (`sessions.maxPerAccount`); the history map counts every
 *    match per account before the cap;
 *  - one session id found in several locations is flagged on each copy (`duplicateOf` = the other
 *    transcript paths): Claude Code reports a duplicated id as "not found" when resuming by id;
 *  - ownership recorded in the transcript (`session-owner` identity and restriction markers, organizations
 *    of `hybrid-organization` records) is passed on as `owner`: identifiers only, never e-mails. The UI
 *    never offers a restricted session to another account.
 * Prompt previews (first prompt, last prompt) are used only while `sessions.showPreviews` is on. Nothing
 * read from a transcript is logged; log entries carry counts and error codes only. Transcript metadata is
 * cached by the reader per file identity; this catalog caches resolved paths until invalidate().
 */
import * as nodePath from 'node:path';

import type {
  ClaudeLayout,
  TranscriptMetadata,
  TranscriptReader,
} from '../../adapters/claude/types';
import type { PathService } from '../../adapters/platforms/types';
import { toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { SessionHealth, SessionOwnerInfo, SessionSummary } from '../../domain/session';
import type { DirEntry, FileStat, FileSystem } from '../../infrastructure/fs/types';
import type { Clock } from '../../shared/clock';
import type { AccountService, AccountView } from '../accounts/types';
import type { ExtensionSettings } from '../settings/types';
import { CwdMatcher, resolvePath } from './cwd-match';
import { isoTime, requireQuery, searchText, type CatalogRequest } from './session-checks';
import type { SessionCatalog, SessionListResult, SessionQuery } from './types';

/** Resolved paths kept between listings (cleared by invalidate(), and when the limit is reached). */
export const MAX_RESOLVED_PATHS = 2000;
/** Cap used when the setting holds no usable value (the setting's own default). */
export const DEFAULT_MAX_SESSIONS_PER_ACCOUNT = 300;

/** Health values of damaged transcripts that `includeUnhealthy` brings into the list. */
const DAMAGED: ReadonlySet<SessionHealth> = new Set(['corrupted', 'unsupported-format']);

export interface SessionCatalogDeps {
  readonly accounts: Pick<AccountService, 'get'>;
  readonly layout: Pick<
    ClaudeLayout,
    'configDirPath' | 'projectsDir' | 'projectDirNameCandidates' | 'isTranscriptFileName'
  >;
  readonly reader: TranscriptReader;
  readonly fs: Pick<FileSystem, 'lstat' | 'readdir'>;
  readonly paths: PathService;
  readonly settings: Pick<ExtensionSettings, 'current'>;
  readonly clock: Clock;
  readonly logger: Logger;
}

type EntryKind = 'missing' | 'file' | 'directory' | 'link' | 'other';

interface Entry {
  readonly kind: EntryKind;
  readonly stat: FileStat | undefined;
}

/** Folder names to look for below `projects/`. */
interface FolderNames {
  readonly exact: readonly string[];
  /** 200-character prefixes of long names. */
  readonly prefixes: readonly string[];
}

interface CandidateFolder {
  readonly name: string;
  /** The exact encoded name of a workspace folder (false: found by long-name prefix only). */
  readonly exact: boolean;
}

interface AccountScan {
  readonly accountId: string;
  readonly configDir: string;
  readonly projectsDir: string;
}

interface FoundSession {
  readonly summary: SessionSummary;
  readonly accountId: string;
  readonly mtimeMs: number;
}

/** State of one list() call. */
class Listing {
  readonly anomalies = new Set<string>();
  readonly collisions = new Set<string>();
  readonly found: FoundSession[] = [];
  /** Matches per scanned account (accounts unknown to the manager are left out). */
  readonly counts = new Map<string, number>();

  constructor(
    readonly request: CatalogRequest,
    readonly showPreviews: boolean,
    readonly matcher: CwdMatcher,
  ) {}
}

function kindOf(stat: FileStat | undefined): EntryKind {
  if (stat === undefined) return 'missing';
  if (stat.type === 'symlink' || stat.type === 'junction') return 'link';
  return stat.type;
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

/**
 * Ownership facts of a transcript: the `session-owner` identity and restriction markers plus the
 * organizations of `hybrid-organization` records; undefined when the transcript records neither (sessions
 * written before Claude Code 2.1.332).
 */
function ownerInfo(meta: TranscriptMetadata): SessionOwnerInfo | undefined {
  const hybrid = meta.hybridOrganizationUuids ?? [];
  if (meta.owner === undefined && hybrid.length === 0) return undefined;
  return {
    ...optional('accountUuid', meta.owner?.accountUuid),
    ...optional('organizationUuid', meta.owner?.organizationUuid),
    restricted: [...(meta.owner?.restricted ?? [])],
    ...(hybrid.length === 0 ? {} : { hybridOrganizationUuids: [...hybrid] }),
  };
}

/** Real conversations; damaged files without readable messages only when asked for. */
function isConversation(meta: TranscriptMetadata, includeUnhealthy: boolean): boolean {
  if (meta.isSidechain) return false;
  if (meta.hasConversation) return true;
  return includeUnhealthy && DAMAGED.has(meta.health);
}

function matchesText(text: string | undefined, values: ReadonlyArray<string | undefined>): boolean {
  if (text === undefined) return true;
  return values.some((value) => value !== undefined && searchText(value).includes(text));
}

function usableCap(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : DEFAULT_MAX_SESSIONS_PER_ACCOUNT;
}

function finiteTime(ms: number): number {
  return Number.isFinite(ms) ? ms : 0;
}

/** Newest first; ties: the window's account first, then account id and path (deterministic). */
function newestFirst(windowAccountId: string | undefined) {
  const rank = (item: FoundSession): number => (item.accountId === windowAccountId ? 0 : 1);
  return (a: FoundSession, b: FoundSession): number =>
    finiteTime(b.mtimeMs) - finiteTime(a.mtimeMs) ||
    rank(a) - rank(b) ||
    compareText(a.accountId, b.accountId) ||
    compareText(a.summary.location.filePath, b.summary.location.filePath);
}

function compareText(a: string, b: string): number {
  return Number(a > b) - Number(a < b);
}

/** Transcript path -> the other paths holding the same session id (ids compared case-insensitively). */
function duplicateLocations(
  found: readonly FoundSession[],
): ReadonlyMap<string, readonly string[]> {
  const byId = new Map<string, string[]>();
  for (const item of found) {
    const id = item.summary.sessionId.toLowerCase();
    const paths = byId.get(id) ?? [];
    paths.push(item.summary.location.filePath);
    byId.set(id, paths);
  }
  const result = new Map<string, readonly string[]>();
  for (const paths of byId.values()) {
    if (paths.length < 2) continue;
    for (const path of paths) result.set(path, paths.filter((other) => other !== path).sort());
  }
  return result;
}

export class FileSessionCatalog implements SessionCatalog {
  private readonly logger: Logger;
  private readonly path: nodePath.PlatformPath;
  /** Folder names compare case-insensitively on the default volumes of macOS and Windows. */
  private readonly foldsCase: boolean;
  private readonly resolved = new Map<string, Promise<string>>();

  constructor(private readonly deps: SessionCatalogDeps) {
    this.logger = deps.logger.child('sessions');
    const platform = deps.paths.platform.id;
    this.path = platform === 'win32' ? nodePath.win32 : nodePath.posix;
    this.foldsCase = platform !== 'linux';
  }

  /** AWM-VAL-001 for a malformed query; unreadable entries never fail the listing (anomalies). */
  async list(query: SessionQuery): Promise<SessionListResult> {
    const request = requireQuery(query, this.deps.paths.platform.id);
    const startedAt = this.deps.clock.now().getTime();
    const settings = this.deps.settings.current();
    const folders = await this.resolveFolders(request.workspaceFolders);
    const matcher = new CwdMatcher(this.deps.paths, folders, (path) => this.resolve(path));
    const listing = new Listing(request, settings.showPreviews === true, matcher);
    if (folders.length > 0) {
      const names = this.folderNames(folders);
      await Promise.all(request.accountIds.map((id) => this.scanAccount(listing, id, names)));
    }
    const result = this.result(listing, usableCap(settings.maxSessionsPerAccount));
    this.logger.debug('Sessions listed', {
      accounts: listing.counts.size,
      sessions: result.sessions.length,
      matches: listing.found.length,
      truncated: result.truncated,
      anomalies: result.anomalies.length,
      collisions: result.collisions.length,
      durationMs: this.deps.clock.now().getTime() - startedAt,
    });
    if (result.anomalies.length > 0) {
      this.logger.warn('Links or unreadable entries were skipped while listing sessions', {
        count: result.anomalies.length,
      });
    }
    return result;
  }

  invalidate(): void {
    this.resolved.clear();
  }

  // ----------------------------------------------------------------------------------------------
  // Paths
  // ----------------------------------------------------------------------------------------------

  /** Resolved (realpath, NFC) form of a path; never rejects. */
  private resolve(path: string): Promise<string> {
    const cached = this.resolved.get(path);
    if (cached !== undefined) return cached;
    if (this.resolved.size >= MAX_RESOLVED_PATHS) this.resolved.clear();
    const pending = resolvePath(this.deps.paths, path);
    this.resolved.set(path, pending);
    return pending;
  }

  /** Resolved workspace folders without repetitions (identity keys fold case where the platform does). */
  private async resolveFolders(folders: readonly string[]): Promise<readonly string[]> {
    const resolved = await Promise.all(folders.map((folder) => this.resolve(folder)));
    const seen = new Set<string>();
    return resolved.filter((folder) => {
      const key = this.deps.paths.toKey(folder, !this.foldsCase);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  private folderNames(folders: readonly string[]): FolderNames {
    const exact: string[] = [];
    const prefixes: string[] = [];
    for (const folder of folders) {
      const candidates = this.deps.layout.projectDirNameCandidates(folder);
      exact.push(candidates.exact);
      if (candidates.longNamePrefix !== undefined) prefixes.push(candidates.longNamePrefix);
    }
    return { exact, prefixes };
  }

  private fold(name: string): string {
    return this.foldsCase ? name.toLowerCase() : name;
  }

  // ----------------------------------------------------------------------------------------------
  // Accounts and folders
  // ----------------------------------------------------------------------------------------------

  private async scanAccount(
    listing: Listing,
    accountId: string,
    names: FolderNames,
  ): Promise<void> {
    const account = await this.accountOf(accountId);
    if (account === undefined) return;
    listing.counts.set(accountId, 0);
    const scan = this.accountScan(account);
    if (scan === undefined) return;
    const root = await this.entry(listing, scan.projectsDir);
    if (root === undefined || root.kind === 'missing') return;
    if (root.kind !== 'directory') {
      this.anomaly(listing, scan.projectsDir);
      return;
    }
    for (const folder of await this.candidateFolders(listing, scan.projectsDir, names)) {
      await this.scanFolder(listing, scan, folder);
    }
  }

  /** The account, or undefined when it was removed from the manager meanwhile. */
  private async accountOf(accountId: string): Promise<AccountView | undefined> {
    try {
      return await this.deps.accounts.get(accountId);
    } catch (error) {
      const failure = toAwmError(error);
      if (failure.code !== 'AWM-CFG-006') throw failure;
      this.logger.debug('Account of a session query is no longer managed', { code: failure.code });
      return undefined;
    }
  }

  private accountScan(account: AccountView): AccountScan | undefined {
    try {
      const configDir = this.deps.layout.configDirPath(account.record.configDir);
      return {
        accountId: account.record.id,
        configDir,
        projectsDir: this.deps.layout.projectsDir(configDir),
      };
    } catch (error) {
      this.logger.warn('Account folder cannot be used to list sessions', {
        code: toAwmError(error).code,
      });
      return undefined;
    }
  }

  private async candidateFolders(
    listing: Listing,
    projectsDir: string,
    names: FolderNames,
  ): Promise<readonly CandidateFolder[]> {
    const folders = new Map<string, CandidateFolder>();
    const add = (name: string, exact: boolean): void => {
      const key = this.fold(name);
      if (!folders.has(key)) folders.set(key, { name, exact });
    };
    for (const name of names.exact) add(name, true);
    if (names.prefixes.length > 0) {
      for (const entry of (await this.readdir(listing, projectsDir)) ?? []) {
        if (names.prefixes.some((prefix) => this.hasLongNamePrefix(entry.name, prefix))) {
          add(entry.name, false);
        }
      }
    }
    return [...folders.values()];
  }

  private hasLongNamePrefix(name: string, prefix: string): boolean {
    return (
      name.length > prefix.length && this.fold(name.slice(0, prefix.length)) === this.fold(prefix)
    );
  }

  private async scanFolder(
    listing: Listing,
    scan: AccountScan,
    folder: CandidateFolder,
  ): Promise<void> {
    const dir = this.path.join(scan.projectsDir, folder.name);
    const info = await this.entry(listing, dir);
    if (info === undefined || info.kind === 'missing') return;
    if (info.kind !== 'directory') {
      this.anomaly(listing, dir);
      return;
    }
    for (const entry of (await this.readdir(listing, dir)) ?? []) {
      if (!this.deps.layout.isTranscriptFileName(entry.name)) continue;
      const file = this.path.join(dir, entry.name);
      if (entry.type !== 'file') {
        this.anomaly(listing, file);
        continue;
      }
      await this.inspectTranscript(listing, scan, folder, file);
    }
  }

  // ----------------------------------------------------------------------------------------------
  // Transcripts
  // ----------------------------------------------------------------------------------------------

  private async inspectTranscript(
    listing: Listing,
    scan: AccountScan,
    folder: CandidateFolder,
    file: string,
  ): Promise<void> {
    const info = await this.entry(listing, file);
    if (info?.stat === undefined) return;
    if (info.kind !== 'file') {
      this.anomaly(listing, file);
      return;
    }
    const meta = await this.readTranscript(listing, file);
    const { includeUnhealthy, text } = listing.request;
    if (meta === undefined || !isConversation(meta, includeUnhealthy)) return;
    if (!(await this.belongsToWorkspace(listing, meta, folder))) return;
    if (meta.health !== 'ok' && !includeUnhealthy) return;
    const lastPrompt = listing.showPreviews ? meta.lastPrompt : undefined;
    const summary = this.summaryOf(listing, scan, folder.name, file, info.stat, meta);
    const searchable = [
      summary.title,
      summary.preview,
      lastPrompt,
      summary.gitBranch,
      summary.sessionId,
    ];
    if (!matchesText(text, searchable)) return;
    listing.found.push({ summary, accountId: scan.accountId, mtimeMs: info.stat.mtimeMs });
    listing.counts.set(scan.accountId, (listing.counts.get(scan.accountId) ?? 0) + 1);
  }

  /** Metadata, or undefined when the file vanished (silently) or cannot be read (anomaly). */
  private async readTranscript(
    listing: Listing,
    file: string,
  ): Promise<TranscriptMetadata | undefined> {
    try {
      return await this.deps.reader.read(file, { previews: listing.showPreviews });
    } catch (error) {
      const failure = toAwmError(error);
      if (failure.code === 'AWM-SES-001') return undefined;
      this.anomaly(listing, file, failure);
      return undefined;
    }
  }

  private async belongsToWorkspace(
    listing: Listing,
    meta: TranscriptMetadata,
    folder: CandidateFolder,
  ): Promise<boolean> {
    if (meta.cwd === undefined) return folder.exact;
    if ((await listing.matcher.folderOf(meta.cwd)) !== undefined) return true;
    // Only the exact name is shared by colliding paths; prefix matches simply belong to other projects.
    if (folder.exact) listing.collisions.add(folder.name);
    return false;
  }

  private summaryOf(
    listing: Listing,
    scan: AccountScan,
    projectDirName: string,
    file: string,
    stat: FileStat,
    meta: TranscriptMetadata,
  ): SessionSummary {
    const previews = listing.showPreviews;
    const lastPrompt = previews ? meta.lastPrompt : undefined;
    return {
      sessionId: meta.sessionId,
      location: {
        accountId: scan.accountId,
        configDir: scan.configDir,
        projectDirName,
        filePath: file,
        viaSharedStore: false,
      },
      ...optional('cwd', meta.cwd),
      ...optional('title', meta.title ?? lastPrompt ?? meta.summary),
      ...optional('preview', previews ? meta.firstPrompt : undefined),
      ...optional('gitBranch', meta.gitBranch),
      ...optional('cliVersion', meta.lastWriterVersion ?? meta.creatorVersion),
      ...optional('createdAt', meta.createdAt),
      modifiedAt: isoTime(stat.mtimeMs),
      sizeBytes: stat.sizeBytes,
      health: meta.health,
      ...optional('owner', ownerInfo(meta)),
    };
  }

  // ----------------------------------------------------------------------------------------------
  // Result
  // ----------------------------------------------------------------------------------------------

  private result(listing: Listing, cap: number): SessionListResult {
    const duplicates = duplicateLocations(listing.found);
    const sorted = [...listing.found].sort(newestFirst(listing.request.windowAccountId));
    const kept = new Map<string, number>();
    const sessions: SessionSummary[] = [];
    let truncated = false;
    for (const item of sorted) {
      const count = kept.get(item.accountId) ?? 0;
      if (count >= cap) {
        truncated = true;
        continue;
      }
      kept.set(item.accountId, count + 1);
      const others = duplicates.get(item.summary.location.filePath);
      sessions.push(others === undefined ? item.summary : { ...item.summary, duplicateOf: others });
    }
    return {
      sessions,
      countsByAccount: Object.fromEntries(listing.counts),
      truncated,
      anomalies: [...listing.anomalies].sort(compareText),
      collisions: [...listing.collisions].sort(compareText),
    };
  }

  // ----------------------------------------------------------------------------------------------
  // File-system access (never follows links; failures become anomalies)
  // ----------------------------------------------------------------------------------------------

  private async entry(listing: Listing, path: string): Promise<Entry | undefined> {
    try {
      const stat = await this.deps.fs.lstat(path);
      return { kind: kindOf(stat), stat };
    } catch (error) {
      this.anomaly(listing, path, error);
      return undefined;
    }
  }

  private async readdir(listing: Listing, dir: string): Promise<readonly DirEntry[] | undefined> {
    try {
      return await this.deps.fs.readdir(dir);
    } catch (error) {
      this.anomaly(listing, dir, error);
      return undefined;
    }
  }

  private anomaly(listing: Listing, path: string, error?: unknown): void {
    listing.anomalies.add(this.deps.paths.toDisplayPath(path));
    if (error !== undefined) {
      this.logger.debug('Session entry skipped', { code: toAwmError(error).code });
    }
  }
}
