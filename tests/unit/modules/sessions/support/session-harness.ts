/**
 * Wiring of the sessions module for tests, on the REAL file system: a fresh directory from createTempDir()
 * (resolved with realpath, so /var -> /private/var cannot fool path comparisons) holds a fake home, two
 * account folders, workspace folders and the extension's data root. Real implementations are used for the
 * file system (wrapped by FaultyFileSystem, which only injects failures a test asks for), the Claude
 * layout and transcript reader, the account service, the launch-spec builder, backups, quarantine and the
 * journaled transaction manager. VS Code, the Claude CLI and the history policy are replaced by the shared
 * fakes (tests/support/fakes.ts) and a small scripted policy. Nothing outside the temp directory is
 * touched and no Claude binary is ever run.
 */
import { mkdir, realpath, rm, utimes } from 'node:fs/promises';
import * as path from 'node:path';

import { DefaultLaunchSpecBuilder } from '../../../../../src/adapters/claude/cli';
import {
  BoundedTranscriptReader,
  ClaudeLayoutService,
  encodeProjectDirName,
} from '../../../../../src/adapters/claude/storage';
import { toPlatformId, type PlatformAdapter } from '../../../../../src/adapters/platforms';
import { createLogger, MemoryLogSink, type Logger } from '../../../../../src/core/logger';
import type {
  AccountIdentity,
  AccountRecord,
  VerificationOutcome,
} from '../../../../../src/domain/account';
import { NodeFileSystem } from '../../../../../src/infrastructure/fs';
import { RegistryAccountService } from '../../../../../src/modules/accounts';
import { FileBackupService } from '../../../../../src/modules/backup';
import type { HistoryPolicyService, WorkspaceRef } from '../../../../../src/modules/history/types';
import {
  createBuiltInStepHandlers,
  JournalTransactionManager,
  Quarantine,
} from '../../../../../src/modules/recovery';
import { TrustGuard } from '../../../../../src/modules/security/trust-guard';
import {
  DefaultResumeService,
  DefaultSessionImportService,
  FileSessionCatalog,
} from '../../../../../src/modules/sessions';
import { ConfigurationExtensionSettings } from '../../../../../src/modules/settings/extension-settings';
import { workspaceKeyOf } from '../../../../../src/modules/workspaces';
import type { IdGenerator } from '../../../../../src/shared/clock';
import {
  FakeClaudeRuntime,
  FakeSettingsPort,
  FakeTerminalPort,
  MemoryRegistryStore,
  HOST_CLAUDE_EXECUTABLE,
  ScriptedAuthStatusRunner,
  createTempDir,
  fixedClock,
  installation,
  sequentialIds,
  type FakeClock,
  type TempDir,
} from '../../../../support/fakes';
import {
  TranscriptBuilder,
  testUuid,
  typicalSession,
  writeTranscript,
} from '../../../../fixtures/transcripts/builder';
import { testPlatform } from '../../../../fixtures/transcripts/support';
import { FaultyFileSystem } from '../../recovery/recovery-test-support';

export const T0 = '2026-12-02T12:00:00.000Z';
export const ORG_A = testUuid(1, '0a900000');
export const ORG_B = testUuid(2, '0b900000');
export const OWNER_A = testUuid(1, '0a100000');
const MINUTE_MS = 60_000;

export interface TestAccount {
  readonly id: string;
  readonly label: string;
  /** Exact config dir (canonical: the temp root is resolved). */
  readonly configDir: string;
}

export interface WrittenSession {
  readonly sessionId: string;
  readonly file: string;
  readonly projectDirName: string;
  readonly projectDir: string;
}

export interface SessionWriteOptions {
  /** Folder below projects/ (default: Claude Code's encoding of the builder's cwd). */
  readonly projectDirName?: string;
  /** File modification time (default: one hour before the harness clock). */
  readonly modifiedAt?: Date;
}

