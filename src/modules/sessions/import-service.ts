/**
 * DefaultSessionImportService: explicit, consented import of ONE conversation of another account into the
 * target account (HISTORY_SHARING_SPECIFICATION.md §3-§7, ADR-0011, SESSION_STORAGE_RESEARCH.md §7.2). No
 * links and no shared folders are ever created.
 *
 * plan() treats the session summary as a pointer only and re-derives every fact from the disk: the summary
 * must name the transcript inside its account's own folder; the transcript, its folder and its sidecar
 * folders are inspected without following links (AWM-FS-005) and its metadata (owner, restriction markers,
 * health, recorded cwd) is read again with the bounded reader.
 *  - Blockers (§4): untrusted workspace, same account, no grant of the history policy, `restricted`
 *    (limited-retention) sessions, unhealthy transcripts, no recorded cwd, a recorded cwd that is not an
 *    open workspace folder (v1: same path only), for copies a session id the target already has in ANY of
 *    its project folders, and for forks a CLI without `--resume <transcript path>`.
 *  - Warnings (§5): organization differs (owner or hybrid-organization records vs. the target's known
 *    organization), modified in the last 60 s, target retention shorter than the session's age, larger than
 *    50 MB, checkpoints (`file-history`) that do not travel with the conversation (neither a copy nor a fork
 *    from another config dir carries them), target account signed out.
 *  - Fork (preferred): a terminal running `claude --resume <absolute source transcript> --fork-session` AS
 *    THE TARGET account in the recorded cwd; Claude Code writes a NEW session into the target.
 *  - Copy (fallback): the transcript and its `subagents/` and `tool-results/` folders (never `mcp-tasks/`,
 *    never credential-like files) into `<target>/projects/<encoded cwd>/`.
 *
 * execute() refuses plans with blockers (AWM-SES-006 or the code that fits the first blocker), asserts
 * workspace trust, then plans AGAIN and refuses (AWM-VAL-001 'stale-plan') when the copies, the fork
 * command or the cwd changed, or a warning appeared that the user did not see. One import per target and
 * session runs at a time (AWM-CONC-003).
 *  - Fork: the provenance record is stored first; the terminal is launched next (the record is withdrawn
 *    again when the launch fails).
 *  - Copy: SHA-256 of the source → automatic backup of the target project folder (when it exists) → one
 *    journaled transaction (mkdir, copy-file, copy-dir, set mtime to now, verify SHA-256, provenance
 *    record). Any failure rolls the journal back: copies go to the quarantine, created folders are removed
 *    when empty, the record is withdrawn - the target is left as it was.
 * Source files are only ever read. Nothing read from a transcript is logged (counts and codes only).
 */
import * as nodePath from 'node:path';

