/**
 * The diagnostics center end to end on the real file system: a fake home tree inside a fresh directory
 * under os.tmpdir() (removed afterwards) with real account folders, a bound workspace, backups, an
 * interrupted journal, shell start-up files and a linked project folder. The real account, binding,
 * backup, journal and layout modules are wired as in the extension; the CLI is the shared runtime stub
 * (ScriptedAuthStatusRunner answers `auth status`), and one scenario runs the real runtime against the
 * FAKE Claude CLI (tests/fixtures/fake-claude). The real `claude` binary is never run and no real
 * account folder is read.
 */
import { chmod, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CachedClaudeRuntime } from '../../../../src/adapters/claude/cli';
import { ClaudeLayoutService } from '../../../../src/adapters/claude/storage';
import type { ClaudeRuntime } from '../../../../src/adapters/claude/types';
import { createPlatformAdapter, type PlatformAdapter } from '../../../../src/adapters/platforms';
import { createLogger, MemoryLogSink, type Logger } from '../../../../src/core/logger';
import type { WorkspaceDescriptor } from '../../../../src/domain/workspace';
import { NodeFileSystem } from '../../../../src/infrastructure/fs';
import { NodeProcessRunner } from '../../../../src/infrastructure/process';
import { RegistryAccountService } from '../../../../src/modules/accounts';
import { FileBackupService } from '../../../../src/modules/backup';
import {
  DefaultDiagnosticsService,
  MarkdownJsonReportExporter,
  type DiagnosticCheck,
  type DiagnosticReport,
} from '../../../../src/modules/diagnostics';
import type { HistoryPolicyService } from '../../../../src/modules/history/types';
import { JournalTransactionManager } from '../../../../src/modules/recovery';
import { ConfigurationExtensionSettings } from '../../../../src/modules/settings/extension-settings';
import {
  FileGitFingerprintReader,
  RegistryWorkspaceBindingService,
} from '../../../../src/modules/workspaces';
import { OFFICIAL_SETTINGS } from '../../../../src/shared/ids';
import { createLauncher, testHostEnv } from '../../../fixtures/fake-claude/harness';
import {
  createTempDir,
  environmentInfo,
  FakeClaudeRuntime,
  FakeExtensionHostEnvironment,
  FakeOfficialExtensionPort,
  FakeSettingsPort,
  FakeWorkspacePort,
  fixedClock,
  installation,
  MemoryPresenceStore,
  MemoryRegistryStore,
  ScriptedAuthStatusRunner,
  sequentialIds,
  type TempDir,
} from '../../../support/fakes';

const isWindows = process.platform === 'win32';
const T0 = '2026-12-02T12:00:00.000Z';
const EMAIL = 'jane.doe@example.com';
const ORG = 'Acme Corp';
const API_KEY = 'sk-ant-api03-integration-secret-value-0123456789'; // secret-scan:allow (synthetic key proving env values never reach reports)
const EXECUTABLE_SETTING = 'agentWorkspaceManager.claude.executablePath';

let tmp: TempDir;
let home: string;

beforeEach(async () => {
  tmp = await createTempDir('awm-diagnostics-it-');
  // The account module stores realpaths; resolving the temp folder keeps "~" display paths stable.
  home = path.join(await realpath(tmp.path), 'home');
  await mkdir(home);
});

afterEach(async () => {
  await tmp.cleanup();
});

interface World {
  readonly platform: PlatformAdapter;
  readonly fs: NodeFileSystem;
  readonly sink: MemoryLogSink;
  readonly logger: Logger;
  readonly registry: MemoryRegistryStore;
  readonly settingsPort: FakeSettingsPort;
  readonly settings: ConfigurationExtensionSettings;
  readonly authStatus: ScriptedAuthStatusRunner;
  readonly accounts: RegistryAccountService;
  readonly bindings: RegistryWorkspaceBindingService;
  readonly backup: FileBackupService;
  readonly transactions: JournalTransactionManager;
  readonly layout: ClaudeLayoutService;
  readonly workspace: FakeWorkspacePort;
  service(runtime?: Pick<ClaudeRuntime, 'refresh' | 'capabilities'>): DefaultDiagnosticsService;
}

function inHome(...parts: string[]): string {
  return path.join(home, ...parts);
}