/** History policy fake: grants are "workspace key + accounts"; every call is recorded. */
export class ScriptedHistoryPolicy implements Pick<HistoryPolicyService, 'isCrossAccountAllowed'> {
  readonly grants: Array<{ readonly key: string; readonly accountIds: readonly string[] }> = [];
  readonly calls: Array<{
    readonly key: string;
    readonly source: string;
    readonly target: string;
  }> = [];

  allow(key: string, ...accountIds: string[]): void {
    this.grants.push({ key, accountIds });
  }

  revokeAll(): void {
    this.grants.length = 0;
  }

  async isCrossAccountAllowed(
    workspace: WorkspaceRef,
    sourceAccountId: string,
    targetAccountId: string,
  ): Promise<boolean> {
    this.calls.push({ key: workspace.key, source: sourceAccountId, target: targetAccountId });
    return (
      sourceAccountId !== targetAccountId &&
      this.grants.some(
        (grant) =>
          grant.key === workspace.key &&
          grant.accountIds.includes(sourceAccountId) &&
          grant.accountIds.includes(targetAccountId),
      )
    );
  }
}

export interface AccountOptions {
  readonly label: string;
  readonly orgId?: string;
  readonly outcome?: VerificationOutcome;
  /** Create the folder (default true). */
  readonly createFolder?: boolean;
  readonly folderName?: string;
}

export interface HarnessOptions {
  readonly accounts?: readonly AccountOptions[];
  readonly trusted?: boolean;
}

export class SessionHarness {
  readonly clock: FakeClock = fixedClock(T0);
  readonly ids: IdGenerator = sequentialIds(1001);
  readonly sink = new MemoryLogSink(5000);
  readonly logger: Logger;
  readonly fs: FaultyFileSystem = new FaultyFileSystem(new NodeFileSystem());
  readonly platform: PlatformAdapter;
  readonly registry: MemoryRegistryStore;
  readonly settingsPort = new FakeSettingsPort();
  readonly settings: ConfigurationExtensionSettings;
  /** The services apply the host's path rules, so the fake CLI path is absolute for the host. */
  readonly runtime = new FakeClaudeRuntime(installation(undefined, HOST_CLAUDE_EXECUTABLE));
  readonly terminal = new FakeTerminalPort();
  readonly history = new ScriptedHistoryPolicy();
  readonly accountService: RegistryAccountService;
  readonly layout: ClaudeLayoutService;
  readonly reader: BoundedTranscriptReader;
  readonly launchSpecs: DefaultLaunchSpecBuilder;
  readonly quarantine: Quarantine;
  readonly backup: FileBackupService;
  readonly transactions: JournalTransactionManager;
  readonly trust: TrustGuard;
  readonly catalog: FileSessionCatalog;
  readonly importService: DefaultSessionImportService;
  readonly resume: DefaultResumeService;
  readonly accounts: readonly TestAccount[];
  readonly dataRoot: string;
  readonly home: string;
  /** Folders of the simulated window's workspace (absolute). */
  workspaceFolders: string[] = [];
  /** Window workspace reported to the import service (undefined: not wired). */
  currentWorkspace: WorkspaceRef | undefined;
  trusted: boolean;

