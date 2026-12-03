/**
 * What diagnostic checks work with: the service dependencies, the facts shared by all checks of one run
 * (looked up once, lazily) and the helpers that turn facts into results.
 *
 * Privacy rules for every check (FR-DIA-01, FR-DIA-02):
 *  - params carry display-safe values only: labels, ids, versions, counts, enums and paths with the home
 *    folder shown as "~";
 *  - environment variables are reported by NAME, never by value; files are never quoted;
 *  - e-mail addresses and organization names are never put into params. They are only remembered (see
 *    noteIdentity) so that exported reports can redact them wherever they might still appear.
 */
import type {
  ClaudeCapabilities,
  ClaudeInstallation,
  ClaudeLayout,
  ClaudeRuntime,
  EnvironmentFinding,
} from '../../adapters/claude/types';
import { detectEnvironmentFindings, type HostEnvironment } from '../../adapters/claude/cli';
import type { PlatformAdapter, PlatformId } from '../../adapters/platforms/types';
import type {
  EnvironmentInfo,
  ExtensionHostEnvironmentPort,
  OfficialExtensionInfo,
  OfficialExtensionPort,
  SettingsPort,
  WorkspacePort,
} from '../../adapters/vscode/ports';
import {
  AwmError,
  ERROR_DEFINITIONS,
  toAwmError,
  type ErrorCode,
  type RecoveryAction,
  type SafeParams,
} from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { AccountIdentity } from '../../domain/account';
import type { BindingResolution, WorkspaceDescriptor } from '../../domain/workspace';
import type { FileSystem } from '../../infrastructure/fs/types';
import type { Clock } from '../../shared/clock';
import type { AccountService, AccountView } from '../accounts/types';
import type { BackupService, BackupSummary } from '../backup/types';
import type { HistoryPolicyService } from '../history/types';
import type { TransactionManager } from '../recovery/types';
import type { ExtensionSettings } from '../settings/types';
import type {
  WorkspaceBindingService,
  WorkspaceBindingView,
  WorkspaceIdentity,
} from '../workspaces/types';
import type { CheckCategory, CheckSeverity } from './types';

/** Default deadline of one check (a hung file system or process must never block the report). */
export const DEFAULT_CHECK_TIMEOUT_MS = 60_000;
/** Deadline of one account's `auth status` (the runner itself gives up after 60 s, never killing it). */
export const DEFAULT_VERIFICATION_TIMEOUT_MS = 90_000;