import type {
  ClaudeLayout,
  LaunchSpecBuilder,
  TranscriptMetadata,
  TranscriptReader,
  ClaudeRuntime,
} from '../../adapters/claude/types';
import { TRANSCRIPT_EXTENSION } from '../../adapters/claude/storage';
import type { PathService } from '../../adapters/platforms/types';
import type { TerminalLaunchSpec, TerminalPort } from '../../adapters/vscode/ports';
import { AwmError, isAwmError, toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { ImportRecord } from '../../domain/history';
import type { SessionHealth, SessionSummary } from '../../domain/session';
import type { DirEntry, FileStat, FileSystem } from '../../infrastructure/fs/types';
import type { RegistryStore } from '../../infrastructure/storage/types';
import type { Clock, IdGenerator } from '../../shared/clock';
import type { AccountService, AccountView } from '../accounts/types';
import type { BackupService } from '../backup/types';
import type { HistoryPolicyService, WorkspaceRef } from '../history/types';
import {
  STEP_ACTIONS,
  type StepHandler,
  type TransactionManager,
  type TransactionStepRequest,
} from '../recovery';
import type { TrustGuard } from '../security/trust-guard';
import { workspaceKeyOf } from '../workspaces';
import { CwdMatcher, isSamePath, resolvePath } from './cwd-match';
import {
  SESSION_STEP_ACTIONS,
  createSessionImportStepHandlers,
  importRecordParams,
  withImportRecord,
  withImportTransaction,
  withoutImportRecord,
} from './import-steps';
import {
  invalidInput,
  isRecentlyModified,
  ownerOf,
  requireAccountId,
  requireImportMethod,
  requirePlan,
  requireSessionSummary,
  requireUsableAccountFolder,
} from './session-checks';
import type {
  ImportBlocker,
  ImportMethod,
  ImportResult,
  ImportWarning,
  SessionImportPlan,
  SessionImportService,
} from './types';

/** Transcripts larger than this are flagged (§5). */
export const LARGE_TRANSCRIPT_BYTES = 50 * 1024 * 1024;
/** Claude Code's documented `cleanupPeriodDays` default, assumed when the target sets none. */
export const DEFAULT_RETENTION_DAYS = 30;
/** Entries visited at most when the size of the sidecar folders is estimated. */
export const MAX_MEASURED_ENTRIES = 100_000;
export const IMPORT_OPERATION = 'session.import';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DESCRIBED_PATH = 400;
const BACKUP_DESCRIPTION = 'Before importing a conversation from another account';
const SIGNED_OUT: ReadonlySet<string> = new Set(['disconnected', 'expired']);

/** Output order of blockers: the first one decides the error execute() raises. */
const BLOCKER_ORDER: readonly ImportBlocker[] = [
  'untrusted-workspace',
  'same-account',
  'policy-denies',
  'restricted-session',
  'session-unhealthy',
  'cwd-missing',
  'cwd-mismatch',
  'duplicate-session-id',
  'unsupported-cli',
];

const WARNING_ORDER: readonly ImportWarning[] = [
  'organization-mismatch',
  'possibly-in-use',
  'target-retention-shorter',
  'large-transcript',
  'checkpoints-not-copied',
  'target-signed-out',
];

export interface SessionImportServiceDeps {
  readonly accounts: Pick<AccountService, 'get'>;
  readonly history: Pick<HistoryPolicyService, 'isCrossAccountAllowed'>;
  readonly layout: Pick<
    ClaudeLayout,
    | 'configDirPath'
    | 'projectsDir'
    | 'encodeProjectDirName'
    | 'sessionArtifacts'
    | 'readCleanupPeriodDays'
  >;
  /** Re-reads owner, restriction markers, health and cwd of the transcript at planning time. */
  readonly reader: TranscriptReader;
  readonly fs: FileSystem;
  readonly paths: PathService;
  readonly runtime: Pick<ClaudeRuntime, 'current' | 'capabilities'>;
  readonly launchSpecs: Pick<LaunchSpecBuilder, 'forkFromTranscript'>;
  readonly terminal: Pick<TerminalPort, 'launch'>;
  readonly backup: Pick<BackupService, 'create'>;
  /** The session.* step handlers are registered on it at construction (once per manager). */
  readonly transactions: Pick<TransactionManager, 'run' | 'registerHandler'>;
  readonly registry: Pick<RegistryStore, 'update' | 'readOnly'>;
  readonly trust: Pick<TrustGuard, 'check' | 'assert'>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  /** Folders of this window's workspace (absolute paths). */
  readonly workspaceFolders: () => readonly string[];
  /**
   * This window's workspace as the history policy keys it (folder or `.code-workspace` file). Its grant
   * applies to sessions of its folders; without it only the grant of the session's own folder applies.
   */
  readonly currentWorkspace?: () => Promise<WorkspaceRef | undefined>;
}

/** Where a copy goes in the target account. */
interface Destination {
  readonly projectsDir: string;
  readonly projectsDirExists: boolean;
  readonly projectDir: string;
  readonly projectDirExists: boolean;
  /** `<projectDir>/<sessionId>`: holds the copied sidecar folders. */
  readonly sessionDir: string;
  readonly sessionDirExists: boolean;
  readonly transcript: string;
  readonly sidecars: ReadonlyArray<{ readonly source: string; readonly destination: string }>;
}

/** Everything one planning pass learned; execute() always works from a fresh one. */
interface Analysis {
  readonly plan: SessionImportPlan;
  readonly target: AccountView;
  readonly sourceAccountId: string;
  readonly sessionId: string;
  /** Source transcript (built from the validated layout parts). */
  readonly transcript: string;
  readonly health: SessionHealth;
  /** Key of the workspace whose grant allows the import. */
  readonly workspaceKey: string | undefined;
  /** A Claude Code executable was found (distinguishes "missing" from "too old"). */
  readonly cliFound: boolean;
  readonly destination: Destination | undefined;
}

interface ForkCli {
  readonly executable: string | undefined;
  readonly usable: boolean;
}

interface PolicyDecision {
  readonly allowed: boolean;
  readonly workspaceKey?: string;
}

function normalizedId(value: string | undefined): string | undefined {
  const id = value?.trim().toLowerCase();
  return id === undefined || id === '' ? undefined : id;
}

function ordered<T>(order: readonly T[], present: ReadonlySet<T>): T[] {
  return order.filter((item) => present.has(item));
}

/** Copies and fork commands compared for the stale-plan check (names, icons and colours ignored). */
function commandOf(spec: TerminalLaunchSpec | undefined): string {
  if (spec === undefined) return '';
  const env = Object.entries(spec.env).sort(([a], [b]) => Number(a > b) - Number(a < b));
  return JSON.stringify([spec.executable, spec.args, spec.cwd, env]);
}

function copiesOf(plan: Pick<SessionImportPlan, 'copies'>): string {
  return JSON.stringify(plan.copies.map((copy) => [copy.kind, copy.source, copy.destination]));
}

function stalePlan(field: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason: 'stale-plan' } });
}

