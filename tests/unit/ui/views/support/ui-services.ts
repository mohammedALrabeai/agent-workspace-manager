/**
 * Fake AppServices for the views and status bar tests: the shared fakes of tests/support/fakes.ts
 * (workspace, official extension, runtime, terminals, memento, clock) plus small scriptable stubs of
 * the module services the UI reads. Members the UI must not use throw when touched.
 */
import { AwmError } from '../../../../../src/core/errors';
import { Emitter } from '../../../../../src/core/events';
import { createLogger, MemoryLogSink } from '../../../../../src/core/logger';
import type { PlatformAdapter, PathService } from '../../../../../src/adapters/platforms/types';
import type { AccountRecord } from '../../../../../src/domain/account';
import type { HistoryPolicyMode } from '../../../../../src/domain/history';
import type { SessionOwnerInfo, SessionSummary } from '../../../../../src/domain/session';
import type { TransactionJournal } from '../../../../../src/domain/transactions';
import type {
  BindingResolution,
  WorkspaceBindingRecord,
  WorkspaceDescriptor,
} from '../../../../../src/domain/workspace';
import type { AccountService, AccountView } from '../../../../../src/modules/accounts/types';
import type {
  EffectivePolicy,
  HistoryPolicyService,
  WorkspaceRef,
} from '../../../../../src/modules/history/types';
import type { TransactionManager } from '../../../../../src/modules/recovery/types';
import { TrustGuard } from '../../../../../src/modules/security/trust-guard';
import type {
  SessionCatalog,
  SessionListResult,
  SessionQuery,
} from '../../../../../src/modules/sessions/types';
import type {
  ExtensionSettings,
  ExtensionSettingsSnapshot,
} from '../../../../../src/modules/settings/types';
import type {
  PanelAccountService,
  PanelAccountState,
  PanelPreflight,
  WindowAccountService,
  WindowAccountState,
} from '../../../../../src/modules/switching/types';
import type {
  WorkspaceBindingService,
  WorkspaceBindingView,
  WorkspaceIdentity,
} from '../../../../../src/modules/workspaces/types';
import type { AppServices } from '../../../../../src/ui/app-services';
import {
  FakeClaudeRuntime,
  FakeOfficialExtensionPort,
  FakeTerminalPort,
  FakeWorkspacePort,
  MemoryMemento,
  environmentInfo,
  fixedClock,
  type FakeClock,
} from '../../../../support/fakes';

export const NOW = '2026-12-02T12:00:00.000Z';
export const HOME = '/home/tester';

export const ACCOUNT_A = '00000000-0000-4000-8000-00000000000a';
export const ACCOUNT_B = '00000000-0000-4000-8000-00000000000b';
export const ACCOUNT_C = '00000000-0000-4000-8000-00000000000c';
export const SESSION_1 = '11111111-1111-4111-8111-111111111111';
export const SESSION_2 = '22222222-2222-4222-8222-222222222222';
export const SESSION_3 = '33333333-3333-4333-8333-333333333333';
export const BINDING_1 = '00000000-0000-4000-9000-000000000001';
export const BINDING_2 = '00000000-0000-4000-9000-000000000002';

/** ISO time `minutes` before NOW. */
export function minutesAgo(minutes: number): string {
  return new Date(Date.parse(NOW) - minutes * 60_000).toISOString();
}

function notUsed(name: string): () => never {
  return () => {
    throw new Error(`${name} is not used by the views or the status bar`);
  };
}

/** An object whose every member throws when read (services the UI must never touch). */
export function unusable<T extends object>(name: string): T {
  return new Proxy({} as T, {
    get(_target, property) {
      if (typeof property === 'symbol' || property === 'then' || property === 'toJSON') {
        return undefined;
      }
      throw new Error(`${name}.${property} is not used by the views or the status bar`);
    },
  });
}

// ------------------------------------------------------------------------------------------------
// Accounts
// ------------------------------------------------------------------------------------------------

