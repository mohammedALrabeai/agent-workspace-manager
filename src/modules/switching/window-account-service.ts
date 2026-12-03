/**
 * Account of THIS window (ADR-0006, ADR-0007, ADR-0009, ADR-0010, ADR-0012; MULTI_WINDOW_ISOLATION.md §9;
 * FR-SW-01/02/04/08/10).
 *
 * The phase changes ONLY through transition(WINDOW_ACCOUNT_MACHINE, ...); illegal events are logged and
 * ignored. "Selected" and "verified" stay distinct: the window is 'active' only while the terminal target
 * is verified by the official CLI, and the panel (gui-profile target) is at best 'unverifiable'.
 *
 * Selection, in this order (never a silent fallback to another account):
 *   manual selection (pinned)  > explicit clear()  > workspace binding > registry default account > none.
 *   A binding whose account is gone is an error (AWM-CFG-007); a possibly moved workspace selects nothing
 *   and keeps the candidates for the UI.
 *
 * Terminal environment (environmentVariableCollection, terminals the user opens in this window): a
 * custom account sets CLAUDE_CONFIG_DIR to its exact folder string; the default account needs the
 * variable ABSENT, which the collection cannot do (it only replaces), so the collection is cleared and an
 * inherited value or a terminal setting is reported as a blocking conflict. Nothing is injected when
 * `terminal.applyToNewTerminals` is off.
 *
 * Verification evidence: select() and verify() run the CLI (`auth status`, through AccountService);
 * initialize() runs it only with `verification.verifyOnWindowOpen`; refresh() never does. Otherwise an
 * 'authenticated' verification younger than `verification.maxAgeMinutes` is reused, and a failed one
 * counts only when it is newer than the selection.
 *
 * Presence: this window's record is published on every change and every 60 s; dispose() withdraws it.
 */
import { configDirProblem } from '../../adapters/claude/cli/environment';
import type { PlatformAdapter } from '../../adapters/platforms/types';
import type {
  EnvironmentInfo,
  MementoPort,
  OfficialExtensionPort,
  SettingsPort,
  TerminalPort,
  WorkspacePort,
} from '../../adapters/vscode/ports';
import { AwmError, toAwmError, type ErrorCode } from '../../core/errors';
import { DisposableStore, Emitter, type Disposable, type Event } from '../../core/events';
import type { Logger } from '../../core/logger';
import type {
  AccountRecord,
  ConfigDirRef,
  VerificationOutcome,
  VerificationRecord,
} from '../../domain/account';
import {
  transition,
  WINDOW_ACCOUNT_MACHINE,
  type TargetStatus,
  type WindowAccountEvent,
  type WindowAccountPhase,
  type WindowAccountSnapshot,
} from '../../domain/state-machines';
import type { BindingResolution, WorkspaceBindingRecord } from '../../domain/workspace';
import type {
  PresenceStore,
  RegistryStore,
  WindowPresence,
} from '../../infrastructure/storage/types';
import { isUuid, type Clock, type IdGenerator } from '../../shared/clock';
import { OFFICIAL_SETTINGS } from '../../shared/ids';
import type { AccountService, AccountView, VerifyReason } from '../accounts/types';
import type { TrustGuard } from '../security/trust-guard';
import type { ExtensionSettings } from '../settings/types';
import type { WorkspaceBindingService } from '../workspaces/types';
import { detectConflicts, TERMINAL_ENV_SETTINGS, terminalBlockers } from './conflict-detector';
import { PanelSource } from './panel-source';
import { isSupportedEnvironment, UNAVAILABLE_PANEL } from './panel-state';
import type {
  ConflictFinding,
  PanelAccountState,
  WindowAccountService,
  WindowAccountState,
} from './types';

export type SelectionSource = NonNullable<WindowAccountSnapshot['source']>;

/** Runs `tick` every `intervalMs` until disposed (the default never keeps the process alive). */
export interface HeartbeatScheduler {
  every(intervalMs: number, tick: () => void): Disposable;
}

