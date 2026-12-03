/**
 * describeCheck against the REAL diagnostics module: every built-in check runs in a set of scenarios (the
 * diagnostics test harness: scripted file system, fakes, no disk, no process) so that each id emits each
 * kind of result it can produce, with exactly the params it really produces. Every result must get a
 * specific title and detail (never the generic "Check <id>" fallback, never "could not be completed" for
 * a real result) and no text may keep a placeholder or show "undefined". Checks that fail as a whole are
 * described as failures with their error message.
 */
import { describe, expect, it } from 'vitest';

import type { ClaudeExecutableCandidate } from '../../../../src/adapters/claude/types';
import { AwmError } from '../../../../src/core/errors';
import type { VerificationRecord } from '../../../../src/domain/account';
import {
  ALL_CHECKS,
  DIAGNOSTIC_CHECKS,
  DefaultDiagnosticsService,
  type CheckDefinition,
} from '../../../../src/modules/diagnostics';
import type { CheckSeverity, DiagnosticCheck } from '../../../../src/modules/diagnostics/types';
import { describeCheck } from '../../../../src/ui/messages/views';
import { ALL_CAPABILITIES, claudeVersion, environmentInfo } from '../../../support/fakes';
import {
  DEFAULT_SETTINGS,
  backupSummary,
  bindingRecord,
  createHarness,
  errnoError,
  grant,
  journal,
  uuid,
  verification,
  type DiagnosticsHarness,
} from '../../modules/diagnostics/support/diagnostics-harness';

const T_OLD = '2026-11-20T12:00:00.000Z';
const FAILED = 'The check could not be completed.';
const LEFTOVERS = /\{\d+\}|undefined|NaN|\[object Object\]/;

function candidate(
  path: string,
  source: ClaudeExecutableCandidate['source'],
  version: string | undefined,
  errorCode?: string,
): ClaudeExecutableCandidate {
  return {
    path,
    source,
    ...(version === undefined ? {} : { version: claudeVersion(version) }),
    ...(errorCode === undefined ? {} : { errorCode }),
  };
}

/** Folder workspace `folder` open in the window (the folder exists). */
function openFolder(h: DiagnosticsHarness, folder: string): void {
  h.fs.dir(h.lib.dirname(folder)).dir(folder);
  h.workspace.descriptor = {
    kind: 'folder',
    folders: [folder],
    trusted: true,
    hasNonFileFolders: false,
    name: h.lib.basename(folder),
  };
}

/** A custom account folder (managed, owner-only) with a fresh verification result. */
function account(
  h: DiagnosticsHarness,
  label: string,
  folder: string,
  verified: VerificationRecord = verification('authenticated'),
): string {
  h.fs.dir(h.lib.dirname(folder)).dir(folder, 0o700);
  const view = h.accounts.add({ label, path: folder, managed: true, lastVerification: verified });
  h.accounts.verifyResults.set(view.record.id, verified);
  return view.record.id;
}

// ------------------------------------------------------------------------------------------------
// Scenarios
// ------------------------------------------------------------------------------------------------

interface Scenario {
  readonly name: string;
  readonly platform?: 'linux' | 'win32';
  readonly setup: (h: DiagnosticsHarness) => void;
  /** Built-in checks replaced for this scenario (failures). */
  readonly checks?: (h: DiagnosticsHarness) => readonly CheckDefinition[];
  /** Check ids whose results in this scenario are failures of the check (or of one item). */
  readonly failures?: readonly string[];
}

