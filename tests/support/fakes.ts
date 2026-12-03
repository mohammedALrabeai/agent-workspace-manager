/**
 * Shared in-memory fakes of the extension's ports, so every module is tested against the same,
 * contract-faithful doubles. Real implementations are covered by their own integration tests.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AuthStatusRequest,
  AuthStatusResult,
  AuthStatusRunner,
  ClaudeCapabilities,
  ClaudeInstallation,
  ClaudeRuntime,
  ClaudeVersion,
} from '../../src/adapters/claude/types';
import type {
  EnvironmentInfo,
  ExtensionHostEnvironmentPort,
  LaunchedTerminal,
  OfficialExtensionInfo,
  OfficialExtensionPort,
  SettingInspection,
  SettingsPort,
  SettingsScope,
  TerminalExitReason,
  ShellLaunchSpec,
  TerminalLaunchSpec,
  TerminalPort,
  WorkspacePort,
} from '../../src/adapters/vscode/ports';
import { OFFICIAL_EXTENSION_ID } from '../../src/adapters/vscode/ports';
import type { AwmError } from '../../src/core/errors';
import { Emitter } from '../../src/core/events';
import {
  emptyRegistry,
  type RegistryDocument,
  type RegistryMutation,
} from '../../src/domain/registry';
import type { WorkspaceDescriptor } from '../../src/domain/workspace';
import type {
  PresenceStore,
  RegistryStore,
  WindowPresence,
} from '../../src/infrastructure/storage/types';
import type { Clock, IdGenerator } from '../../src/shared/clock';

// ------------------------------------------------------------------------------------------------
// Time, ids, temp dirs
// ------------------------------------------------------------------------------------------------

export interface FakeClock extends Clock {
  advance(ms: number): void;
  set(iso: string): void;
}

export function fixedClock(iso = '2026-12-02T12:00:00.000Z'): FakeClock {
  let t = Date.parse(iso);
  return {
    now: () => new Date(t),
    advance: (ms) => {
      t += ms;
    },
    set: (v) => {
      t = Date.parse(v);
    },
  };
}

/** Deterministic, valid v4-shaped UUIDs: 00000000-0000-4000-8000-000000000001, ... */
export function sequentialIds(start = 1): IdGenerator {
  let n = start;
  return {
    uuid: () => `00000000-0000-4000-8000-${String(n++).padStart(12, '0')}`,
  };
}

export interface TempDir {
  readonly path: string;
  cleanup(): Promise<void>;
}