  private constructor(
    readonly root: string,
    private readonly tmp: TempDir,
    accounts: readonly TestAccount[],
    records: readonly AccountRecord[],
    options: HarnessOptions,
  ) {
    this.home = path.join(root, 'home');
    this.dataRoot = path.join(root, 'awm-data');
    this.accounts = accounts;
    this.trusted = options.trusted ?? true;
    this.logger = createLogger(this.sink, { homeDir: this.home });
    this.platform = testPlatform(toPlatformId(process.platform), this.home);
    this.registry = new MemoryRegistryStore({ accounts: records }, this.clock);
    this.settings = new ConfigurationExtensionSettings(this.settingsPort);
    this.accountService = new RegistryAccountService({
      registry: this.registry,
      fs: this.fs,
      platform: this.platform,
      settings: this.settings,
      settingsPort: this.settingsPort,
      runtime: this.runtime,
      authStatus: new ScriptedAuthStatusRunner(),
      hostEnv: {},
      neutralCwd: path.join(this.dataRoot, 'probe'),
      clock: this.clock,
      ids: this.ids,
      logger: this.logger,
    });
    this.layout = new ClaudeLayoutService({
      fs: this.fs,
      platform: this.platform,
      logger: this.logger,
    });
    this.reader = new BoundedTranscriptReader({ fs: this.fs, logger: this.logger });
    this.launchSpecs = new DefaultLaunchSpecBuilder({
      hostEnv: {},
      platform: this.platform,
      settings: () => ({ skipIdeAutoInstall: false }),
      configDirPath: (account) => this.layout.configDirPath(account),
    });
    this.quarantine = new Quarantine({
      fs: this.fs,
      clock: this.clock,
      ids: this.ids,
      dataRoot: this.dataRoot,
      logger: this.logger,
    });
    this.backup = new FileBackupService({
      fs: this.fs,
      clock: this.clock,
      ids: this.ids,
      dataRoot: this.dataRoot,
      logger: this.logger,
      quarantine: this.quarantine,
    });
    this.transactions = new JournalTransactionManager({
      fs: this.fs,
      clock: this.clock,
      ids: this.ids,
      dataRoot: this.dataRoot,
      logger: this.logger,
      handlers: createBuiltInStepHandlers({
        fs: this.fs,
        quarantine: this.quarantine,
        logger: this.logger,
      }),
    });
    this.trust = new TrustGuard(() => this.trusted);
    this.catalog = new FileSessionCatalog({
      accounts: this.accountService,
      layout: this.layout,
      reader: this.reader,
      fs: this.fs,
      paths: this.platform.paths,
      settings: this.settings,
      clock: this.clock,
      logger: this.logger,
    });
    this.importService = new DefaultSessionImportService({
      accounts: this.accountService,
      history: this.history,
      layout: this.layout,
      reader: this.reader,
      fs: this.fs,
      paths: this.platform.paths,
      runtime: this.runtime,
      launchSpecs: this.launchSpecs,
      terminal: this.terminal,
      backup: this.backup,
      transactions: this.transactions,
      registry: this.registry,
      trust: this.trust,
      clock: this.clock,
      ids: this.ids,
      logger: this.logger,
      workspaceFolders: () => this.workspaceFolders,
      currentWorkspace: async () => this.currentWorkspace,
      quarantineRoot: this.quarantine.rootPath,
    });
    this.resume = new DefaultResumeService({
      accounts: this.accountService,
      runtime: this.runtime,
      launchSpecs: this.launchSpecs,
      importService: this.importService,
      fs: this.fs,
      clock: this.clock,
      workspaceFolders: () => this.workspaceFolders,
    });
  }

  /** Two accounts ("Client A" in ORG_A, "Client B" in ORG_B) unless `options.accounts` says otherwise. */
  static async create(options: HarnessOptions = {}): Promise<SessionHarness> {
    const tmp = await createTempDir('awm-sessions-');
    const root = (await realpath(tmp.path)).normalize('NFC');
    const specs = options.accounts ?? [
      { label: 'Client A', orgId: ORG_A },
      { label: 'Client B', orgId: ORG_B },
    ];
    const accounts: TestAccount[] = [];
    const records: AccountRecord[] = [];
    for (const [index, spec] of specs.entries()) {
      const id = testUuid(index + 1, 'acc0000a');
      const configDir = path.join(
        root,
        'home',
        '.claude-clients',
        spec.folderName ?? `client-${index + 1}`,
      );
      if (spec.createFolder ?? true) await mkdir(configDir, { recursive: true });
      accounts.push({ id, label: spec.label, configDir });
      records.push(accountRecord(id, spec, configDir));
    }
    await mkdir(path.join(root, 'home'), { recursive: true });
    return new SessionHarness(root, tmp, accounts, records, options);
  }

  get a(): TestAccount {
    return this.account(0);
  }

  get b(): TestAccount {
    return this.account(1);
  }