/** The error for a plan that must not run: the first blocker in BLOCKER_ORDER decides the code. */
function blockedError(analysis: Analysis): AwmError {
  const blockers = analysis.plan.blockers;
  const first: ImportBlocker = blockers[0] ?? 'policy-denies';
  const details = { reason: first, blockers: blockers.join(',') };
  switch (first) {
    case 'untrusted-workspace':
      return new AwmError('AWM-PERM-002', { params: { operation: 'import-session' }, details });
    case 'same-account':
      return new AwmError('AWM-VAL-001', { details });
    case 'session-unhealthy':
      return new AwmError(
        analysis.health === 'unsupported-format' ? 'AWM-SES-003' : 'AWM-SES-002',
        { details },
      );
    case 'cwd-missing':
      return new AwmError('AWM-SES-003', { details });
    case 'cwd-mismatch':
      return new AwmError('AWM-CMP-006', { details });
    case 'duplicate-session-id':
      return new AwmError('AWM-SES-005', { details });
    case 'unsupported-cli':
      return new AwmError(analysis.cliFound ? 'AWM-CMP-002' : 'AWM-CMP-001', { details });
    case 'policy-denies':
    case 'restricted-session':
      return new AwmError('AWM-SES-006', { details });
  }
}

/** Registers a handler unless the manager already has one for its action (e.g. from the composition root). */
function registerOnce(
  transactions: Pick<TransactionManager, 'registerHandler'>,
  handler: StepHandler,
): void {
  try {
    transactions.registerHandler(handler);
  } catch (error) {
    if (isAwmError(error) && error.details.reason === 'duplicate-handler') return;
    throw error;
  }
}

export class DefaultSessionImportService implements SessionImportService {
  private readonly logger: Logger;
  private readonly path: nodePath.PlatformPath;
  /** "<target account>\0<session id>" of imports running right now. */
  private readonly running = new Set<string>();

  constructor(private readonly deps: SessionImportServiceDeps) {
    this.logger = deps.logger.child('session-import');
    this.path = deps.paths.platform.id === 'win32' ? nodePath.win32 : nodePath.posix;
    for (const handler of createSessionImportStepHandlers({
      fs: deps.fs,
      registry: deps.registry,
      logger: this.logger,
    })) {
      registerOnce(deps.transactions, handler);
    }
  }