export interface WindowAccountServiceDeps {
  readonly accounts: AccountService;
  readonly bindings: WorkspaceBindingService;
  readonly workspace: WorkspacePort;
  readonly terminal: TerminalPort;
  readonly settingsPort: SettingsPort;
  readonly settings: ExtensionSettings;
  readonly official: OfficialExtensionPort;
  /** Environment the extension host inherited (read only; never mutated, ADR-0010). */
  readonly hostEnv: Readonly<Record<string, string | undefined>>;
  readonly presence: PresenceStore;
  readonly registry: RegistryStore;
  readonly environment: EnvironmentInfo;
  readonly trust: TrustGuard;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  readonly platform: PlatformAdapter;
  /** ExtensionContext.globalState of this profile: holds the panel marker (read only here). */
  readonly profileState: MementoPort;
  /**
   * Id of this window's presence record; it must be the id the PresenceStore was created with
   * (FilePresenceStore refuses other ids). Default: ids.uuid(), generated once.
   */
  readonly windowId?: string;
  /** Process id published with the presence record (default: process.pid). */
  readonly pid?: number;
  /** Heartbeat timer (default: an unref'd setInterval). */
  readonly scheduler?: HeartbeatScheduler;
  /** Description of the terminal environment, e.g. a localized text (default: English). */
  readonly describeTerminalEnvironment?: (label: string) => string;
}

/** Interval of the presence heartbeat (DATA_STORAGE_MODEL: records go stale after 120 s). */
export const PRESENCE_HEARTBEAT_MS = 60_000;

/** Settings (besides this extension's own) whose changes are re-evaluated. */
const WATCHED_SETTINGS: readonly string[] = ['claudeCode', 'terminal.integrated.env'];

const SELECTION_SOURCES: readonly SelectionSource[] = [
  'manual',
  'workspace-binding',
  'default-account',
];

/** Error codes for verification outcomes recorded without one. */
const OUTCOME_CODES: Readonly<Record<Exclude<VerificationOutcome, 'authenticated'>, ErrorCode>> = {
  unauthenticated: 'AWM-AUTH-001',
  expired: 'AWM-AUTH-009',
  mismatch: 'AWM-AUTH-002',
  'unsupported-auth': 'AWM-AUTH-006',
  'env-override': 'AWM-AUTH-007',
  'missing-directory': 'AWM-CFG-001',
  error: 'AWM-INT-001',
};

const NOT_APPLIED: TargetStatus = Object.freeze({
  target: 'terminal',
  verification: 'not-applied',
});

export function defaultTerminalEnvironmentDescription(label: string): string {
  return `Agent Workspace Manager: account '${label}' for this window`;
}

const nodeScheduler: HeartbeatScheduler = {
  every(intervalMs, tick) {
    const handle = setInterval(tick, intervalMs);
    handle.unref();
    return { dispose: () => clearInterval(handle) };
  },
};

type TerminalEnvironment =
  | { readonly kind: 'cleared' }
  | {
      readonly kind: 'set';
      readonly vars: Readonly<Record<string, string>>;
      readonly description: string;
    };

const CLEARED: TerminalEnvironment = Object.freeze({ kind: 'cleared' });

interface Selection {
  readonly accountId: string;
  readonly source: SelectionSource;
  readonly label: string;
  readonly configDir: ConfigDirRef;
  /** Epoch ms when the selection was applied: failed verifications before it are history. */
  readonly since: number;
}

type Desired =
  | { readonly kind: 'account'; readonly view: AccountView; readonly source: SelectionSource }
  | { readonly kind: 'none'; readonly candidates: readonly WorkspaceBindingRecord[] }
  | { readonly kind: 'unavailable'; readonly errorCode: string };

type Override =
  { readonly kind: 'manual'; readonly accountId: string } | { readonly kind: 'cleared' };

interface PendingVerification {
  readonly generation: number;
  readonly selection: Selection;
}

type Evidence =
  | { readonly kind: 'verified'; readonly at: string }
  | { readonly kind: 'failed'; readonly at: string; readonly errorCode: string }
  | { readonly kind: 'unverified'; readonly at?: string };

/** Every failure leaves this service as an AwmError. */
function rethrowAwm(error: unknown): never {
  throw toAwmError(error);
}

function sameEnvironment(a: TerminalEnvironment, b: TerminalEnvironment): boolean {
  if (a.kind === 'cleared' || b.kind === 'cleared') return a.kind === b.kind;
  const names = Object.keys(a.vars);
  return (
    a.description === b.description &&
    names.length === Object.keys(b.vars).length &&
    names.every((name) => a.vars[name] === b.vars[name])
  );
}

