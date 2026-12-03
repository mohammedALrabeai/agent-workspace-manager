/**
 * Composition root of the services (ARCHITECTURE.md §2-§5): builds every real implementation exactly
 * once, bottom-up - infrastructure, then the platform, VS Code and Claude Code adapters, then the
 * modules - and returns the AppServices the UI works with.
 *
 * Construction is synchronous and cheap (ADR-0015): no CLI process is started, no transcript is read and
 * nothing waits for I/O. The only background work started here is what the implementations do on their
 * own (the registry's change polling, the panel source's first registry read, the official extension's
 * bundled-binary check). prepare() then creates the data root (0o700) and primes the small caches.
 *
 * Wiring rules (from the module contracts):
 *  - ONE window id, shared by the presence store and the window account service;
 *  - the recovery step handlers (built-in and session import) are registered when the transaction
 *    manager is built, so they exist before any recovery runs;
 *  - the CLI runtime reads its discovery inputs from the settings and the official extension, and the
 *    official extension is refreshed once before the first discovery (./discovery-runtime.ts);
 *  - session imports invalidate the session catalog (./session-imports.ts);
 *  - backups the panel account still needs are protected from retention, together with the backups of
 *    interrupted operations (retentionPolicy);
 *  - exported reports hide the identity values of every managed account (./account-facts.ts);
 *  - everything that subscribes to events is disposed by `disposables`, in reverse creation order.
 */
import {
  CachedClaudeRuntime,
  CliAuthStatusRunner,
  DefaultLaunchSpecBuilder,
} from '../adapters/claude/cli';
import { BoundedTranscriptReader, ClaudeLayoutService } from '../adapters/claude/storage';
import type { DiscoveryOptions } from '../adapters/claude/types';
import { createPlatformAdapter, type PlatformAdapter } from '../adapters/platforms';
import {
  createEnvironmentInfo,
  ProcessHostEnvironment,
  VscodeMementoPort,
  VscodeOfficialExtensionPort,
  VscodeSettingsPort,
  VscodeTerminalPort,
  VscodeWorkspacePort,
} from '../adapters/vscode';
import { DisposableStore } from '../core/events';
import type { Logger } from '../core/logger';
import type { TransactionJournal } from '../domain/transactions';
import { NodeFileLock, NodeFileSystem, type FileSystem } from '../infrastructure/fs';
import { NodeProcessRunner, type ProcessRunner } from '../infrastructure/process';
import {
  FilePresenceStore,
  FileRegistryStore,
  type RegistryStore,
} from '../infrastructure/storage';
import { RegistryAccountService } from '../modules/accounts';
import { TerminalLoginService } from '../modules/authentication';
import { FileBackupService, type RetentionPolicy } from '../modules/backup';
import { DefaultDiagnosticsService, MarkdownJsonReportExporter } from '../modules/diagnostics';
import { RegistryHistoryPolicyService, type WorkspaceRef } from '../modules/history';
import {
  createBuiltInStepHandlers,
  JournalTransactionManager,
  Quarantine,
} from '../modules/recovery';
import { TrustGuard } from '../modules/security/trust-guard';
import {
  createSessionImportStepHandlers,
  DefaultResumeService,
  DefaultSessionImportService,
  FileSessionCatalog,
} from '../modules/sessions';
import { ConfigurationExtensionSettings } from '../modules/settings/extension-settings';
import type { ExtensionSettingsSnapshot } from '../modules/settings/types';
import { DefaultWindowAccountService, SettingsPanelAccountService } from '../modules/switching';
import { FileGitFingerprintReader, RegistryWorkspaceBindingService } from '../modules/workspaces';
import { randomIds, systemClock, type Clock, type IdGenerator } from '../shared/clock';
import type { AppServices } from '../ui/app-services';
import { AccountFacts } from './account-facts';
import { discoveryOptions, DiscoveryRuntime } from './discovery-runtime';
import { registryRestoreGuard } from './registry-restore-guard';
import { CatalogRefreshingImports } from './session-imports';
import { WindowFolders } from './window-folders';

/** Mode of the extension's data root (~/.agent-workspace-manager): owner only. */
export const DATA_ROOT_MODE = 0o700;