  account(index: number): TestAccount {
    const account = this.accounts[index];
    if (account === undefined) throw new Error(`no test account #${index}`);
    return account;
  }

  async cleanup(): Promise<void> {
    await this.tmp.cleanup();
  }

  /** Creates a workspace folder below <root>/work and returns its canonical path. */
  async folder(...segments: string[]): Promise<string> {
    const folder = path.join(this.root, 'work', ...segments);
    await mkdir(folder, { recursive: true });
    return (await realpath(folder)).normalize('NFC');
  }

  /** Opens `folders` as this window's workspace. */
  open(...folders: string[]): void {
    this.workspaceFolders = folders;
  }

  /** Registry key of a folder workspace (as the history policy keys grants). */
  folderKey(folder: string): Promise<string> {
    return workspaceKeyOf('folder', folder, this.platform.paths);
  }

  /** Grants cross-account visibility/import for the folder workspace `folder`. */
  async share(folder: string, ...accounts: TestAccount[]): Promise<void> {
    this.history.allow(await this.folderKey(folder), ...accounts.map((account) => account.id));
  }

  /** A typical synthetic session of `cwd` (prompt, reply, AI title, last prompt, owner record). */
  typical(n: number, cwd: string, defaults: { gitBranch?: string } = {}): TranscriptBuilder {
    return typicalSession(testUuid(n), { cwd, ...defaults });
  }

  /** Writes a transcript into `<account>/projects/<folder>/` and sets its modification time. */
  async write(
    account: TestAccount,
    builder: TranscriptBuilder | { readonly sessionId: string; readonly text: string | Buffer },
    options: SessionWriteOptions = {},
  ): Promise<WrittenSession> {
    const projectDirName =
      options.projectDirName ??
      (builder instanceof TranscriptBuilder
        ? encodeProjectDirName(builder.defaults.cwd ?? '/work/app')
        : undefined);
    if (projectDirName === undefined) throw new Error('raw transcripts need a projectDirName');
    const file = await writeTranscript(account.configDir, projectDirName, builder);
    await this.touch(file, options.modifiedAt ?? this.minutesAgo(60));
    return {
      sessionId: builder.sessionId,
      file,
      projectDirName,
      projectDir: path.dirname(file),
    };
  }

  async touch(file: string, time: Date): Promise<void> {
    await utimes(file, time, time);
  }

  minutesAgo(minutes: number): Date {
    return new Date(this.clock.now().getTime() - minutes * MINUTE_MS);
  }

  projectsDir(account: TestAccount): string {
    return path.join(account.configDir, 'projects');
  }

  /** The catalog's summary of one written session (fails when it is not listed). */
  async summaryOf(written: WrittenSession, account?: TestAccount) {
    const result = await this.catalog.list({
      workspaceFolders: this.workspaceFolders,
      accountIds: account === undefined ? this.accounts.map((a) => a.id) : [account.id],
    });
    const summary = result.sessions.find((session) => session.location.filePath === written.file);
    if (summary === undefined) throw new Error('session is not listed');
    return summary;
  }

  logText(): string {
    return this.sink.lines.map((entry) => `${entry.level} ${entry.line}`).join('\n');
  }

  /** Removes a path inside the temp root (test setup only). */
  async remove(target: string): Promise<void> {
    if (!target.startsWith(this.root)) throw new Error('refusing to remove outside the temp root');
    await rm(target, { recursive: true, force: true });
  }
}

function accountRecord(id: string, spec: AccountOptions, configDir: string): AccountRecord {
  const identity: AccountIdentity | undefined =
    spec.orgId === undefined ? undefined : { orgId: spec.orgId };
  return {
    id,
    label: spec.label,
    configDir: { kind: 'custom', path: configDir },
    rememberIdentity: true,
    managedDirectory: true,
    lastVerification: {
      at: T0,
      outcome: spec.outcome ?? 'authenticated',
      ...(identity === undefined ? {} : { identity }),
    },
    createdAt: T0,
    updatedAt: T0,
  };
}