export class DefaultWindowAccountService implements WindowAccountService, Disposable {
  readonly windowId: string;
  readonly onDidChange: Event<WindowAccountState>;
  private readonly emitter = new Emitter<WindowAccountState>();
  private readonly logger: Logger;
  private readonly panelSource: PanelSource;
  private readonly subscriptions = new DisposableStore();
  private readonly pid: number;
  private readonly describe: (label: string) => string;

  private phase: WindowAccountPhase = WINDOW_ACCOUNT_MACHINE.initial;
  private selection: Selection | undefined;
  private terminalTarget: TargetStatus = NOT_APPLIED;
  private conflicts: readonly ConflictFinding[] = [];
  private panel: PanelAccountState = UNAVAILABLE_PANEL;
  private candidates: readonly WorkspaceBindingRecord[] = [];
  private override: Override | undefined;
  /** What this window last put into the terminal environment; undefined while unknown. */
  private appliedEnvironment: TerminalEnvironment | undefined;
  private workspaceKey: string | undefined;
  /** Incremented whenever the selection changes: older verification results are discarded. */
  private generation = 0;
  private verifyingGeneration: number | undefined;
  private snapshot: WindowAccountState;
  private signature: string;

  private queue: Promise<unknown> = Promise.resolve();
  private refreshQueued = false;
  private presenceQueue: Promise<void> = Promise.resolve();
  private heartbeat: Disposable | undefined;
  private initialized = false;
  private disposed = false;

  constructor(private readonly deps: WindowAccountServiceDeps) {
    this.logger = deps.logger.child('window-account');
    this.windowId = deps.windowId ?? deps.ids.uuid();
    if (!isUuid(this.windowId)) {
      throw new AwmError('AWM-VAL-001', { details: { field: 'windowId', reason: 'not-a-uuid' } });
    }
    this.pid = deps.pid ?? process.pid;
    this.describe = deps.describeTerminalEnvironment ?? defaultTerminalEnvironmentDescription;
    this.onDidChange = this.emitter.event;
    this.panelSource = new PanelSource({ ...deps, logger: this.logger });
    this.snapshot = this.buildState();
    this.signature = JSON.stringify(this.snapshot);
  }

  state(): WindowAccountState {
    return this.snapshot;
  }

  /** Bindings that look like this workspace before it was moved or renamed (for a relink offer). */
  possiblyMovedCandidates(): readonly WorkspaceBindingRecord[] {
    return this.candidates;
  }

  async initialize(): Promise<WindowAccountState> {
    if (this.disposed) return this.snapshot;
    if (this.initialized) return this.refresh();
    this.initialized = true;
    this.subscribe();
    this.heartbeat = (this.deps.scheduler ?? nodeScheduler).every(PRESENCE_HEARTBEAT_MS, () =>
      this.schedulePublish(),
    );
    const pending = await this.exclusive(() => this.evaluate('window-open')).catch(rethrowAwm);
    return pending === undefined
      ? this.snapshot
      : this.completeVerification(pending, 'window-open');
  }

  async select(accountId: string, source: SelectionSource): Promise<WindowAccountState> {
    this.deps.trust.assert('switch-account');
    if (!isSupportedEnvironment(this.deps.environment)) {
      throw new AwmError('AWM-CMP-005', { details: { feature: 'window-account' } });
    }
    if (!SELECTION_SOURCES.includes(source)) {
      throw new AwmError('AWM-VAL-001', { details: { field: 'source', reason: 'unknown-source' } });
    }
    const pending = await this.exclusive(async () => {
      // Validation first: an unknown account or an unusable folder changes nothing.
      const view = await this.deps.accounts.get(accountId);
      const environment = this.terminalEnvironmentFor(view.record);
      await this.panelSource.reload();
      this.workspaceKey = await this.currentWorkspaceKey();
      const applied = this.activate(view, source, environment, false);
      if (!applied.ok) {
        this.refreshFindings();
        this.commit();
        throw applied.error;
      }
      this.override =
        source === 'manual' ? { kind: 'manual', accountId: view.record.id } : undefined;
      this.reconcile(applied.selection, view, 'pending');
      this.commit();
      return this.phase === 'conflict' ? undefined : this.beginVerification(applied.selection);
    }).catch(rethrowAwm);
    return pending === undefined ? this.snapshot : this.completeVerification(pending, 'switch');
  }

