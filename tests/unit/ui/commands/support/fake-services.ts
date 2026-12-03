/**
 * Scriptable AppServices for the command tests: the shared port fakes of tests/support/fakes.ts plus
 * small stubs of the module services (every method a typed vi.fn with a sensible default, overridable per
 * test). The stubs keep just enough state (accounts, bindings, sessions) for the commands to re-resolve
 * ids.
 */
import { vi, type Mock } from 'vitest';
import type { LaunchSpecBuilder } from '../../../../../src/adapters/claude/types';
import type { PathService, PlatformAdapter } from '../../../../../src/adapters/platforms/types';
import type { TerminalLaunchSpec } from '../../../../../src/adapters/vscode/ports';
import { AwmError } from '../../../../../src/core/errors';
import { Emitter } from '../../../../../src/core/events';
import { createLogger, MemoryLogSink } from '../../../../../src/core/logger';
import type {
  AccountRecord,
  ConfigDirRef,
  VerificationRecord,
} from '../../../../../src/domain/account';
import type { ShareGrantRecord } from '../../../../../src/domain/history';
import type { SessionSummary } from '../../../../../src/domain/session';
import type { BackupManifest, TransactionJournal } from '../../../../../src/domain/transactions';
import type { WorkspaceBindingRecord } from '../../../../../src/domain/workspace';
import type { AccountService, AccountView } from '../../../../../src/modules/accounts/types';
import type { LoginService } from '../../../../../src/modules/authentication/types';
import type { BackupService, BackupSummary } from '../../../../../src/modules/backup/types';
import type {
  DiagnosticReport,
  DiagnosticsService,
  ReportExporter,
} from '../../../../../src/modules/diagnostics/types';
import type {
  EffectivePolicy,
  HistoryPolicyService,
} from '../../../../../src/modules/history/types';
import { QUARANTINE_DIRECTORY } from '../../../../../src/modules/recovery/quarantine';
import type { TransactionManager } from '../../../../../src/modules/recovery/types';
import { TrustGuard } from '../../../../../src/modules/security/trust-guard';
import type {
  ResumeService,
  SessionCatalog,
  SessionImportPlan,
  SessionImportService,
} from '../../../../../src/modules/sessions/types';
import type {
  ExtensionSettings,
  ExtensionSettingsSnapshot,
} from '../../../../../src/modules/settings/types';
import type {
  PanelAccountService,
  PanelAccountState,
  WindowAccountService,
  WindowAccountState,
} from '../../../../../src/modules/switching/types';
import type {
  WorkspaceBindingService,
  WorkspaceBindingView,
} from '../../../../../src/modules/workspaces/types';
import type { AppServices } from '../../../../../src/ui/app-services';
import type { SessionFilterState, ViewsApi } from '../../../../../src/ui/views/views-api';
import {
  FakeClaudeRuntime,
  FakeOfficialExtensionPort,
  FakeSettingsPort,
  FakeTerminalPort,
  FakeWorkspacePort,
  MemoryMemento,
  environmentInfo,
  fixedClock,
} from '../../../../support/fakes';

export const NOW = '2026-12-02T12:00:00.000Z';
export const HOME = '/home/tester';
export const DATA_ROOT = `${HOME}/.agent-workspace-manager`;
export const QUARANTINE_ROOT = `${DATA_ROOT}/${QUARANTINE_DIRECTORY}`;
export const PROJECT = `${HOME}/work/project`;
export const ACCOUNT_A = '00000000-0000-4000-8000-00000000000a';
export const ACCOUNT_B = '00000000-0000-4000-8000-00000000000b';
export const ACCOUNT_C = '00000000-0000-4000-8000-00000000000c';
/** A well-formed id that the registry does not know. */
export const ACCOUNT_GONE = '00000000-0000-4000-8000-0000000000ff';
export const SESSION_1 = '11111111-1111-4111-8111-111111111111';
export const SESSION_2 = '22222222-2222-4222-8222-222222222222';
export const BINDING_1 = '00000000-0000-4000-9000-000000000001';
export const BINDING_2 = '00000000-0000-4000-9000-000000000002';
export const BACKUP_1 = '00000000-0000-4000-a000-000000000001';
export const JOURNAL_1 = '00000000-0000-4000-b000-000000000001';