function display(...parts: string[]): string {
  return ['~', ...parts].join(path.sep);
}

/** History policy double: isolated, retention read through the real layout (allow-listed key only). */
function historyPolicy(accounts: RegistryAccountService, layout: ClaudeLayoutService) {
  const history: Pick<HistoryPolicyService, 'policyFor' | 'retention'> = {
    policyFor: () => Promise.resolve({ mode: 'isolated' }),
    retention: (accountIds) =>
      Promise.all(
        accountIds.map(async (accountId) => {
          const days = await layout.readCleanupPeriodDays(
            (await accounts.get(accountId)).configDirPath,
          );
          return days === undefined
            ? { accountId, assumedDefault: true, warning: 'short' as const }
            : { accountId, cleanupPeriodDays: days, assumedDefault: false };
        }),
      ),
  };
  return history;
}

function createWorld(hostEnv: Record<string, string | undefined> = {}): World {
  const platform = createPlatformAdapter({ homeDir: home, env: {} });
  const fs = new NodeFileSystem();
  const clock = fixedClock(T0);
  const sink = new MemoryLogSink(5000);
  const logger = createLogger(sink, { homeDir: home });
  const registry = new MemoryRegistryStore(undefined, clock);
  const settingsPort = new FakeSettingsPort();
  const settings = new ConfigurationExtensionSettings(settingsPort);
  const stubRuntime = new FakeClaudeRuntime(
    installation('2.1.334', inHome('.local', 'bin', 'claude')),
  );
  const authStatus = new ScriptedAuthStatusRunner();
  const dataRoot = platform.dataRoot();
  const accounts = new RegistryAccountService({
    registry,
    fs,
    platform,
    settings,
    settingsPort,
    runtime: stubRuntime,
    authStatus,
    hostEnv: {},
    neutralCwd: path.join(dataRoot, 'probe'),
    clock,
    ids: sequentialIds(1),
    logger,
  });
  const bindings = new RegistryWorkspaceBindingService({
    registry,
    presence: new MemoryPresenceStore(),
    fs,
    paths: platform.paths,
    git: new FileGitFingerprintReader({ fs, paths: platform.paths }),
    clock,
    ids: sequentialIds(100),
    logger,
  });
  const backup = new FileBackupService({ fs, clock, ids: sequentialIds(200), dataRoot, logger });
  const transactions = new JournalTransactionManager({
    fs,
    clock,
    ids: sequentialIds(300),
    dataRoot,
    logger,
    pid: 4242,
    isPidAlive: () => false,
  });
  const layout = new ClaudeLayoutService({ fs, platform, logger });
  const workspace = new FakeWorkspacePort();
  const official = new FakeOfficialExtensionPort({
    version: '2.1.334',
    bundledBinaryPath: path.join(tmp.path, 'ext', 'claude'),
  });
  const world: World = {
    platform,
    fs,
    sink,
    logger,
    registry,
    settingsPort,
    settings,
    authStatus,
    accounts,
    bindings,
    backup,
    transactions,
    layout,
    workspace,
    service: (runtime = stubRuntime) =>
      new DefaultDiagnosticsService({
        runtime,
        accounts,
        bindings,
        workspace,
        settingsPort,
        settings,
        official,
        environment: environmentInfo(),
        hostEnv: new FakeExtensionHostEnvironment(hostEnv),
        history: historyPolicy(accounts, layout),
        layout,
        backup,
        transactions,
        fs,
        platform,
        clock,
        extensionVersion: '0.1.0',
        logger,
      }),
  };
  return world;
}

function find(report: DiagnosticReport, id: string): DiagnosticCheck[] {
  return report.checks.filter((check) => check.id === id);
}

function one(report: DiagnosticReport, id: string, account?: string): DiagnosticCheck {
  const matches = find(report, id).filter(
    (check) => account === undefined || check.params.account === account,
  );
  expect(matches, `${id} ${account ?? ''}`).toHaveLength(1);
  return matches[0] as DiagnosticCheck;
}