  async clear(): Promise<WindowAccountState> {
    return this.exclusive(() => {
      try {
        this.appliedEnvironment = undefined;
        this.deps.terminal.clearWindowTerminalEnvironment();
        this.appliedEnvironment = CLEARED;
      } catch (error) {
        throw toAwmError(error);
      }
      this.override = { kind: 'cleared' };
      this.enterNoAccount([], false);
      this.commit();
      this.logger.info('Window account cleared');
      return this.snapshot;
    });
  }

  async verify(): Promise<WindowAccountState> {
    this.deps.trust.assert('verify');
    const pending = await this.exclusive(() => {
      const selection = this.selection;
      if (selection === undefined) return undefined;
      const started = this.beginVerification(selection);
      this.commit();
      return started;
    });
    return pending === undefined ? this.snapshot : this.completeVerification(pending, 'user');
  }

  async refresh(): Promise<WindowAccountState> {
    await this.exclusive(() => this.evaluate('refresh')).catch(rethrowAwm);
    return this.snapshot;
  }

  /** Resolves once queued presence writes (including the final withdrawal) have finished. */
  settled(): Promise<void> {
    return this.presenceQueue;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.subscriptions.dispose();
    this.heartbeat?.dispose();
    this.emitter.dispose();
    const windowId = this.windowId;
    this.presenceQueue = this.presenceQueue.then(async () => {
      try {
        await this.deps.presence.withdraw(windowId);
      } catch (error) {
        this.logger.warn('Window presence could not be withdrawn', {
          code: toAwmError(error).code,
        });
      }
    });
  }

  // ----------------------------------------------------------------------------------------------
  // Evaluation (initialize / refresh)
  // ----------------------------------------------------------------------------------------------

  private async evaluate(
    mode: 'window-open' | 'refresh',
  ): Promise<PendingVerification | undefined> {
    if (this.disposed) return undefined;
    if (!isSupportedEnvironment(this.deps.environment)) {
      this.enterUnsupported();
      this.commit();
      return undefined;
    }
    await this.panelSource.reload();
    this.workspaceKey = await this.currentWorkspaceKey();
    const desired = await this.desiredSelection();
    const pending = this.applyDesired(desired, mode);
    this.commit();
    return pending;
  }

  private applyDesired(
    desired: Desired,
    mode: 'window-open' | 'refresh',
  ): PendingVerification | undefined {
    if (desired.kind === 'none') {
      this.enterNoAccount(desired.candidates, true);
      return undefined;
    }
    if (desired.kind === 'unavailable') {
      this.enterUnavailable(desired.errorCode);
      return undefined;
    }
    const { view, source } = desired;
    let environment: TerminalEnvironment;
    try {
      environment = this.terminalEnvironmentFor(view.record);
    } catch (error) {
      this.enterUnavailable(toAwmError(error).code);
      return undefined;
    }
    const current = this.selection;
    const same = current?.accountId === view.record.id && current.source === source;
    let selection: Selection;
    if (
      same &&
      this.appliedEnvironment !== undefined &&
      sameEnvironment(this.appliedEnvironment, environment)
    ) {
      selection = { ...current, label: view.record.label, configDir: view.record.configDir };
      this.selection = selection;
    } else {
      const applied = this.activate(view, source, environment, same);
      if (!applied.ok) {
        this.logger.error('The window account could not be applied', applied.error);
        this.refreshFindings();
        return undefined;
      }
      selection = applied.selection;
    }
    this.reconcile(selection, view, 'reuse');
    return mode === 'window-open' && this.shouldVerifyOnOpen()
      ? this.beginVerification(selection)
      : undefined;
  }

  private async desiredSelection(): Promise<Desired> {
    const override = this.override;
    if (override?.kind === 'cleared') return { kind: 'none', candidates: [] };
    if (override?.kind === 'manual') return this.accountDesired(override.accountId, 'manual');
    let resolution: BindingResolution;
    try {
      resolution = await this.deps.bindings.resolve(this.deps.workspace.describe());
    } catch (error) {
      const failure = toAwmError(error);
      this.logger.warn('The workspace binding could not be resolved', { code: failure.code });
      return { kind: 'unavailable', errorCode: failure.code };
    }
    switch (resolution.status) {
      case 'bound':
        return this.accountDesired(resolution.binding.accountId, 'workspace-binding');
      case 'account-unavailable':
        return { kind: 'unavailable', errorCode: 'AWM-CFG-007' };
      case 'possibly-moved':
        return { kind: 'none', candidates: resolution.candidates };
      case 'unbound':
      case 'not-bindable':
        return this.defaultDesired();
    }
  }