/** Everything is fine: one result per check, each the "ok" kind. */
function healthy(h: DiagnosticsHarness): void {
  const configured = candidate('/opt/claude/bin/claude', 'setting', '2.1.334');
  h.runtime.installationValue = {
    selected: configured,
    candidates: [
      configured,
      candidate('/usr/local/bin/claude', 'path', '2.1.334'),
      candidate(h.inHome('.vscode', 'claude'), 'official-extension', '2.1.334'),
    ],
    selectionReason: 'setting',
  };
  h.settings.snapshot = { ...DEFAULT_SETTINGS, claudeExecutablePath: '/opt/claude/bin/claude' };
  const work = account(h, 'Work', h.inHome('.claude-clients', 'work'));
  h.fs.dir(h.inHome('.claude'));
  const personal = h.accounts.add({
    label: 'Personal',
    isDefault: true,
    lastVerification: verification('authenticated'),
  });
  h.accounts.verifyResults.set(personal.record.id, verification('authenticated'));
  const app = h.inHome('work', 'app');
  openFolder(h, app);
  h.bindings.bindFolder(app, work);
  h.fs.dir(h.inHome('.claude-clients', 'work', 'projects'));
  h.fs.dir(h.inHome('.claude-clients', 'work', 'projects', '-home-tester-work-app'));
  h.fs.file(h.inHome('.zshrc'), 'export PATH="$PATH:/opt/bin"\n');
  h.backup.summaries = [backupSummary(uuid(501), 'manual')];
  h.settingsPort.set('claudeCode.environmentVariables', {
    globalValue: [{ name: 'CLAUDE_CONFIG_DIR', value: h.inHome('.claude-clients', 'work') }],
  });
}

