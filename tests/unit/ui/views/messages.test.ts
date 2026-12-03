/**
 * Text of the views and the status bar (src/ui/messages/views.ts). The vscode fake's l10n.t returns
 * the English message with its placeholders filled in.
 */
import { describe, expect, it } from 'vitest';

import type { RecoveryAction } from '../../../../src/core/errors';
import type { AccountHealth } from '../../../../src/domain/account';
import type { SessionHealth } from '../../../../src/domain/session';
import type { TargetVerification } from '../../../../src/domain/state-machines';
import type {
  CheckCategory,
  CheckSeverity,
  DiagnosticCheck,
} from '../../../../src/modules/diagnostics/types';
import { DIAGNOSTIC_CHECKS } from '../../../../src/modules/diagnostics';
import type { ConflictKind } from '../../../../src/modules/switching/types';
import * as msg from '../../../../src/ui/messages/views';
import { TOOL_IDS } from '../../../../src/ui/views/tools-provider';
import { CATEGORY_ORDER } from '../../../../src/ui/views/diagnostics-provider';

const SEVERITIES: CheckSeverity[] = ['ok', 'info', 'warning', 'error'];

function check(
  id: string,
  severity: CheckSeverity,
  params: DiagnosticCheck['params'] = {},
  errorCode?: DiagnosticCheck['errorCode'],
): DiagnosticCheck {
  return {
    id,
    category: 'installation',
    severity,
    params,
    ...(errorCode === undefined ? {} : { errorCode }),
  };
}

function expectDistinctTexts(texts: readonly string[]): void {
  for (const text of texts) expect(text.trim()).not.toBe('');
  expect(new Set(texts).size).toBe(texts.length);
}

function detailOf(
  id: string,
  severity: CheckSeverity,
  params: DiagnosticCheck['params'] = {},
  errorCode?: DiagnosticCheck['errorCode'],
): string | undefined {
  return msg.describeCheck(check(id, severity, params, errorCode)).detail;
}

const ACCOUNT = { accountId: '00000000-0000-4000-8000-00000000000a', account: 'Client A' };