  /**
   * AWM-VAL-001 for malformed input or a summary that does not name a transcript of its account's own
   * folder; AWM-CFG-006 for unknown accounts; AWM-SES-001 when the transcript is gone; AWM-FS-005 when the
   * transcript, its folder or a copy destination is a link.
   */
  async plan(
    session: SessionSummary,
    targetAccountId: string,
    method: ImportMethod,
  ): Promise<SessionImportPlan> {
    const summary = requireSessionSummary(session, this.deps.paths.platform.id);
    const targetId = requireAccountId(targetAccountId, 'targetAccountId');
    return (await this.analyze(summary, targetId, requireImportMethod(method))).plan;
  }

  async execute(plan: SessionImportPlan): Promise<ImportResult> {
    const requested = requirePlan(plan, this.deps.paths.platform.id);
    this.deps.trust.assert('import-session');
    if (this.deps.registry.readOnly) {
      throw new AwmError('AWM-CFG-004', { details: { reason: 'registry-read-only' } });
    }
    const key = `${requested.targetAccountId}\0${requested.session.sessionId.toLowerCase()}`;
    if (this.running.has(key)) {
      throw new AwmError('AWM-CONC-003', { details: { reason: 'import-running' } });
    }
    this.running.add(key);
    try {
      const analysis = await this.analyze(
        requested.session,
        requested.targetAccountId,
        requested.method,
      );
      if (analysis.plan.blockers.length > 0) throw blockedError(analysis);
      this.requireConsentedPlan(requested, analysis.plan);
      return requested.method === 'fork' ? await this.fork(analysis) : await this.copy(analysis);
    } catch (error) {
      this.logger.warn('Session import did not run or did not complete', {
        method: requested.method,
        code: toAwmError(error).code,
      });
      throw error;
    } finally {
      this.running.delete(key);
    }
  }

  // ----------------------------------------------------------------------------------------------
  // Planning
  // ----------------------------------------------------------------------------------------------

  private async analyze(
    summary: SessionSummary,
    targetId: string,
    method: ImportMethod,
  ): Promise<Analysis> {
    const now = this.deps.clock.now().getTime();
    const sourceId = ownerOf(summary);
    const sameAccount = sourceId === targetId;
    const target = await this.deps.accounts.get(targetId);
    const source = sameAccount ? target : await this.deps.accounts.get(sourceId);
    const sourceConfigDir = this.deps.layout.configDirPath(source.record.configDir);
    this.requireSourceLocation(summary, sourceConfigDir);
    const artifacts = await this.deps.layout.sessionArtifacts(
      sourceConfigDir,
      summary.location.projectDirName,
      summary.sessionId,
    );
    const stat = await this.transcriptStat(artifacts.transcript);
    const meta = await this.deps.reader.read(artifacts.transcript, { previews: false });

    const folders = await this.workspaceFolders();
    const recordedCwd = meta.cwd ?? summary.cwd;
    const resolvedCwd =
      recordedCwd === undefined ? undefined : await resolvePath(this.deps.paths, recordedCwd);
    const openFolder =
      recordedCwd === undefined
        ? undefined
        : await new CwdMatcher(this.deps.paths, folders).sameFolderAs(recordedCwd);
    const cwd = openFolder ?? resolvedCwd;
    const policy: PolicyDecision = sameAccount
      ? { allowed: false }
      : await this.policy(cwd, sourceId, target.record.id);
    const destination =
      method === 'copy' && cwd !== undefined
        ? await this.destination(target, cwd, summary.sessionId, artifacts.sidecarDirs)
        : undefined;
    const cli = method === 'fork' ? await this.forkCli() : undefined;

    const blockers = new Set<ImportBlocker>();
    if (!this.deps.trust.check()) blockers.add('untrusted-workspace');
    if (sameAccount) blockers.add('same-account');
    else if (!policy.allowed) blockers.add('policy-denies');
    if ((meta.owner?.restricted.length ?? 0) > 0) blockers.add('restricted-session');
    if (meta.isSidechain || !meta.hasConversation || meta.health !== 'ok') {
      blockers.add('session-unhealthy');
    }
    if (recordedCwd === undefined) blockers.add('cwd-missing');
    else if (openFolder === undefined) blockers.add('cwd-mismatch');
    if (destination !== undefined && (await this.isDuplicate(destination, summary.sessionId))) {
      blockers.add('duplicate-session-id');
    }
    if (cli !== undefined && !cli.usable) blockers.add('unsupported-cli');

    const warnings = new Set<ImportWarning>();
    if (this.organizationDiffers(meta, target)) warnings.add('organization-mismatch');
    if (isRecentlyModified(stat.mtimeMs, now)) warnings.add('possibly-in-use');
    if (await this.retentionShorter(target, meta, summary, now)) {
      warnings.add('target-retention-shorter');
    }
    if (stat.sizeBytes > LARGE_TRANSCRIPT_BYTES) warnings.add('large-transcript');
    if (artifacts.fileHistoryDir !== undefined) warnings.add('checkpoints-not-copied');
    if (SIGNED_OUT.has(target.health) || SIGNED_OUT.has(target.authState)) {
      warnings.add('target-signed-out');
    }

    const planBlockers = ordered(BLOCKER_ORDER, blockers);
    const copies =
      destination === undefined
        ? []
        : [
            {
              source: artifacts.transcript,
              destination: destination.transcript,
              kind: 'file' as const,
            },
            ...destination.sidecars.map((sidecar) => ({ ...sidecar, kind: 'dir' as const })),
          ];
    const bytes =
      stat.sizeBytes +
      (destination === undefined
        ? 0
        : await this.measure(destination.sidecars.map((sidecar) => sidecar.source)));
    const forkSpec =
      cli?.executable !== undefined && planBlockers.length === 0 && cwd !== undefined
        ? this.deps.launchSpecs.forkFromTranscript(
            cli.executable,
            target.record.configDir,
            target.record.label,
            artifacts.transcript,
            cwd,
          )
        : undefined;

    return {
      plan: {
        method,
        session: summary,
        sourceAccountId: sourceId,
        targetAccountId: target.record.id,
        cwd: cwd ?? folders[0] ?? '',
        blockers: planBlockers,
        warnings: ordered(WARNING_ORDER, warnings),
        copies,
        bytes,
        ...(forkSpec === undefined ? {} : { forkSpec }),
      },
      target,
      sourceAccountId: sourceId,
      sessionId: summary.sessionId,
      transcript: artifacts.transcript,
      health: meta.health,
      workspaceKey: policy.workspaceKey,
      cliFound: cli?.executable !== undefined,
      destination,
    };
  }