export function accountRecord(
  id: string,
  label: string,
  overrides: Partial<AccountRecord> = {},
): AccountRecord {
  return {
    id,
    label,
    configDir: { kind: 'custom', path: `${HOME}/.claude-clients/${label.toLowerCase()}` },
    rememberIdentity: false,
    managedDirectory: true,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

export function accountView(
  record: AccountRecord,
  overrides: Partial<AccountView> = {},
): AccountView {
  return {
    record,
    health: 'unknown',
    authState: 'unknown',
    configDirPath: record.configDir.kind === 'custom' ? record.configDir.path : `${HOME}/.claude`,
    directoryExists: true,
    isDefault: false,
    boundWorkspaceCount: 0,
    verifying: false,
    ...overrides,
  };
}

export class StubAccountService implements AccountService {
  views: AccountView[] = [];
  failure: Error | undefined;
  listCalls = 0;
  private readonly emitter = new Emitter<void>();
  readonly onDidChange = this.emitter.event;

  readonly add = notUsed('accounts.add');
  readonly import = notUsed('accounts.import');
  readonly discover = notUsed('accounts.discover');
  readonly rename = notUsed('accounts.rename');
  readonly setColor = notUsed('accounts.setColor');
  readonly setDefault = notUsed('accounts.setDefault');
  readonly setRememberIdentity = notUsed('accounts.setRememberIdentity');
  readonly confirmIdentity = notUsed('accounts.confirmIdentity');
  readonly remove = notUsed('accounts.remove');
  readonly verify = notUsed('accounts.verify');

  async list(): Promise<readonly AccountView[]> {
    this.listCalls++;
    if (this.failure) throw this.failure;
    return this.views;
  }

  async get(id: string): Promise<AccountView> {
    const view = this.views.find((candidate) => candidate.record.id === id);
    if (view === undefined) throw new AwmError('AWM-CFG-006');
    return view;
  }

  fire(): void {
    this.emitter.fire();
  }
}

// ------------------------------------------------------------------------------------------------
// Window account and panel
// ------------------------------------------------------------------------------------------------

export const DEFAULT_PANEL: PanelAccountState = { source: 'default', appliedByExtension: false };

export function windowState(overrides: Partial<WindowAccountState> = {}): WindowAccountState {
  return { phase: 'no-account', targets: [], panel: DEFAULT_PANEL, conflicts: [], ...overrides };
}

export class StubWindowAccountService implements WindowAccountService {
  current: WindowAccountState = windowState();
  private readonly emitter = new Emitter<WindowAccountState>();
  readonly onDidChange = this.emitter.event;

  readonly initialize = notUsed('windowAccount.initialize');
  readonly select = notUsed('windowAccount.select');
  readonly clear = notUsed('windowAccount.clear');
  readonly verify = notUsed('windowAccount.verify');
  readonly refresh = notUsed('windowAccount.refresh');
  readonly possiblyMovedCandidates = notUsed('windowAccount.possiblyMovedCandidates');
  readonly settled = notUsed('windowAccount.settled');
  readonly dispose = notUsed('windowAccount.dispose');

  state(): WindowAccountState {
    return this.current;
  }

  change(overrides: Partial<WindowAccountState>): void {
    this.current = { ...this.current, ...overrides };
    this.emitter.fire(this.current);
  }
}

export class StubPanelAccountService implements PanelAccountService {
  preflightResult: PanelPreflight = {
    officialExtensionInstalled: true,
    officialExtensionVersion: '2.1.334',
    versionSupported: true,
    environmentSupported: true,
    otherWindowsKnown: 0,
  };
  failure: Error | undefined;
  preflightCalls = 0;

  readonly apply = notUsed('panelAccount.apply');
  readonly restorePrevious = notUsed('panelAccount.restorePrevious');

  state(): PanelAccountState {
    return DEFAULT_PANEL;
  }

  async preflight(): Promise<PanelPreflight> {
    this.preflightCalls++;
    if (this.failure) throw this.failure;
    return this.preflightResult;
  }
}

// ------------------------------------------------------------------------------------------------
// Workspace bindings
// ------------------------------------------------------------------------------------------------

export function bindingRecord(
  id: string,
  name: string,
  accountId: string,
  overrides: Partial<WorkspaceBindingRecord> = {},
): WorkspaceBindingRecord {
  return {
    id,
    workspaceKey: `/work/${name}`,
    kind: 'folder',
    path: `/work/${name}`,
    displayName: name,
    accountId,
    applyToWorktrees: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

export function bindingView(
  record: WorkspaceBindingRecord,
  overrides: Partial<WorkspaceBindingView> = {},
): WorkspaceBindingView {
  return {
    record,
    accountLabel: 'Client A',
    accountMissing: false,
    pathExists: true,
    isCurrent: false,
    otherWindows: 0,
    ...overrides,
  };
}

export class StubBindingService implements WorkspaceBindingService {
  views: WorkspaceBindingView[] = [];
  resolution: BindingResolution = { status: 'unbound' };
  identity: WorkspaceIdentity = { bindable: false, reason: 'empty-window' };
  failure: Error | undefined;
  identifyFailure: Error | undefined;
  listCalls = 0;
  resolveCalls = 0;
  private readonly emitter = new Emitter<void>();
  readonly onDidChange = this.emitter.event;

  readonly assign = notUsed('bindings.assign');
  readonly unassign = notUsed('bindings.unassign');
  readonly changeAccount = notUsed('bindings.changeAccount');
  readonly relink = notUsed('bindings.relink');
  readonly touch = notUsed('bindings.touch');

  async identify(_descriptor: WorkspaceDescriptor): Promise<WorkspaceIdentity> {
    if (this.identifyFailure) throw this.identifyFailure;
    return this.identity;
  }

  async resolve(_descriptor: WorkspaceDescriptor): Promise<BindingResolution> {
    this.resolveCalls++;
    if (this.failure) throw this.failure;
    return this.resolution;
  }

  async list(_descriptor?: WorkspaceDescriptor): Promise<readonly WorkspaceBindingView[]> {
    this.listCalls++;
    if (this.failure) throw this.failure;
    return this.views;
  }

  fire(): void {
    this.emitter.fire();
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

// ------------------------------------------------------------------------------------------------
// Sessions and history
// ------------------------------------------------------------------------------------------------

export function sessionSummary(
  sessionId: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  return {
    sessionId,
    location: {
      accountId: ACCOUNT_A,
      configDir: `${HOME}/.claude-clients/client-a`,
      projectDirName: '-work-app',
      filePath: `${HOME}/.claude-clients/client-a/projects/-work-app/${sessionId}.jsonl`,
      viaSharedStore: false,
    },
    cwd: '/work/app',
    modifiedAt: minutesAgo(120),
    sizeBytes: 2048,
    health: 'ok',
    ...overrides,
  };
}

export function listResult(
  accountId: string,
  sessions: readonly SessionSummary[],
  overrides: Partial<SessionListResult> = {},
): SessionListResult {
  return {
    sessions,
    countsByAccount: { [accountId]: sessions.length },
    truncated: false,
    anomalies: [],
    collisions: [],
    ...overrides,
  };
}

export class StubSessionCatalog implements SessionCatalog {
  /** Result per queried account (the views query one account at a time). */
  readonly results = new Map<string, SessionListResult | Error>();
  readonly queries: SessionQuery[] = [];
  invalidations = 0;

  async list(query: SessionQuery): Promise<SessionListResult> {
    this.queries.push(query);
    const accountId = query.accountIds[0] ?? '';
    const result = this.results.get(accountId) ?? listResult(accountId, []);
    if (result instanceof Error) throw result;
    return result;
  }

  invalidate(): void {
    this.invalidations++;
  }
}

export class StubHistoryPolicy implements HistoryPolicyService {
  /** Accounts visible besides the window account (undefined: isolated). */
  shared: string[] = [];
  mode: HistoryPolicyMode = 'isolated';
  failure: Error | undefined;
  readonly visibleCalls: Array<{
    workspace: WorkspaceRef | undefined;
    window: string | undefined;
  }> = [];
  readonly policyCalls: WorkspaceRef[] = [];
  private readonly emitter = new Emitter<void>();
  readonly onDidChange = this.emitter.event;

  readonly enableProjectSharing = notUsed('history.enableProjectSharing');
  readonly disableProjectSharing = notUsed('history.disableProjectSharing');
  readonly enableGlobalSharing = notUsed('history.enableGlobalSharing');
  readonly disableGlobalSharing = notUsed('history.disableGlobalSharing');
  readonly isCrossAccountAllowed = notUsed('history.isCrossAccountAllowed');
  readonly retention = notUsed('history.retention');
  readonly dispose = notUsed('history.dispose');

  async policyFor(workspace: WorkspaceRef): Promise<EffectivePolicy> {
    this.policyCalls.push(workspace);
    if (this.failure) throw this.failure;
    return { mode: this.mode };
  }

  async visibleAccounts(
    workspace: WorkspaceRef | undefined,
    windowAccountId: string | undefined,
  ): Promise<readonly string[]> {
    this.visibleCalls.push({ workspace, window: windowAccountId });
    if (this.failure) throw this.failure;
    return windowAccountId === undefined ? [] : [windowAccountId, ...this.shared];
  }

  fire(): void {
    this.emitter.fire();
  }
}

// ------------------------------------------------------------------------------------------------
// Recovery, settings, platform
// ------------------------------------------------------------------------------------------------

export function journal(id: string): TransactionJournal {
  return {
    schemaVersion: 1,
    id,
    operation: 'history.share',
    status: 'running',
    createdAt: NOW,
    updatedAt: NOW,
    ownerPid: 4242,
    steps: [],
  };
}

export class StubTransactionManager implements TransactionManager {
  incomplete: TransactionJournal[] = [];
  failure: Error | undefined;
  calls = 0;

  readonly registerHandler = notUsed('transactions.registerHandler');
  readonly run = notUsed('transactions.run');
  readonly rollback = notUsed('transactions.rollback');
  readonly markResolved = notUsed('transactions.markResolved');
  readonly list = notUsed('transactions.list');

  async findIncomplete(): Promise<readonly TransactionJournal[]> {
    this.calls++;
    if (this.failure) throw this.failure;
    return this.incomplete;
  }
}

export const DEFAULT_SETTINGS: ExtensionSettingsSnapshot = {
  useOfficialExtensionBinary: true,
  verifyOnWindowOpen: false,
  verificationMaxAgeMinutes: 1440,
  applyToNewTerminals: true,
  skipIdeAutoInstall: false,
  showPreviews: true,
  maxSessionsPerAccount: 300,
  enableGlobalSharing: false,
  maxAutomaticBackups: 20,
  backupMaxAgeDays: 30,
  statusBarEnabled: true,
  showIdentityInTooltip: false,
  redactReports: true,
};

export class StubSettings implements ExtensionSettings {
  snapshot: ExtensionSettingsSnapshot = DEFAULT_SETTINGS;
  private readonly emitter = new Emitter<ExtensionSettingsSnapshot>();
  readonly onDidChange = this.emitter.event;

  current(): ExtensionSettingsSnapshot {
    return this.snapshot;
  }

  change(overrides: Partial<ExtensionSettingsSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...overrides };
    this.emitter.fire(this.snapshot);
  }
}

export class StubPaths implements PathService {
  readonly platform = { id: 'linux' as const, arch: 'x64', release: 'test' };
  /** Folders whose canonicalization fails (the view keeps the raw path). */
  readonly failing = new Set<string>();
  readonly canonical = new Map<string, string>();

  readonly isCaseSensitive = notUsed('paths.isCaseSensitive');
  readonly toKey = notUsed('paths.toKey');
  readonly isInside = notUsed('paths.isInside');
  readonly expandUserPath = notUsed('paths.expandUserPath');

  homeDir(): string {
    return HOME;
  }

  async canonicalize(path: string): Promise<string> {
    if (this.failing.has(path)) throw new Error('canonicalize failed (stub)');
    return this.canonical.get(path) ?? path;
  }

  toDisplayPath(path: string): string {
    return path === HOME || path.startsWith(`${HOME}/`) ? `~${path.slice(HOME.length)}` : path;
  }
}

function platformAdapter(paths: StubPaths): PlatformAdapter {
  return {
    info: paths.platform,
    paths,
    claudeExecutableNames: notUsed('platform.claudeExecutableNames'),
    claudeInstallCandidates: notUsed('platform.claudeInstallCandidates'),
    defaultClaudeConfigDir: () => `${HOME}/.claude`,
    defaultClaudeGlobalConfigFile: notUsed('platform.defaultClaudeGlobalConfigFile'),
    dataRoot: () => `${HOME}/.agent-workspace-manager`,
    defaultAccountsRoot: () => `${HOME}/.claude-clients`,
    linkCapabilities: notUsed('platform.linkCapabilities'),
    pathEnvKey: notUsed('platform.pathEnvKey'),
  };
}

// ------------------------------------------------------------------------------------------------
// Harness
// ------------------------------------------------------------------------------------------------

export interface UiHarness {
  readonly services: AppServices;
  readonly accounts: StubAccountService;
  readonly windowAccount: StubWindowAccountService;
  readonly panelAccount: StubPanelAccountService;
  readonly bindings: StubBindingService;
  readonly sessions: StubSessionCatalog;
  readonly history: StubHistoryPolicy;
  readonly transactions: StubTransactionManager;
  readonly settings: StubSettings;
  readonly workspace: FakeWorkspacePort;
  readonly official: FakeOfficialExtensionPort;
  readonly paths: StubPaths;
  readonly memento: MemoryMemento;
  readonly logs: MemoryLogSink;
  readonly clock: FakeClock;
}

export interface HarnessOptions {
  readonly descriptor?: Partial<WorkspaceDescriptor>;
  readonly environment?: Partial<AppServices['environment']>;
}

export function createUiHarness(options: HarnessOptions = {}): UiHarness {
  const accounts = new StubAccountService();
  const windowAccount = new StubWindowAccountService();
  const panelAccount = new StubPanelAccountService();
  const bindings = new StubBindingService();
  const sessions = new StubSessionCatalog();
  const history = new StubHistoryPolicy();
  const transactions = new StubTransactionManager();
  const settings = new StubSettings();
  const workspace = new FakeWorkspacePort({
    kind: 'folder',
    folders: ['/work/app'],
    name: 'app',
    ...options.descriptor,
  });
  const official = new FakeOfficialExtensionPort();
  const paths = new StubPaths();
  const memento = new MemoryMemento();
  const logs = new MemoryLogSink();
  const clock = fixedClock(NOW);
  const services: AppServices = {
    accounts,
    login: unusable('login'),
    windowAccount,
    panelAccount,
    bindings,
    sessions,
    resume: unusable('resume'),
    imports: unusable('imports'),
    history,
    backup: unusable('backup'),
    transactions,
    diagnostics: unusable('diagnostics'),
    reportExporter: unusable('reportExporter'),
    settings,
    runtime: new FakeClaudeRuntime(),
    launchSpecs: unusable('launchSpecs'),
    trust: new TrustGuard(() => workspace.describe().trusted),
    workspace,
    terminal: new FakeTerminalPort(),
    settingsPort: unusable('settingsPort'),
    official,
    platform: platformAdapter(paths),
    environment: environmentInfo(options.environment),
    workspaceState: memento,
    logger: createLogger(logs),
    clock,
    dataRoot: `${HOME}/.agent-workspace-manager`,
    quarantineRoot: `${HOME}/.agent-workspace-manager/quarantine`,
    extensionVersion: '0.1.0',
    showLogs: notUsed('showLogs'),
  };
  return {
    services,
    accounts,
    windowAccount,
    panelAccount,
    bindings,
    sessions,
    history,
    transactions,
    settings,
    workspace,
    official,
    paths,
    memento,
    logs,
    clock,
  };
}

/** Id of a theme colour (the vscode fake keeps it; the 1.94 typings do not declare it). */
export function themeColorId(color: unknown): string | undefined {
  if (typeof color !== 'object' || color === null || !('id' in color)) return undefined;
  return typeof color.id === 'string' ? color.id : undefined;
}

/** A session summary carrying the ownership facts the catalog read from the transcript. */
export function withOwner(summary: SessionSummary, owner: SessionOwnerInfo): SessionSummary {
  return { ...summary, owner };
}

/** Lets pending promise callbacks (service calls, `.then` chains) run. */
export async function settle(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}
