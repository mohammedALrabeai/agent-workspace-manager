/**
 * Wiring of the diagnostics checks with the shared fakes (tests/support/fakes.ts) plus small scripted
 * doubles for the services that have no shared fake (account list/verify, bindings, history, backups,
 * journals) and a scripted in-memory file system with POSIX or Windows path rules. Nothing touches the
 * disk or runs a process.
 */
import * as nodePath from 'node:path';

import { ClaudeLayoutService } from '../../../../../src/adapters/claude/storage';
import {
  createPlatformAdapter,
  type PlatformAdapter,
  type PlatformId,
} from '../../../../../src/adapters/platforms';
import { AwmError } from '../../../../../src/core/errors';
import { createLogger, MemoryLogSink, type Logger } from '../../../../../src/core/logger';
import type {
  AccountIdentity,
  AccountRecord,
  VerificationRecord,
} from '../../../../../src/domain/account';
import type { ShareGrantRecord } from '../../../../../src/domain/history';
import type { BackupKind, TransactionJournal } from '../../../../../src/domain/transactions';
import type {
  BindingResolution,
  WorkspaceBindingRecord,
} from '../../../../../src/domain/workspace';
import type {
  CopyReport,
  DirEntry,
  FileStat,
  FileSystem,
  ReadTextOptions,
} from '../../../../../src/infrastructure/fs/types';
import type { AccountView, VerifyOptions } from '../../../../../src/modules/accounts/types';
import type { BackupSummary, BackupVerification } from '../../../../../src/modules/backup/types';
import {
  ALL_CHECKS,
  type CheckOutcome,
  type DiagnosticsDeps,
} from '../../../../../src/modules/diagnostics';
import { RunContext } from '../../../../../src/modules/diagnostics/context';
import type {
  EffectivePolicy,
  RetentionInfo,
  WorkspaceRef,
} from '../../../../../src/modules/history/types';
import type { ExtensionSettingsSnapshot } from '../../../../../src/modules/settings/types';
import type {
  WorkspaceBindingView,
  WorkspaceIdentity,
} from '../../../../../src/modules/workspaces/types';
import {
  environmentInfo,
  FakeClaudeRuntime,
  FakeExtensionHostEnvironment,
  FakeOfficialExtensionPort,
  FakeSettingsPort,
  FakeWorkspacePort,
  fixedClock,
  type FakeClock,
} from '../../../../support/fakes';

export const T0 = '2026-12-02T12:00:00.000Z';

export const HOMES: Readonly<Record<PlatformId, string>> = {
  linux: '/home/tester',
  darwin: '/Users/tester',
  win32: 'C:\\Users\\tester',
};

export function pathLib(platform: PlatformId): nodePath.PlatformPath {
  return platform === 'win32' ? nodePath.win32 : nodePath.posix;
}

export function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

// ------------------------------------------------------------------------------------------------
// Scripted file system
// ------------------------------------------------------------------------------------------------

interface Entry {
  readonly type: FileStat['type'];
  readonly mode: number;
  readonly content: string;
  /** Link target (links only); stat() follows it. */
  readonly target?: string;
}

function notUsed(operation: string): Error {
  return new Error(`ScriptedFileSystem.${operation} is not used by diagnostics`);
}

export function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

/** Exact-path, in-memory file system; every path must use the harness platform's syntax. */
export class ScriptedFileSystem implements FileSystem {
  readonly calls: string[] = [];
  private readonly entries = new Map<string, Entry>();
  private readonly failures = new Map<string, Error>();

  constructor(private readonly lib: nodePath.PlatformPath) {}

  dir(path: string, mode = 0o700): this {
    this.entries.set(path, { type: 'directory', mode: 0o40000 | mode, content: '' });
    return this;
  }

  file(path: string, content = '', mode = 0o600): this {
    this.entries.set(path, { type: 'file', mode: 0o100000 | mode, content });
    return this;
  }

  link(path: string, type: 'symlink' | 'junction' = 'symlink', target?: string): this {
    this.entries.set(path, {
      type,
      mode: 0o120777,
      content: '',
      ...(target === undefined ? {} : { target }),
    });
    return this;
  }

  /** Every operation on `path` throws `error` until cleared. */
  fail(path: string, error: Error): this {
    this.failures.set(path, error);
    return this;
  }

  async stat(path: string): Promise<FileStat | undefined> {
    this.check('stat', path);
    let entry = this.entries.get(path);
    if (entry?.target !== undefined) entry = this.entries.get(entry.target);
    return entry === undefined ? undefined : statOf(entry);
  }

  async lstat(path: string): Promise<FileStat | undefined> {
    this.check('lstat', path);
    const entry = this.entries.get(path);
    return entry === undefined ? undefined : statOf(entry);
  }

  async exists(path: string): Promise<boolean> {
    this.check('exists', path);
    return this.entries.has(path);
  }