  /** The summary must name `<its account's folder>/projects/<project>/<id>.jsonl` and nothing else. */
  private requireSourceLocation(summary: SessionSummary, sourceConfigDir: string): void {
    const { location } = summary;
    if (!isSamePath(this.deps.paths, location.configDir, sourceConfigDir)) {
      throw invalidInput('session.location.configDir', 'not-the-account-folder');
    }
    const expected = this.path.join(
      this.deps.layout.projectsDir(sourceConfigDir),
      location.projectDirName,
      `${summary.sessionId}${TRANSCRIPT_EXTENSION}`,
    );
    if (!isSamePath(this.deps.paths, location.filePath, expected)) {
      throw invalidInput('session.location.filePath', 'not-the-session-transcript');
    }
  }

  private async transcriptStat(transcript: string): Promise<FileStat> {
    const stat = await this.deps.fs.lstat(transcript);
    if (stat === undefined) {
      throw new AwmError('AWM-SES-001', { details: { reason: 'transcript-missing' } });
    }
    if (stat.type === 'symlink' || stat.type === 'junction') {
      throw new AwmError('AWM-FS-005', { details: { reason: 'link-refused' } });
    }
    if (stat.type !== 'file') {
      throw new AwmError('AWM-FS-002', { details: { reason: 'not-a-regular-file' } });
    }
    return stat;
  }

  private async workspaceFolders(): Promise<readonly string[]> {
    return Promise.all(
      this.deps.workspaceFolders().map((folder) => resolvePath(this.deps.paths, folder)),
    );
  }