export function minutesAgo(minutes: number): string {
  return new Date(Date.parse(NOW) - minutes * 60_000).toISOString();
}

export function accountRecord(id: string, overrides: Partial<AccountRecord> = {}): AccountRecord {
  return {
    id,
    label: `Account ${id.slice(-1).toUpperCase()}`,
    configDir: { kind: 'custom', path: `${HOME}/.claude-clients/client-${id.slice(-1)}` },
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
    health: 'connected',
    authState: 'connected',
    configDirPath: record.configDir.kind === 'default' ? `${HOME}/.claude` : record.configDir.path,
    directoryExists: true,
    isDefault: false,
    boundWorkspaceCount: 0,
    verifying: false,
    lastVerification: { at: minutesAgo(120), outcome: 'authenticated' },
    ...overrides,
  };
}

export function verification(
  outcome: VerificationRecord['outcome'],
  extra: Partial<VerificationRecord> = {},
): VerificationRecord {
  return { at: NOW, outcome, ...extra };
}

export function windowState(overrides: Partial<WindowAccountState> = {}): WindowAccountState {
  return {
    phase: 'no-account',
    targets: [],
    panel: { source: 'default', appliedByExtension: false },
    conflicts: [],
    ...overrides,
  };
}

export function bindingRecord(
  id: string,
  accountId: string,
  overrides: Partial<WorkspaceBindingRecord> = {},
): WorkspaceBindingRecord {
  return {
    id,
    workspaceKey: `folder:${PROJECT}`,
    kind: 'folder',
    path: PROJECT,
    displayName: 'project',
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
    accountLabel: 'Account A',
    accountMissing: false,
    pathExists: true,
    isCurrent: true,
    otherWindows: 0,
    ...overrides,
  };
}

export function sessionSummary(
  sessionId: string,
  accountId: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  const configDir = `${HOME}/.claude-clients/client-${accountId.slice(-1)}`;
  return {
    sessionId,
    location: {
      accountId,
      configDir,
      projectDirName: '-home-tester-work-project',
      filePath: `${configDir}/projects/-home-tester-work-project/${sessionId}.jsonl`,
      viaSharedStore: false,
    },
    cwd: PROJECT,
    title: 'Fix the build',
    gitBranch: 'main',
    modifiedAt: minutesAgo(5),
    sizeBytes: 2048,
    health: 'ok',
    ...overrides,
  };
}

export function launchSpec(
  label: string,
  args: readonly string[] = [],
  configDir?: ConfigDirRef,
): TerminalLaunchSpec {
  return {
    name: `Claude Code · ${label}`,
    executable: '/usr/local/bin/claude',
    args,
    cwd: PROJECT,
    env: { CLAUDE_CONFIG_DIR: configDir?.kind === 'custom' ? configDir.path : null },
    iconId: 'account',
    colorId: 'terminal.ansiBlue',
  };
}

export function importPlan(
  session: SessionSummary,
  targetAccountId: string,
  overrides: Partial<SessionImportPlan> = {},
): SessionImportPlan {
  return {
    method: 'fork',
    session,
    sourceAccountId: session.location.accountId ?? ACCOUNT_A,
    targetAccountId,
    cwd: PROJECT,
    blockers: [],
    warnings: [],
    copies: [],
    bytes: session.sizeBytes,
    ...overrides,
  };
}

export function manifest(overrides: Partial<BackupManifest> = {}): BackupManifest {
  return {
    schemaVersion: 1,
    id: BACKUP_1,
    kind: 'manual',
    operation: 'manual',
    createdAt: minutesAgo(60),
    description: 'Before cleanup',
    files: [
      {
        relativePath: '0/registry.json',
        originalPath: `${DATA_ROOT}/registry.json`,
        sha256: 'a'.repeat(64),
        sizeBytes: 100,
      },
    ],
    links: [],
    directories: [],
    settings: [],
    ...overrides,
  };
}