  private async defaultDesired(): Promise<Desired> {
    let defaultAccountId: string | undefined;
    try {
      defaultAccountId = (await this.deps.registry.read()).preferences.defaultAccountId;
    } catch (error) {
      return { kind: 'unavailable', errorCode: toAwmError(error).code };
    }
    if (defaultAccountId === undefined) return { kind: 'none', candidates: [] };
    return this.accountDesired(defaultAccountId, 'default-account');
  }

  private async accountDesired(accountId: string, source: SelectionSource): Promise<Desired> {
    try {
      return { kind: 'account', view: await this.deps.accounts.get(accountId), source };
    } catch (error) {
      const code = toAwmError(error).code;
      // A bound account that disappeared meanwhile is the same situation as 'account-unavailable'.
      const errorCode =
        code === 'AWM-CFG-006' && source === 'workspace-binding' ? 'AWM-CFG-007' : code;
      return { kind: 'unavailable', errorCode };
    }
  }

  private async currentWorkspaceKey(): Promise<string | undefined> {
    try {
      const identity = await this.deps.bindings.identify(this.deps.workspace.describe());
      return identity.bindable ? identity.key : undefined;
    } catch (error) {
      this.logger.debug('The workspace could not be identified', { code: toAwmError(error).code });
      return undefined;
    }
  }

  /** With `verification.verifyOnWindowOpen`, a trusted window verifies an unblocked selection once. */
  private shouldVerifyOnOpen(): boolean {
    if (!this.deps.settings.current().verifyOnWindowOpen || this.phase === 'conflict') return false;
    if (!this.deps.trust.check()) {
      this.logger.info('Verification on window open is skipped in Restricted Mode');
      return false;
    }
    return true;
  }

  // ----------------------------------------------------------------------------------------------
  // Selection states
  // ----------------------------------------------------------------------------------------------

  /**
   * SELECT -> terminal environment -> APPLIED. When the environment cannot be applied, the previous one
   * is restored (rollback), the previous selection is kept and the window shows APPLY_FAILED ('error').
   */
  private activate(
    view: AccountView,
    source: SelectionSource,
    environment: TerminalEnvironment,
    keepSince: boolean,
  ):
    | { readonly ok: true; readonly selection: Selection }
    | { readonly ok: false; readonly error: AwmError } {
    const previous = { selection: this.selection, environment: this.appliedEnvironment };
    const record = view.record;
    this.generation += 1;
    this.fire({ type: 'SELECT' });
    this.candidates = [];
    try {
      this.setTerminalEnvironment(environment);
    } catch (error) {
      const failure = toAwmError(error);
      this.rollbackTerminalEnvironment(previous.environment);
      this.fire({ type: 'APPLY_FAILED' });
      this.selection = previous.selection;
      this.terminalTarget = {
        target: 'terminal',
        verification: previous.selection === undefined ? 'not-applied' : 'unverified',
        errorCode: failure.code,
      };
      return { ok: false, error: failure };
    }
    const since =
      keepSince && previous.selection !== undefined
        ? previous.selection.since
        : this.deps.clock.now().getTime();
    const selection: Selection = {
      accountId: record.id,
      source,
      label: record.label,
      configDir: record.configDir,
      since,
    };
    this.selection = selection;
    this.fire({ type: 'APPLIED', needsReload: false });
    this.terminalTarget = { target: 'terminal', verification: 'unverified' };
    this.logger.info('Window account applied', {
      source,
      account: record.configDir.kind,
      terminalEnvironment: environment.kind,
    });
    return { ok: true, selection };
  }

  /** No account: the terminal environment is cleared (failures are logged; nothing else depends on it). */
  private enterNoAccount(
    candidates: readonly WorkspaceBindingRecord[],
    clearEnvironment: boolean,
  ): void {
    if (this.selection !== undefined || this.phase !== 'no-account') {
      this.generation += 1;
      this.fire({ type: 'CLEAR' });
    }
    this.selection = undefined;
    this.candidates = candidates;
    if (clearEnvironment) this.clearTerminalEnvironmentQuietly();
    this.terminalTarget = NOT_APPLIED;
    this.refreshFindings();
  }