  /**
   * Allowed when the grant of this window's workspace, or of the session's own folder, includes both
   * accounts (HistoryPolicyService decides; per-project grants are keyed by workspace).
   */
  private async policy(
    cwd: string | undefined,
    sourceId: string,
    targetId: string,
  ): Promise<PolicyDecision> {
    const refs: WorkspaceRef[] = [];
    const current = await this.deps.currentWorkspace?.();
    if (current !== undefined) refs.push(current);
    if (cwd !== undefined) {
      refs.push({ key: await workspaceKeyOf('folder', cwd, this.deps.paths), path: cwd });
    }
    const seen = new Set<string>();
    for (const ref of refs) {
      if (seen.has(ref.key)) continue;
      seen.add(ref.key);
      if (await this.deps.history.isCrossAccountAllowed(ref, sourceId, targetId)) {
        return { allowed: true, workspaceKey: ref.key };
      }
    }
    return { allowed: false };
  }

  private async forkCli(): Promise<ForkCli> {
    const executable = (await this.deps.runtime.current()).selected?.path;
    const capabilities = await this.deps.runtime.capabilities();
    return {
      executable,
      usable: executable !== undefined && capabilities?.resumeByTranscriptPath === true,
    };
  }

  private async destination(
    target: AccountView,
    cwd: string,
    sessionId: string,
    sidecarDirs: readonly string[],
  ): Promise<Destination> {
    const configDir = this.deps.layout.configDirPath(target.record.configDir);
    const projectsDir = this.deps.layout.projectsDir(configDir);
    const projectDir = this.path.join(projectsDir, this.deps.layout.encodeProjectDirName(cwd));
    const sessionDir = this.path.join(projectDir, sessionId);
    const projectsDirExists = await this.directoryOrMissing(projectsDir);
    const projectDirExists = projectsDirExists && (await this.directoryOrMissing(projectDir));
    const sessionDirExists =
      projectDirExists && sidecarDirs.length > 0 && (await this.directoryOrMissing(sessionDir));
    return {
      projectsDir,
      projectsDirExists,
      projectDir,
      projectDirExists,
      sessionDir,
      sessionDirExists,
      transcript: this.path.join(projectDir, `${sessionId}${TRANSCRIPT_EXTENSION}`),
      sidecars: sidecarDirs.map((source) => ({
        source,
        destination: this.path.join(sessionDir, this.path.basename(source)),
      })),
    };
  }

  /** True for a real directory, false when missing; links (AWM-FS-005) and files (AWM-FS-010) refused. */
  private async directoryOrMissing(path: string): Promise<boolean> {
    const stat = await this.deps.fs.lstat(path);
    if (stat === undefined) return false;
    if (stat.type === 'directory') return true;
    if (stat.type === 'symlink' || stat.type === 'junction') {
      throw new AwmError('AWM-FS-005', { details: { reason: 'destination-is-link' } });
    }
    throw new AwmError('AWM-FS-010', { details: { reason: 'destination-not-a-directory' } });
  }

  /**
   * A copy would duplicate the session id when the destination transcript or sidecar folders exist, or
   * when any project folder of the target holds `<id>.jsonl` (Claude Code then reports the id as not
   * found). Linked project folders are not followed (Claude Code skips them as well).
   */
  private async isDuplicate(destination: Destination, sessionId: string): Promise<boolean> {
    const occupied = async (path: string): Promise<boolean> =>
      (await this.deps.fs.lstat(path)) !== undefined;
    if (await occupied(destination.transcript)) return true;
    for (const sidecar of destination.sidecars) {
      if (await occupied(sidecar.destination)) return true;
    }
    if (!destination.projectsDirExists) return false;
    const names = [
      ...new Set([sessionId, sessionId.toLowerCase()].map((id) => `${id}${TRANSCRIPT_EXTENSION}`)),
    ];
    for (const entry of await this.deps.fs.readdir(destination.projectsDir)) {
      if (entry.type !== 'directory') continue;
      for (const name of names) {
        if (await occupied(this.path.join(destination.projectsDir, entry.name, name))) return true;
      }
    }
    return false;
  }