async function writeIncompleteJournal(dataRoot: string): Promise<string> {
  const id = '00000000-0000-4000-8000-000000000999';
  const journals = path.join(dataRoot, 'journals');
  await mkdir(journals, { recursive: true });
  const journal = {
    schemaVersion: 1,
    id,
    operation: 'history.share',
    status: 'running',
    createdAt: T0,
    updatedAt: T0,
    ownerPid: 999_999,
    steps: [
      {
        index: 0,
        action: 'fs.mkdir',
        description: 'Create the target project folder',
        params: { path: inHome('somewhere') },
        status: 'done',
      },
    ],
  };
  await writeFile(path.join(journals, `${id}.json`), JSON.stringify(journal));
  return id;
}

/** A fake home with problems in every category. Returns the ids of the interesting objects. */
async function populate(world: World) {
  const clientA = await world.accounts.add({ label: 'Client A', rememberIdentity: true });
  const clientB = await world.accounts.add({ label: 'Client B', rememberIdentity: false });
  const arabicFolder = inHome('حسابات', 'عمل');
  await mkdir(arabicFolder, { recursive: true });
  const arabic = await world.accounts.import({
    label: 'Arabic',
    configDir: { kind: 'custom', path: arabicFolder },
    rememberIdentity: false,
  });
  const standard = await world.accounts.import({
    label: 'Default',
    configDir: { kind: 'default' },
    rememberIdentity: false,
  });
  const aPath = clientA.configDir.kind === 'custom' ? clientA.configDir.path : '';
  const bPath = clientB.configDir.kind === 'custom' ? clientB.configDir.path : '';
  if (!isWindows) await chmod(bPath, 0o755);
  await writeFile(path.join(aPath, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 365 }));
  world.authStatus.signedIn(aPath, { email: EMAIL, orgId: 'org-1', orgName: ORG });

  // Workspace bound to Client A; Client A's projects/ holds one linked project folder.
  const app = inHome('projects', 'app');
  await mkdir(app, { recursive: true });
  const descriptor: WorkspaceDescriptor = {
    kind: 'folder',
    folders: [app],
    name: 'app',
    trusted: true,
    hasNonFileFolders: false,
  };
  world.workspace.change(descriptor);
  await world.bindings.assign(descriptor, clientA.id);
  const store = inHome('shared-store');
  await mkdir(store);
  await mkdir(path.join(aPath, 'projects', '-real-project'), { recursive: true });
  await symlink(
    store,
    path.join(aPath, 'projects', '-linked-project'),
    isWindows ? 'junction' : 'dir',
  );

  // Two backups; the copy inside the first one is tampered with afterwards.
  const notes = inHome('notes.txt');
  await writeFile(notes, 'original');
  const tampered = await world.backup.create({
    kind: 'automatic',
    operation: 'settings.apply',
    description: 'before settings change',
    paths: [notes],
  });
  await world.backup.create({
    kind: 'manual',
    operation: 'manual',
    description: 'manual',
    paths: [notes],
  });
  const entry = tampered.files[0];
  if (entry === undefined) throw new Error('backup without files');
  await writeFile(
    path.join(world.backup.rootPath, tampered.id, 'files', ...entry.relativePath.split('/')),
    'changed',
  );
  const journalId = await writeIncompleteJournal(world.platform.dataRoot());

  // Shell start-up file and the official extension's panel setting.
  await writeFile(
    inHome('.zshrc'),
    'export PATH="$HOME/bin:$PATH"\nexport CLAUDE_CONFIG_DIR="$HOME/.claude-x"\n',
  );
  await writeFile(inHome('.bashrc'), '# export CLAUDE_CONFIG_DIR=old\n');
  world.settingsPort.set(OFFICIAL_SETTINGS.environmentVariables, {
    globalValue: [{ name: 'CLAUDE_CONFIG_DIR', value: '' }],
  });
  return { clientA, clientB, arabic, standard, aPath, tamperedId: tampered.id, journalId };
}