  /** The selection cannot be made (no fallback): 'error' with `errorCode`, terminals get nothing. */
  private enterUnavailable(errorCode: string): void {
    const unchanged =
      this.phase === 'error' &&
      this.selection === undefined &&
      this.terminalTarget.errorCode === errorCode;
    if (!unchanged) {
      this.generation += 1;
      this.fire({ type: 'SELECT' });
      this.fire({ type: 'APPLY_FAILED' });
      this.logger.warn('The account of this window is not available', { errorCode });
    }
    this.selection = undefined;
    this.candidates = [];
    this.clearTerminalEnvironmentQuietly();
    this.terminalTarget = { target: 'terminal', verification: 'not-applied', errorCode };
    this.refreshFindings();
  }

  /** Remote and web windows: no account, no terminal environment, no findings (v1 limitation). */
  private enterUnsupported(): void {
    this.enterNoAccount([], true);
    this.panel = UNAVAILABLE_PANEL;
    this.conflicts = [];
  }

  /** Conflicts, then the verification evidence, decide the phase of an applied selection. */
  private reconcile(selection: Selection, view: AccountView, evidence: 'reuse' | 'pending'): void {
    this.refreshFindings();
    const blockers = this.deps.settings.current().applyToNewTerminals
      ? terminalBlockers(this.conflicts, selection.configDir.kind)
      : [];
    if (blockers.length > 0) {
      if (this.phase !== 'conflict') this.fire({ type: 'CONFLICT_DETECTED' });
      this.terminalTarget = {
        target: 'terminal',
        verification: 'not-applied',
        errorCode: 'AWM-CFG-003',
      };
      return;
    }
    if (this.phase === 'conflict' && this.fire({ type: 'CONFLICT_RESOLVED' })) {
      this.terminalTarget = { target: 'terminal', verification: 'unverified' };
    }
    if (this.phase === 'error' && this.fire({ type: 'ACCOUNT_CHANGED' })) {
      this.terminalTarget = { target: 'terminal', verification: 'unverified' };
    }
    // An explicit verification is running for this selection: its result decides.
    if (evidence === 'pending' || this.verifyingGeneration === this.generation) return;
    this.applyEvidence(this.classify(this.reusableEvidence(view), selection, false));
  }

  /** The latest verification of the account; none while a custom folder is missing (stat now). */
  private reusableEvidence(view: AccountView): VerificationRecord | undefined {
    if (view.record.configDir.kind === 'custom' && !view.directoryExists) return undefined;
    return view.lastVerification;
  }

  /**
   * A fresh success verifies; a failure counts when it was requested now (`explicit`) or is newer than
   * the selection (older failures are history); anything else leaves the target unverified.
   */
  private classify(
    record: VerificationRecord | undefined,
    selection: Selection,
    explicit: boolean,
  ): Evidence {
    if (record === undefined) return { kind: 'unverified' };
    const at = Date.parse(record.at);
    if (record.outcome === 'authenticated') {
      return this.isFresh(at)
        ? { kind: 'verified', at: record.at }
        : { kind: 'unverified', at: record.at };
    }
    if (explicit || at >= selection.since) {
      return {
        kind: 'failed',
        at: record.at,
        errorCode: record.errorCode ?? OUTCOME_CODES[record.outcome],
      };
    }
    return { kind: 'unverified', at: record.at };
  }

  private isFresh(at: number): boolean {
    const age = this.deps.clock.now().getTime() - at;
    const maxAge = this.deps.settings.current().verificationMaxAgeMinutes * 60_000;
    return age >= 0 && age <= maxAge;
  }