  private organizationDiffers(meta: TranscriptMetadata, target: AccountView): boolean {
    const targetOrg = normalizedId(target.identity?.orgId ?? target.record.expectedIdentity?.orgId);
    if (targetOrg === undefined) return false;
    const sourceOrgs = [meta.owner?.organizationUuid, ...(meta.hybridOrganizationUuids ?? [])]
      .map(normalizedId)
      .filter((org): org is string => org !== undefined);
    return sourceOrgs.some((org) => org !== targetOrg);
  }

  private async retentionShorter(
    target: AccountView,
    meta: TranscriptMetadata,
    summary: SessionSummary,
    now: number,
  ): Promise<boolean> {
    const startedAt = Date.parse(meta.createdAt ?? summary.createdAt ?? summary.modifiedAt);
    if (!Number.isFinite(startedAt)) return false;
    let days: number | undefined;
    try {
      days = await this.deps.layout.readCleanupPeriodDays(
        this.deps.layout.configDirPath(target.record.configDir),
      );
    } catch (error) {
      this.logger.debug('Retention of the target account is not readable', {
        code: toAwmError(error).code,
      });
    }
    return now - startedAt > (days ?? DEFAULT_RETENTION_DAYS) * DAY_MS;
  }

  /** Bytes of the regular files below the given folders (links not followed; bounded walk). */
  private async measure(folders: readonly string[]): Promise<number> {
    let bytes = 0;
    let visited = 0;
    const pending = [...folders];
    for (let folder = pending.pop(); folder !== undefined; folder = pending.pop()) {
      if (visited >= MAX_MEASURED_ENTRIES) break;
      let entries: readonly DirEntry[];
      try {
        entries = await this.deps.fs.readdir(folder);
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (++visited > MAX_MEASURED_ENTRIES) break;
        const path = this.path.join(folder, entry.name);
        if (entry.type === 'directory') pending.push(path);
        else if (entry.type === 'file') bytes += (await this.deps.fs.lstat(path))?.sizeBytes ?? 0;
      }
    }
    return bytes;
  }

  private requireConsentedPlan(requested: SessionImportPlan, fresh: SessionImportPlan): void {
    if (requested.sourceAccountId !== fresh.sourceAccountId) throw stalePlan('sourceAccountId');
    if (requested.cwd !== fresh.cwd) throw stalePlan('cwd');
    if (copiesOf(requested) !== copiesOf(fresh)) throw stalePlan('copies');
    if (commandOf(requested.forkSpec) !== commandOf(fresh.forkSpec)) throw stalePlan('forkSpec');
    const consented = new Set(requested.warnings);
    if (fresh.warnings.some((warning) => !consented.has(warning))) throw stalePlan('warnings');
  }

  // ----------------------------------------------------------------------------------------------
  // Execution
  // ----------------------------------------------------------------------------------------------

  private importRecord(analysis: Analysis, sourceSha256?: string): ImportRecord {
    return {
      id: this.deps.ids.uuid(),
      method: analysis.plan.method,
      sessionId: analysis.sessionId.toLowerCase(),
      sourceAccountId: analysis.sourceAccountId,
      targetAccountId: analysis.target.record.id,
      ...(sourceSha256 === undefined ? {} : { sourceSha256 }),
      ...(analysis.workspaceKey === undefined ? {} : { workspaceKey: analysis.workspaceKey }),
      at: this.deps.clock.now().toISOString(),
    };
  }

  private async fork(analysis: Analysis): Promise<ImportResult> {
    const spec = analysis.plan.forkSpec;
    if (spec === undefined) {
      throw new AwmError('AWM-INT-001', { details: { reason: 'fork-command-missing' } });
    }
    requireUsableAccountFolder(analysis.target);
    const record = this.importRecord(analysis);
    await this.deps.registry.update((doc) => withImportRecord(doc, record));
    try {
      this.deps.terminal.launch(spec, { reveal: true });
    } catch (error) {
      await this.withdrawRecord(record.id);
      throw toAwmError(error, 'AWM-PROC-001');
    }
    this.logger.info('Conversation fork started in a terminal of the target account', {
      method: 'fork',
    });
    return { method: 'fork', provenanceId: record.id };
  }

