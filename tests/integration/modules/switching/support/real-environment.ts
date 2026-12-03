/**
 * The switching services wired to the REAL accounts, bindings, registry, presence and backup
 * implementations on a fresh directory under os.tmpdir() (home and data root redirected there).
 * VS Code is replaced by the shared port fakes and the Claude CLI by ScriptedAuthStatusRunner: nothing
 * outside the temp directory is touched and no real `claude` is ever run.
 */
import { mkdirSync, realpathSync } from 'node:fs';
import * as path from 'node:path';

import { createPlatformAdapter, type PlatformAdapter } from '../../../../../src/adapters/platforms';
import type { EnvironmentInfo } from '../../../../../src/adapters/vscode/ports';
import { createLogger, MemoryLogSink, type Logger } from '../../../../../src/core/logger';
import type { WorkspaceDescriptor } from '../../../../../src/domain/workspace';
import { NodeFileLock, NodeFileSystem } from '../../../../../src/infrastructure/fs';
import { FilePresenceStore, FileRegistryStore } from '../../../../../src/infrastructure/storage';
import { RegistryAccountService } from '../../../../../src/modules/accounts';
import { FileBackupService } from '../../../../../src/modules/backup';
import { TrustGuard } from '../../../../../src/modules/security/trust-guard';
import { ConfigurationExtensionSettings } from '../../../../../src/modules/settings/extension-settings';
import {
  DefaultWindowAccountService,
  SettingsPanelAccountService,
} from '../../../../../src/modules/switching';
import {
  FileGitFingerprintReader,
  RegistryWorkspaceBindingService,
} from '../../../../../src/modules/workspaces';
import {
  createTempDir,
  environmentInfo,
  FakeClaudeRuntime,
  FakeOfficialExtensionPort,
  FakeSettingsPort,
  FakeTerminalPort,
  FakeWorkspacePort,
  fixedClock,
  MemoryMemento,
  ScriptedAuthStatusRunner,
  sequentialIds,
  type FakeClock,
  type TempDir,
} from '../../../../support/fakes';

export const T0 = '2026-12-02T12:00:00.000Z';
export const WINDOW_ID = '00000000-0000-4000-8000-00000000f001';

export interface RealEnvironment {
  readonly tmp: TempDir;
  /** realpath of the temp directory. */
  readonly root: string;
  readonly home: string;
  readonly dataRoot: string;
  readonly fs: NodeFileSystem;
  readonly platform: PlatformAdapter;
  readonly clock: FakeClock;
  readonly sink: MemoryLogSink;
  readonly logger: Logger;
  readonly registry: FileRegistryStore;
  readonly presence: FilePresenceStore;
  readonly settingsPort: FakeSettingsPort;
  readonly settings: ConfigurationExtensionSettings;
  readonly authStatus: ScriptedAuthStatusRunner;
  readonly accounts: RegistryAccountService;
  readonly bindings: RegistryWorkspaceBindingService;
  readonly backup: FileBackupService;
  readonly terminal: FakeTerminalPort;
  readonly official: FakeOfficialExtensionPort;
  readonly workspace: FakeWorkspacePort;
  readonly profileState: MemoryMemento;
  readonly hostEnv: Record<string, string | undefined>;
  trusted: boolean;
  readonly trust: TrustGuard;
  readonly environment: EnvironmentInfo;
  /** A workspace folder inside the temp directory. */
  folder(name: string): WorkspaceDescriptor;
  windowService(): DefaultWindowAccountService;
  panelService(): SettingsPanelAccountService;
  /** A second registry store on the same file, as another VS Code window would have. */
  otherWindowRegistry(): FileRegistryStore;
  dispose(): Promise<void>;
}