export function backupSummary(overrides: Partial<BackupSummary> = {}): BackupSummary {
  return {
    id: BACKUP_1,
    kind: 'manual',
    operation: 'manual',
    description: 'Before cleanup',
    createdAt: minutesAgo(60),
    fileCount: 1,
    totalBytes: 100,
    ...overrides,
  };
}

export function journal(overrides: Partial<TransactionJournal> = {}): TransactionJournal {
  return {
    schemaVersion: 1,
    id: JOURNAL_1,
    operation: 'session.import',
    status: 'running',
    createdAt: minutesAgo(30),
    updatedAt: minutesAgo(29),
    ownerPid: 99999,
    steps: [
      {
        index: 0,
        action: 'fs.mkdir',
        description: 'mkdir',
        params: { path: '/x' },
        status: 'done',
      },
      {
        index: 1,
        action: 'fs.copy-file',
        description: 'copy',
        params: { from: '/a', to: '/b' },
        status: 'pending',
      },
    ],
    ...overrides,
  };
}

export function report(overrides: Partial<DiagnosticReport> = {}): DiagnosticReport {
  return {
    generatedAt: NOW,
    extensionVersion: '0.1.0',
    vscodeVersion: '1.148.0',
    platform: 'linux',
    checks: [
      { id: 'cli.found', category: 'installation', severity: 'ok', params: {} },
      {
        id: 'cli.version-supported',
        category: 'compatibility',
        severity: 'warning',
        params: {},
        errorCode: 'AWM-CMP-002',
      },
      {
        id: 'accounts.folder',
        category: 'accounts',
        severity: 'error',
        params: {},
        errorCode: 'AWM-CFG-001',
      },
    ],
    ...overrides,
  };
}

export function grant(
  mode: ShareGrantRecord['mode'],
  accountIds: readonly string[],
): ShareGrantRecord {
  return {
    id: '00000000-0000-4000-d000-000000000001',
    mode,
    ...(mode === 'per-project'
      ? { workspaceKey: `folder:${PROJECT}`, workspacePath: PROJECT }
      : {}),
    accountIds,
    createdAt: minutesAgo(600),
    updatedAt: minutesAgo(600),
  };
}

// ------------------------------------------------------------------------------------------------
// Module stubs
// ------------------------------------------------------------------------------------------------