  private async copy(analysis: Analysis): Promise<ImportResult> {
    const destination = analysis.destination;
    if (destination === undefined) {
      throw new AwmError('AWM-INT-001', { details: { reason: 'copy-destination-missing' } });
    }
    if (!analysis.target.directoryExists) {
      throw new AwmError('AWM-CFG-001', { details: { reason: 'config-dir-missing' } });
    }
    const sourceSha256 = await this.deps.fs.sha256File(analysis.transcript);
    const backup = await this.deps.backup.create({
      kind: 'automatic',
      operation: IMPORT_OPERATION,
      description: BACKUP_DESCRIPTION,
      paths: destination.projectDirExists ? [destination.projectDir] : [],
    });
    const record = this.importRecord(analysis, sourceSha256);
    const journal = await this.deps.transactions.run({
      operation: IMPORT_OPERATION,
      backupId: backup.id,
      steps: this.copySteps(analysis, destination, record, sourceSha256),
    });
    await this.linkRecord(record.id, journal.id);
    this.logger.info('Conversation copied into the target account', {
      method: 'copy',
      copies: analysis.plan.copies.length,
      bytes: analysis.plan.bytes,
    });
    return {
      method: 'copy',
      transactionId: journal.id,
      backupId: backup.id,
      provenanceId: record.id,
    };
  }

  private copySteps(
    analysis: Analysis,
    destination: Destination,
    record: ImportRecord,
    sourceSha256: string,
  ): TransactionStepRequest[] {
    const mkdir = (path: string, what: string): TransactionStepRequest => ({
      action: STEP_ACTIONS.mkdir,
      description: `Create ${what} ${this.describe(path)}`,
      params: { path },
    });
    const steps: TransactionStepRequest[] = [];
    if (!destination.projectsDirExists) {
      steps.push(mkdir(destination.projectsDir, 'the projects folder'));
    }
    if (!destination.projectDirExists) {
      steps.push(mkdir(destination.projectDir, 'the project folder'));
    }
    steps.push({
      action: STEP_ACTIONS.copyFile,
      description: `Copy the conversation transcript to ${this.describe(destination.transcript)}`,
      params: { from: analysis.transcript, to: destination.transcript },
    });
    if (destination.sidecars.length > 0 && !destination.sessionDirExists) {
      steps.push(mkdir(destination.sessionDir, 'the session folder'));
    }
    for (const sidecar of destination.sidecars) {
      steps.push({
        action: STEP_ACTIONS.copyDir,
        description: `Copy the conversation folder ${this.describe(sidecar.destination)}`,
        params: { from: sidecar.source, to: sidecar.destination },
      });
    }
    steps.push(
      {
        action: SESSION_STEP_ACTIONS.setTimes,
        description: 'Mark the copied transcript as used now (retention)',
        params: { path: destination.transcript, time: record.at },
      },
      {
        action: SESSION_STEP_ACTIONS.verifySha256,
        description: 'Verify the copied transcript against its source (SHA-256)',
        params: { path: destination.transcript, sha256: sourceSha256 },
      },
      {
        action: SESSION_STEP_ACTIONS.recordImport,
        description: 'Record where the imported conversation came from',
        params: importRecordParams(record),
      },
    );
    return steps;
  }

  /** Display form of a path for journal descriptions ("~" for the home folder, bounded length). */
  private describe(path: string): string {
    const display = this.deps.paths.toDisplayPath(path);
    return display.length > MAX_DESCRIBED_PATH
      ? `…${display.slice(display.length - MAX_DESCRIBED_PATH)}`
      : display;
  }

  /** Best effort: the import is complete and recorded; only the link to its journal is missing. */
  private async linkRecord(recordId: string, transactionId: string): Promise<void> {
    try {
      await this.deps.registry.update((doc) => withImportTransaction(doc, recordId, transactionId));
    } catch (error) {
      this.logger.warn('Import record could not be linked to its transaction', {
        code: toAwmError(error).code,
      });
    }
  }

  private async withdrawRecord(recordId: string): Promise<void> {
    try {
      await this.deps.registry.update((doc) => withoutImportRecord(doc, recordId));
    } catch (error) {
      this.logger.warn('Record of an import that did not start could not be withdrawn', {
        code: toAwmError(error).code,
      });
    }
  }
}