/** Most things are wrong at once. */
function problems(h: DiagnosticsHarness): void {
  const selected = candidate('/usr/local/bin/claude', 'path', '2.1.221');
  h.runtime.installationValue = {
    selected,
    candidates: [selected, candidate('/opt/old/claude', 'homebrew', undefined, 'AWM-PROC-003')],
    selectionReason: 'highest-version',
  };
  h.runtime.capabilitiesValue = { ...ALL_CAPABILITIES, safeAuthStatus: false };
  h.settings.snapshot = {
    ...DEFAULT_SETTINGS,
    claudeExecutablePath: '/opt/missing/claude',
    maxAutomaticBackups: 1,
  };
  h.official.change({
    version: '2.0.50',
    bundledBinaryPath: h.inHome('.vscode', 'extensions', 'claude'),
  });
  h.settingsPort.set('claudeCode.claudeProcessWrapper', { globalValue: '/usr/bin/wrapper' });
  h.settingsPort.set('claudeCode.environmentVariables', { globalValue: 'not a list' });
  h.settingsPort.set('terminal.integrated.env.linux', {
    globalValue: { CLAUDE_CONFIG_DIR: '/x' },
    workspaceValue: { CLAUDE_CONFIG_DIR: null },
  });
  Object.assign(h.hostEnv.vars, {
    ANTHROPIC_API_KEY: 'synthetic',
    CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_SECURESTORAGE_CONFIG_DIR: '',
    CLAUDE_CODE_PROJECT_DIR_NAME: 'fixed',
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
    CLAUDE_CONFIG_DIR: '~/claude',
  });
  h.fs.file(h.inHome('.bashrc'), 'export CLAUDE_CONFIG_DIR="$HOME/.claude-work"\n');
  // Accounts: a missing folder, a file instead of a folder, an unreadable folder, wide permissions,
  // two accounts on one folder, two signed in to one identity, a non-ASCII path.
  h.accounts.add({ label: 'Default', isDefault: true });
  h.accounts.add({
    label: 'Missing',
    path: h.inHome('.claude-clients', 'missing'),
    managed: true,
    lastVerification: verification('unauthenticated'),
  });
  h.fs.dir(h.inHome('.claude-clients')).file(h.inHome('.claude-clients', 'file'));
  h.accounts.add({
    label: 'File',
    path: h.inHome('.claude-clients', 'file'),
    managed: false,
    lastVerification: verification('unauthenticated', { at: T_OLD }),
  });
  h.fs.dir(h.inHome('.claude-clients', 'locked'));
  h.fs.fail(h.inHome('.claude-clients', 'locked'), errnoError('EACCES'));
  h.accounts.add({
    label: 'Locked',
    path: h.inHome('.claude-clients', 'locked'),
    lastVerification: verification('authenticated', { at: T_OLD }),
  });
  const wide = h.inHome('.claude-clients', 'wide');
  h.fs.dir(wide, 0o755);
  h.accounts.add({
    label: 'Wide',
    path: wide,
    managed: true,
    lastVerification: { ...verification('authenticated'), outcome: 'weird' } as never,
    identity: { email: 'same@example.com', orgId: 'org-1' },
  });
  h.accounts.add({
    label: 'Wide again',
    path: wide,
    managed: true,
    identity: { email: 'same@example.com', orgId: 'org-1' },
  });
  const arabic = h.inHome('.claude-clients', 'عميل');
  h.fs.dir(arabic);
  h.accounts.add({ label: 'Arabic', path: arabic, lastVerification: verification('mismatch') });
  // Workspace: a moved folder whose name shares the conversation folder of another assignment.
  const folder = h.inHome('work', 'my_app#2');
  openFolder(h, folder);
  const other = bindingRecord({ path: h.inHome('work', 'my-app-2'), id: uuid(902) });
  h.bindings.identity = {
    bindable: true,
    key: `folder:${folder}`,
    path: folder,
    kind: 'folder',
    displayName: 'my_app#2',
  };
  h.bindings.resolution = { status: 'possibly-moved', candidates: [other] };
  h.bindings.views = [
    { record: other, accountMissing: false, pathExists: false, isCurrent: false, otherWindows: 0 },
    {
      record: bindingRecord({ path: folder, id: uuid(903) }),
      accountMissing: false,
      pathExists: true,
      isCurrent: true,
      otherWindows: 2,
    },
  ];
  // History: per-project sharing; retention short, unreadable and default; links among projects.
  h.history.policy = { mode: 'per-project', grant: grant([uuid(1), uuid(2)], 'per-project') };
  h.history.retentionInfos = [
    { accountId: uuid(1), assumedDefault: true, warning: 'short' },
    { accountId: uuid(2), cleanupPeriodDays: 7, assumedDefault: false, warning: 'short' },
    { accountId: uuid(3), assumedDefault: true, warning: 'unreadable' },
  ];
  const projects = h.inHome('.claude', 'projects');
  h.fs.dir(h.inHome('.claude')).dir(projects).link(h.lib.join(projects, 'linked'));
  h.fs.dir(h.lib.join(projects, 'plain')).dir(h.lib.join(projects, 'locked'));
  h.fs.fail(h.lib.join(projects, 'locked'), errnoError('EACCES'));
  // Backups: damaged, unreadable manifest, an unfinished folder, one good; too many automatic ones.
  h.backup.summaries = [
    backupSummary(uuid(601)),
    backupSummary(uuid(602)),
    backupSummary(uuid(603), 'manual'),
  ];
  h.backup.verifyResults.set(uuid(601), {
    id: uuid(601),
    ok: false,
    missing: ['a'],
    mismatched: ['b', 'c'],
    manifestValid: true,
  });
  h.backup.verifyResults.set(uuid(602), {
    id: uuid(602),
    ok: false,
    missing: [],
    mismatched: [],
    manifestValid: false,
  });
  h.fs.dir(h.backup.rootPath).dir(h.lib.join(h.backup.rootPath, uuid(604)));
  h.backup.verifyResults.set(uuid(604), new AwmError('AWM-BAK-003'));
  // Interrupted operations: one running, one rolling back.
  h.transactions.incomplete = [
    journal(uuid(701), { operation: 'session.import' }),
    journal(uuid(702), { operation: 'custom.op', status: 'rolling-back' }),
  ];
}