/** ExtensionContext.globalState / workspaceState. */
export type ExtensionMemento = ConstructorParameters<typeof VscodeMementoPort>[0];
/** ExtensionContext.environmentVariableCollection (this window's terminals). */
export type WindowEnvironmentCollection = ConstructorParameters<typeof VscodeTerminalPort>[0];

/** The parts of the VS Code ExtensionContext the services are built from. */
export interface CompositionContext {
  readonly globalState: ExtensionMemento;
  readonly workspaceState: ExtensionMemento;
  readonly environmentVariableCollection: WindowEnvironmentCollection;
  readonly extension: { readonly packageJSON: unknown };
}

export interface CompositionDeps {
  /** Redacting logger of the extension (its sink is the log output channel). */
  readonly logger: Logger;
  /** Reveals the log output channel (AppServices.showLogs). */
  readonly showLogs: () => void;
  /** Localized description of this window's terminal environment (default: English). */
  readonly describeTerminalEnvironment?: (label: string) => string;
  /** Environment the extension host inherited (default: process.env; never mutated). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Home folder (default: the operating system's); tests point it at a temporary folder. */
  readonly homeDir?: string;
  /** Starts processes (default: NodeProcessRunner - no shell, argument arrays, timeouts). */
  readonly processRunner?: ProcessRunner;
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
}

export interface AppComposition {
  readonly services: AppServices;
  /**
   * Disposes everything built here, in reverse creation order. The window account service withdraws
   * this window's presence record; await services.windowAccount.settled() for the withdrawal to finish.
   */
  readonly disposables: DisposableStore;
  /** The machine-wide registry (lastLoadError reports a damaged or newer-schema file). */
  readonly registry: RegistryStore;
  /**
   * Creates the data root (mode 0o700) and loads the caches synchronous callers read (account colours
   * and identities, canonical workspace folders). Runs once; never rejects (failures are logged).
   */
  prepare(): Promise<void>;
  /**
   * Retention of automatic backups by the current settings. Protected: the backups the panel account
   * may still restore (baseline and last apply) and those of the given interrupted operations.
   */
  retentionPolicy(incomplete: readonly Pick<TransactionJournal, 'backupId'>[]): RetentionPolicy;
}

/** Retention settings plus every backup that must survive it (duplicates removed). */
export function retentionPolicyFor(
  settings: Pick<ExtensionSettingsSnapshot, 'maxAutomaticBackups' | 'backupMaxAgeDays'>,
  panelBackupIds: readonly string[],
  incomplete: readonly Pick<TransactionJournal, 'backupId'>[],
): RetentionPolicy {
  const journalBackupIds = incomplete.flatMap((journal) =>
    journal.backupId === undefined ? [] : [journal.backupId],
  );
  return {
    maxAutomaticBackups: settings.maxAutomaticBackups,
    maxAgeDays: settings.backupMaxAgeDays,
    protectedBackupIds: [...new Set([...panelBackupIds, ...journalBackupIds])],
  };
}

/** `version` of the extension manifest ("unknown" when missing or not a string). */
export function manifestVersion(manifest: unknown): string {
  if (typeof manifest === 'object' && manifest !== null && 'version' in manifest) {
    const { version } = manifest;
    if (typeof version === 'string' && version.trim() !== '') return version.trim();
  }
  return 'unknown';
}

/**
 * Builds the services. Throws only when they cannot exist at all (e.g. AWM-VAL-001 when no home folder
 * can be determined); nothing created before the failure is left running.
 */
export function createAppServices(
  context: CompositionContext,
  deps: CompositionDeps,
): AppComposition {
  const disposables = new DisposableStore();
  try {
    return compose(context, deps, disposables);
  } catch (error) {
    disposables.dispose();
    throw error;
  }
}