describe('describeCheck', () => {
  it('describes exactly the check ids of the diagnostics module', () => {
    expect([...msg.DESCRIBED_CHECK_IDS].sort()).toEqual(
      DIAGNOSTIC_CHECKS.map((entry) => entry.id).sort(),
    );
  });

  it('gives unknown ids a generic title naming the id, and the message of their error', () => {
    expect(msg.describeCheck(check('future.check', 'warning'))).toEqual({
      title: 'Check future.check',
    });
    expect(msg.describeCheck(check('future.check', 'error', {}, 'AWM-FS-002'))).toEqual({
      title: 'Check future.check',
      detail: 'A file could not be read.',
    });
  });

  it('describes a check that failed as a whole with its error instead of a result', () => {
    expect(
      msg.describeCheck(
        check('cli.found', 'error', { reason: 'diagnostic-check-timeout' }, 'AWM-PROC-002'),
      ),
    ).toEqual({
      title: 'Claude Code installation',
      detail: 'The check could not be completed. Claude Code did not answer in time.',
    });
    expect(
      msg.describeCheck(
        check('account.directory', 'error', { ...ACCOUNT, errno: 'EIO' }, 'AWM-FS-002'),
      ),
    ).toEqual({
      title: 'Account folder: Client A',
      detail: 'The check could not be completed. A file could not be read.',
    });
    expect(detailOf('history.policy', 'error')).toBe('The check could not be completed.');
    // A result shape no check produces, without an error, gets no invented detail.
    expect(msg.describeCheck(check('cli.found', 'ok', { path: '/opt/claude' }))).toEqual({
      title: 'Claude Code installation',
    });
  });

  it('reads the installation results from their own params', () => {
    expect(detailOf('cli.found', 'ok', { source: 'homebrew', version: '2.1.334' })).toBe(
      'Claude Code 2.1.334 was found (source: Homebrew).',
    );
    expect(detailOf('cli.found', 'ok', { source: 'path', version: 'unknown' })).toBe(
      'Claude Code was found (source: PATH), but its version could not be read.',
    );
    expect(detailOf('cli.found', 'error', { candidates: 0 }, 'AWM-CMP-001')).toBe(
      'Claude Code was not found. Install it, or set its location in the settings.',
    );
    expect(detailOf('cli.found', 'error', { candidates: 2 }, 'AWM-CMP-001')).toBe(
      'None of the Claude Code executables found (2) can be used. Install Claude Code, or set its location in the settings.',
    );
    const support = { version: '2.1.340', minimum: '2.1.317', maxTested: '2.1.334' };
    expect(detailOf('cli.version-support', 'info', { ...support, status: 'untested-newer' })).toBe(
      'Version 2.1.340 is newer than 2.1.334, the newest version tested with this release. It is used, but it was not tested.',
    );
    expect(
      detailOf('cli.version-support', 'error', {
        ...support,
        version: '2.1.221',
        status: 'too-old',
      }),
    ).toBe(
      'Version 2.1.221 is older than 2.1.317, the oldest supported version. Update Claude Code to verify accounts safely.',
    );
    expect(
      detailOf('cli.version-skew', 'info', {
        selectedVersion: '2.1.333',
        bundledVersion: '2.1.334',
        bundledSource: 'extension',
        skew: 'patch',
      }),
    ).toBe(
      'The selected Claude Code (2.1.333) and the one bundled with the Claude Code extension (2.1.334) differ only in the patch version. The bundled version was taken from the version of the Claude Code extension.',
    );
    expect(
      detailOf('cli.selected', 'ok', {
        path: '~/bin/claude',
        source: 'setting',
        version: '2.1.334',
        selection: 'setting',
      }),
    ).toBe(
      'Agent Workspace Manager uses ~/bin/claude (version 2.1.334), the location set in the settings.',
    );
  });

  it('tells an installed extension of unknown version apart from a missing one', () => {
    expect(detailOf('official.installed', 'info', { installed: false }, 'AWM-CMP-003')).toBe(
      'The Claude Code extension is not installed. Accounts still work in terminals.',
    );
    expect(
      detailOf(
        'official.installed',
        'info',
        { installed: true, versionStatus: 'unknown', maxTested: '2.1.334' },
        'AWM-CMP-004',
      ),
    ).toBe('The Claude Code extension is installed, but its version could not be read.');
    expect(
      detailOf('official.panel-switch-supported', 'warning', { minimum: '2.1.284' }, 'AWM-CMP-004'),
    ).toBe(
      'The version of the Claude Code extension could not be read, so the panel account cannot be changed. Version 2.1.284 or later is needed.',
    );
  });

  it('names the settings layers and environment problems in words', () => {
    expect(
      detailOf('official.process-wrapper-set', 'info', {
        setting: 'claudeCode.claudeProcessWrapper',
        scopes: 'workspace,workspaceFolder',
      }),
    ).toBe(
      'claudeCode.claudeProcessWrapper is set only in the workspace settings and folder settings, where VS Code does not apply it. Remove it there to avoid confusion.',
    );
    expect(
      detailOf(
        'env.inherited-config-dir',
        'warning',
        { variable: 'CLAUDE_CONFIG_DIR', valid: false, problem: 'tilde' },
        'AWM-CFG-002',
      ),
    ).toBe(
      'VS Code was started with CLAUDE_CONFIG_DIR set to a path that starts with "~". Claude Code cannot use it as an account folder.',
    );
    expect(
      detailOf('settings.panel-config-dir-invalid', 'warning', {
        setting: 'claudeCode.environmentVariables',
        problem: 'not-a-list',
      }),
    ).toBe(
      'claudeCode.environmentVariables is not a list of variables. The Claude Code extension ignores it.',
    );
    expect(detailOf('env.supported', 'info', { appName: 'Cursor', reason: 'fork-untested' })).toBe(
      'Cursor is based on VS Code but was not tested with this release. Most features should work.',
    );
  });

  it('adds the item of per-item results to the title', () => {
    expect(
      msg.describeCheck(check('account.permissions', 'warning', { ...ACCOUNT, mode: '755' })),
    ).toEqual({
      title: 'Account folder permissions: Client A',
      detail: 'Other users can open the folder (permissions 755). Restrict it to your user.',
    });
    expect(
      msg.describeCheck(
        check('env.credential-override', 'warning', {
          variable: 'ANTHROPIC_API_KEY',
          kind: 'credential',
        }),
      ).title,
    ).toBe('Credentials from the environment: ANTHROPIC_API_KEY');
    expect(
      msg.describeCheck(
        check('backups.integrity', 'info', {
          backupId: '1a2b3c4d-0000-4000-a000-000000000001',
          state: 'incomplete',
        }),
      ).title,
    ).toBe('Backup integrity: backup 1a2b3c4d');
    expect(
      msg.describeCheck(
        check('recovery.incomplete-transactions', 'warning', {
          journalId: '00000000-0000-4000-b000-000000000001',
          operation: 'session.import',
          status: 'running',
          createdAt: '2026-12-02T10:00:00.000Z',
          stepsDone: 1,
          steps: 3,
        }),
      ).title,
    ).toBe('Interrupted operations: Conversation import');
    expect(msg.describeCheck(check('env.credential-override', 'ok', { count: 0 })).title).toBe(
      'Credentials from the environment',
    );
  });

  it('describes verification results in words, with their age', () => {
    const outcomes = [
      'authenticated',
      'unauthenticated',
      'expired',
      'mismatch',
      'unsupported-auth',
      'env-override',
      'missing-directory',
      'error',
    ].map((outcome) => detailOf('account.verification', 'warning', { ...ACCOUNT, outcome }) ?? '');
    expectDistinctTexts(outcomes);
    expect(outcomes[2]).toBe('Verified now: sign-in expired.');
    expect(
      detailOf('account.last-verification', 'warning', {
        ...ACCOUNT,
        outcome: 'unauthenticated',
        ageMinutes: 125,
      }),
    ).toBe('Result of the last verification, 2 hours ago: signed out.');
    expect(
      detailOf('account.last-verification', 'info', {
        ...ACCOUNT,
        outcome: 'authenticated',
        ageMinutes: 4320,
        stale: true,
      }),
    ).toBe(
      'Signed in at the last verification, 3 days ago. That is longer ago than the configured maximum age, so verify the account again.',
    );
    expect(detailOf('account.last-verification', 'info', { ...ACCOUNT, outcome: 'never' })).toBe(
      'The account was never verified. Verify it to confirm which account is signed in.',
    );
    expect(
      detailOf('account.verification', 'warning', { ...ACCOUNT, skipped: true }, 'AWM-CMP-002'),
    ).toBe(
      'Not verified: the selected Claude Code is too old to check the sign-in safely. Update Claude Code.',
    );
  });

  it('distinguishes the states of the workspace binding', () => {
    const texts = [
      detailOf('workspace.binding', 'ok', { status: 'bound', via: 'exact', account: 'B' }),
      detailOf('workspace.binding', 'ok', { status: 'bound', via: 'worktree', account: 'B' }),
      detailOf('workspace.binding', 'info', { status: 'unbound' }),
      detailOf('workspace.binding', 'error', { status: 'account-unavailable' }, 'AWM-CFG-007'),
      detailOf('workspace.binding', 'warning', { status: 'possibly-moved', candidates: 1 }),
      detailOf('workspace.binding', 'info', { status: 'not-bindable', reason: 'empty-window' }),
      detailOf('workspace.binding', 'info', {
        status: 'not-bindable',
        reason: 'untitled-multi-root',
      }),
      detailOf('workspace.binding', 'info', { status: 'not-bindable', reason: 'non-file' }),
    ].map((text) => text ?? '');
    expectDistinctTexts(texts);
    expect(texts[0]).toBe('This workspace is assigned to B.');
    expect(texts[4]).toContain('Relink it to keep its account.');
  });

  it('describes duplicates by their reason and the retention by its source', () => {
    expect(
      detailOf('account.duplicate', 'warning', {
        reason: 'same-identity',
        accounts: 'A, B',
        accountIds: 'x,y',
      }),
    ).toBe('These accounts are signed in with the same e-mail address and organization: A, B.');
    expect(detailOf('account.duplicate', 'ok', { accounts: 2 })).toBe(
      'No two accounts share a folder or a sign-in (accounts compared: 2).',
    );
    expect(detailOf('account.duplicate', 'ok', { accounts: 1 })).toBe(
      'There are fewer than two accounts, so none can share a folder or a sign-in.',
    );
    expect(
      detailOf('history.retention', 'warning', {
        ...ACCOUNT,
        assumedDefault: true,
        warning: 'short',
      }),
    ).toBe(
      "Conversations are kept for 30 days, Claude Code's default. Claude Code deletes older conversations automatically.",
    );
    expect(
      detailOf('history.retention', 'ok', { ...ACCOUNT, days: 120, assumedDefault: false }),
    ).toBe('Conversations are kept for 120 days.');
    expect(
      detailOf('history.retention', 'info', {
        ...ACCOUNT,
        assumedDefault: true,
        warning: 'unreadable',
      }),
    ).toBe(
      "The retention setting could not be read, so Claude Code's default of 30 days is assumed.",
    );
    const modes = ['isolated', 'per-project', 'global'].map(
      (mode) => detailOf('history.policy', 'info', { mode, accounts: 2 }) ?? '',
    );
    expectDistinctTexts(modes);
  });

  it('never leaves placeholders or "undefined" in a text', () => {
    for (const id of msg.DESCRIBED_CHECK_IDS) {
      for (const severity of SEVERITIES) {
        const { title, detail } = msg.describeCheck(check(id, severity, {}, 'AWM-FS-002'));
        for (const text of [title, detail ?? '']) {
          expect(text).not.toMatch(/\{\d+\}|undefined|NaN|\[object Object\]/);
        }
      }
    }
  });
});