  /**
   * Evidence moves the phase only through the machine: VERIFIED and VERIFICATION_FAILED are rejected
   * (logged and ignored) while a conflict blocks the terminal target, which then keeps its status.
   */
  private applyEvidence(evidence: Evidence): void {
    switch (evidence.kind) {
      case 'verified':
        if (this.fire({ type: 'VERIFIED' })) {
          this.terminalTarget = { target: 'terminal', verification: 'verified', at: evidence.at };
        }
        return;
      case 'failed':
        if (this.fire({ type: 'VERIFICATION_FAILED' })) {
          this.terminalTarget = {
            target: 'terminal',
            verification: 'failed',
            at: evidence.at,
            errorCode: evidence.errorCode,
          };
        }
        return;
      case 'unverified':
        if (this.phase === 'active') this.fire({ type: 'ACCOUNT_CHANGED' });
        if (this.phase === 'verification-required') {
          this.terminalTarget = {
            target: 'terminal',
            verification: 'unverified',
            ...(evidence.at === undefined ? {} : { at: evidence.at }),
          };
        }
        return;
    }
  }

  private refreshFindings(): void {
    this.panel = this.panelSource.read();
    const platform = this.deps.platform.info.id;
    const selection = this.selection;
    this.conflicts = detectConflicts({
      platform,
      hostEnv: this.deps.hostEnv,
      terminalEnvSetting: this.deps.settingsPort.inspect<unknown>(TERMINAL_ENV_SETTINGS[platform]),
      processWrapperSetting: this.deps.settingsPort.inspect<unknown>(
        OFFICIAL_SETTINGS.claudeProcessWrapper,
      ),
      ...(selection === undefined
        ? {}
        : { selected: { accountId: selection.accountId, configDir: selection.configDir } }),
      panel: this.panel,
    });
  }

  private fire(event: WindowAccountEvent): boolean {
    const result = transition(WINDOW_ACCOUNT_MACHINE, this.phase, event);
    if (!result.ok) {
      this.logger.debug('Ignored a window account event that is not valid in the current state', {
        from: result.from,
        event: result.event,
      });
      return false;
    }
    this.phase = result.to;
    return true;
  }

  // ----------------------------------------------------------------------------------------------
  // Verification
  // ----------------------------------------------------------------------------------------------

  /** Marks a verification of `selection` as running; re-verifying leaves an error state first. */
  private beginVerification(selection: Selection): PendingVerification {
    if (this.phase === 'error' && this.fire({ type: 'ACCOUNT_CHANGED' })) {
      this.terminalTarget = { target: 'terminal', verification: 'unverified' };
    }
    this.verifyingGeneration = this.generation;
    return { generation: this.generation, selection };
  }

  private async completeVerification(
    pending: PendingVerification,
    reason: VerifyReason,
  ): Promise<WindowAccountState> {
    let record: VerificationRecord;
    try {
      record = await this.deps.accounts.verify(pending.selection.accountId, { reason });
    } catch (error) {
      const failure = toAwmError(error);
      this.logger.warn('The window account could not be verified', { code: failure.code });
      record = {
        at: this.deps.clock.now().toISOString(),
        outcome: 'error',
        errorCode: failure.code,
      };
    }
    return this.exclusive(() => {
      if (this.verifyingGeneration === pending.generation) this.verifyingGeneration = undefined;
      // A newer selection (or dispose) made this result obsolete.
      if (this.disposed || pending.generation !== this.generation) return this.snapshot;
      this.applyEvidence(this.classify(record, pending.selection, true));
      this.commit();
      this.logger.info('Window account verified', { reason, outcome: record.outcome });
      return this.snapshot;
    });
  }

  // ----------------------------------------------------------------------------------------------
  // Terminal environment
  // ----------------------------------------------------------------------------------------------

  /** Validated before any state change: AWM-CFG-002 for an unusable stored folder string. */
  private terminalEnvironmentFor(record: AccountRecord): TerminalEnvironment {
    if (record.configDir.kind === 'custom') {
      const problem = configDirProblem(record.configDir.path, this.deps.platform.info.id);
      if (problem !== undefined) {
        throw new AwmError('AWM-CFG-002', { details: { reason: problem } });
      }
    }
    if (!this.deps.settings.current().applyToNewTerminals) return CLEARED;
    // The default account needs CLAUDE_CONFIG_DIR absent: the collection can only clear itself.
    if (record.configDir.kind === 'default') return CLEARED;
    return {
      kind: 'set',
      vars: { CLAUDE_CONFIG_DIR: record.configDir.path },
      description: this.describe(record.label),
    };
  }