const SCENARIOS: readonly Scenario[] = [
  { name: 'healthy', setup: healthy },
  { name: 'problems', setup: problems },
  {
    name: 'newer CLI, inherited folder, nothing configured',
    setup: (h) => {
      const selected = candidate('/usr/local/bin/claude', 'native-installer', '2.1.400');
      h.runtime.installationValue = {
        selected,
        candidates: [selected, candidate('/opt/bundled', 'official-extension', '2.1.334')],
        selectionReason: 'highest-version',
      };
      h.official.change({ version: '2.1.400' });
      h.settingsPort.set('claudeCode.claudeProcessWrapper', {
        workspaceFolderValues: [{ folder: '/w', value: '/x' }],
      });
      Object.assign(h.hostEnv.vars, {
        CLAUDE_CONFIG_DIR: '/srv/claude',
        CLAUDE_SECURESTORAGE_CONFIG_DIR: '/srv/secure',
      });
      h.fs.file(h.inHome('.profile'), 'x'.repeat(300 * 1024));
      const id = account(h, 'Solo', h.inHome('solo'), verification('expired'));
      const app = h.inHome('work', 'app');
      openFolder(h, app);
      h.bindings.bindFolder(app, id);
      h.history.policy = { mode: 'global', grant: grant([id, uuid(9)], 'global') };
    },
  },
  {
    name: 'no CLI, extension version unknown, empty window',
    setup: (h) => {
      h.runtime.installationValue = { candidates: [], selectionReason: 'none' };
      h.official.change({ version: 'not-a-version' });
      h.settingsPort.set('claudeCode.environmentVariables', {
        globalValue: [
          { name: 'CLAUDE_CONFIG_DIR', value: 'relative/dir' },
          { name: 'CLAUDE_CONFIG_DIR', value: '' },
        ],
      });
      account(h, 'Unverified', h.inHome('unverified'));
      h.accounts.add({ label: 'Default', isDefault: true });
    },
  },
  {
    name: 'unusable executables, extension missing, web window',
    setup: (h) => {
      const setting = candidate('/opt/claude', 'setting', undefined, 'AWM-CMP-002');
      h.runtime.installationValue = {
        candidates: [setting, candidate('/usr/bin/claude', 'system', undefined, 'AWM-PROC-002')],
        selectionReason: 'none',
      };
      h.settings.snapshot = { ...DEFAULT_SETTINGS, claudeExecutablePath: '/opt/claude' };
      h.official.change({ installed: false, version: undefined });
      h.deps = { ...h.deps, environment: environmentInfo({ uiKind: 'web' }) };
      h.bindings.resolution = { status: 'unbound' };
    },
  },
  {
    name: 'selected without a version, remote window, account unavailable',
    setup: (h) => {
      const selected = candidate('/usr/bin/claude', 'legacy-local', undefined);
      h.runtime.installationValue = {
        selected,
        candidates: [selected],
        selectionReason: 'highest-version',
      };
      h.deps = { ...h.deps, environment: environmentInfo({ remoteName: 'ssh-remote' }) };
      h.bindings.resolution = {
        status: 'account-unavailable',
        binding: bindingRecord({ path: '/w' }),
      };
    },
  },
  {
    name: 'fork editor, worktree binding, linked projects folder',
    setup: (h) => {
      h.deps = { ...h.deps, environment: environmentInfo({ appName: 'Cursor' }) };
      const id = account(h, 'Tree', h.inHome('tree'));
      const app = h.inHome('work', 'app-feature');
      openFolder(h, app);
      const binding = h.bindings.bindFolder(app, id);
      h.bindings.resolution = { status: 'bound', binding, via: 'worktree' };
      h.fs.link(h.inHome('tree', 'projects'));
    },
  },
  {
    name: 'virtual folders, projects entry is a file, untitled workspace',
    setup: (h) => {
      h.workspace.descriptor = { ...h.workspace.descriptor, hasNonFileFolders: true };
      h.bindings.resolution = { status: 'not-bindable', reason: 'untitled-multi-root' };
      account(h, 'Plain', h.inHome('plain'));
      h.accounts.views[0] = { ...h.accounts.views[0]!, isDefault: true };
      h.fs.file(h.inHome('plain', 'projects'));
    },
  },
  {
    name: 'non-file workspace that cannot be bound',
    setup: (h) => {
      h.bindings.resolution = { status: 'not-bindable', reason: 'non-file' };
    },
  },
  {
    name: 'fresh verification results',
    setup: (h) => {
      const outcomes: Array<VerificationRecord['outcome']> = [
        'unauthenticated',
        'expired',
        'mismatch',
        'unsupported-auth',
        'env-override',
        'missing-directory',
        'error',
      ];
      for (const [index, outcome] of outcomes.entries()) {
        account(h, `Account ${outcome}`, h.inHome(`account-${index}`), verification(outcome));
      }
      const odd = account(h, 'Odd', h.inHome('odd'));
      h.accounts.verifyResults.set(odd, {
        ...verification('authenticated'),
        outcome: 'odd',
      } as never);
    },
  },
  {
    name: 'Windows account paths',
    platform: 'win32',
    setup: (h) => {
      h.runtime.capabilitiesValue = { ...ALL_CAPABILITIES, rtlPathsSafeOnWindows: false };
      account(h, 'OneDrive', h.inHome('OneDrive', 'claude'));
      account(h, 'Arabic', h.inHome('عميل'));
      h.accounts.add({ label: 'Share', path: '\\\\server\\share\\claude' });
      h.fs.dir('\\\\server\\share\\claude');
      for (const view of h.accounts.views) {
        h.accounts.verifyResults.set(view.record.id, verification('authenticated'));
      }
    },
  },
  {
    name: 'item failures',
    setup: (h) => {
      const id = account(h, 'Broken', h.inHome('broken'));
      h.fs.fail(h.inHome('broken'), errnoError('EIO'));
      h.accounts.verifyResults.set(id, new AwmError('AWM-PROC-002'));
      const app = h.inHome('work', 'app');
      openFolder(h, app);
      h.bindings.bindFolder(app, id);
      h.bindings.listError = new AwmError('AWM-FS-002');
      h.backup.summaries = [backupSummary(uuid(605))];
      h.backup.verifyResults.set(
        uuid(605),
        new AwmError('AWM-FS-002', { details: { errno: 'EIO' } }),
      );
    },
    failures: [
      'account.permissions',
      'account.verification',
      'workspace.other-windows',
      'backups.integrity',
    ],
  },
  {
    name: 'every check fails as a whole',
    setup: healthy,
    checks: () =>
      ALL_CHECKS.map((definition) => ({
        id: definition.id,
        category: definition.category,
        run: () => {
          throw new AwmError('AWM-FS-002', { details: { errno: 'EIO', reason: 'synthetic' } });
        },
      })),
    failures: DIAGNOSTIC_CHECKS.map((entry) => entry.id),
  },
];