export async function createRealEnvironment(
  hostEnv: Record<string, string | undefined> = {},
): Promise<RealEnvironment> {
  const tmp = await createTempDir('awm-switching-it-');
  const root = realpathSync.native(tmp.path);
  const home = path.join(root, 'home');
  mkdirSync(home);
  const dataRoot = path.join(home, '.agent-workspace-manager');
  const fs = new NodeFileSystem();
  const platform = createPlatformAdapter({ homeDir: home, env: {} });
  const clock = fixedClock(T0);
  const sink = new MemoryLogSink(5000);
  const logger = createLogger(sink, { homeDir: home });
  const registryStore = (): FileRegistryStore =>
    new FileRegistryStore({
      fs,
      lock: new NodeFileLock({ clock, ids: sequentialIds(9000) }),
      clock,
      dataRoot,
      logger,
      pollIntervalMs: 60_000,
    });
  const registry = registryStore();
  const presence = new FilePresenceStore({ fs, clock, dataRoot, logger, windowId: WINDOW_ID });
  const settingsPort = new FakeSettingsPort();
  const settings = new ConfigurationExtensionSettings(settingsPort);
  const authStatus = new ScriptedAuthStatusRunner();
  const accounts = new RegistryAccountService({
    registry,
    fs,
    platform,
    settings,
    settingsPort,
    runtime: new FakeClaudeRuntime(),
    authStatus,
    hostEnv,
    neutralCwd: path.join(dataRoot, 'probe'),
    clock,
    ids: sequentialIds(1),
    logger,
  });
  const bindings = new RegistryWorkspaceBindingService({
    registry,
    presence,
    fs,
    paths: platform.paths,
    git: new FileGitFingerprintReader({ fs, paths: platform.paths, logger }),
    clock,
    ids: sequentialIds(100),
    logger,
  });
  const backup = new FileBackupService({ fs, clock, ids: sequentialIds(1000), dataRoot, logger });
  const terminal = new FakeTerminalPort();
  const official = new FakeOfficialExtensionPort();
  const workspace = new FakeWorkspacePort();
  const profileState = new MemoryMemento();
  const extraRegistries: FileRegistryStore[] = [];
  const services: Array<{ dispose(): void }> = [];
  const windows: DefaultWindowAccountService[] = [];
  const env: RealEnvironment = {
    tmp,
    root,
    home,
    dataRoot,
    fs,
    platform,
    clock,
    sink,
    logger,
    registry,
    presence,
    settingsPort,
    settings,
    authStatus,
    accounts,
    bindings,
    backup,
    terminal,
    official,
    workspace,
    profileState,
    hostEnv,
    trusted: true,
    trust: new TrustGuard(() => env.trusted),
    environment: environmentInfo(),
    folder(name) {
      const folderPath = path.join(root, 'work', name);
      mkdirSync(folderPath, { recursive: true });
      return { kind: 'folder', folders: [folderPath], trusted: true, hasNonFileFolders: false };
    },
    windowService() {
      const service = new DefaultWindowAccountService({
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
        environment: env.environment,
        trust: env.trust,
        clock,
        ids: sequentialIds(5000),
        logger,
        platform,
        profileState,
        windowId: WINDOW_ID,
        scheduler: { every: () => ({ dispose: () => undefined }) },
      });
      services.push(service);
      windows.push(service);
      return service;
    },
    panelService() {
      const service = new SettingsPanelAccountService({
        accounts,
        registry,
        settingsPort,
        official,
        environment: env.environment,
        backup,
        profileState,
        trust: env.trust,
        clock,
        logger,
        platform,
        hostEnv,
        presence,
      });
      services.push(service);
      return service;
    },
    otherWindowRegistry() {
      const store = registryStore();
      extraRegistries.push(store);
      return store;
    },
    async dispose() {
      for (const service of services) service.dispose();
      // Presence writes and the final withdrawal must finish before the folder is removed.
      await Promise.all(windows.map((window) => window.settled()));
      for (const store of extraRegistries) store.dispose();
      bindings.dispose();
      accounts.dispose();
      settings.dispose();
      registry.dispose();
      await tmp.cleanup();
    },
  };
  return env;
}