type Stubbed<T> = {
  readonly [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? Mock<(...args: A) => R>
    : T[K];
};

export class StubAccounts implements Stubbed<Omit<AccountService, 'onDidChange'>> {
  views: AccountView[] = [];
  private readonly emitter = new Emitter<void>();
  readonly onDidChange = this.emitter.event;
  private next = 0xd0;

  readonly list = vi.fn<AccountService['list']>(async () => [...this.views]);
  readonly get = vi.fn<AccountService['get']>(async (id) => {
    const view = this.views.find((candidate) => candidate.record.id === id);
    if (view === undefined) throw new AwmError('AWM-CFG-006', { details: { accountId: id } });
    return view;
  });
  readonly add = vi.fn<AccountService['add']>(async (input) => {
    const record = accountRecord(this.newId(), {
      label: input.label,
      rememberIdentity: input.rememberIdentity,
      ...(input.color === undefined ? {} : { color: input.color }),
    });
    this.views.push(accountView(record, { health: 'unknown', lastVerification: undefined }));
    return record;
  });
  readonly import = vi.fn<AccountService['import']>(async (input) => {
    const record = accountRecord(this.newId(), {
      label: input.label,
      configDir: input.configDir,
      managedDirectory: false,
      rememberIdentity: input.rememberIdentity,
      ...(input.color === undefined ? {} : { color: input.color }),
    });
    this.views.push(accountView(record, { health: 'unknown', lastVerification: undefined }));
    return record;
  });
  readonly discover = vi.fn<AccountService['discover']>(async () => []);
  readonly rename = vi.fn<AccountService['rename']>(async () => undefined);
  readonly setColor = vi.fn<AccountService['setColor']>(async () => undefined);
  readonly setDefault = vi.fn<AccountService['setDefault']>(async () => undefined);
  readonly setRememberIdentity = vi.fn<AccountService['setRememberIdentity']>(
    async () => undefined,
  );
  readonly confirmIdentity = vi.fn<AccountService['confirmIdentity']>(async () => undefined);
  readonly remove = vi.fn<AccountService['remove']>(async (id) => {
    const removed = this.views.find((view) => view.record.id === id);
    this.views = this.views.filter((view) => view.record.id !== id);
    return { orphanedBindings: removed?.boundWorkspaceCount ?? 0 };
  });
  readonly verify = vi.fn<AccountService['verify']>(async () => verification('authenticated'));

  private newId(): string {
    this.next += 1;
    return `00000000-0000-4000-8000-0000000000${this.next.toString(16)}`;
  }
}

export type StubLogin = Stubbed<LoginService>;

export function stubLogin(): StubLogin {
  return {
    login: vi.fn<LoginService['login']>(async () => ({
      kind: 'signed-in',
      verification: verification('authenticated'),
    })),
    isInProgress: vi.fn<LoginService['isInProgress']>(() => false),
  };
}

export class StubWindowAccount implements Stubbed<Omit<WindowAccountService, 'onDidChange'>> {
  current: WindowAccountState = windowState();
  /** Bindings offered for "Relink" (possiblyMovedCandidates). */
  candidates: WorkspaceBindingRecord[] = [];
  private readonly emitter = new Emitter<WindowAccountState>();
  readonly onDidChange = this.emitter.event;
  readonly state = vi.fn<WindowAccountService['state']>(() => this.current);
  readonly initialize = vi.fn<WindowAccountService['initialize']>(async () => this.current);
  readonly select = vi.fn<WindowAccountService['select']>(async (accountId, source) => {
    this.current = windowState({ phase: 'active', selectedAccountId: accountId, source });
    return this.current;
  });
  readonly clear = vi.fn<WindowAccountService['clear']>(async () => {
    this.current = windowState();
    return this.current;
  });
  readonly verify = vi.fn<WindowAccountService['verify']>(async () => this.current);
  readonly refresh = vi.fn<WindowAccountService['refresh']>(async () => this.current);
  readonly possiblyMovedCandidates = vi.fn<WindowAccountService['possiblyMovedCandidates']>(
    () => this.candidates,
  );
  readonly settled = vi.fn<WindowAccountService['settled']>(async () => undefined);
  readonly dispose = vi.fn<WindowAccountService['dispose']>(() => undefined);
}

export class StubPanelAccount implements Stubbed<PanelAccountService> {
  panelState: PanelAccountState = { source: 'default', appliedByExtension: false };
  readonly state = vi.fn<PanelAccountService['state']>(() => this.panelState);
  readonly preflight = vi.fn<PanelAccountService['preflight']>(async () => ({
    officialExtensionInstalled: true,
    officialExtensionVersion: '2.1.334',
    versionSupported: true,
    environmentSupported: true,
    otherWindowsKnown: 0,
  }));
  readonly apply = vi.fn<PanelAccountService['apply']>(async () => ({
    backupId: BACKUP_1,
    reloadRecommended: true,
  }));
  readonly restorePrevious = vi.fn<PanelAccountService['restorePrevious']>(async () => undefined);
}

export class StubBindings implements Stubbed<
  Omit<WorkspaceBindingService, 'onDidChange' | 'dispose'>
> {
  views: WorkspaceBindingView[] = [];
  private readonly emitter = new Emitter<void>();
  readonly onDidChange = this.emitter.event;
  readonly identify = vi.fn<WorkspaceBindingService['identify']>(async () => ({
    bindable: true,
    key: `folder:${PROJECT}`,
    path: PROJECT,
    kind: 'folder',
    displayName: 'project',
  }));
  readonly resolve = vi.fn<WorkspaceBindingService['resolve']>(async () => ({ status: 'unbound' }));
  readonly assign = vi.fn<WorkspaceBindingService['assign']>(async (_descriptor, accountId) =>
    bindingRecord(BINDING_1, accountId),
  );
  readonly unassign = vi.fn<WorkspaceBindingService['unassign']>(async () => undefined);
  readonly changeAccount = vi.fn<WorkspaceBindingService['changeAccount']>(async () => undefined);
  readonly relink = vi.fn<WorkspaceBindingService['relink']>(async (id) =>
    bindingRecord(id, ACCOUNT_A),
  );
  readonly list = vi.fn<WorkspaceBindingService['list']>(async () => [...this.views]);
  readonly touch = vi.fn<WorkspaceBindingService['touch']>(async () => undefined);
  dispose(): void {
    this.emitter.dispose();
  }
}

export class StubSessions implements Stubbed<SessionCatalog> {
  sessions: SessionSummary[] = [];
  readonly list = vi.fn<SessionCatalog['list']>(async (query) => ({
    sessions: this.sessions.filter((session) =>
      query.accountIds.includes(session.location.accountId ?? ''),
    ),
    countsByAccount: {},
    truncated: false,
    anomalies: [],
    collisions: [],
  }));
  readonly invalidate = vi.fn<SessionCatalog['invalidate']>(() => undefined);
}

export type StubResume = Stubbed<ResumeService>;

export function stubResume(): StubResume {
  return {
    planResume: vi.fn<ResumeService['planResume']>(async (session, targetAccountId) => ({
      kind: 'same-account',
      accountId: targetAccountId,
      spec: launchSpec('Account A', ['--resume', session.sessionId]),
      warnings: [],
    })),
    continueLatestSpec: vi.fn<ResumeService['continueLatestSpec']>(async () =>
      launchSpec('Account A', ['--continue']),
    ),
  };
}

export type StubImports = Stubbed<SessionImportService>;

export function stubImports(): StubImports {
  return {
    plan: vi.fn<SessionImportService['plan']>(async (session, target, method) =>
      importPlan(session, target, { method }),
    ),
    execute: vi.fn<SessionImportService['execute']>(async (plan) => ({
      method: plan.method,
      provenanceId: '00000000-0000-4000-c000-000000000001',
    })),
  };
}

export class StubHistory implements Stubbed<Omit<HistoryPolicyService, 'onDidChange'>> {
  policy: EffectivePolicy = { mode: 'isolated' };
  visible: readonly string[] = [ACCOUNT_A];
  private readonly emitter = new Emitter<void>();
  readonly onDidChange = this.emitter.event;
  readonly policyFor = vi.fn<HistoryPolicyService['policyFor']>(async () => this.policy);
  readonly enableProjectSharing = vi.fn<HistoryPolicyService['enableProjectSharing']>(
    async (_ref, ids) => grant('per-project', ids),
  );
  readonly disableProjectSharing = vi.fn<HistoryPolicyService['disableProjectSharing']>(
    async () => undefined,
  );
  readonly enableGlobalSharing = vi.fn<HistoryPolicyService['enableGlobalSharing']>(async (ids) =>
    grant('global', ids),
  );
  readonly disableGlobalSharing = vi.fn<HistoryPolicyService['disableGlobalSharing']>(
    async () => undefined,
  );
  readonly isCrossAccountAllowed = vi.fn<HistoryPolicyService['isCrossAccountAllowed']>(
    async () => false,
  );
  readonly visibleAccounts = vi.fn<HistoryPolicyService['visibleAccounts']>(
    async () => this.visible,
  );
  readonly retention = vi.fn<HistoryPolicyService['retention']>(async (ids) =>
    ids.map((accountId) => ({ accountId, assumedDefault: true })),
  );
  readonly dispose = vi.fn<HistoryPolicyService['dispose']>(() => undefined);
}

export class StubBackup implements Stubbed<Omit<BackupService, 'rootPath'>> {
  summaries: BackupSummary[] = [];
  readonly rootPath = `${DATA_ROOT}/backups`;
  readonly create = vi.fn<BackupService['create']>(async () => manifest());
  readonly list = vi.fn<BackupService['list']>(async () => [...this.summaries]);
  readonly get = vi.fn<BackupService['get']>(async () => manifest());
  readonly verify = vi.fn<BackupService['verify']>(async (id) => ({
    id,
    ok: true,
    missing: [],
    mismatched: [],
    manifestValid: true,
  }));
  readonly restore = vi.fn<BackupService['restore']>(async () => ({
    restoredFiles: 1,
    restoredLinks: 0,
    quarantined: [],
    skipped: [],
    settings: [],
  }));
  readonly applyRetention = vi.fn<BackupService['applyRetention']>(async () => []);
}

export class StubTransactions implements Stubbed<TransactionManager> {
  incomplete: TransactionJournal[] = [];
  readonly registerHandler = vi.fn<TransactionManager['registerHandler']>();
  readonly run = vi.fn<TransactionManager['run']>(async () => journal({ status: 'committed' }));
  readonly findIncomplete = vi.fn<TransactionManager['findIncomplete']>(async () => [
    ...this.incomplete,
  ]);
  readonly rollback = vi.fn<TransactionManager['rollback']>(async (id) => {
    this.incomplete = this.incomplete.filter((entry) => entry.id !== id);
    return journal({ id, status: 'rolled-back' });
  });
  readonly markResolved = vi.fn<TransactionManager['markResolved']>(async (id) => {
    this.incomplete = this.incomplete.filter((entry) => entry.id !== id);
    return journal({ id, status: 'resolved' });
  });
  readonly list = vi.fn<TransactionManager['list']>(async () => []);
}

export function defaultSettings(
  overrides: Partial<ExtensionSettingsSnapshot> = {},
): ExtensionSettingsSnapshot {
  return {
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
    ...overrides,
  };
}

export class StubSettings implements ExtensionSettings {
  snapshot = defaultSettings();
  private readonly emitter = new Emitter<ExtensionSettingsSnapshot>();
  readonly onDidChange = this.emitter.event;
  current(): ExtensionSettingsSnapshot {
    return this.snapshot;
  }
}

export type StubLaunchSpecs = LaunchSpecBuilder & {
  readonly interactive: Mock<LaunchSpecBuilder['interactive']>;
};

export function stubLaunchSpecs(): StubLaunchSpecs {
  const notUsed = (name: string) => (): never => {
    throw new Error(`${name} is not used by the commands`);
  };
  return {
    interactive: vi.fn<LaunchSpecBuilder['interactive']>((executable, account, label, cwd) => ({
      ...launchSpec(label, [], account),
      executable,
      cwd,
    })),
    login: notUsed('login'),
    resume: notUsed('resume'),
    continueLatest: notUsed('continueLatest'),
    forkFromTranscript: notUsed('forkFromTranscript'),
  };
}

export function stubPlatform(): PlatformAdapter {
  const paths: PathService = {
    platform: { id: 'linux', arch: 'x64', release: 'test' },
    homeDir: () => HOME,
    isCaseSensitive: async () => true,
    canonicalize: async (path) => path,
    toKey: (path) => path,
    isInside: (child, parent) => child === parent || child.startsWith(`${parent}/`),
    expandUserPath: (input) => input.replace(/^~/, HOME),
    toDisplayPath: (path) =>
      path === HOME || path.startsWith(`${HOME}/`) ? `~${path.slice(HOME.length)}` : path,
  };
  return {
    info: paths.platform,
    paths,
    claudeExecutableNames: () => ['claude'],
    claudeInstallCandidates: () => [],
    defaultClaudeConfigDir: () => `${HOME}/.claude`,
    defaultClaudeGlobalConfigFile: () => `${HOME}/.claude.json`,
    dataRoot: () => DATA_ROOT,
    defaultAccountsRoot: () => `${HOME}/.claude-clients`,
    linkCapabilities: async () => ({ symlinks: true, junctions: false }),
    pathEnvKey: () => 'PATH',
  };
}

export interface TestServices extends AppServices {
  readonly accounts: StubAccounts & AccountService;
  readonly login: StubLogin;
  readonly windowAccount: StubWindowAccount & WindowAccountService;
  readonly panelAccount: StubPanelAccount;
  readonly bindings: StubBindings & WorkspaceBindingService;
  readonly sessions: StubSessions;
  readonly resume: StubResume;
  readonly imports: StubImports;
  readonly history: StubHistory & HistoryPolicyService;
  readonly backup: StubBackup & BackupService;
  readonly transactions: StubTransactions;
  readonly diagnostics: Stubbed<DiagnosticsService>;
  readonly reportExporter: Stubbed<ReportExporter>;
  readonly settings: StubSettings;
  readonly runtime: FakeClaudeRuntime;
  readonly launchSpecs: StubLaunchSpecs;
  readonly workspace: FakeWorkspacePort;
  readonly terminal: FakeTerminalPort;
  readonly settingsPort: FakeSettingsPort;
  readonly official: FakeOfficialExtensionPort;
  readonly workspaceState: MemoryMemento;
  readonly showLogs: Mock<() => void>;
  /** Toggle Workspace Trust for the TrustGuard. */
  trusted: boolean;
  readonly logSink: MemoryLogSink;
}

export function createServices(): TestServices {
  const logSink = new MemoryLogSink();
  const state = { trusted: true };
  const services: Omit<TestServices, 'trusted'> = {
    accounts: new StubAccounts(),
    login: stubLogin(),
    windowAccount: new StubWindowAccount(),
    panelAccount: new StubPanelAccount(),
    bindings: new StubBindings(),
    sessions: new StubSessions(),
    resume: stubResume(),
    imports: stubImports(),
    history: new StubHistory(),
    backup: new StubBackup(),
    transactions: new StubTransactions(),
    diagnostics: { run: vi.fn<DiagnosticsService['run']>(async () => report()) },
    reportExporter: {
      toMarkdown: vi.fn<ReportExporter['toMarkdown']>(() => '# Diagnostic report\n'),
      toJson: vi.fn<ReportExporter['toJson']>(() => '{}'),
    },
    settings: new StubSettings(),
    runtime: new FakeClaudeRuntime(),
    launchSpecs: stubLaunchSpecs(),
    trust: new TrustGuard(() => state.trusted),
    workspace: new FakeWorkspacePort({ kind: 'folder', folders: [PROJECT], name: 'project' }),
    terminal: new FakeTerminalPort(),
    settingsPort: new FakeSettingsPort(),
    official: new FakeOfficialExtensionPort(),
    platform: stubPlatform(),
    environment: environmentInfo(),
    workspaceState: new MemoryMemento(),
    logger: createLogger(logSink, { homeDir: HOME }),
    clock: fixedClock(NOW),
    dataRoot: DATA_ROOT,
    quarantineRoot: QUARANTINE_ROOT,
    extensionVersion: '0.1.0',
    showLogs: vi.fn<() => void>(),
    logSink,
  };
  return Object.defineProperty(services, 'trusted', {
    get: () => state.trusted,
    set: (value: boolean) => {
      state.trusted = value;
    },
    enumerable: false,
  }) as TestServices;
}

export class StubViews implements Stubbed<Omit<ViewsApi, 'dispose'>> {
  filter: SessionFilterState = {};
  diagnostics: DiagnosticReport | undefined;
  readonly refreshAccounts = vi.fn<ViewsApi['refreshAccounts']>();
  readonly refreshWorkspaces = vi.fn<ViewsApi['refreshWorkspaces']>();
  readonly refreshSessions = vi.fn<ViewsApi['refreshSessions']>();
  readonly refreshTools = vi.fn<ViewsApi['refreshTools']>();
  readonly setSessionFilter = vi.fn<ViewsApi['setSessionFilter']>(async (filter) => {
    this.filter = filter;
  });
  readonly getSessionFilter = vi.fn<ViewsApi['getSessionFilter']>(() => this.filter);
  readonly setDiagnosticsReport = vi.fn<ViewsApi['setDiagnosticsReport']>((value) => {
    this.diagnostics = value;
  });
  readonly getDiagnosticsReport = vi.fn<ViewsApi['getDiagnosticsReport']>(() => this.diagnostics);
  readonly revealAccount = vi.fn<ViewsApi['revealAccount']>(async () => undefined);
  dispose(): void {
    // nothing to release
  }
}