interface Observed {
  readonly scenario: Scenario;
  readonly check: DiagnosticCheck;
}

async function runScenario(scenario: Scenario): Promise<readonly Observed[]> {
  const h = createHarness({ platform: scenario.platform ?? 'linux' });
  scenario.setup(h);
  const service = new DefaultDiagnosticsService(h.deps, scenario.checks?.(h) ?? ALL_CHECKS);
  const report = await service.run({ includeAccountVerification: true });
  return report.checks.map((check) => ({ scenario, check }));
}

async function observeAll(): Promise<readonly Observed[]> {
  return (await Promise.all(SCENARIOS.map(runScenario))).flat();
}

function isFailureOf(observed: Observed): boolean {
  return (
    observed.check.severity === 'error' &&
    (observed.scenario.failures ?? []).includes(observed.check.id) &&
    describeCheck(observed.check).detail?.startsWith(FAILED) === true
  );
}

/** Kinds of results each check must have produced at least once across the scenarios. */
const EXPECTED_RESULTS: ReadonlyArray<
  readonly [id: string, severity: CheckSeverity, params?: DiagnosticCheck['params']]
> = [
  ['cli.found', 'ok', { version: '2.1.334' }],
  ['cli.found', 'ok', { version: 'unknown' }],
  ['cli.found', 'error', { candidates: 0 }],
  ['cli.found', 'error', { candidates: 2 }],
  ['cli.selected', 'ok', { selection: 'setting' }],
  ['cli.selected', 'ok', { selection: 'highest-version' }],
  ['cli.version-support', 'ok', { status: 'supported' }],
  ['cli.version-support', 'info', { status: 'untested-newer' }],
  ['cli.version-support', 'error', { status: 'too-old' }],
  ['cli.setting-invalid', 'ok'],
  ['cli.setting-invalid', 'error', { reason: 'not-discovered' }],
  ['cli.setting-invalid', 'error', { path: '/opt/claude' }],
  ['cli.version-skew', 'ok', { skew: 'none' }],
  ['cli.version-skew', 'info', { skew: 'patch' }],
  ['cli.version-skew', 'warning', { skew: 'minor', bundledSource: 'extension' }],
  ['cli.candidates', 'ok'],
  ['cli.candidates', 'info', { count: 0 }],
  ['cli.candidates', 'info', { failed: 1 }],
  ['official.installed', 'ok', { versionStatus: 'supported' }],
  ['official.installed', 'ok', { versionStatus: 'too-old' }],
  ['official.installed', 'info', { versionStatus: 'untested-newer' }],
  ['official.installed', 'info', { versionStatus: 'unknown' }],
  ['official.installed', 'info', { installed: false }],
  ['official.panel-switch-supported', 'ok'],
  ['official.panel-switch-supported', 'warning', { version: '2.0.50' }],
  ['official.panel-switch-supported', 'warning', { version: undefined }],
  ['official.process-wrapper-set', 'ok'],
  ['official.process-wrapper-set', 'warning', { scopes: 'global' }],
  ['official.process-wrapper-set', 'info', { scopes: 'workspaceFolder' }],
  ['env.supported', 'ok'],
  ['env.supported', 'info', { reason: 'fork-untested' }],
  ['env.supported', 'warning', { reason: 'non-file-workspace' }],
  ['env.supported', 'error', { reason: 'web' }],
  ['env.supported', 'error', { reason: 'remote' }],
  ['env.inherited-config-dir', 'ok'],
  ['env.inherited-config-dir', 'warning', { valid: true }],
  ['env.inherited-config-dir', 'warning', { valid: false, problem: 'tilde' }],
  ['env.credential-override', 'ok', { count: 0 }],
  ['env.credential-override', 'warning', { kind: 'credential' }],
  ['env.credential-override', 'warning', { kind: 'provider' }],
  ['env.secure-storage-redirect', 'ok'],
  ['env.secure-storage-redirect', 'warning', { empty: true }],
  ['env.secure-storage-redirect', 'warning', { empty: false }],
  ['env.project-dir-override', 'ok'],
  ['env.project-dir-override', 'warning'],
  ['env.subprocess-scrub', 'ok'],
  ['env.subprocess-scrub', 'info'],
  ['shell.exports-config-dir', 'ok', { skipped: 0 }],
  ['shell.exports-config-dir', 'ok', { skipped: 1 }],
  ['shell.exports-config-dir', 'warning'],
  ['account.directory', 'ok'],
  ['account.directory', 'info', { exists: false }],
  ['account.directory', 'error', { account: 'Missing' }],
  ['account.directory', 'error', { account: 'File' }],
  ['account.directory', 'error', { account: 'Locked' }],
  ['account.permissions', 'ok'],
  ['account.permissions', 'warning', { mode: '755' }],
  ['account.last-verification', 'ok'],
  ['account.last-verification', 'info', { outcome: 'never' }],
  ['account.last-verification', 'info', { stale: true }],
  ['account.last-verification', 'warning', { outcome: 'unauthenticated' }],
  ['account.last-verification', 'warning', { outcome: 'unknown' }],
  ['account.last-verification', 'error', { outcome: 'mismatch' }],
  ['account.verification', 'ok', { outcome: 'authenticated' }],
  ['account.verification', 'warning', { outcome: 'expired' }],
  ['account.verification', 'error', { outcome: 'missing-directory' }],
  ['account.verification', 'warning', { outcome: 'unknown' }],
  ['account.verification', 'warning', { skipped: true }],
  ['account.duplicate', 'ok'],
  ['account.duplicate', 'warning', { reason: 'same-folder' }],
  ['account.duplicate', 'warning', { reason: 'same-identity' }],
  ['account.path-risk', 'ok'],
  ['account.path-risk', 'info', { risks: 'non-ascii' }],
  ['account.path-risk', 'warning', { risks: 'onedrive' }],
  ['account.path-risk', 'warning', { risks: 'unc' }],
  ['account.path-risk', 'warning', { risks: 'non-ascii,rtl-unsupported-cli' }],
  ['settings.panel-config-dir-invalid', 'ok', { configured: true }],
  ['settings.panel-config-dir-invalid', 'ok', { configured: false }],
  ['settings.panel-config-dir-invalid', 'warning', { problem: 'not-a-list' }],
  ['settings.panel-config-dir-invalid', 'warning', { problem: 'relative' }],
  ['settings.panel-config-dir-invalid', 'warning', { problem: 'empty' }],
  ['settings.terminal-env-config-dir', 'ok'],
  ['settings.terminal-env-config-dir', 'warning', { scopes: 'global,workspace' }],
  ['workspace.binding', 'ok', { via: 'exact' }],
  ['workspace.binding', 'ok', { via: 'worktree' }],
  ['workspace.binding', 'info', { status: 'unbound' }],
  ['workspace.binding', 'error', { status: 'account-unavailable' }],
  ['workspace.binding', 'warning', { status: 'possibly-moved' }],
  ['workspace.binding', 'info', { reason: 'empty-window' }],
  ['workspace.binding', 'info', { reason: 'untitled-multi-root' }],
  ['workspace.binding', 'info', { reason: 'non-file' }],
  ['workspace.path-collision-risk', 'ok', { sharedWith: 0 }],
  ['workspace.path-collision-risk', 'ok', { sharedWith: undefined }],
  ['workspace.path-collision-risk', 'warning', { sharedWith: 1 }],
  ['workspace.other-windows', 'ok', { count: 0 }],
  ['workspace.other-windows', 'info', { count: 2 }],
  ['history.policy', 'ok', { mode: 'isolated' }],
  ['history.policy', 'info', { mode: 'per-project' }],
  ['history.policy', 'warning', { mode: 'global' }],
  ['history.retention', 'ok', { days: 120 }],
  ['history.retention', 'warning', { days: 7 }],
  ['history.retention', 'warning', { assumedDefault: true }],
  ['history.retention', 'info', { warning: 'unreadable' }],
  ['history.link-anomalies', 'ok', { scanned: 1 }],
  ['history.link-anomalies', 'ok', { scanned: 0 }],
  ['history.link-anomalies', 'warning', { links: 1, unreadable: 1 }],
  ['history.link-anomalies', 'warning', { problem: 'projects-folder-is-link' }],
  ['history.link-anomalies', 'warning', { problem: 'projects-not-a-folder' }],
  ['backups.integrity', 'ok', { verified: 1 }],
  ['backups.integrity', 'ok', { verified: 0 }],
  ['backups.integrity', 'error', { manifestValid: true }],
  ['backups.integrity', 'error', { manifestValid: false }],
  ['backups.integrity', 'info', { state: 'incomplete' }],
  ['backups.count', 'ok', { total: 1 }],
  ['backups.count', 'ok', { total: 0 }],
  ['backups.count', 'info', { automatic: 2 }],
  ['recovery.incomplete-transactions', 'ok', { count: 0 }],
  ['recovery.incomplete-transactions', 'warning', { status: 'running' }],
  ['recovery.incomplete-transactions', 'warning', { status: 'rolling-back' }],
];