  private setTerminalEnvironment(environment: TerminalEnvironment): void {
    if (
      this.appliedEnvironment !== undefined &&
      sameEnvironment(this.appliedEnvironment, environment)
    ) {
      return;
    }
    this.appliedEnvironment = undefined;
    if (environment.kind === 'set') {
      this.deps.terminal.setWindowTerminalEnvironment(environment.vars, environment.description);
    } else {
      this.deps.terminal.clearWindowTerminalEnvironment();
    }
    this.appliedEnvironment = environment;
  }

  /** Puts the previous environment back; an unknown previous state is cleared (safest). */
  private rollbackTerminalEnvironment(previous: TerminalEnvironment | undefined): void {
    try {
      this.setTerminalEnvironment(previous ?? CLEARED);
    } catch (error) {
      this.logger.error('The previous terminal environment could not be restored', error);
    }
  }

  private clearTerminalEnvironmentQuietly(): void {
    try {
      this.setTerminalEnvironment(CLEARED);
    } catch (error) {
      this.logger.error('The terminal environment could not be cleared', error);
    }
  }

  // ----------------------------------------------------------------------------------------------
  // State, events and presence
  // ----------------------------------------------------------------------------------------------

  private buildState(): WindowAccountState {
    const selection = this.selection;
    const guiApplied =
      selection !== undefined &&
      this.panel.source !== 'unavailable' &&
      this.panel.accountId === selection.accountId;
    const terminal = this.terminalTarget;
    const verifiedAt =
      this.phase === 'active' && terminal.verification === 'verified' ? terminal.at : undefined;
    return Object.freeze({
      phase: this.phase,
      ...(selection === undefined
        ? {}
        : {
            selectedAccountId: selection.accountId,
            source: selection.source,
            selectedLabel: selection.label,
          }),
      targets: Object.freeze([
        terminal,
        Object.freeze({
          target: 'gui-profile' as const,
          verification: guiApplied ? ('unverifiable' as const) : ('not-applied' as const),
        }),
      ]),
      panel: this.panel,
      conflicts: this.conflicts,
      ...(verifiedAt === undefined ? {} : { verifiedAt }),
    });
  }

  /** Publishes the state when it differs from the last published one. */
  private commit(): void {
    if (this.disposed) return;
    const next = this.buildState();
    const signature = JSON.stringify(next);
    this.snapshot = next;
    if (signature === this.signature) return;
    this.signature = signature;
    this.emitter.fire(next);
    this.schedulePublish();
  }

  private subscribe(): void {
    const refresh = (): void => this.scheduleRefresh();
    this.subscriptions.add(this.deps.registry.onDidChange(refresh));
    this.subscriptions.add(this.deps.settings.onDidChange(refresh));
    this.subscriptions.add(this.deps.official.onDidChange(refresh));
    this.subscriptions.add(this.deps.workspace.onDidChange(refresh));
    this.subscriptions.add(this.deps.workspace.onDidGrantTrust(refresh));
    this.subscriptions.add(
      this.deps.settingsPort.onDidChange((event) => {
        if (WATCHED_SETTINGS.some((key) => event.affects(key))) refresh();
      }),
    );
  }

  /** Coalesces change notifications into one queued refresh. */
  private scheduleRefresh(): void {
    if (this.disposed || this.refreshQueued) return;
    this.refreshQueued = true;
    this.exclusive(async () => {
      this.refreshQueued = false;
      await this.evaluate('refresh');
    }).catch((error: unknown) => {
      this.logger.error('The window account could not be refreshed', error);
    });
  }

  private schedulePublish(): void {
    this.presenceQueue = this.presenceQueue.then(() => this.publishPresence());
  }

  private async publishPresence(): Promise<void> {
    if (this.disposed) return;
    try {
      await this.deps.presence.publish(this.presenceRecord());
    } catch (error) {
      this.logger.warn('Window presence could not be published', { code: toAwmError(error).code });
    }
  }

  private presenceRecord(): WindowPresence {
    const selection = this.selection;
    return {
      windowId: this.windowId,
      pid: this.pid,
      ...(this.workspaceKey === undefined ? {} : { workspaceKey: this.workspaceKey }),
      ...(selection === undefined ? {} : { selectedAccountId: selection.accountId }),
      appliedTargets: this.snapshot.targets
        .filter((target) => target.verification !== 'not-applied')
        .map((target) => target.target),
      updatedAt: this.deps.clock.now().toISOString(),
    };
  }

  private exclusive<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