  async readText(path: string, options: ReadTextOptions = {}): Promise<string> {
    this.check('readText', path);
    const entry = this.entries.get(path);
    if (entry === undefined) throw new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    if (entry.type !== 'file') {
      throw new AwmError('AWM-FS-002', { details: { reason: 'not-a-regular-file' } });
    }
    const size = Buffer.byteLength(entry.content, 'utf8');
    if (options.maxBytes !== undefined && size > options.maxBytes) {
      throw new AwmError('AWM-FS-008', {
        details: { sizeBytes: size, maxBytes: options.maxBytes },
      });
    }
    return entry.content;
  }

  async readdir(path: string): Promise<readonly DirEntry[]> {
    this.check('readdir', path);
    const entry = this.entries.get(path);
    if (entry === undefined) throw new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    if (entry.type !== 'directory')
      throw new AwmError('AWM-FS-002', { details: { errno: 'ENOTDIR' } });
    return [...this.entries.entries()]
      .filter(([child]) => child !== path && this.lib.dirname(child) === path)
      .map(([child, value]) => ({ name: this.lib.basename(child), type: value.type }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async readRange(path: string): Promise<Buffer> {
    throw notUsed(`readRange(${path})`);
  }

  async writeTextAtomic(path: string): Promise<void> {
    throw notUsed(`writeTextAtomic(${path})`);
  }

  async realpath(path: string): Promise<string> {
    throw notUsed(`realpath(${path})`);
  }

  async mkdirp(path: string): Promise<void> {
    throw notUsed(`mkdirp(${path})`);
  }

  async copyFile(source: string): Promise<void> {
    throw notUsed(`copyFile(${source})`);
  }

  async copyDir(source: string): Promise<CopyReport> {
    throw notUsed(`copyDir(${source})`);
  }

  async rename(source: string): Promise<void> {
    throw notUsed(`rename(${source})`);
  }

  async createDirectoryLink(target: string): Promise<'symlink' | 'junction'> {
    throw notUsed(`createDirectoryLink(${target})`);
  }

  async readLink(path: string): Promise<string> {
    throw notUsed(`readLink(${path})`);
  }

  async removeLink(path: string): Promise<void> {
    throw notUsed(`removeLink(${path})`);
  }

  async removeOwned(path: string): Promise<void> {
    throw notUsed(`removeOwned(${path})`);
  }

  async sha256File(path: string): Promise<string> {
    throw notUsed(`sha256File(${path})`);
  }

  async chmod(path: string): Promise<void> {
    throw notUsed(`chmod(${path})`);
  }

  async setTimes(path: string): Promise<void> {
    throw notUsed(`setTimes(${path})`);
  }

  private check(operation: string, path: string): void {
    this.calls.push(`${operation} ${path}`);
    const failure = this.failures.get(path);
    if (failure !== undefined) throw failure;
  }
}

function statOf(entry: Entry): FileStat {
  return {
    type: entry.type,
    sizeBytes: Buffer.byteLength(entry.content, 'utf8'),
    mtimeMs: Date.parse(T0),
    birthtimeMs: Date.parse(T0),
    mode: entry.mode,
    dev: 1,
    ino: 1,
  };
}

// ------------------------------------------------------------------------------------------------
// Service doubles
// ------------------------------------------------------------------------------------------------

export function accountRecord(
  overrides: Partial<AccountRecord> & Pick<AccountRecord, 'id'>,
): AccountRecord {
  return {
    label: 'Account',
    configDir: { kind: 'default' },
    rememberIdentity: false,
    managedDirectory: false,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export interface ViewOptions {
  readonly id?: string;
  readonly label?: string;
  /** Custom folder (absolute); omitted = the default account. */
  readonly path?: string;
  readonly managed?: boolean;
  readonly isDefault?: boolean;
  readonly identity?: AccountIdentity;
  readonly lastVerification?: VerificationRecord;
  readonly record?: Partial<AccountRecord>;
}

export class FakeAccounts {
  views: AccountView[] = [];
  listError: Error | undefined;
  listCalls = 0;
  readonly verifyCalls: Array<{ readonly id: string; readonly reason: string }> = [];
  readonly verifyResults = new Map<
    string,
    VerificationRecord | Error | Promise<VerificationRecord>
  >();

  constructor(private readonly platform: PlatformAdapter) {}

  add(options: ViewOptions = {}): AccountView {
    const id = options.id ?? uuid(this.views.length + 1);
    const record = accountRecord({
      id,
      label: options.label ?? `Account ${this.views.length + 1}`,
      configDir:
        options.path === undefined ? { kind: 'default' } : { kind: 'custom', path: options.path },
      managedDirectory: options.managed ?? false,
      ...options.record,
    });
    const view: AccountView = {
      record,
      health: 'unknown',
      authState: 'unknown',
      configDirPath: options.path ?? this.platform.defaultClaudeConfigDir(),
      directoryExists: true,
      isDefault: options.isDefault ?? false,
      boundWorkspaceCount: 0,
      verifying: false,
      ...(options.identity === undefined ? {} : { identity: options.identity }),
      ...(options.lastVerification === undefined
        ? {}
        : { lastVerification: options.lastVerification }),
    };
    this.views.push(view);
    return view;
  }

  async list(): Promise<readonly AccountView[]> {
    this.listCalls++;
    if (this.listError !== undefined) throw this.listError;
    return this.views;
  }

  async verify(id: string, options: VerifyOptions): Promise<VerificationRecord> {
    this.verifyCalls.push({ id, reason: options.reason });
    const result = this.verifyResults.get(id);
    if (result === undefined) throw new AwmError('AWM-CFG-006', { details: { accountId: id } });
    if (result instanceof Error) throw result;
    return result;
  }
}

export function verification(
  outcome: VerificationRecord['outcome'],
  overrides: Partial<VerificationRecord> = {},
): VerificationRecord {
  return { at: T0, outcome, cliVersion: '2.1.334', ...overrides };
}

export function bindingRecord(
  overrides: Partial<WorkspaceBindingRecord> & Pick<WorkspaceBindingRecord, 'path'>,
): WorkspaceBindingRecord {
  return {
    id: uuid(900),
    workspaceKey: `folder:${overrides.path}`,
    kind: 'folder',
    displayName: 'project',
    accountId: uuid(1),
    applyToWorktrees: false,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export class FakeBindings {
  identity: WorkspaceIdentity = { bindable: false, reason: 'empty-window' };
  resolution: BindingResolution = { status: 'not-bindable', reason: 'empty-window' };
  views: WorkspaceBindingView[] = [];
  listError: Error | undefined;
  readonly calls: string[] = [];

  async identify(): Promise<WorkspaceIdentity> {
    this.calls.push('identify');
    return this.identity;
  }

  async resolve(): Promise<BindingResolution> {
    this.calls.push('resolve');
    return this.resolution;
  }

  async list(): Promise<readonly WorkspaceBindingView[]> {
    this.calls.push('list');
    if (this.listError !== undefined) throw this.listError;
    return this.views;
  }

  bindFolder(path: string, accountId: string): WorkspaceBindingRecord {
    const binding = bindingRecord({ path, accountId });
    this.identity = {
      bindable: true,
      key: binding.workspaceKey,
      path,
      kind: 'folder',
      displayName: 'project',
    };
    this.resolution = { status: 'bound', binding, via: 'exact' };
    this.views = [
      ...this.views,
      {
        record: binding,
        accountMissing: false,
        pathExists: true,
        isCurrent: true,
        otherWindows: 0,
      },
    ];
    return binding;
  }
}

export class FakeHistory {
  policy: EffectivePolicy = { mode: 'isolated' };
  retentionInfos: RetentionInfo[] | undefined;
  readonly policyRequests: WorkspaceRef[] = [];
  readonly retentionRequests: Array<readonly string[]> = [];

  async policyFor(workspace: WorkspaceRef): Promise<EffectivePolicy> {
    this.policyRequests.push(workspace);
    return this.policy;
  }

  async retention(accountIds: readonly string[]): Promise<readonly RetentionInfo[]> {
    this.retentionRequests.push(accountIds);
    return (
      this.retentionInfos ??
      accountIds.map((accountId) => ({
        accountId,
        cleanupPeriodDays: 120,
        assumedDefault: false,
      }))
    );
  }
}

export function grant(
  accountIds: readonly string[],
  mode: ShareGrantRecord['mode'],
): ShareGrantRecord {
  return { id: uuid(800), mode, accountIds, createdAt: T0, updatedAt: T0 };
}

export function backupSummary(
  id: string,
  kind: BackupKind = 'automatic',
  totalBytes = 10,
): BackupSummary {
  return {
    id,
    kind,
    operation: 'settings.apply',
    description: 'test backup',
    createdAt: T0,
    fileCount: 1,
    totalBytes,
  };
}

export class FakeBackups {
  readonly rootPath: string;
  summaries: BackupSummary[] = [];
  listError: Error | undefined;
  readonly verifyResults = new Map<string, BackupVerification | Error>();
  readonly verifyCalls: string[] = [];

  constructor(rootPath: string) {
    this.rootPath = rootPath;
  }

  async list(): Promise<readonly BackupSummary[]> {
    if (this.listError !== undefined) throw this.listError;
    return this.summaries;
  }

  async verify(id: string): Promise<BackupVerification> {
    this.verifyCalls.push(id);
    const result = this.verifyResults.get(id) ?? {
      id,
      ok: true,
      missing: [],
      mismatched: [],
      manifestValid: true,
    };
    if (result instanceof Error) throw result;
    return result;
  }
}

export function journal(
  id: string,
  overrides: Partial<TransactionJournal> = {},
): TransactionJournal {
  return {
    schemaVersion: 1,
    id,
    operation: 'history.share',
    status: 'running',
    createdAt: T0,
    updatedAt: T0,
    ownerPid: 4242,
    steps: [
      { index: 0, action: 'fs.mkdir', description: 'Create folder', params: {}, status: 'done' },
      { index: 1, action: 'fs.copy-file', description: 'Copy file', params: {}, status: 'pending' },
    ],
    ...overrides,
  };
}

export class FakeTransactions {
  incomplete: TransactionJournal[] = [];
  async findIncomplete(): Promise<readonly TransactionJournal[]> {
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

export class FakeSettings {
  snapshot: ExtensionSettingsSnapshot = DEFAULT_SETTINGS;
  current(): ExtensionSettingsSnapshot {
    return this.snapshot;
  }
}

// ------------------------------------------------------------------------------------------------
// Harness
// ------------------------------------------------------------------------------------------------

export interface HarnessOptions {
  readonly platform?: PlatformId;
}

export interface DiagnosticsHarness {
  readonly platformId: PlatformId;
  readonly home: string;
  readonly lib: nodePath.PlatformPath;
  readonly platform: PlatformAdapter;
  readonly fs: ScriptedFileSystem;
  readonly runtime: FakeClaudeRuntime;
  readonly accounts: FakeAccounts;
  readonly bindings: FakeBindings;
  readonly workspace: FakeWorkspacePort;
  readonly settingsPort: FakeSettingsPort;
  readonly settings: FakeSettings;
  readonly official: FakeOfficialExtensionPort;
  readonly hostEnv: FakeExtensionHostEnvironment;
  readonly history: FakeHistory;
  readonly backup: FakeBackups;
  readonly transactions: FakeTransactions;
  readonly clock: FakeClock;
  readonly sink: MemoryLogSink;
  readonly logger: Logger;
  /** Mutable: tests may replace or extend dependencies before running. */
  deps: DiagnosticsDeps;
  inHome(...parts: string[]): string;
  context(includeAccountVerification?: boolean): RunContext;
  /** Runs one built-in check (by id) on a fresh context. */
  run(id: string, includeAccountVerification?: boolean): Promise<readonly CheckOutcome[]>;
  logText(): string;
}

export function createHarness(options: HarnessOptions = {}): DiagnosticsHarness {
  const platformId = options.platform ?? 'linux';
  const lib = pathLib(platformId);
  const home = HOMES[platformId];
  const platform = createPlatformAdapter({
    platform: platformId,
    homeDir: home,
    env: {},
    arch: 'x64',
    release: 'test',
    realpath: async (path) => path,
    stat: async () => {
      throw errnoError('ENOENT');
    },
  });
  const fs = new ScriptedFileSystem(lib).dir(home);
  const clock = fixedClock(T0);
  const sink = new MemoryLogSink(2000);
  const logger = createLogger(sink, { homeDir: home });
  const runtime = new FakeClaudeRuntime();
  const accounts = new FakeAccounts(platform);
  const bindings = new FakeBindings();
  const workspace = new FakeWorkspacePort();
  const settingsPort = new FakeSettingsPort();
  const settings = new FakeSettings();
  const official = new FakeOfficialExtensionPort();
  const hostEnv = new FakeExtensionHostEnvironment({});
  const history = new FakeHistory();
  const backup = new FakeBackups(lib.join(home, '.agent-workspace-manager', 'backups'));
  const transactions = new FakeTransactions();
  const layout = new ClaudeLayoutService({ fs, platform });
  const harness: DiagnosticsHarness = {
    platformId,
    home,
    lib,
    platform,
    fs,
    runtime,
    accounts,
    bindings,
    workspace,
    settingsPort,
    settings,
    official,
    hostEnv,
    history,
    backup,
    transactions,
    clock,
    sink,
    logger,
    deps: {
      runtime,
      accounts,
      bindings,
      workspace,
      settingsPort,
      settings,
      official,
      environment: environmentInfo(),
      hostEnv,
      history,
      layout,
      backup,
      transactions,
      fs,
      platform,
      clock,
      extensionVersion: '0.1.0',
      logger,
    },
    inHome: (...parts) => lib.join(home, ...parts),
    context: (include = false) => new RunContext(harness.deps, include),
    run: async (id, include = false) => {
      const check = ALL_CHECKS.find((candidate) => candidate.id === id);
      if (check === undefined) throw new Error(`unknown check ${id}`);
      return check.run(new RunContext(harness.deps, include));
    },
    logText: () => sink.lines.map((entry) => `${entry.level} ${entry.line}`).join('\n'),
  };
  return harness;
}