/** A positive, finite number of milliseconds; anything else falls back to `fallback`. */
export function timeoutOrDefault(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

export interface DiagnosticsDeps {
  /** `refresh()` re-discovers the CLI so the report shows the current installation. */
  readonly runtime: Pick<ClaudeRuntime, 'refresh' | 'capabilities'>;
  /** `verify()` is called only when the run includes account verification. */
  readonly accounts: Pick<AccountService, 'list' | 'verify'>;
  readonly bindings: Pick<WorkspaceBindingService, 'identify' | 'resolve' | 'list'>;
  readonly workspace: Pick<WorkspacePort, 'describe'>;
  readonly settingsPort: Pick<SettingsPort, 'inspect'>;
  readonly settings: Pick<ExtensionSettings, 'current'>;
  readonly official: Pick<OfficialExtensionPort, 'detect'>;
  readonly environment: EnvironmentInfo;
  /** Environment the extension host inherited (only variable names and classifications are reported). */
  readonly hostEnv: Pick<ExtensionHostEnvironmentPort, 'snapshot'>;
  readonly history: Pick<HistoryPolicyService, 'policyFor' | 'retention'>;
  readonly layout: Pick<ClaudeLayout, 'projectsDir' | 'encodeProjectDirName'>;
  readonly backup: Pick<BackupService, 'list' | 'verify' | 'rootPath'>;
  readonly transactions: Pick<TransactionManager, 'findIncomplete'>;
  readonly fs: FileSystem;
  readonly platform: Pick<PlatformAdapter, 'info' | 'paths'>;
  readonly clock: Clock;
  readonly extensionVersion: string;
  readonly logger: Logger;
  /** Deadline of one check in ms (default DEFAULT_CHECK_TIMEOUT_MS). */
  readonly checkTimeoutMs?: number;
  /** Deadline of one account verification in ms (default DEFAULT_VERIFICATION_TIMEOUT_MS). */
  readonly verificationTimeoutMs?: number;
}

/** One result of a check, before the runner stamps the check's id and category on it. */
export interface CheckOutcome {
  readonly severity: CheckSeverity;
  readonly params: SafeParams;
  readonly errorCode?: ErrorCode;
  readonly recovery?: RecoveryAction;
}

export interface CheckDefinition {
  /** Stable id, mapped to localized text by the UI. */
  readonly id: string;
  readonly category: CheckCategory;
  /**
   * Deadline in ms; `null` for checks that bound their own work (default: the service's check timeout).
   */
  readonly timeoutMs?: number | null;
  /** Results of the check: none when it does not apply, several for per-item checks. */
  run(context: CheckContext): Promise<readonly CheckOutcome[]> | readonly CheckOutcome[];
}

export interface CheckContext {
  readonly deps: DiagnosticsDeps;
  readonly includeAccountVerification: boolean;
  /** Start of the run; ages are measured against it. */
  readonly now: Date;
  readonly platformId: PlatformId;
  readonly verificationTimeoutMs: number;
  installation(): Promise<ClaudeInstallation>;
  capabilities(): Promise<ClaudeCapabilities | undefined>;
  accounts(): Promise<readonly AccountView[]>;
  descriptor(): WorkspaceDescriptor;
  identity(): Promise<WorkspaceIdentity>;
  resolution(): Promise<BindingResolution>;
  bindingViews(): Promise<readonly WorkspaceBindingView[]>;
  backups(): Promise<readonly BackupSummary[]>;
  official(): OfficialExtensionInfo;
  hostEnvironment(): HostEnvironment;
  environmentFindings(): readonly EnvironmentFinding[];
  /** Path for display: the home folder is shown as "~". */
  display(path: string): string;
  /** Remembers identity values (e-mails, organizations) that exported reports must redact. */
  noteIdentity(identity: AccountIdentity | undefined): void;
}

// ------------------------------------------------------------------------------------------------
// Run context
// ------------------------------------------------------------------------------------------------

type Settled<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

/** Evaluates `read` once; later calls return the same value or rethrow the same error. */
function once<T>(read: () => T): () => T {
  let settled: Settled<T> | undefined;
  return () => {
    if (settled === undefined) {
      try {
        settled = { ok: true, value: read() };
      } catch (error) {
        settled = { ok: false, error };
      }
    }
    if (settled.ok) return settled.value;
    throw settled.error;
  };
}

/** Starts `read` at most once; every caller shares the same promise (and its rejection). */
function onceAsync<T>(read: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => (pending ??= read());
}

/** Facts of one run, shared by all checks and read lazily, at most once each. */
export class RunContext implements CheckContext {
  readonly now: Date;
  readonly platformId: PlatformId;
  readonly verificationTimeoutMs: number;
  readonly installation: () => Promise<ClaudeInstallation>;
  readonly capabilities: () => Promise<ClaudeCapabilities | undefined>;
  readonly accounts: () => Promise<readonly AccountView[]>;
  readonly descriptor: () => WorkspaceDescriptor;
  readonly identity: () => Promise<WorkspaceIdentity>;
  readonly resolution: () => Promise<BindingResolution>;
  readonly bindingViews: () => Promise<readonly WorkspaceBindingView[]>;
  readonly backups: () => Promise<readonly BackupSummary[]>;
  readonly official: () => OfficialExtensionInfo;
  readonly hostEnvironment: () => HostEnvironment;
  readonly environmentFindings: () => readonly EnvironmentFinding[];
  private readonly secrets = new Set<string>();

  constructor(
    readonly deps: DiagnosticsDeps,
    readonly includeAccountVerification: boolean,
  ) {
    this.now = deps.clock.now();
    this.platformId = deps.platform.info.id;
    this.verificationTimeoutMs = timeoutOrDefault(
      deps.verificationTimeoutMs,
      DEFAULT_VERIFICATION_TIMEOUT_MS,
    );
    const installation = onceAsync(() => deps.runtime.refresh());
    this.installation = installation;
    // Capabilities belong to the freshly discovered installation.
    this.capabilities = onceAsync(async () => {
      await installation();
      return deps.runtime.capabilities();
    });
    this.accounts = onceAsync(async () => {
      const views = await deps.accounts.list();
      for (const view of views) {
        this.noteIdentity(view.identity);
        this.noteIdentity(view.lastVerification?.identity);
        this.noteIdentity(view.record.lastVerification?.identity);
        this.noteIdentity(view.record.expectedIdentity);
      }
      return views;
    });
    this.descriptor = once(() => deps.workspace.describe());
    this.identity = onceAsync(() => deps.bindings.identify(this.descriptor()));
    this.resolution = onceAsync(() => deps.bindings.resolve(this.descriptor()));
    this.bindingViews = onceAsync(() => deps.bindings.list(this.descriptor()));
    this.backups = onceAsync(() => deps.backup.list());
    this.official = once(() => deps.official.detect());
    this.hostEnvironment = once(() => ({ ...deps.hostEnv.snapshot() }));
    this.environmentFindings = once(() =>
      detectEnvironmentFindings(this.hostEnvironment(), this.platformId),
    );
  }

  display(path: string): string {
    return this.deps.platform.paths.toDisplayPath(path);
  }

  noteIdentity(identity: AccountIdentity | undefined): void {
    for (const value of [identity?.email, identity?.orgName, identity?.orgId]) {
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (trimmed !== '') this.secrets.add(trimmed);
    }
  }

  /** Identity values noted during the run (for report redaction only). */
  identitySecrets(): readonly string[] {
    return [...this.secrets];
  }
}

// ------------------------------------------------------------------------------------------------
// Results
// ------------------------------------------------------------------------------------------------

/** Params without undefined entries (absent facts are omitted, never reported as "undefined"). */
export function compactParams(params: SafeParams): SafeParams {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export interface OutcomeOptions {
  readonly errorCode?: ErrorCode;
  readonly recovery?: RecoveryAction;
}

export function outcome(
  severity: CheckSeverity,
  params: SafeParams = {},
  options: OutcomeOptions = {},
): CheckOutcome {
  return {
    severity,
    params: compactParams(params),
    ...(options.errorCode === undefined ? {} : { errorCode: options.errorCode }),
    ...(options.recovery === undefined ? {} : { recovery: options.recovery }),
  };
}

/** A known error code, or undefined (registry and CLI data are untrusted strings). */
export function asErrorCode(value: string | undefined): ErrorCode | undefined {
  return value !== undefined && Object.hasOwn(ERROR_DEFINITIONS, value)
    ? (value as ErrorCode)
    : undefined;
}

/** Short machine-readable tokens (errno, reason) are safe to show; anything else is dropped. */
const SAFE_TOKEN = /^[A-Za-z0-9._-]{1,64}$/;

function safeToken(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_TOKEN.test(value) ? value : undefined;
}

/** Result of a check (or of one item of it) that threw: severity error, the error's code and recovery. */
export function failureOutcome(error: AwmError, params: SafeParams = {}): CheckOutcome {
  return outcome(
    'error',
    { ...params, errno: safeToken(error.details.errno), reason: safeToken(error.details.reason) },
    {
      errorCode: error.code,
      ...(error.recovery === undefined ? {} : { recovery: error.recovery }),
    },
  );
}

/** Runs one item of a check; a throw becomes a single error result carrying the item's params. */
export async function isolated(
  params: SafeParams,
  check: () => Promise<readonly CheckOutcome[]> | readonly CheckOutcome[],
): Promise<readonly CheckOutcome[]> {
  try {
    return await check();
  } catch (error) {
    return [failureOutcome(toAwmError(error), params)];
  }
}

/** Checks every item concurrently; an item that throws never hides the results of the others. */
export async function eachIsolated<T>(
  items: readonly T[],
  identify: (item: T) => SafeParams,
  check: (item: T) => Promise<readonly CheckOutcome[]> | readonly CheckOutcome[],
): Promise<CheckOutcome[]> {
  const results = await Promise.all(
    items.map((item) => isolated(identify(item), () => check(item))),
  );
  return results.flat();
}

/** Account identification shared by all per-account results (label and id only). */
export function accountParams(view: AccountView): SafeParams {
  return { accountId: view.record.id, account: view.record.label };
}

/** Rejects with AWM-PROC-002 when `work` does not settle within `timeoutMs` (the work is not cancelled). */
export async function withDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new AwmError('AWM-PROC-002', { details: { reason: 'diagnostic-check-timeout' } }));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