function matches(
  check: DiagnosticCheck,
  [id, severity, params]: (typeof EXPECTED_RESULTS)[number],
): boolean {
  return (
    check.id === id &&
    check.severity === severity &&
    Object.entries(params ?? {}).every(([name, value]) => check.params[name] === value)
  );
}

describe('describeCheck for every result of the diagnostics module', () => {
  it('covers every check id the module can emit', async () => {
    const observed = await observeAll();
    const ids = new Set(observed.filter((entry) => !isFailureOf(entry)).map((e) => e.check.id));
    expect([...ids].sort()).toEqual(DIAGNOSTIC_CHECKS.map((entry) => entry.id).sort());
  });

  it('produced every expected kind of result in the scenarios', async () => {
    const observed = await observeAll();
    const missing = EXPECTED_RESULTS.filter(
      (expected) =>
        !observed.some((entry) => !isFailureOf(entry) && matches(entry.check, expected)),
    );
    expect(missing).toEqual([]);
  });

  it('gives every real result a specific title and detail without leftovers', async () => {
    const problemsFound: string[] = [];
    for (const entry of await observeAll()) {
      const { check } = entry;
      const { title, detail } = describeCheck(check);
      const where = `${entry.scenario.name} / ${check.id} (${check.severity}) ${JSON.stringify(check.params)}`;
      if (title.startsWith('Check ')) problemsFound.push(`generic title: ${where}`);
      if (detail === undefined || detail.trim() === '') problemsFound.push(`no detail: ${where}`);
      if (LEFTOVERS.test(`${title} ${detail ?? ''}`)) {
        problemsFound.push(`leftover: ${where}: ${title} / ${detail ?? ''}`);
      }
      const failureExpected =
        check.severity === 'error' && (entry.scenario.failures ?? []).includes(check.id);
      if (!failureExpected && detail?.startsWith(FAILED) === true) {
        problemsFound.push(`described as a failure: ${where}`);
      }
    }
    expect(problemsFound).toEqual([]);
  });

  it('describes the different kinds of results of a check differently', async () => {
    const observed = (await observeAll())
      .filter((entry) => !isFailureOf(entry))
      .map((e) => e.check);
    const clashes: string[] = [];
    for (const [index, kind] of EXPECTED_RESULTS.entries()) {
      for (const other of EXPECTED_RESULTS.slice(index + 1)) {
        if (other[0] !== kind[0]) continue;
        // Results that fit both kinds are not told apart; every other pair must read differently.
        const own = observed.filter((check) => matches(check, kind) && !matches(check, other));
        const theirs = observed.filter((check) => matches(check, other) && !matches(check, kind));
        const ownTexts = new Set(own.map((check) => describeCheck(check).detail));
        for (const check of theirs) {
          const text = describeCheck(check).detail;
          if (ownTexts.has(text)) {
            clashes.push(`${kind[0]} ${JSON.stringify(kind[2])} / ${JSON.stringify(other[2])}`);
          }
        }
      }
    }
    expect(clashes).toEqual([]);
  });

  it('describes checks that fail as a whole as failures, with their error message', async () => {
    const failing = SCENARIOS.find((scenario) => scenario.name === 'every check fails as a whole');
    const observed = await runScenario(failing!);
    expect(observed.map((entry) => entry.check.id).sort()).toEqual(
      DIAGNOSTIC_CHECKS.map((entry) => entry.id).sort(),
    );
    for (const { check } of observed) {
      const { title, detail } = describeCheck(check);
      expect(title).not.toMatch(/^Check /);
      expect(detail).toBe(`${FAILED} A file could not be read.`);
    }
  });

  it('describes failed items of per-item checks with the item in the title', async () => {
    const failing = SCENARIOS.find((scenario) => scenario.name === 'item failures');
    const observed = await runScenario(failing!);
    const failures = observed.filter((entry) => isFailureOf(entry)).map((e) => e.check);
    const titles = failures.map((check) => describeCheck(check).title);
    expect(titles).toContain('Account folder permissions: Broken');
    expect(titles).toContain('Account sign-in: Broken');
    expect(titles).toContain('Backup integrity: backup 00000000');
    expect(failures.find((check) => check.id === 'account.verification')?.errorCode).toBe(
      'AWM-PROC-002',
    );
  });
});