describe('diagnostics on a fake home', () => {
  it('reports every category with isolated, display-safe results', async () => {
    const world = createWorld({ ANTHROPIC_API_KEY: API_KEY, CLAUDE_CONFIG_DIR: 'relative/dir' });
    const ids = await populate(world);
    const service = world.service();
    const report = await service.run({ includeAccountVerification: true });

    expect(new Set(report.checks.map((check) => check.category))).toEqual(
      new Set([
        'installation',
        'compatibility',
        'environment',
        'accounts',
        'settings',
        'workspace',
        'history',
        'backups',
        'recovery',
      ]),
    );
    // Installation and the official extension (runtime stub).
    expect(one(report, 'cli.found')).toMatchObject({
      severity: 'ok',
      params: { version: '2.1.334' },
    });
    expect(one(report, 'cli.selected').params.path).toBe(display('.local', 'bin', 'claude'));
    expect(one(report, 'cli.version-skew').params).toMatchObject({
      skew: 'none',
      bundledSource: 'extension',
    });
    expect(one(report, 'official.panel-switch-supported').severity).toBe('ok');

    // Environment: names and classifications only.
    expect(one(report, 'env.credential-override')).toMatchObject({
      severity: 'warning',
      params: { variable: 'ANTHROPIC_API_KEY', kind: 'credential' },
      errorCode: 'AWM-AUTH-007',
    });
    expect(one(report, 'env.inherited-config-dir').params).toEqual({
      variable: 'CLAUDE_CONFIG_DIR',
      valid: false,
      problem: 'relative',
    });
    expect(one(report, 'shell.exports-config-dir')).toMatchObject({
      severity: 'warning',
      params: { file: display('.zshrc') },
    });

    // Accounts.
    expect(one(report, 'account.directory', 'Client A').severity).toBe('ok');
    expect(one(report, 'account.directory', 'Default')).toMatchObject({
      severity: 'info',
      params: { kind: 'default', exists: false, path: display('.claude') },
    });
    if (!isWindows) {
      expect(one(report, 'account.permissions', 'Client A').params.mode).toBe('700');
      expect(one(report, 'account.permissions', 'Client B')).toMatchObject({
        severity: 'warning',
        params: { mode: '755' },
        errorCode: 'AWM-PERM-003',
      });
      expect(find(report, 'account.permissions')).toHaveLength(2);
    }
    expect(one(report, 'account.path-risk', 'Arabic').params.risks).toContain('non-ascii');
    expect(one(report, 'account.last-verification', 'Client A').params.outcome).toBe('never');
    expect(one(report, 'account.verification', 'Client A')).toMatchObject({
      severity: 'ok',
      params: { outcome: 'authenticated', accountId: ids.clientA.id },
    });
    expect(one(report, 'account.verification', 'Client B')).toMatchObject({
      severity: 'warning',
      errorCode: 'AWM-AUTH-001',
    });
    expect(world.authStatus.calls.map((call) => call.account)).toHaveLength(4);
    expect(one(report, 'account.duplicate').severity).toBe('ok');

    // Settings, workspace, history, backups, recovery.
    expect(one(report, 'settings.panel-config-dir-invalid')).toMatchObject({
      severity: 'warning',
      params: { problem: 'empty' },
    });
    expect(one(report, 'workspace.binding')).toMatchObject({
      severity: 'ok',
      params: { status: 'bound', account: 'Client A' },
    });
    expect(one(report, 'workspace.path-collision-risk').params.folder).toBe(
      display('projects', 'app'),
    );
    expect(one(report, 'workspace.other-windows').params.count).toBe(0);
    expect(one(report, 'history.policy').params.mode).toBe('isolated');
    expect(one(report, 'history.retention', 'Client A')).toMatchObject({
      severity: 'ok',
      params: { days: 365 },
    });
    expect(one(report, 'history.retention', 'Client B').severity).toBe('warning');
    expect(one(report, 'history.link-anomalies')).toMatchObject({
      severity: 'warning',
      params: { account: 'Client A', accountSource: 'workspace-binding', scanned: 2, links: 1 },
    });
    expect(find(report, 'backups.integrity')).toEqual([
      {
        id: 'backups.integrity',
        category: 'backups',
        severity: 'error',
        params: { backupId: ids.tamperedId, manifestValid: true, missing: 0, mismatched: 1 },
        errorCode: 'AWM-BAK-002',
      },
      { id: 'backups.integrity', category: 'backups', severity: 'ok', params: { verified: 1 } },
    ]);
    expect(one(report, 'backups.count').params).toMatchObject({
      total: 2,
      automatic: 1,
      manual: 1,
    });
    expect(one(report, 'recovery.incomplete-transactions')).toMatchObject({
      severity: 'warning',
      params: { journalId: ids.journalId, operation: 'history.share', stepsDone: 1, steps: 1 },
      errorCode: 'AWM-TX-001',
      recovery: 'recoverOperations',
    });

    // The fresh verification was recorded by the account module (with consent for Client A).
    const stored = (await world.registry.read()).accounts.find((a) => a.id === ids.clientA.id);
    expect(stored?.lastVerification?.outcome).toBe('authenticated');

    // Nothing secret or personal in the report itself, the exports or the log.
    const raw = JSON.stringify(report);
    for (const secret of [API_KEY, 'relative/dir', EMAIL, ORG, '.claude-x']) {
      expect(raw).not.toContain(secret);
      expect(world.sink.lines.map((line) => line.line).join('\n')).not.toContain(secret);
    }
    expect(raw).not.toContain(home);
    const exporter = new MarkdownJsonReportExporter({
      homeDir: () => home,
      secrets: () => service.redactionSecrets(),
    });
    const markdown = exporter.toMarkdown(report, {
      redact: true,
      describe: (check) => ({ title: `${check.id} ${JSON.stringify(check.params)}` }),
    });
    const json = exporter.toJson(report, { redact: true });
    for (const text of [markdown, json]) {
      expect(text).not.toContain(API_KEY);
      expect(text).not.toContain(EMAIL);
      expect(text).not.toContain(home);
      expect(text).toContain('backups.integrity');
    }
  });

  it('runs no `auth status` and changes nothing without verification', async () => {
    const world = createWorld();
    const ids = await populate(world);
    const before = await readFile(path.join(ids.aPath, 'settings.json'), 'utf8');
    const revision = (await world.registry.read()).revision;
    const report = await world.service().run({ includeAccountVerification: false });
    expect(world.authStatus.calls).toEqual([]);
    expect(find(report, 'account.verification')).toEqual([]);
    expect((await world.registry.read()).revision).toBe(revision);
    expect(await readFile(path.join(ids.aPath, 'settings.json'), 'utf8')).toBe(before);
    expect(find(report, 'recovery.incomplete-transactions')).toHaveLength(1);
  });

  it('discovers the CLI for real (fake Claude CLI) and reports setting errors and version skew', async () => {
    const world = createWorld();
    const binDir = path.join(tmp.path, 'bin');
    await createLauncher(binDir, { version: '2.1.334' });
    const bundled = await createLauncher(path.join(tmp.path, 'ext'), { version: '2.1.330' });
    const hostEnv = testHostEnv(home);
    const runtime = new CachedClaudeRuntime({
      discoveryOptions: () => ({
        configuredPath: world.settings.current().claudeExecutablePath,
        officialExtensionBinary: bundled,
        env: { PATH: binDir },
      }),
      // Only the temp launchers: no well-known install location of this machine is probed.
      platform: { ...world.platform, claudeInstallCandidates: () => [] },
      runner: new NodeProcessRunner({ baseEnv: hostEnv }),
      fileSystem: world.fs,
      hostEnv,
      logger: world.logger,
    });
    const service = world.service(runtime);

    await world.settingsPort.update(EXECUTABLE_SETTING, inHome('missing', 'claude'), 'global');
    const broken = await service.run({ includeAccountVerification: false });
    expect(one(broken, 'cli.found')).toMatchObject({ severity: 'error', errorCode: 'AWM-CMP-001' });
    expect(one(broken, 'cli.setting-invalid')).toMatchObject({
      severity: 'error',
      params: { path: display('missing', 'claude') },
      recovery: 'openSettings',
    });

    await world.settingsPort.update(EXECUTABLE_SETTING, undefined, 'global');
    const fixed = await service.run({ includeAccountVerification: false });
    expect(one(fixed, 'cli.found')).toMatchObject({
      severity: 'ok',
      params: { source: 'path', version: '2.1.334' },
    });
    expect(find(fixed, 'cli.setting-invalid')).toEqual([]);
    expect(one(fixed, 'cli.version-support').params.status).toBe('supported');
    expect(one(fixed, 'cli.version-skew')).toMatchObject({
      severity: 'info',
      params: {
        selectedVersion: '2.1.334',
        bundledVersion: '2.1.330',
        bundledSource: 'probe',
        skew: 'patch',
      },
    });
    expect(one(fixed, 'cli.candidates').params).toMatchObject({ count: 2, usable: 2, failed: 0 });
    runtime.dispose();
  });
});