export async function createTempDir(prefix = 'awm-test-'): Promise<TempDir> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  // Retries: on Windows a folder cannot be removed while a process that was just terminated (or is
  // about to exit) still has it as its working directory or holds a file in it open (EBUSY / EPERM).
  return {
    path,
    cleanup: () => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

// ------------------------------------------------------------------------------------------------
// Registry and presence
// ------------------------------------------------------------------------------------------------

export class MemoryRegistryStore implements RegistryStore {
  private doc: RegistryDocument;
  private readonly emitter = new Emitter<RegistryDocument>();
  readonly onDidChange = this.emitter.event;
  readonly filePath = '/memory/registry.json';
  writes = 0;
  failNextUpdate: Error | undefined;
  readOnly = false;
  lastLoadError: AwmError | undefined;
  checks = 0;

  async checkForChanges(): Promise<void> {
    this.checks++;
  }

  constructor(
    initial?: Partial<RegistryDocument>,
    private readonly clock: Clock = fixedClock(),
  ) {
    this.doc = { ...emptyRegistry(clock.now().toISOString()), ...initial };
  }

  async read(): Promise<RegistryDocument> {
    return this.doc;
  }

  async update(mutation: RegistryMutation): Promise<RegistryDocument> {
    if (this.failNextUpdate) {
      const e = this.failNextUpdate;
      this.failNextUpdate = undefined;
      throw e;
    }
    const next = mutation(this.doc);
    if (next === this.doc) return this.doc;
    this.doc = {
      ...next,
      revision: this.doc.revision + 1,
      updatedAt: this.clock.now().toISOString(),
    };
    this.writes++;
    this.emitter.fire(this.doc);
    return this.doc;
  }

  /** Simulates a change made by another window. */
  externalChange(mutation: RegistryMutation): void {
    this.doc = { ...mutation(this.doc), revision: this.doc.revision + 1 };
    this.emitter.fire(this.doc);
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

export class MemoryPresenceStore implements PresenceStore {
  readonly records = new Map<string, WindowPresence>();
  ownWindowId: string | undefined;

  async publish(presence: WindowPresence): Promise<void> {
    this.ownWindowId = presence.windowId;
    this.records.set(presence.windowId, presence);
  }

  async others(): Promise<readonly WindowPresence[]> {
    return [...this.records.values()].filter((r) => r.windowId !== this.ownWindowId);
  }

  async withdraw(windowId: string): Promise<void> {
    this.records.delete(windowId);
  }
}

// ------------------------------------------------------------------------------------------------
// VS Code ports
// ------------------------------------------------------------------------------------------------

interface StoredSetting {
  defaultValue?: unknown;
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValues: Array<{ folder: string; value: unknown }>;
}

export class FakeSettingsPort implements SettingsPort {
  private readonly values = new Map<string, StoredSetting>();
  private readonly emitter = new Emitter<{ affects(fullKey: string): boolean }>();
  readonly onDidChange = this.emitter.event;
  readonly writes: Array<{ key: string; value: unknown; scope: SettingsScope; folder?: string }> =
    [];
  failWrites = false;

  set(
    fullKey: string,
    layers: Partial<Omit<StoredSetting, 'workspaceFolderValues'>> & {
      workspaceFolderValues?: StoredSetting['workspaceFolderValues'];
    },
  ): void {
    this.values.set(fullKey, { workspaceFolderValues: [], ...this.values.get(fullKey), ...layers });
  }

  inspect<T>(fullKey: string): SettingInspection<T> {
    const v = this.values.get(fullKey);
    return {
      key: fullKey,
      defaultValue: v?.defaultValue as T | undefined,
      globalValue: v?.globalValue as T | undefined,
      workspaceValue: v?.workspaceValue as T | undefined,
      workspaceFolderValues: (v?.workspaceFolderValues ?? []) as Array<{
        folder: string;
        value: T;
      }>,
    };
  }

  async update(
    fullKey: string,
    value: unknown,
    scope: SettingsScope,
    folder?: string,
  ): Promise<void> {
    if (this.failWrites) throw new Error('settings write failed (fake)');
    const current = this.values.get(fullKey) ?? { workspaceFolderValues: [] };
    const next: StoredSetting = {
      ...current,
      workspaceFolderValues: [...current.workspaceFolderValues],
    };
    if (scope === 'global') next.globalValue = value;
    else if (scope === 'workspace') next.workspaceValue = value;
    else {
      next.workspaceFolderValues = next.workspaceFolderValues.filter((f) => f.folder !== folder);
      if (value !== undefined && folder) next.workspaceFolderValues.push({ folder, value });
    }
    this.values.set(fullKey, next);
    this.writes.push({ key: fullKey, value, scope, ...(folder ? { folder } : {}) });
    this.emitter.fire({ affects: (k) => k === fullKey || fullKey.startsWith(`${k}.`) });
  }
}

export class FakeLaunchedTerminal implements LaunchedTerminal {
  shown = false;
  disposed = false;
  private resolveExit!: (v: { exitCode: number | undefined; reason: TerminalExitReason }) => void;
  readonly exited: Promise<{
    readonly exitCode: number | undefined;
    readonly reason: TerminalExitReason;
  }>;

  constructor(
    readonly id: string,
    readonly spec: TerminalLaunchSpec,
  ) {
    this.exited = new Promise((resolve) => {
      this.resolveExit = resolve;
    });
  }

  show(): void {
    this.shown = true;
  }

  dispose(): void {
    this.disposed = true;
    this.resolveExit({ exitCode: undefined, reason: 'extension' });
  }

  /** Test helper: simulate the terminal process ending. */
  exit(exitCode: number | undefined, reason: TerminalExitReason = 'process'): void {
    this.resolveExit({ exitCode, reason });
  }
}

export class FakeTerminalPort implements TerminalPort {
  readonly launched: FakeLaunchedTerminal[] = [];
  readonly shells: Array<{ spec: ShellLaunchSpec; terminal: FakeLaunchedTerminal }> = [];
  windowEnvironment: { vars: Record<string, string>; description: string } | undefined;
  /** Called synchronously for every launch (e.g. to auto-exit terminals in tests). */
  onLaunch: ((terminal: FakeLaunchedTerminal) => void) | undefined;

  launch(spec: TerminalLaunchSpec, options?: { readonly reveal?: boolean }): LaunchedTerminal {
    const t = new FakeLaunchedTerminal(`terminal-${this.launched.length + 1}`, spec);
    if (options?.reveal ?? true) t.show();
    this.launched.push(t);
    this.onLaunch?.(t);
    return t;
  }

  launchShell(spec: ShellLaunchSpec, options?: { readonly reveal?: boolean }): LaunchedTerminal {
    const asLaunch: TerminalLaunchSpec = {
      name: spec.name,
      executable: '<shell>',
      args: [],
      cwd: spec.cwd,
      env: spec.env,
    };
    const t = new FakeLaunchedTerminal(`shell-${this.shells.length + 1}`, asLaunch);
    if (options?.reveal ?? true) t.show();
    this.shells.push({ spec, terminal: t });
    return t;
  }

  setWindowTerminalEnvironment(vars: Readonly<Record<string, string>>, description: string): void {
    this.windowEnvironment = { vars: { ...vars }, description };
  }

  clearWindowTerminalEnvironment(): void {
    this.windowEnvironment = undefined;
  }
}

export class FakeOfficialExtensionPort implements OfficialExtensionPort {
  private readonly emitter = new Emitter<OfficialExtensionInfo>();
  readonly onDidChange = this.emitter.event;
  info: OfficialExtensionInfo;

  constructor(info?: Partial<OfficialExtensionInfo>) {
    this.info = {
      installed: true,
      id: OFFICIAL_EXTENSION_ID,
      version: '2.1.334',
      active: false,
      ...info,
    };
  }

  detect(): OfficialExtensionInfo {
    return this.info;
  }

  async refresh(): Promise<OfficialExtensionInfo> {
    return this.info;
  }

  change(info: Partial<OfficialExtensionInfo>): void {
    this.info = { ...this.info, ...info };
    this.emitter.fire(this.info);
  }
}

export class FakeWorkspacePort implements WorkspacePort {
  private readonly changeEmitter = new Emitter<WorkspaceDescriptor>();
  private readonly trustEmitter = new Emitter<void>();
  readonly onDidChange = this.changeEmitter.event;
  readonly onDidGrantTrust = this.trustEmitter.event;
  descriptor: WorkspaceDescriptor;

  constructor(descriptor?: Partial<WorkspaceDescriptor>) {
    this.descriptor = {
      kind: 'empty',
      folders: [],
      trusted: true,
      hasNonFileFolders: false,
      ...descriptor,
    };
  }

  describe(): WorkspaceDescriptor {
    return this.descriptor;
  }

  change(descriptor: Partial<WorkspaceDescriptor>): void {
    this.descriptor = { ...this.descriptor, ...descriptor };
    this.changeEmitter.fire(this.descriptor);
  }

  grantTrust(): void {
    this.descriptor = { ...this.descriptor, trusted: true };
    this.trustEmitter.fire();
  }
}

export class FakeExtensionHostEnvironment implements ExtensionHostEnvironmentPort {
  constructor(readonly vars: Record<string, string | undefined> = {}) {}
  get(name: string): string | undefined {
    return this.vars[name];
  }
  snapshot(): Readonly<Record<string, string | undefined>> {
    return { ...this.vars };
  }
}

export function environmentInfo(overrides: Partial<EnvironmentInfo> = {}): EnvironmentInfo {
  return {
    appName: 'Visual Studio Code',
    appHost: 'desktop',
    uiKind: 'desktop',
    vscodeVersion: '1.148.0',
    language: 'en',
    ...overrides,
  };
}

// ------------------------------------------------------------------------------------------------
// Claude runtime
// ------------------------------------------------------------------------------------------------

export function claudeVersion(raw = '2.1.334'): ClaudeVersion {
  const [major, minor, patch] = raw.split('.').map(Number) as [number, number, number];
  return { major, minor, patch, raw: `${raw} (Claude Code)` };
}

export const ALL_CAPABILITIES: ClaudeCapabilities = {
  authSubcommands: true,
  safeAuthStatus: true,
  configDirectoryField: true,
  loginExpiresAtField: true,
  crossProjectResumeById: true,
  resumeByTranscriptPath: true,
  projectDirNameOverride: true,
  rtlPathsSafeOnWindows: true,
  noIdeAutoInstall: true,
};

/**
 * A Claude Code executable path that is fully qualified under the HOST's path rules. Harnesses that
 * wire the real services with the host platform (real file system) must use it: the launch-spec builder
 * and the session services refuse an executable that is not absolute for their platform, and the POSIX
 * default of `installation()` is not absolute on Windows. Nothing is ever started from this path.
 */
export const HOST_CLAUDE_EXECUTABLE =
  process.platform === 'win32' ? 'C:\\Program Files\\Claude\\claude.exe' : '/usr/local/bin/claude';

export function installation(
  version = '2.1.334',
  executable = '/usr/local/bin/claude',
): ClaudeInstallation {
  const candidate = { path: executable, source: 'path' as const, version: claudeVersion(version) };
  return { selected: candidate, candidates: [candidate], selectionReason: 'highest-version' };
}

export class FakeClaudeRuntime implements ClaudeRuntime {
  private readonly emitter = new Emitter<ClaudeInstallation>();
  readonly onDidChange = this.emitter.event;
  refreshCount = 0;

  constructor(
    public installationValue: ClaudeInstallation = installation(),
    public capabilitiesValue: ClaudeCapabilities | undefined = ALL_CAPABILITIES,
  ) {}

  async current(): Promise<ClaudeInstallation> {
    return this.installationValue;
  }

  async refresh(): Promise<ClaudeInstallation> {
    this.refreshCount++;
    this.emitter.fire(this.installationValue);
    return this.installationValue;
  }

  async capabilities(): Promise<ClaudeCapabilities | undefined> {
    return this.installationValue.selected ? this.capabilitiesValue : undefined;
  }
}

/** Key used by ScriptedAuthStatusRunner: "default" or the exact custom path. */
export function accountKey(request: Pick<AuthStatusRequest, 'account'>): string {
  return request.account.kind === 'default' ? 'default' : request.account.path;
}

export class ScriptedAuthStatusRunner implements AuthStatusRunner {
  readonly calls: AuthStatusRequest[] = [];
  private readonly results = new Map<string, AuthStatusResult | Error>();
  fallback: AuthStatusResult = {
    kind: 'ok',
    exitCode: 1,
    status: {
      loggedIn: false,
      authMethod: 'none',
      authMethodRaw: 'none',
      apiProvider: 'firstParty',
      identity: {},
    },
  };

  /** key = "default" or the exact config dir string. */
  script(key: string, result: AuthStatusResult | Error): void {
    this.results.set(key, result);
  }

  signedIn(
    key: string,
    identity: { email?: string; orgId?: string; orgName?: string },
    extra: Record<string, unknown> = {},
  ): void {
    this.script(key, {
      kind: 'ok',
      exitCode: 0,
      status: {
        loggedIn: true,
        authMethod: 'claude.ai',
        authMethodRaw: 'claude.ai',
        apiProvider: 'firstParty',
        identity,
        ...(key === 'default' ? {} : { configDirectory: key }),
        ...extra,
      },
    });
  }

  async run(request: AuthStatusRequest): Promise<AuthStatusResult> {
    this.calls.push(request);
    const r = this.results.get(accountKey(request)) ?? this.fallback;
    if (r instanceof Error) throw r;
    return r;
  }
}

export class MemoryMemento {
  readonly store = new Map<string, unknown>();
  get<T>(key: string): T | undefined {
    return this.store.get(key) as T | undefined;
  }
  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) this.store.delete(key);
    else this.store.set(key, value);
  }
}
