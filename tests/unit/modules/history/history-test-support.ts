/**
 * Wiring of RegistryHistoryPolicyService for unit tests: the shared registry/settings fakes
 * (tests/support/fakes.ts) with the real ConfigurationExtensionSettings, a fixed clock and sequential ids.
 * The service needs only `get` of the AccountService and `readCleanupPeriodDays` of the ClaudeLayout; both
 * are scripted here (the real ones are wired in the integration test). Workspace paths are absolute on the
 * host platform, because the service validates them with the host's rules.
 */
import * as path from 'node:path';

import type { ClaudeLayout } from '../../../../src/adapters/claude/types';
import { AwmError } from '../../../../src/core/errors';
import { createLogger, MemoryLogSink, type Logger } from '../../../../src/core/logger';
import type { AccountRecord } from '../../../../src/domain/account';
import type { ShareGrantRecord } from '../../../../src/domain/history';
import type { RegistryDocument, RegistryMutation } from '../../../../src/domain/registry';
import type { RegistryStore } from '../../../../src/infrastructure/storage/types';
import type { AccountService, AccountView } from '../../../../src/modules/accounts/types';
import {
  GLOBAL_SHARING_SETTING,
  RegistryHistoryPolicyService,
} from '../../../../src/modules/history/policy-service';
import type { WorkspaceRef } from '../../../../src/modules/history/types';
import { ConfigurationExtensionSettings } from '../../../../src/modules/settings/extension-settings';
import type { IdGenerator } from '../../../../src/shared/clock';
import {
  FakeSettingsPort,
  MemoryRegistryStore,
  fixedClock,
  sequentialIds,
  type FakeClock,
} from '../../../support/fakes';

export const T0 = '2026-12-02T12:00:00.000Z';
export const T1 = '2026-12-03T08:30:00.000Z';

export const ACCOUNT_A = '00000000-0000-4000-8000-00000000000a';
export const ACCOUNT_B = '00000000-0000-4000-8000-00000000000b';
export const ACCOUNT_C = '00000000-0000-4000-8000-00000000000c';
/** Never registered. */
export const ACCOUNT_GONE = '00000000-0000-4000-8000-0000000000ff';

export const HOME = '/home/tester';
export const DEFAULT_CONFIG_DIR = `${HOME}/.claude`;

/** An absolute folder on the host platform (C:\work on Windows, /work elsewhere). */
export const WORK_ROOT = process.platform === 'win32' ? 'C:\\work' : '/work';

export function workspaceRef(name: string): WorkspaceRef {
  const folder = path.join(WORK_ROOT, name);
  return { key: `folder:${folder.toLowerCase()}`, path: folder };
}

export const BILLING: WorkspaceRef = workspaceRef('billing');
export const WEBSITE: WorkspaceRef = workspaceRef('website');

/** Ids handed out by the harness (sequentialIds): the first grant created gets NEW_ID_1. */
export const NEW_ID_1 = '00000000-0000-4000-8000-000000000001';
export const NEW_ID_2 = '00000000-0000-4000-8000-000000000002';

export function configDirOf(label: string): string {
  return `${HOME}/.claude-clients/${label}`;
}

export function account(
  id: string,
  label: string,
  configDir?: AccountRecord['configDir'],
): AccountRecord {
  return {
    id,
    label,
    configDir: configDir ?? { kind: 'custom', path: configDirOf(label) },
    rememberIdentity: false,
    managedDirectory: true,
    createdAt: T0,
    updatedAt: T0,
  };
}

export const ACCOUNTS: readonly AccountRecord[] = [
  account(ACCOUNT_A, 'client-a'),
  account(ACCOUNT_B, 'client-b'),
  account(ACCOUNT_C, 'personal', { kind: 'default' }),
];

export function projectGrant(
  id: string,
  workspace: WorkspaceRef,
  accountIds: readonly string[],
  at = T0,
): ShareGrantRecord {
  return {
    id,
    mode: 'per-project',
    workspaceKey: workspace.key,
    workspacePath: workspace.path,
    accountIds,
    createdAt: at,
    updatedAt: at,
  };
}

export function globalGrant(id: string, accountIds: readonly string[], at = T0): ShareGrantRecord {
  return { id, mode: 'global', accountIds, createdAt: at, updatedAt: at };
}

/** Without the account (as the accounts module removes one: grants are left as they are). */
export function withoutAccount(id: string): RegistryMutation {
  return (doc) => ({ ...doc, accounts: doc.accounts.filter((record) => record.id !== id) });
}

/**
 * MemoryRegistryStore that can also fail reads and rewrite the document update() returns (a store that
 * normalizes what it saves, or a faulty one that loses it).
 */
export class ScriptableRegistryStore extends MemoryRegistryStore {
  failNextRead: Error | undefined;
  rewriteSaved: ((doc: RegistryDocument) => RegistryDocument) | undefined;
  reads = 0;

