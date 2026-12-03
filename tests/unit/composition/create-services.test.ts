/**
 * createAppServices() with the vscode fake, a home folder under os.tmpdir() and a process runner that only
 * records what it is asked to start: nothing outside the temp folder is touched and no process runs.
 */
import { chmod, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { terminalColorId, VERSION_PROBE_ARGS } from '../../../src/adapters/claude/cli';
import { encodeProjectDirName } from '../../../src/adapters/claude/storage';
import { toPlatformId } from '../../../src/adapters/platforms';
import { bundledBinaryPath } from '../../../src/adapters/vscode';
import {
  CatalogRefreshingImports,
  createAppServices,
  DATA_ROOT_MODE,
  DiscoveryRuntime,
  manifestVersion,
  retentionPolicyFor,
  type AppComposition,
  type CompositionContext,
  type CompositionDeps,
} from '../../../src/composition';
import { isAwmError } from '../../../src/core/errors';
import { createLogger, MemoryLogSink } from '../../../src/core/logger';
import type {
  ProcessResult,
  ProcessRunner,
  ProcessSpec,
} from '../../../src/infrastructure/process';
import type { DiagnosticReport } from '../../../src/modules/diagnostics/types';
import { STEP_ACTIONS } from '../../../src/modules/recovery';
import { SESSION_STEP_ACTIONS } from '../../../src/modules/sessions';
import { DefaultWindowAccountService, PANEL_BASELINE_KEY } from '../../../src/modules/switching';
import { testUuid, typicalSession, writeTranscript } from '../../fixtures/transcripts/builder';
import { createTempDir, sequentialIds, type TempDir } from '../../support/fakes';
import { createFakeExtensionContext, fake, type MarkdownString } from '../../support/vscode-fake';

/** Records every process it is asked to start and answers like a Claude Code 2.1.334 binary. */
class RecordingRunner implements ProcessRunner {
  readonly specs: ProcessSpec[] = [];

  async run(spec: ProcessSpec): Promise<ProcessResult> {
    this.specs.push(spec);
    return {
      exitCode: 0,
      signal: null,
      stdout: '2.1.334 (Claude Code)\n',
      stderr: '',
      timedOut: false,
      outputTruncated: false,
      durationMs: 1,
    };
  }
}

const PLATFORM = toPlatformId(process.platform);
const BACKUP_ID = '00000000-0000-4000-8000-00000000b001';

let tmp: TempDir;
let root: string;
let home: string;
let runner: RecordingRunner;
let sink: MemoryLogSink;
const opened: AppComposition[] = [];

beforeEach(async () => {
  fake.reset();
  tmp = await createTempDir('awm-composition-');
  root = await realpath(tmp.path);
  home = join(root, 'home');
  await mkdir(home);
  runner = new RecordingRunner();
  sink = new MemoryLogSink(5000);
});

afterEach(async () => {
  for (const composition of opened.splice(0)) {
    composition.disposables.dispose();
    await composition.services.windowAccount.settled();
  }
  await tmp.cleanup();
});

function fakeContext(): CompositionContext {
  return createFakeExtensionContext(join(root, 'storage')) as unknown as CompositionContext;
}

function compose(
  overrides: Partial<CompositionDeps> = {},
  context: CompositionContext = fakeContext(),
): AppComposition {
  const composition = createAppServices(context, {
    logger: createLogger(sink, { homeDir: home }),
    showLogs: () => undefined,
    homeDir: home,
    env: {},
    processRunner: runner,
    ids: sequentialIds(1),
    ...overrides,
  });
  opened.push(composition);
  return composition;
}

/** An executable file (content irrelevant: the recording runner never starts it). */
async function executableAt(path: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '');
  await chmod(path, 0o755);
  return path;
}

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('createAppServices', () => {
  it('builds every service under the given home folder without starting a process', async () => {
    const composition = compose();
    const { services } = composition;
    const dataRoot = join(home, '.agent-workspace-manager');
    expect(services.dataRoot).toBe(dataRoot);
    expect(services.quarantineRoot).toBe(join(dataRoot, 'quarantine'));
    expect(services.backup.rootPath).toBe(join(dataRoot, 'backups'));
    expect(composition.registry.filePath).toBe(join(dataRoot, 'registry.json'));
    expect(services.extensionVersion).toBe('0.1.0');
    expect(services.environment).toMatchObject({ uiKind: 'desktop', language: 'en' });
    expect(services.runtime).toBeInstanceOf(DiscoveryRuntime);
    expect(services.imports).toBeInstanceOf(CatalogRefreshingImports);

    await composition.prepare();
    const info = await stat(dataRoot);
    expect(info.isDirectory()).toBe(true);
    if (process.platform !== 'win32') expect(info.mode & 0o777).toBe(DATA_ROOT_MODE);

    await services.windowAccount.initialize();
    expect(services.windowAccount.state().phase).toBe('no-account');
    expect(runner.specs).toEqual([]);
  });

  it('publishes presence under the id of the window account and withdraws it on dispose', async () => {
    const composition = compose();
    const { services } = composition;
    await composition.prepare();
    const account = await services.accounts.add({ label: 'Client A', rememberIdentity: false });
    await services.accounts.setDefault(account.id);
    // Selecting the default account changes the window state, which publishes this window's record.
    await services.windowAccount.initialize();
    const windows = join(services.dataRoot, 'windows');
    await vi.waitFor(async () => expect(await readdir(windows)).toHaveLength(1));
    const [file = ''] = await readdir(windows);
    const record = JSON.parse(await readFile(join(windows, file), 'utf8')) as {
      windowId: string;
      selectedAccountId?: string;
    };
    expect(services.windowAccount).toBeInstanceOf(DefaultWindowAccountService);
    expect(record.windowId).toBe((services.windowAccount as DefaultWindowAccountService).windowId);
    expect(record.selectedAccountId).toBe(account.id);
    expect(file).toBe(`${record.windowId}.json`);

    composition.disposables.dispose();
    await services.windowAccount.settled();
    expect(await readdir(windows)).toEqual([]);
  });

  it('registers the built-in and the session-import step handlers before any recovery', () => {
    const { services } = compose();
    const noop = async (): Promise<void> => undefined;
    for (const action of [...Object.values(STEP_ACTIONS), ...Object.values(SESSION_STEP_ACTIONS)]) {
      const error = thrownBy(() =>
        services.transactions.registerHandler({ action, execute: noop, undo: noop }),
      );
      expect(isAwmError(error) ? error.details.reason : error, action).toBe('duplicate-handler');
    }
  });

  it('discovers the CLI only on request, with the bundled binary and the setting, in the probe folder', async () => {
    const extensionPath = join(root, 'extensions', 'anthropic.claude-code-2.1.334');
    const bundled = await executableAt(bundledBinaryPath(extensionPath, PLATFORM));
    fake.installExtension('anthropic.claude-code', '2.1.334', false, extensionPath);
    const composition = compose();
    const { services } = composition;
    await composition.prepare();
    await services.windowAccount.initialize();
    expect(runner.specs).toEqual([]);

    const installation = await services.runtime.current();
    const probeDir = join(services.dataRoot, 'probe');
    const probe = runner.specs.find((spec) => spec.executable === bundled);
    expect(probe).toMatchObject({ args: [...VERSION_PROBE_ARGS], cwd: probeDir });
    expect(probe?.env?.CLAUDE_CONFIG_DIR).toBe(probeDir);
    expect(installation.candidates).toContainEqual(
      expect.objectContaining({ path: bundled, source: 'official-extension' }),
    );

    // A changed executable setting is picked up by discovering again.
    const configured = await executableAt(
      join(root, 'bin', PLATFORM === 'win32' ? 'claude.exe' : 'claude'),
    );
    fake.setSetting('agentWorkspaceManager.claude.executablePath', { globalValue: configured });
    fake.fireConfigurationChange(['agentWorkspaceManager.claude.executablePath']);
    await vi.waitFor(() =>
      expect(runner.specs.some((spec) => spec.executable === configured)).toBe(true),
    );
    await vi.waitFor(async () =>
      expect((await services.runtime.current()).selected?.path).toBe(configured),
    );
  });

  it('protects the panel baseline and the backups of interrupted operations from retention', async () => {
    const context = fakeContext();
    await context.globalState.update(PANEL_BASELINE_KEY, BACKUP_ID);
    const composition = compose({}, context);
    expect(
      composition.retentionPolicy([{ backupId: 'journal-backup' }, {}, { backupId: BACKUP_ID }]),
    ).toEqual({
      maxAutomaticBackups: 20,
      maxAgeDays: 30,
      protectedBackupIds: [BACKUP_ID, 'journal-backup'],
    });
    fake.setSetting('agentWorkspaceManager.backup.maxAutomaticBackups', { globalValue: 5 });
    fake.setSetting('agentWorkspaceManager.backup.maxAgeDays', { globalValue: 7 });
    fake.fireConfigurationChange(['agentWorkspaceManager.backup']);
    expect(composition.retentionPolicy([])).toEqual({
      maxAutomaticBackups: 5,
      maxAgeDays: 7,
      protectedBackupIds: [BACKUP_ID],
    });
  });

  it('keeps protecting the backup of a failed rollback until the user resolves it (F8)', async () => {
    const composition = compose();
    const journalId = '00000000-0000-4000-8000-00000000c001';
    const backupId = '00000000-0000-4000-8000-00000000b002';
    const journals = join(home, '.agent-workspace-manager', 'journals');
    await mkdir(journals, { recursive: true });
    const at = new Date().toISOString();
    await writeFile(
      join(journals, `${journalId}.json`),
      JSON.stringify({
        schemaVersion: 1,
        id: journalId,
        operation: 'session.import',
        status: 'failed',
        createdAt: at,
        updatedAt: at,
        backupId,
        ownerPid: process.pid,
        steps: [],
      }),
    );
    const { transactions } = composition.services;
    const pending = await transactions.findIncomplete();
    expect(pending.map((journal) => journal.id)).toEqual([journalId]);
    expect(composition.retentionPolicy(pending).protectedBackupIds).toContain(backupId);

    await transactions.markResolved(journalId);
    const afterwards = await transactions.findIncomplete();
    expect(afterwards).toEqual([]);
    expect(composition.retentionPolicy(afterwards).protectedBackupIds).not.toContain(backupId);
  });

  it('applies the window account with the given terminal description and colours its terminals', async () => {
    const composition = compose({ describeTerminalEnvironment: (label) => `Konto ${label}` });
    const { services } = composition;
    await composition.prepare();
    const record = await services.accounts.add({
      label: 'Client A',
      color: 'green',
      rememberIdentity: false,
    });
    await services.accounts.setDefault(record.id);
    await services.windowAccount.initialize();

    const folder = record.configDir.kind === 'custom' ? record.configDir.path : '';
    expect(folder.startsWith(join(home, '.claude-clients'))).toBe(true);
    const collection = fake.state.envCollection;
    expect(collection.get('CLAUDE_CONFIG_DIR')?.value).toBe(folder);
    expect((collection.description as MarkdownString | undefined)?.value).toBe('Konto Client A');
    const executable = join(root, 'bin', 'claude');
    await vi.waitFor(() =>
      expect(
        services.launchSpecs.interactive(executable, record.configDir, 'Client A', root).colorId,
      ).toBe(terminalColorId('green')),
    );
    expect(runner.specs).toEqual([]);
  });

  it('hides the identities of the managed accounts in exported reports', async () => {
    const composition = compose();
    const { services } = composition;
    await composition.prepare();
    const record = await services.accounts.add({ label: 'Client A', rememberIdentity: true });
    await services.accounts.confirmIdentity(record.id, {
      email: 'ann@example.com',
      orgName: 'Acme Research',
    });
    const report: DiagnosticReport = {
      generatedAt: '2026-12-02T12:00:00.000Z',
      extensionVersion: services.extensionVersion,
      vscodeVersion: '1.94.0',
      platform: PLATFORM,
      checks: [
        {
          id: 'accounts.identity',
          category: 'accounts',
          severity: 'info',
          params: { organization: 'Acme Research' },
        },
      ],
    };
    const describeCheck = () => ({ title: 'Account identity' });
    await vi.waitFor(() =>
      expect(
        services.reportExporter.toMarkdown(report, { redact: true, describe: describeCheck }),
      ).not.toContain('Acme Research'),
    );
    expect(
      services.reportExporter.toMarkdown(report, { redact: false, describe: describeCheck }),
    ).toContain('Acme Research');
  });

  it('lists the conversations of the window folder, resumes one there and plans imports for it', async () => {
    const project = join(root, 'work', 'project');
    await mkdir(project, { recursive: true });
    fake.setWorkspaceFolders([project]);
    const configured = await executableAt(
      join(root, 'bin', PLATFORM === 'win32' ? 'claude.exe' : 'claude'),
    );
    fake.setSetting('agentWorkspaceManager.claude.executablePath', { globalValue: configured });
    const composition = compose();
    const { services } = composition;
    await composition.prepare();
    const owner = await services.accounts.add({ label: 'Client A', rememberIdentity: false });
    const other = await services.accounts.add({ label: 'Client B', rememberIdentity: false });
    const configDir = owner.configDir.kind === 'custom' ? owner.configDir.path : '';
    const sessionId = testUuid(7);
    // Recorded in a sub-folder that no longer exists: resume falls back to the window's folder.
    const recordedCwd = join(project, 'removed-subfolder');
    await writeTranscript(
      configDir,
      encodeProjectDirName(project),
      typicalSession(sessionId, { cwd: recordedCwd }),
    );

    const listing = await services.sessions.list({
      workspaceFolders: [project],
      accountIds: [owner.id],
      windowAccountId: owner.id,
    });
    const session = listing.sessions.find((entry) => entry.sessionId === sessionId);
    if (session === undefined) throw new Error('the conversation was not listed');

    const resume = await services.resume.planResume(session, owner.id);
    expect(resume.kind).toBe('same-account');
    if (resume.kind !== 'same-account') return;
    expect(resume.warnings).toContain('cwd-missing');
    expect(resume.spec).toMatchObject({ executable: configured, cwd: project });
    expect(resume.spec.args).toEqual(['--resume', sessionId]);

    // History is isolated by default: continuing in another account is planned, but blocked.
    const imported = await services.imports.plan(session, other.id, 'fork');
    expect(imported.blockers).toContain('policy-denies');
    expect(runner.specs.every((spec) => spec.args.join(' ') === '--version')).toBe(true);
  });

  it('logs a data root that cannot be created instead of failing', async () => {
    const blocked = join(root, 'not-a-folder');
    await writeFile(blocked, '');
    const composition = compose({ homeDir: blocked });
    await expect(composition.prepare()).resolves.toBeUndefined();
    expect(
      sink.lines.some(
        (entry) =>
          entry.level === 'error' && entry.line.includes('The data folder could not be created'),
      ),
    ).toBe(true);
  });

  it('reveals the logs through the given callback', () => {
    let shown = 0;
    const { services } = compose({
      showLogs: () => {
        shown++;
      },
    });
    services.showLogs();
    expect(shown).toBe(1);
  });

  it('refuses to build without an absolute home folder', () => {
    const error = thrownBy(() =>
      createAppServices(fakeContext(), {
        logger: createLogger(sink),
        showLogs: () => undefined,
        homeDir: 'relative/home',
        env: {},
        processRunner: runner,
      }),
    );
    expect(isAwmError(error) ? error.code : error).toBe('AWM-VAL-001');
    expect(runner.specs).toEqual([]);
  });
});

describe('retentionPolicyFor', () => {
  it('protects every listed backup once', () => {
    expect(
      retentionPolicyFor(
        { maxAutomaticBackups: 3, backupMaxAgeDays: 0 },
        ['panel-baseline', 'panel-last'],
        [{ backupId: 'panel-last' }, { backupId: 'import' }, {}],
      ),
    ).toEqual({
      maxAutomaticBackups: 3,
      maxAgeDays: 0,
      protectedBackupIds: ['panel-baseline', 'panel-last', 'import'],
    });
  });
});

describe('manifestVersion', () => {
  it('reads the version of the extension manifest', () => {
    expect(manifestVersion({ version: ' 1.2.3 ' })).toBe('1.2.3');
    expect(manifestVersion({ version: 3 })).toBe('unknown');
    expect(manifestVersion({ version: '' })).toBe('unknown');
    expect(manifestVersion(undefined)).toBe('unknown');
  });
});
