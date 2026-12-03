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
import type { ConflictKind } from '../../../../src/modules/switching/types';
import * as msg from '../../../../src/ui/messages/views';
import { TOOL_IDS } from '../../../../src/ui/views/tools-provider';
import { CATEGORY_ORDER } from '../../../../src/ui/views/diagnostics-provider';

/** Check ids documented in the diagnostics work package. */
const DOCUMENTED_CHECK_IDS = [
  'cli.found',
  'cli.selected',
  'cli.version-support',
  'cli.setting-invalid',
  'cli.version-skew',
  'cli.candidates',
  'official.installed',
  'official.panel-switch-supported',
  'official.process-wrapper-set',
  'env.supported',
  'env.inherited-config-dir',
  'env.credential-override',
  'env.secure-storage-redirect',
  'env.project-dir-override',
  'env.subprocess-scrub',
  'shell.exports-config-dir',
  'account.directory',
  'account.permissions',
  'account.last-verification',
  'account.verification',
  'account.duplicate',
  'account.path-risk',
  'settings.panel-config-dir-invalid',
  'settings.terminal-env-config-dir',
  'workspace.binding',
  'workspace.path-collision-risk',
  'workspace.other-windows',
  'history.policy',
  'history.retention',
  'history.link-anomalies',
  'backups.integrity',
  'backups.count',
  'recovery.incomplete-transactions',
];

const SEVERITIES: CheckSeverity[] = ['ok', 'info', 'warning', 'error'];

function check(
  id: string,
  severity: CheckSeverity,
  params: DiagnosticCheck['params'] = {},
): DiagnosticCheck {
  return { id, category: 'installation', severity, params };
}

function expectDistinctTexts(texts: readonly string[]): void {
  for (const text of texts) expect(text.trim()).not.toBe('');
  expect(new Set(texts).size).toBe(texts.length);
}

describe('describeCheck', () => {
  it('describes exactly the documented check ids', () => {
    expect([...msg.DESCRIBED_CHECK_IDS].sort()).toEqual([...DOCUMENTED_CHECK_IDS].sort());
  });

  it.each(DOCUMENTED_CHECK_IDS)(
    'gives %s a specific title and a detail for every severity',
    (id) => {
      for (const severity of SEVERITIES) {
        for (const params of [
          {},
          {
            label: 'Client A',
            path: '/opt/claude',
            file: '~/.zshrc',
            version: '2.1.300',
            minimum: '2.1.317',
            bundledVersion: '2.1.334',
            count: 3,
            variable: 'ANTHROPIC_API_KEY',
            setting: 'terminal.integrated.env.osx',
            remoteName: 'ssh-remote',
            outcome: 'mismatch',
            other: 'Client B',
            at: '2026-12-01',
            days: 7,
            mode: 'per-project',
          },
        ]) {
          const description = msg.describeCheck(check(id, severity, params));
          expect(description.title).not.toMatch(/^Check /);
          expect(description.detail?.trim()).toBeTruthy();
        }
      }
    },
  );

  it('gives unknown ids a generic title naming the id', () => {
    expect(msg.describeCheck(check('future.check', 'warning'))).toEqual({
      title: 'Check future.check',
    });
  });

  it('fills in the params it knows and ignores empty or unusable values', () => {
    expect(
      msg.describeCheck(check('cli.found', 'ok', { path: '/opt/claude', version: '2.1.334' })),
    ).toEqual({
      title: 'Claude Code installation',
      detail: 'Claude Code 2.1.334 was found at /opt/claude.',
    });
    expect(msg.describeCheck(check('cli.found', 'ok', { path: '  /opt/claude  ' })).detail).toBe(
      'Claude Code was found at /opt/claude.',
    );
    expect(
      msg.describeCheck(check('cli.found', 'ok', { path: '   ', version: Number.NaN })).detail,
    ).toBe('Claude Code was found.');
    expect(msg.describeCheck(check('cli.found', 'error')).detail).toBe(
      'Claude Code was not found. Install it, or set its location in the settings.',
    );
    expect(msg.describeCheck(check('workspace.other-windows', 'info', { count: 2 })).detail).toBe(
      'Other windows showing this workspace: 2.',
    );
    expect(msg.describeCheck(check('backups.count', 'ok', { count: true })).detail).toBe(
      'The backups are within the configured limits.',
    );
  });

  it('describes verification outcomes and policy modes in words', () => {
    expect(
      msg.describeCheck(
        check('account.verification', 'warning', { label: 'A', outcome: 'expired' }),
      ).detail,
    ).toBe('A: sign-in expired.');
    expect(
      msg.describeCheck(check('account.verification', 'warning', { label: 'A', outcome: 'odd' }))
        .detail,
    ).toBe('A: the sign-in could not be confirmed.');
    expect(msg.describeCheck(check('account.verification', 'ok', { label: 'A' })).detail).toBe(
      'A: signed in.',
    );
    const outcomes = [
      'authenticated',
      'unauthenticated',
      'expired',
      'mismatch',
      'unsupported-auth',
      'env-override',
      'missing-directory',
      'error',
    ].map(
      (outcome) =>
        msg.describeCheck(check('account.verification', 'info', { label: 'A', outcome })).detail ??
        '',
    );
    expectDistinctTexts(outcomes);
    const modes = ['isolated', 'per-project', 'global', 'unknown'].map(
      (mode) => msg.describeCheck(check('history.policy', 'info', { mode })).detail ?? '',
    );
    expectDistinctTexts(modes);
    expect(modes[3]).toBe('The history policy of this workspace could not be determined.');
  });

  it('distinguishes assigned, unassigned and unavailable workspace bindings', () => {
    const texts = SEVERITIES.map(
      (severity) => msg.describeCheck(check('workspace.binding', severity)).detail ?? '',
    );
    expect(texts[0]).toBe('This workspace has an assigned account.');
    expect(texts[1]).toBe('This workspace has no assigned account.');
    expect(texts[2]).toBe(texts[3]);
    expect(msg.describeCheck(check('workspace.binding', 'ok', { label: 'B' })).detail).toBe(
      'This workspace is assigned to B.',
    );
  });

  it('labels the retention period, including when it could not be read', () => {
    expect(
      msg.describeCheck(check('history.retention', 'ok', { label: 'A', days: 30 })).detail,
    ).toBe('A keeps conversations for 30 days.');
    expect(
      msg.describeCheck(check('history.retention', 'warning', { label: 'A', days: 3 })).detail,
    ).toBe('A keeps conversations for only 3 days. Claude Code deletes older conversations.');
    expect(msg.describeCheck(check('history.retention', 'info')).detail).toBe(
      "Unknown account: the retention period could not be read, so Claude Code's default applies.",
    );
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