  override async read(): Promise<RegistryDocument> {
    this.reads += 1;
    if (this.failNextRead !== undefined) {
      const failure = this.failNextRead;
      this.failNextRead = undefined;
      throw failure;
    }
    return super.read();
  }

  override async update(mutation: RegistryMutation): Promise<RegistryDocument> {
    const saved = await super.update(mutation);
    return this.rewriteSaved === undefined ? saved : this.rewriteSaved(saved);
  }
}

/** AccountService.get over the registry: AWM-CFG-006 for unknown ids, scripted failures per id. */
export class RegistryBackedAccounts implements Pick<AccountService, 'get'> {
  readonly calls: string[] = [];
  readonly failures = new Map<string, Error>();

  constructor(private readonly registry: RegistryStore) {}

  async get(id: string): Promise<AccountView> {
    this.calls.push(id);
    const failure = this.failures.get(id);
    if (failure !== undefined) throw failure;
    const record = (await this.registry.read()).accounts.find((candidate) => candidate.id === id);
    if (record === undefined) throw new AwmError('AWM-CFG-006', { details: { accountId: id } });
    return {
      record,
      health: 'unknown',
      authState: 'unknown',
      configDirPath:
        record.configDir.kind === 'custom' ? record.configDir.path : DEFAULT_CONFIG_DIR,
      directoryExists: true,
      isDefault: false,
      boundWorkspaceCount: 0,
      verifying: false,
    };
  }
}

/** readCleanupPeriodDays scripted per config dir: a value, undefined (not set) or an error to throw. */
export class ScriptedRetentionLayout implements Pick<ClaudeLayout, 'readCleanupPeriodDays'> {
  readonly calls: string[] = [];
  readonly results = new Map<string, unknown>();

  async readCleanupPeriodDays(configDirPath: string): Promise<number | undefined> {
    this.calls.push(configDirPath);
    const result = this.results.get(configDirPath);
    if (result instanceof Error) throw result;
    // Deliberately unchecked: tests also script values a faulty layout might return.
    return result as number | undefined;
  }
}

export interface HarnessOptions {
  readonly registry?: Partial<RegistryDocument>;
  /** Initial value of agentWorkspaceManager.history.enableGlobalSharing (User settings). */
  readonly globalSharing?: unknown;
  /** Initial value of the same setting in the workspace layer (must be ignored). */
  readonly workspaceGlobalSharing?: unknown;
  readonly ids?: IdGenerator;
}

export interface HistoryHarness {
  readonly service: RegistryHistoryPolicyService;
  readonly registry: ScriptableRegistryStore;
  readonly settingsPort: FakeSettingsPort;
  readonly settings: ConfigurationExtensionSettings;
  readonly accounts: RegistryBackedAccounts;
  readonly layout: ScriptedRetentionLayout;
  readonly clock: FakeClock;
  readonly sink: MemoryLogSink;
  readonly logger: Logger;
  /** onDidChange events fired by the service so far. */
  readonly events: { count: number };
  /** Changes the global-sharing setting the way the VS Code settings UI would (fires change events). */
  setGlobalSharing(value: unknown): Promise<void>;
  grants(): Promise<readonly ShareGrantRecord[]>;
  logText(): string;
  dispose(): void;
}

export function createHistoryHarness(options: HarnessOptions = {}): HistoryHarness {
  const clock = fixedClock(T0);
  const registry = new ScriptableRegistryStore({ accounts: ACCOUNTS, ...options.registry }, clock);
  const settingsPort = new FakeSettingsPort();
  if (options.globalSharing !== undefined || options.workspaceGlobalSharing !== undefined) {
    settingsPort.set(GLOBAL_SHARING_SETTING, {
      globalValue: options.globalSharing,
      workspaceValue: options.workspaceGlobalSharing,
    });
  }
  const settings = new ConfigurationExtensionSettings(settingsPort);
  const accounts = new RegistryBackedAccounts(registry);
  const layout = new ScriptedRetentionLayout();
  const sink = new MemoryLogSink(2000);
  const logger = createLogger(sink, { homeDir: HOME });
  const service = new RegistryHistoryPolicyService({
    registry,
    accounts,
    layout,
    settings,
    clock,
    ids: options.ids ?? sequentialIds(),
    logger,
  });
  const events = { count: 0 };
  service.onDidChange(() => {
    events.count += 1;
  });
  return {
    service,
    registry,
    settingsPort,
    settings,
    accounts,
    layout,
    clock,
    sink,
    logger,
    events,
    setGlobalSharing: (value) => settingsPort.update(GLOBAL_SHARING_SETTING, value, 'global'),
    grants: async () => (await registry.read()).shareGrants,
    logText: () => sink.lines.map((entry) => `${entry.level} ${entry.line}`).join('\n'),
    dispose: () => {
      service.dispose();
      settings.dispose();
      registry.dispose();
    },
  };
}
