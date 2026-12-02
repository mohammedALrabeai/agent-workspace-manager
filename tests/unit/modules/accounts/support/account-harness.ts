/**
 * Wiring of RegistryAccountService with the shared fakes (tests/support/fakes.ts). Unit tests use the
 * in-memory file system with POSIX or Windows rules; integration and security tests pass NodeFileSystem
 * and a platform adapter whose home folder is a temporary directory.
 */
import * as nodePath from 'node:path';

import {
  createPlatformAdapter,
  type PlatformAdapter,
  type PlatformId,
} from '../../../../../src/adapters/platforms';
import { createLogger, MemoryLogSink, type Logger } from '../../../../../src/core/logger';
import type { AccountRecord } from '../../../../../src/domain/account';
import type { RegistryDocument } from '../../../../../src/domain/registry';
import type { FileSystem } from '../../../../../src/infrastructure/fs/types';
import { RegistryAccountService } from '../../../../../src/modules/accounts';
import { ConfigurationExtensionSettings } from '../../../../../src/modules/settings/extension-settings';
import {
  FakeClaudeRuntime,
  FakeSettingsPort,
  MemoryRegistryStore,
  ScriptedAuthStatusRunner,
  fixedClock,
  sequentialIds,
  type FakeClock,
} from '../../../../support/fakes';
import { MemoryFileSystem } from './memory-file-system';

export const HOMES: Readonly<Record<PlatformId, string>> = {
  linux: '/home/tester',
  darwin: '/Users/Tester',
  win32: 'C:\\Users\\Tester',
};

export const T0 = '2026-12-02T12:00:00.000Z';
export const ACCOUNTS_ROOT_SETTING = 'agentWorkspaceManager.accounts.root';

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

export interface HarnessOptions {
  /** Platform rules of the in-memory file system (ignored when `fs` is given). */
  readonly platform?: PlatformId;
  /** Real file system (integration/security); requires `home`. */
  readonly fs?: FileSystem;
  readonly home?: string;
  readonly hostEnv?: Record<string, string | undefined>;
  readonly registry?: Partial<RegistryDocument>;
  readonly runtime?: FakeClaudeRuntime;
}

export interface AccountHarness {
  readonly home: string;
  /** The in-memory file system (undefined when a real one was injected). */
  readonly memfs: MemoryFileSystem | undefined;
  readonly fs: FileSystem;
  readonly platform: PlatformAdapter;
  readonly registry: MemoryRegistryStore;
  readonly settingsPort: FakeSettingsPort;
  readonly settings: ConfigurationExtensionSettings;
  readonly runtime: FakeClaudeRuntime;
  readonly authStatus: ScriptedAuthStatusRunner;
  readonly clock: FakeClock;
  readonly sink: MemoryLogSink;
  readonly logger: Logger;
  readonly hostEnv: Record<string, string | undefined>;
  readonly neutralCwd: string;
  readonly service: RegistryAccountService;
  /** Joins path segments below the home folder with the platform's rules. */
  inHome(...parts: string[]): string;
  logText(): string;
  /** Sets agentWorkspaceManager.accounts.root (User settings). */
  setAccountsRoot(value: string | undefined): Promise<void>;
}

function hostPlatform(): PlatformId {
  if (process.platform === 'win32' || process.platform === 'darwin') return process.platform;
  return 'linux';
}

interface FileSystemSetup {
  readonly fs: FileSystem;
  readonly memfs: MemoryFileSystem | undefined;
  readonly platform: PlatformAdapter;
}

/** The injected real file system with the host's rules, or an in-memory one with `platformId` rules. */
function fileSystemSetup(
  options: HarnessOptions,
  platformId: PlatformId,
  home: string,
): FileSystemSetup {
  if (options.fs !== undefined) {
    return {
      fs: options.fs,
      memfs: undefined,
      platform: createPlatformAdapter({ homeDir: home, env: {} }),
    };
  }
  const memfs = new MemoryFileSystem({
    platform: platformId === 'win32' ? 'win32' : 'posix',
    caseInsensitive: platformId !== 'linux',
  }).addDirectory(home);
  const platform = createPlatformAdapter({
    platform: platformId,
    homeDir: home,
    env: {},
    arch: 'x64',
    release: 'test',
    realpath: memfs.nodeRealpath,
    stat: memfs.nodeStat,
  });
  return { fs: memfs, memfs, platform };
}

export function createAccountHarness(options: HarnessOptions = {}): AccountHarness {
  const platformId = options.fs === undefined ? (options.platform ?? 'linux') : hostPlatform();
  const lib = platformId === 'win32' ? nodePath.win32 : nodePath.posix;
  const home = options.home ?? HOMES[platformId];
  const { fs, memfs, platform } = fileSystemSetup(options, platformId, home);
  const inHome = (...parts: string[]): string => lib.join(home, ...parts);
  const clock = fixedClock(T0);
  const registry = new MemoryRegistryStore(options.registry, clock);
  const settingsPort = new FakeSettingsPort();
  const settings = new ConfigurationExtensionSettings(settingsPort);
  const runtime = options.runtime ?? new FakeClaudeRuntime();
  const authStatus = new ScriptedAuthStatusRunner();
  const sink = new MemoryLogSink(2000);
  const logger = createLogger(sink, { homeDir: home });
  const hostEnv = options.hostEnv ?? {};
  const neutralCwd = inHome('.agent-workspace-manager', 'probe');
  const service = new RegistryAccountService({
    registry,
    fs,
    platform,
    settings,
    settingsPort,
    runtime,
    authStatus,
    hostEnv,
    neutralCwd,
    clock,
    ids: sequentialIds(),
    logger,
  });
  return {
    home,
    memfs,
    fs,
    platform,
    registry,
    settingsPort,
    settings,
    runtime,
    authStatus,
    clock,
    sink,
    logger,
    hostEnv,
    neutralCwd,
    service,
    inHome,
    logText: () => sink.lines.map((entry) => `${entry.level} ${entry.line}`).join('\n'),
    setAccountsRoot: (value) => settingsPort.update(ACCOUNTS_ROOT_SETTING, value, 'global'),
  };
}