describe('view text', () => {
  it('names every account state of the design system', () => {
    const kinds: msg.AccountStateKind[] = [
      'verified',
      'verification-required',
      'checking',
      'signing-in',
      'signed-out',
      'expired',
      'mismatch',
      'env-override',
      'unsupported-auth',
      'folder-missing',
      'invalid-folder',
      'error',
    ];
    expectDistinctTexts(kinds.map((kind) => msg.accountStateText(kind)));
    expect(msg.accountStateText('verified', '2 hours ago')).toBe('verified · 2 hours ago');
    expect(msg.accountDescription('signed out', true)).toBe('signed out · default');
    expect(msg.accountAccessibility('A', 'signed out', false)).toBe('Account A, signed out.');
    expect(msg.accountAccessibility('A', 'signed out', true)).toBe(
      'Account A, signed out. Default account for new windows.',
    );
  });

  it('shows identity only from the parts that are known', () => {
    expect(msg.accountIdentityLine({ email: 'a@example.com', orgName: 'Org' })).toBe(
      'Last known sign-in: a@example.com (Org)',
    );
    expect(msg.accountIdentityLine({ email: 'a@example.com' })).toBe(
      'Last known sign-in: a@example.com',
    );
    expect(msg.accountIdentityLine({ orgName: 'Org' })).toBe('Last known organization: Org');
    expect(msg.accountIdentityLine({ email: '  ', orgId: 'x' })).toBeUndefined();
    expect(msg.statusIdentityLine({ email: 'a@example.com', orgName: 'Org' })).toBe(
      'Signed in as a@example.com (Org).',
    );
    expect(msg.statusIdentityLine({ email: 'a@example.com' })).toBe('Signed in as a@example.com.');
    expect(msg.statusIdentityLine({ orgName: 'Org' })).toBe('Organization: Org.');
    expect(msg.statusIdentityLine({})).toBeUndefined();
  });

  it('counts workspaces and sessions with correct singular and plural forms', () => {
    expect([0, 1, 5].map((count) => msg.accountWorkspacesLine(count))).toEqual([
      'No workspace is assigned to this account.',
      'One workspace is assigned to this account.',
      'Workspaces assigned to this account: 5',
    ]);
    expect([0, 1, 12].map((count) => msg.sessionCount(count))).toEqual([
      'no sessions',
      '1 session',
      '12 sessions',
    ]);
  });

  it('describes bindings with missing accounts or folders', () => {
    expect(msg.bindingDescription('A', true)).toBe('A');
    expect(msg.bindingDescription('A', false)).toBe('A · folder missing');
    expect(msg.bindingDescription(undefined, true)).toBe('account missing');
    expect(msg.bindingDescription(undefined, false)).toBe('account missing · folder missing');
    expectDistinctTexts([
      msg.bindingAccessibility('w', 'A', true),
      msg.bindingAccessibility('w', 'A', false),
      msg.bindingAccessibility('w', undefined, true),
      msg.bindingAccessibility('w', undefined, false),
    ]);
  });

  it('joins facts and sentences, skipping empty parts', () => {
    expect(msg.joinFacts([])).toBe('');
    expect(msg.joinFacts(['', 'a', '', 'b', 'c'])).toBe('a · b · c');
    expect(msg.joinSentences(['One.', '', 'Two.'])).toBe('One. Two.');
  });

  it('names session health, filters and group roles', () => {
    const healths: SessionHealth[] = ['ok', 'corrupted', 'unsupported-format', 'missing', 'empty'];
    expectDistinctTexts(healths.map((health) => msg.sessionHealthText(health)));
    expect(msg.sessionsFilterDescription('bug', false)).toBe('Filter: bug');
    expect(msg.sessionsFilterDescription('bug', true)).toBe('Filter: bug · selected accounts');
    expect(msg.sessionsFilterDescription(undefined, true)).toBe('Filter: selected accounts');
    expect(msg.sessionGroupTooltip('A', true)).not.toBe(msg.sessionGroupTooltip('A', false));
    expectDistinctTexts([
      msg.sessionGroupAccessibility('A', '2 sessions', true),
      msg.sessionGroupAccessibility('A', '2 sessions', false),
      msg.sessionGroupAccessibility('A', undefined, true),
      msg.sessionGroupAccessibility('A', undefined, false),
    ]);
    expect(msg.sessionAccessibility('T', undefined)).toBe('Session T.');
    expect(msg.sessionAccessibility('T', '2 hours ago')).toBe('Session T, modified 2 hours ago.');
  });

  it('names every tool, category, severity, recovery action and policy mode', () => {
    expectDistinctTexts(TOOL_IDS.map((tool) => msg.toolLabel(tool)));
    expectDistinctTexts(TOOL_IDS.map((tool) => msg.toolTooltip(tool)));
    const categories: readonly CheckCategory[] = CATEGORY_ORDER;
    expectDistinctTexts(categories.map((category) => msg.diagnosticCategoryLabel(category)));
    expectDistinctTexts(SEVERITIES.map((severity) => msg.severityText(severity)));
    const actions: RecoveryAction[] = [
      'verifyAccount',
      'loginAccount',
      'reconnectAccount',
      'chooseAccount',
      'openSettings',
      'installClaude',
      'runDiagnostics',
      'recoverOperations',
      'restoreBackup',
      'reloadWindow',
      'trustWorkspace',
      'relinkWorkspace',
      'showLogs',
    ];
    expectDistinctTexts(actions.map((action) => msg.recoveryActionLabel(action)));
    expectDistinctTexts(
      (['isolated', 'per-project', 'global'] as const).map((mode) => msg.policyModeText(mode)),
    );
    expect(msg.toolAccessibility('Backups', undefined)).toBe('Backups');
    expect(msg.toolAccessibility('Recover', 'needs attention: 2')).toBe(
      'Recover, needs attention: 2',
    );
  });

  it('summarizes categories without colour', () => {
    expect(msg.categorySummary(2, 1)).toBe('errors: 2, warnings: 1');
    expect(msg.categorySummary(2, 0)).toBe('errors: 2');
    expect(msg.categorySummary(0, 3)).toBe('warnings: 3');
    expect(msg.categorySummary(0, 0)).toBe('no problems');
    expect(msg.checkAccessibility('T', 'warning')).toBe('T: warning.');
    expect(msg.checkAccessibility('T', 'warning', 'Detail.')).toBe('T: warning. Detail.');
  });

  it('explains Restricted Mode per view and unsupported environments', () => {
    const views: msg.NoticeView[] = ['accounts', 'workspaces', 'sessions', 'tools', 'diagnostics'];
    expectDistinctTexts(views.map((view) => msg.restrictedModeNotice(view)));
    for (const view of views) expect(msg.restrictedModeNotice(view)).toMatch(/^Restricted Mode: /);
    expect(msg.unsupportedRemoteNotice('wsl')).toContain('(wsl)');
    expect(msg.unsupportedWebNotice()).toContain('VS Code for the Web');
  });
});

