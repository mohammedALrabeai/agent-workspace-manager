/**
 * Test wiring of the switching services with the shared fakes (tests/support/fakes.ts). Services the
 * shared fakes do not cover (AccountService, WorkspaceBindingService, BackupService) get small scripted
 * doubles here; the real implementations are exercised by tests/integration/modules/switching.
 */
import * as nodePath from 'node:path';

import {
  createPlatformAdapter,
  type FileIdentity,
  type PlatformAdapter,
  type PlatformId,
} from '../../../../../src/adapters/platforms';
import type { EnvironmentInfo, SettingsScope } from '../../../../../src/adapters/vscode/ports';
import { AwmError } from '../../../../../src/core/errors';
import { Emitter, type Disposable } from '../../../../../src/core/events';
import { createLogger, MemoryLogSink, type Logger } from '../../../../../src/core/logger';
import type {
  AccountRecord,
  ConfigDirRef,
  VerificationRecord,
} from '../../../../../src/domain/account';
import type { RegistryDocument } from '../../../../../src/domain/registry';
import type { BackupManifest } from '../../../../../src/domain/transactions';
import type {
  BindingResolution,
  WorkspaceBindingRecord,
  WorkspaceDescriptor,
} from '../../../../../src/domain/workspace';
import type {
  AccountService,
  AccountView,
  VerifyReason,
} from '../../../../../src/modules/accounts/types';
import type {
  BackupRequest,
  BackupService,
  BackupSummary,
  BackupVerification,
  RestoreReport,
} from '../../../../../src/modules/backup/types';
import { TrustGuard } from '../../../../../src/modules/security/trust-guard';
import { ConfigurationExtensionSettings } from '../../../../../src/modules/settings/extension-settings';
import {
  DefaultWindowAccountService,
  SettingsPanelAccountService,
  type HeartbeatScheduler,
  type WindowAccountServiceDeps,
} from '../../../../../src/modules/switching';
import type {
  WorkspaceBindingService,
  WorkspaceBindingView,
  WorkspaceIdentity,
} from '../../../../../src/modules/workspaces/types';
import type { Clock, IdGenerator } from '../../../../../src/shared/clock';
import {
  environmentInfo,
  FakeOfficialExtensionPort,
  FakeSettingsPort,
  FakeTerminalPort,
  FakeWorkspacePort,
  fixedClock,
  MemoryMemento,
  MemoryPresenceStore,
  MemoryRegistryStore,
  sequentialIds,
  type FakeClock,
} from '../../../../support/fakes';

export const T0 = '2026-12-02T12:00:00.000Z';
export const WINDOW_ID = '00000000-0000-4000-8000-00000000f001';
export const ACCOUNT_A = '00000000-0000-4000-8000-0000000000a1';
export const ACCOUNT_B = '00000000-0000-4000-8000-0000000000b2';
export const ACCOUNT_DEFAULT = '00000000-0000-4000-8000-0000000000d0';
export const PANEL_KEY = 'claudeCode.environmentVariables';
export const WRAPPER_KEY = 'claudeCode.claudeProcessWrapper';
export const EXT = 'agentWorkspaceManager';

export const HOMES: Readonly<Record<PlatformId, string>> = {
  linux: '/home/tester',
  darwin: '/Users/tester',
  win32: 'C:\\Users\\Tester',
};

export function folderOf(platform: PlatformId, name: string): string {
  const lib = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  return lib.join(HOMES[platform], '.claude-clients', name);
}

export function accountRecord(
  id: string,
  label: string,
  configDir: ConfigDirRef,
  extra: Partial<AccountRecord> = {},
): AccountRecord {
  return {
    id,
    label,
    configDir,
    rememberIdentity: false,
    managedDirectory: configDir.kind === 'custom',
    createdAt: T0,
    updatedAt: T0,
    ...extra,
  };
}

export function verified(at: string): VerificationRecord {
  return { at, outcome: 'authenticated', authMethod: 'claude.ai', cliVersion: '2.1.334' };
}