function compose(
  context: CompositionContext,
  deps: CompositionDeps,
  disposables: DisposableStore,
): AppComposition {
  const { logger } = deps;
  const clock = deps.clock ?? systemClock;
  const ids = deps.ids ?? randomIds;
  const hostEnvironment = new ProcessHostEnvironment(deps.env ?? process.env);
  const hostEnv = hostEnvironment.snapshot();

  // Infrastructure ---------------------------------------------------------------------------------
  const platform = createPlatformAdapter({
    homeDir: deps.homeDir,
    env: hostEnv,
    logger: logger.child('platform'),
  });
  const dataRoot = platform.dataRoot();
  const fs = new NodeFileSystem();
  const runner =
    deps.processRunner ??
    new NodeProcessRunner(deps.env === undefined ? {} : { baseEnv: { ...deps.env } });
  const registry = disposables.add(
    new FileRegistryStore({ fs, lock: new NodeFileLock({ clock, ids }), clock, dataRoot, logger }),
  );
  const windowId = ids.uuid().toLowerCase();
  const presence = new FilePresenceStore({ fs, clock, dataRoot, logger, windowId });

  // VS Code adapters -------------------------------------------------------------------------------
  const settingsPort = new VscodeSettingsPort();
  const settings = disposables.add(new ConfigurationExtensionSettings(settingsPort));
  const workspace = new VscodeWorkspacePort();
  const environment = createEnvironmentInfo();
  const official = disposables.add(
    new VscodeOfficialExtensionPort({
      fs,
      platform: platform.info.id,
      logger: logger.child('official-extension'),
    }),
  );
  const terminalOptions = { logger: logger.child('terminals') };
  const terminal = disposables.add(
    new VscodeTerminalPort(
      context.environmentVariableCollection,
      hostEnvironment,
      platform.info.id,
      terminalOptions,
    ),
  );
  const profileState = new VscodeMementoPort(context.globalState);
  const workspaceState = new VscodeMementoPort(context.workspaceState);
  const trust = new TrustGuard(() => workspace.describe().trusted);

  // Claude Code adapters ---------------------------------------------------------------------------
  const inputs = (): DiscoveryOptions =>
    discoveryOptions(settings.current(), official.detect(), hostEnv);
  const cachedRuntime = disposables.add(
    new CachedClaudeRuntime({
      discoveryOptions: inputs,
      platform,
      runner,
      fileSystem: fs,
      hostEnv,
      logger: logger.child('claude-cli'),
    }),
  );
  const runtime = disposables.add(
    new DiscoveryRuntime({ runtime: cachedRuntime, settings, official, inputs, logger }),
  );
  const authStatus = new CliAuthStatusRunner({
    runner,
    hostEnv,
    platform: platform.info.id,
    logger: logger.child('auth-status'),
  });
  const layout = new ClaudeLayoutService({ fs, platform, logger: logger.child('layout') });
  const reader = new BoundedTranscriptReader({
    fs,
    platform: platform.info.id,
    logger: logger.child('transcripts'),
  });

  // Accounts, sign-in, terminals -------------------------------------------------------------------
  const accounts = disposables.add(
    new RegistryAccountService({
      registry,
      fs,
      platform,
      settings,
      settingsPort,
      runtime,
      authStatus,
      hostEnv,
      neutralCwd: cachedRuntime.probeDir(),
      clock,
      ids,
      logger,
    }),
  );
  const facts = disposables.add(new AccountFacts({ accounts, logger }));
  const launchSpecs = new DefaultLaunchSpecBuilder({
    hostEnv,
    platform,
    settings: () => settings.current(),
    configDirPath: (account) => layout.configDirPath(account),
    colorOf: (account) => facts.colorOf(account),
  });
  const login = new TerminalLoginService({
    accounts,
    runtime,
    launchSpecs,
    terminal,
    fs,
    platform,
    logger,
  });

  // Workspaces, backups, recovery, history ---------------------------------------------------------
  const bindings = disposables.add(
    new RegistryWorkspaceBindingService({
      registry,
      presence,
      fs,
      paths: platform.paths,
      git: new FileGitFingerprintReader({ fs, paths: platform.paths, logger }),
      clock,
      ids,
      logger,
    }),
  );
  const quarantine = new Quarantine({ fs, clock, ids, dataRoot, logger });
  const backup = new FileBackupService({
    fs,
    clock,
    ids,
    dataRoot,
    logger,
    quarantine,
    restoreGuards: [registryRestoreGuard(registry, process.platform)],
  });
  const transactions = new JournalTransactionManager({
    fs,
    clock,
    ids,
    dataRoot,
    logger,
    handlers: [
      ...createBuiltInStepHandlers({ fs, quarantine, logger }),
      ...createSessionImportStepHandlers({ fs, registry, logger }),
    ],
  });
  const history = disposables.add(
    new RegistryHistoryPolicyService({ registry, accounts, layout, settings, clock, ids, logger }),
  );

  // Sessions ---------------------------------------------------------------------------------------
  const folders = disposables.add(new WindowFolders({ workspace, paths: platform.paths }));
  const currentWorkspace = async (): Promise<WorkspaceRef | undefined> => {
    const identity = await bindings.identify(workspace.describe());
    return identity.bindable ? { key: identity.key, path: identity.path } : undefined;
  };
  const sessions = new FileSessionCatalog({
    accounts,
    layout,
    reader,
    fs,
    paths: platform.paths,
    settings,
    clock,
    logger,
  });
  const imports = new CatalogRefreshingImports(
    new DefaultSessionImportService({
      accounts,
      history,
      layout,
      reader,
      fs,
      paths: platform.paths,
      runtime,
      launchSpecs,
      terminal,
      backup,
      transactions,
      registry,
      trust,
      clock,
      ids,
      logger,
      workspaceFolders: () => folders.current(),
      currentWorkspace,
      quarantineRoot: quarantine.rootPath,
    }),
    sessions,
  );
  const resume = new DefaultResumeService({
    accounts,
    runtime,
    launchSpecs,
    importService: imports,
    fs,
    clock,
    workspaceFolders: () => folders.current(),
    platform: platform.info.id,
  });

  // Switching --------------------------------------------------------------------------------------
  const panelAccount = disposables.add(
    new SettingsPanelAccountService({
      accounts,
      registry,
      settingsPort,
      official,
      environment,
      backup,
      profileState,
      trust,
      clock,
      logger,
      platform,
      hostEnv,
      presence,
    }),
  );
  const windowAccount = disposables.add(
    new DefaultWindowAccountService({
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
      environment,
      trust,
      clock,
      ids,
      logger,
      platform,
      profileState,
      windowId,
      ...(deps.describeTerminalEnvironment === undefined
        ? {}
        : { describeTerminalEnvironment: deps.describeTerminalEnvironment }),
    }),
  );

  // Diagnostics ------------------------------------------------------------------------------------
  const extensionVersion = manifestVersion(context.extension.packageJSON);
  const diagnostics = new DefaultDiagnosticsService({
    runtime,
    accounts,
    bindings,
    workspace,
    settingsPort,
    settings,
    official,
    environment,
    hostEnv: hostEnvironment,
    history,
    layout,
    backup,
    transactions,
    fs,
    platform,
    clock,
    extensionVersion,
    logger,
  });
  const reportExporter = new MarkdownJsonReportExporter({
    homeDir: () => platform.paths.homeDir(),
    secrets: () => [...diagnostics.redactionSecrets(), ...facts.identitySecrets()],
  });

  const services: AppServices = {
    accounts,
    login,
    windowAccount,
    panelAccount,
    bindings,
    sessions,
    resume,
    imports,
    history,
    backup,
    transactions,
    diagnostics,
    reportExporter,
    settings,
    runtime,
    launchSpecs,
    trust,
    workspace,
    terminal,
    settingsPort,
    official,
    platform,
    environment,
    workspaceState,
    logger,
    clock,
    dataRoot,
    quarantineRoot: quarantine.rootPath,
    extensionVersion,
    showLogs: () => deps.showLogs(),
  };

  let prepared: Promise<void> | undefined;
  return {
    services,
    disposables,
    registry,
    prepare: () =>
      (prepared ??= Promise.all([
        createDataRoot(fs, platform, dataRoot, logger),
        facts.refresh(),
        folders.refresh(),
      ]).then(() => undefined)),
    retentionPolicy: (incomplete) =>
      retentionPolicyFor(settings.current(), panelAccount.protectedBackupIds(), incomplete),
  };
}

/** Creates the data root with mode 0o700; a failure is logged (the operations needing it report it). */
async function createDataRoot(
  fs: Pick<FileSystem, 'mkdirp'>,
  platform: PlatformAdapter,
  dataRoot: string,
  logger: Logger,
): Promise<void> {
  try {
    await fs.mkdirp(dataRoot, DATA_ROOT_MODE);
  } catch (error) {
    logger.error('The data folder could not be created', error, {
      folder: platform.paths.toDisplayPath(dataRoot),
    });
  }
}