describe('status bar text', () => {
  const kinds: msg.StatusKind[] = [
    'no-account',
    'no-account-conflict',
    'no-account-error',
    'switching',
    'reload-required',
    'verification-required',
    'active',
    'conflict',
    'error',
    'mismatch',
    'unavailable',
  ];

  it('follows UX_GUIDELINES §2 for the item text', () => {
    expect(kinds.map((kind) => msg.statusText(kind, 'Client A'))).toEqual([
      '$(account) No account',
      '$(account) No account $(warning)',
      '$(account) No account $(warning)',
      '$(account) Client A $(sync~spin)',
      '$(account) Client A · reload',
      '$(account) Client A · verify',
      '$(account) Client A',
      '$(account) Client A $(warning)',
      '$(account) Client A $(warning)',
      '$(account) Client A $(warning)',
      '$(account) Client A $(warning)',
    ]);
  });

  it('has a status line and a full-sentence accessible label for every state', () => {
    expectDistinctTexts(kinds.map((kind) => msg.statusLine(kind)));
    expectDistinctTexts(kinds.map((kind) => msg.statusAccessibility(kind, 'Client A')));
    expect(msg.statusLine('active', '2 hours ago', 'Dec 2, 2026')).toBe(
      'Verified 2 hours ago (Dec 2, 2026).',
    );
    expect(msg.statusAccessibility('active', 'Client A', '2 hours ago')).toBe(
      'Claude Code account for this window: Client A, verified 2 hours ago.',
    );
  });

  it('names sources, terminal states, panel sources and conflicts', () => {
    expectDistinctTexts(
      (['manual', 'workspace-binding', 'default-account'] as const).map((source) =>
        msg.statusSourceLine(source),
      ),
    );
    const verifications: TargetVerification[] = [
      'verified',
      'unverified',
      'unverifiable',
      'failed',
      'not-applied',
    ];
    expectDistinctTexts(verifications.map((verification) => msg.statusTerminalLine(verification)));
    expect(msg.statusTerminalLine('verified', '5 minutes ago')).toBe(
      'Terminals: verified 5 minutes ago.',
    );
    const panelKinds: msg.PanelLineKind[] = [
      'profile-setting',
      'applied-by-extension',
      'inherited-environment',
      'default',
      'invalid',
      'unavailable',
    ];
    expectDistinctTexts(panelKinds.map((kind) => msg.statusPanelLine(kind, 'Client A')));
    const conflicts: ConflictKind[] = [
      'terminal-setting-config-dir',
      'default-not-representable',
      'credential-environment',
      'secure-storage-redirect',
      'panel-mismatch',
      'process-wrapper-set',
    ];
    expectDistinctTexts(conflicts.map((kind) => msg.conflictText(kind, undefined)));
    expect(msg.conflictText('credential-environment', 'ANTHROPIC_API_KEY')).toBe(
      'The environment variable ANTHROPIC_API_KEY overrides the sign-in of every account.',
    );
    expect(msg.conflictText('terminal-setting-config-dir', 'terminal.integrated.env.osx')).toMatch(
      /^terminal\.integrated\.env\.osx sets CLAUDE_CONFIG_DIR/,
    );
  });

  it('carries the one-line legal notice (LEGAL_COMPLIANCE.md §9.1)', () => {
    expect(msg.legalOneLine()).toBe(
      'Independent extension by Intshar Marketing Agency. Not affiliated with or endorsed by Anthropic or Microsoft.',
    );
  });
});

describe('account health coverage', () => {
  it('has a state for every account health value', async () => {
    const { accountStateKind } = await import('../../../../src/ui/views/accounts-provider');
    const healths: AccountHealth[] = [
      'unknown',
      'verifying',
      'connected',
      'disconnected',
      'mismatch',
      'expired',
      'missing-directory',
      'invalid-configuration',
      'unsupported-auth',
      'env-override',
      'error',
    ];
    const kinds = healths.map((health) =>
      accountStateKind({
        health,
        verifying: false,
        authState: 'unknown',
      } as Parameters<typeof accountStateKind>[0]),
    );
    expect(kinds).toEqual([
      'verification-required',
      'checking',
      'verified',
      'signed-out',
      'mismatch',
      'expired',
      'folder-missing',
      'invalid-folder',
      'unsupported-auth',
      'env-override',
      'error',
    ]);
  });
});