export function signedOut(at: string): VerificationRecord {
  return { at, outcome: 'unauthenticated', errorCode: 'AWM-AUTH-001', cliVersion: '2.1.334' };
}

/** Error with a Node errno code, as fs functions reject with. */
export function errno(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/**
 * realpath/lstat doubles for the platform adapter: `aliases` maps a spelling (or a parent folder) to the
 * folder it resolves to; everything else is "missing" (resolved lexically). lstat reports nothing, so the
 * case-sensitivity probe falls back to the platform default.
 */
export function pathIo(aliases: Readonly<Record<string, string>> = {}): {
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<FileIdentity>;
} {
  return {
    realpath: async (path) => {
      for (const [from, to] of Object.entries(aliases)) {
        if (path === from) return to;
        if (path.startsWith(`${from}/`) || path.startsWith(`${from}\\`)) {
          return to + path.slice(from.length);
        }
      }
      throw errno('ENOENT');
    },
    stat: async () => {
      throw errno('ENOENT');
    },
  };
}

export function platformAdapter(
  platform: PlatformId = 'linux',
  aliases: Readonly<Record<string, string>> = {},
): PlatformAdapter {
  const io = pathIo(aliases);
  return createPlatformAdapter({
    platform,
    homeDir: HOMES[platform],
    env: {},
    arch: 'x64',
    release: 'test',
    realpath: io.realpath,
    stat: io.stat,
  });
}

// ------------------------------------------------------------------------------------------------
// AccountService double
// ------------------------------------------------------------------------------------------------

export type VerificationScript =
  VerificationRecord | Error | ((reason: VerifyReason) => Promise<VerificationRecord>);

/**
 * Registry-backed AccountService double: get() builds views from the registry document, verify() follows
 * a script and persists the result into the registry (like RegistryAccountService does).
 */
export class ScriptedAccountService implements AccountService {
  readonly verifyCalls: Array<{ readonly id: string; readonly reason: VerifyReason }> = [];
  /** Account ids whose custom folder does not exist. */
  readonly missingFolders = new Set<string>();
  getFailure: Error | undefined;
  persistVerifications = true;
  private readonly scripts = new Map<string, VerificationScript>();
  private readonly emitter = new Emitter<void>();
  readonly onDidChange = this.emitter.event;

  constructor(
    private readonly registry: MemoryRegistryStore,
    private readonly clock: Clock,
  ) {}

  script(id: string, script: VerificationScript): void {
    this.scripts.set(id, script);
  }

  async list(): Promise<readonly AccountView[]> {
    const doc = await this.registry.read();
    return doc.accounts.map((record) => this.view(record, doc));
  }

  async get(id: string): Promise<AccountView> {
    if (this.getFailure !== undefined) throw this.getFailure;
    const doc = await this.registry.read();
    const record = doc.accounts.find((account) => account.id === id);
    if (record === undefined) {
      throw new AwmError('AWM-CFG-006', { details: { reason: 'account-not-found' } });
    }
    return this.view(record, doc);
  }

  async verify(
    id: string,
    options: { readonly reason: VerifyReason },
  ): Promise<VerificationRecord> {
    this.verifyCalls.push({ id, reason: options.reason });
    const script = this.scripts.get(id);
    if (script instanceof Error) throw script;
    const record =
      typeof script === 'function'
        ? await script(options.reason)
        : (script ?? signedOut(this.clock.now().toISOString()));
    if (this.persistVerifications) {
      await this.registry.update((doc) => ({
        ...doc,
        accounts: doc.accounts.map((account) =>
          account.id === id ? { ...account, lastVerification: record } : account,
        ),
      }));
    }
    return record;
  }

  async rename(id: string, label: string): Promise<void> {
    await this.registry.update((doc) => ({
      ...doc,
      accounts: doc.accounts.map((account) =>
        account.id === id ? { ...account, label } : account,
      ),
    }));
  }

  async setDefault(id: string | undefined): Promise<void> {
    await this.registry.update((doc) => ({
      ...doc,
      preferences: id === undefined ? {} : { ...doc.preferences, defaultAccountId: id },
    }));
  }

  async remove(id: string): Promise<{ readonly orphanedBindings: number }> {
    await this.registry.update((doc) => ({
      ...doc,
      accounts: doc.accounts.filter((account) => account.id !== id),
    }));
    return { orphanedBindings: 0 };
  }

  add(): Promise<AccountRecord> {
    return Promise.reject(new Error('not used by the switching tests'));
  }

  import(): Promise<AccountRecord> {
    return Promise.reject(new Error('not used by the switching tests'));
  }

  discover(): Promise<never[]> {
    return Promise.reject(new Error('not used by the switching tests'));
  }

  async setColor(): Promise<void> {}
  async setRememberIdentity(): Promise<void> {}
  async confirmIdentity(): Promise<void> {}

  private view(record: AccountRecord, doc: RegistryDocument): AccountView {
    const custom = record.configDir.kind === 'custom';
    const directoryExists = !this.missingFolders.has(record.id);
    return {
      record,
      health: custom && !directoryExists ? 'missing-directory' : 'connected',
      authState: 'unknown',
      configDirPath:
        custom && record.configDir.kind === 'custom' ? record.configDir.path : '~/.claude',
      directoryExists,
      isDefault: doc.preferences.defaultAccountId === record.id,
      boundWorkspaceCount: 0,
      ...(record.lastVerification === undefined
        ? {}
        : { lastVerification: record.lastVerification }),
      verifying: false,
    };
  }
}

// ------------------------------------------------------------------------------------------------
// WorkspaceBindingService double
// ------------------------------------------------------------------------------------------------

export function binding(accountId: string, path = '/work/app'): WorkspaceBindingRecord {
  return {
    id: '00000000-0000-4000-8000-00000000b001',
    workspaceKey: `folder:${path}`,
    kind: 'folder',
    path,
    displayName: nodePath.basename(path),
    accountId,
    applyToWorktrees: false,
    createdAt: T0,
    updatedAt: T0,
  };
}

export class ScriptedBindingService implements WorkspaceBindingService {
  resolution: BindingResolution | Error = { status: 'unbound' };
  identity: WorkspaceIdentity | Error = {
    bindable: true,
    key: 'folder:/work/app',
    path: '/work/app',
    kind: 'folder',
    displayName: 'app',
  };
  readonly resolved: WorkspaceDescriptor[] = [];
  private readonly emitter = new Emitter<void>();
  readonly onDidChange = this.emitter.event;

  async identify(): Promise<WorkspaceIdentity> {
    if (this.identity instanceof Error) throw this.identity;
    return this.identity;
  }

  async resolve(descriptor: WorkspaceDescriptor): Promise<BindingResolution> {
    this.resolved.push(descriptor);
    if (this.resolution instanceof Error) throw this.resolution;
    return this.resolution;
  }

  assign(): Promise<WorkspaceBindingRecord> {
    return Promise.reject(new Error('not used by the switching tests'));
  }

  unassign(): Promise<void> {
    return Promise.reject(new Error('not used by the switching tests'));
  }

  changeAccount(): Promise<void> {
    return Promise.reject(new Error('not used by the switching tests'));
  }

  relink(): Promise<WorkspaceBindingRecord> {
    return Promise.reject(new Error('not used by the switching tests'));
  }

  list(): Promise<readonly WorkspaceBindingView[]> {
    return Promise.resolve([]);
  }

  async touch(): Promise<void> {}

  dispose(): void {
    this.emitter.dispose();
  }
}

// ------------------------------------------------------------------------------------------------
// BackupService double
// ------------------------------------------------------------------------------------------------

/** Keeps manifests in memory (settings values are JSON round-tripped like the real manifest file). */
export class MemoryBackupService implements BackupService {
  readonly rootPath = '/memory/backups';
  readonly requests: BackupRequest[] = [];
  readonly manifests = new Map<string, BackupManifest>();
  failNext: Error | undefined;
  /** Runs at the start of create() (e.g. to change a setting while the backup is written). */
  onCreate: ((request: BackupRequest) => void) | undefined;

  constructor(
    private readonly ids: IdGenerator = sequentialIds(500),
    private readonly clock: Clock = fixedClock(T0),
  ) {}

  async create(request: BackupRequest): Promise<BackupManifest> {
    this.onCreate?.(request);
    if (this.failNext !== undefined) {
      const failure = this.failNext;
      this.failNext = undefined;
      throw failure;
    }
    this.requests.push(request);
    const manifest = JSON.parse(
      JSON.stringify({
        schemaVersion: 1,
        id: this.ids.uuid(),
        kind: request.kind,
        operation: request.operation,
        createdAt: this.clock.now().toISOString(),
        description: request.description,
        files: [],
        links: [],
        directories: [],
        settings: request.settings ?? [],
      }),
    ) as BackupManifest;
    this.manifests.set(manifest.id, manifest);
    return manifest;
  }

  async list(): Promise<readonly BackupSummary[]> {
    return [...this.manifests.values()].map((manifest) => ({
      id: manifest.id,
      kind: manifest.kind,
      operation: manifest.operation,
      description: manifest.description,
      createdAt: manifest.createdAt,
      fileCount: 0,
      totalBytes: 0,
    }));
  }

  async get(id: string): Promise<BackupManifest> {
    const manifest = this.manifests.get(id);
    if (manifest === undefined) throw new AwmError('AWM-BAK-003', { details: { backupId: id } });
    return manifest;
  }

  async verify(id: string): Promise<BackupVerification> {
    await this.get(id);
    return { id, ok: true, missing: [], mismatched: [], manifestValid: true };
  }

  async restore(id: string): Promise<RestoreReport> {
    const manifest = await this.get(id);
    return {
      restoredFiles: 0,
      restoredLinks: 0,
      quarantined: [],
      skipped: [],
      settings: manifest.settings,
    };
  }

  async applyRetention(): Promise<readonly string[]> {
    return [];
  }
}

// ------------------------------------------------------------------------------------------------
// Settings port with scripted write faults
// ------------------------------------------------------------------------------------------------

export type WriteFault =
  /** The write throws and changes nothing. */
  | { readonly kind: 'throw' }
  /** The write stores `value` instead of the requested value (read-back mismatch). */
  | { readonly kind: 'store'; readonly value: unknown };

/** FakeSettingsPort whose next writes can fail or store something else (one fault per write). */
export class FaultySettingsPort extends FakeSettingsPort {
  readonly faults: WriteFault[] = [];

  override async update(
    fullKey: string,
    value: unknown,
    scope: SettingsScope,
    folder?: string,
  ): Promise<void> {
    const fault = this.faults.shift();
    if (fault?.kind === 'throw') throw new Error('settings write failed (scripted)');
    return super.update(fullKey, fault === undefined ? value : fault.value, scope, folder);
  }
}

// ------------------------------------------------------------------------------------------------
// Heartbeat scheduler double
// ------------------------------------------------------------------------------------------------

export class ManualScheduler implements HeartbeatScheduler {
  readonly timers: Array<{ intervalMs: number; tick: () => void; disposed: boolean }> = [];

  every(intervalMs: number, tick: () => void): Disposable {
    const timer = { intervalMs, tick, disposed: false };
    this.timers.push(timer);
    return {
      dispose: () => {
        timer.disposed = true;
      },
    };
  }

  tick(): void {
    for (const timer of this.timers) if (!timer.disposed) timer.tick();
  }
}

// ------------------------------------------------------------------------------------------------
// Harness
// ------------------------------------------------------------------------------------------------

export interface HarnessOptions {
  readonly platform?: PlatformId;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly accounts?: readonly AccountRecord[];
  readonly registry?: Partial<RegistryDocument>;
  readonly hostEnv?: Record<string, string | undefined>;
  readonly environment?: Partial<EnvironmentInfo>;
  readonly trusted?: boolean;
  readonly settingsPort?: FakeSettingsPort;
}

export interface SwitchingHarness {
  readonly platform: PlatformAdapter;
  readonly clock: FakeClock;
  readonly registry: MemoryRegistryStore;
  readonly presence: MemoryPresenceStore;
  readonly accounts: ScriptedAccountService;
  readonly bindings: ScriptedBindingService;
  readonly workspace: FakeWorkspacePort;
  readonly terminal: FakeTerminalPort;
  readonly settingsPort: FakeSettingsPort;
  readonly settings: ConfigurationExtensionSettings;
  readonly official: FakeOfficialExtensionPort;
  readonly profileState: MemoryMemento;
  readonly backup: MemoryBackupService;
  readonly scheduler: ManualScheduler;
  readonly hostEnv: Record<string, string | undefined>;
  readonly sink: MemoryLogSink;
  readonly logger: Logger;
  trusted: boolean;
  readonly trust: TrustGuard;
  environment: EnvironmentInfo;
  /** Sets one of this extension's settings (User scope). */
  setExtensionSetting(key: string, value: unknown): void;
  /** Sets the User value of claudeCode.environmentVariables. */
  setPanelSetting(value: unknown): void;
  windowService(overrides?: Partial<WindowAccountServiceDeps>): DefaultWindowAccountService;
  panelService(): SettingsPanelAccountService;
  logText(): string;
}

export function createHarness(options: HarnessOptions = {}): SwitchingHarness {
  const platformId = options.platform ?? 'linux';
  const platform = platformAdapter(platformId, options.aliases);
  const clock = fixedClock(T0);
  const registry = new MemoryRegistryStore(
    { accounts: [...(options.accounts ?? [])], ...options.registry },
    clock,
  );
  const presence = new MemoryPresenceStore();
  const accounts = new ScriptedAccountService(registry, clock);
  const bindings = new ScriptedBindingService();
  const workspace = new FakeWorkspacePort({ kind: 'folder', folders: ['/work/app'] });
  const terminal = new FakeTerminalPort();
  const settingsPort = options.settingsPort ?? new FakeSettingsPort();
  const settings = new ConfigurationExtensionSettings(settingsPort);
  const official = new FakeOfficialExtensionPort();
  const profileState = new MemoryMemento();
  const backup = new MemoryBackupService(sequentialIds(500), clock);
  const scheduler = new ManualScheduler();
  const hostEnv = { ...(options.hostEnv ?? {}) };
  const sink = new MemoryLogSink(5000);
  const logger = createLogger(sink, { homeDir: HOMES[platformId] });
  const harness: SwitchingHarness = {
    platform,
    clock,
    registry,
    presence,
    accounts,
    bindings,
    workspace,
    terminal,
    settingsPort,
    settings,
    official,
    profileState,
    backup,
    scheduler,
    hostEnv,
    sink,
    logger,
    trusted: options.trusted ?? true,
    trust: new TrustGuard(() => harness.trusted),
    environment: environmentInfo(options.environment),
    setExtensionSetting(key, value) {
      void settingsPort.update(`${EXT}.${key}`, value, 'global');
    },
    setPanelSetting(value) {
      settingsPort.set(PANEL_KEY, { globalValue: value });
    },
    windowService(overrides = {}) {
      return new DefaultWindowAccountService({
        accounts,
        bindings,
        workspace,
        terminal,
        settingsPort,
        settings,
        official,
        hostEnv,
        presence,
        registry,
        environment: harness.environment,
        trust: harness.trust,
        clock,
        ids: sequentialIds(900),
        logger,
        platform,
        profileState,
        windowId: WINDOW_ID,
        pid: 4242,
        scheduler,
        ...overrides,
      });
    },
    panelService() {
      return new SettingsPanelAccountService({
        accounts,
        registry,
        settingsPort,
        official,
        environment: harness.environment,
        backup,
        profileState,
        trust: harness.trust,
        clock,
        logger,
        platform,
        hostEnv,
        presence,
      });
    },
    logText() {
      return sink.lines.map((line) => line.line).join('\n');
    },
  };
  return harness;
}

/** Lets queued promise callbacks (event-triggered refreshes, presence writes) run. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** A promise with its resolve function exposed (to hold a verification until the test releases it). */
export function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
