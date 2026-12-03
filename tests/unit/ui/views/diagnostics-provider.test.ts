import { beforeEach, describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import type { RecoveryAction } from '../../../../src/core/errors';
import type { DiagnosticCheck, DiagnosticReport } from '../../../../src/modules/diagnostics/types';
import { COMMANDS } from '../../../../src/shared/ids';
import {
  DiagnosticsProvider,
  RECOVERY_COMMANDS,
  recoveryCommand,
  severityIcon,
  worstSeverity,
} from '../../../../src/ui/views/diagnostics-provider';
import type {
  DiagnosticCategoryNode,
  DiagnosticCheckNode,
  TreeNode,
} from '../../../../src/ui/views/nodes';
import { ACCOUNT_A, NOW, createUiHarness, themeColorId } from './support/ui-services';

let provider: DiagnosticsProvider;

function check(overrides: Partial<DiagnosticCheck> & Pick<DiagnosticCheck, 'id'>): DiagnosticCheck {
  return { category: 'installation', severity: 'ok', params: {}, ...overrides };
}

function report(checks: DiagnosticCheck[]): DiagnosticReport {
  return {
    generatedAt: NOW,
    extensionVersion: '0.1.0',
    vscodeVersion: '1.148.0',
    platform: 'darwin',
    checks,
  };
}

function item(node: TreeNode): vscode.TreeItem {
  return provider.getTreeItem(node as DiagnosticCategoryNode | DiagnosticCheckNode);
}

beforeEach(() => {
  provider = new DiagnosticsProvider(createUiHarness().services);
});

describe('DiagnosticsProvider', () => {
  it('is empty until a report is set (the welcome content offers Run Diagnostics)', async () => {
    expect(await provider.getChildren()).toEqual([]);
    expect(provider.getReport()).toBeUndefined();
  });

  it('groups checks by category in a fixed order with the worst severity', async () => {
    provider.setReport(
      report([
        check({
          id: 'history.policy',
          category: 'history',
          severity: 'info',
          params: { mode: 'isolated' },
        }),
        check({ id: 'cli.found', category: 'installation', severity: 'ok' }),
        check({ id: 'cli.version-support', category: 'installation', severity: 'error' }),
        check({ id: 'cli.version-skew', category: 'installation', severity: 'warning' }),
        check({ id: 'backups.integrity', category: 'backups', severity: 'warning' }),
      ]),
    );
    const categories = (await provider.getChildren()) as DiagnosticCategoryNode[];
    expect(categories.map((node) => node.category)).toEqual(['installation', 'history', 'backups']);
    const installation = item(categories[0]!);
    expect(installation.label).toBe('Installation');
    expect(installation.id).toBe('diagnostic-category:installation');
    expect(installation.description).toBe('errors: 1, warnings: 1');
    expect((installation.iconPath as vscode.ThemeIcon).id).toBe('error');
    expect(installation.collapsibleState).toBe(2);
    expect(installation.contextValue).toBe('awm.diagnostic;category;error');
    expect(installation.accessibilityInformation?.label).toBe(
      'Installation: errors: 1, warnings: 1',
    );
    const history = item(categories[1]!);
    expect(history.description).toBe('no problems');
    expect((history.iconPath as vscode.ThemeIcon).id).toBe('info');
    expect(history.collapsibleState).toBe(1);
    const checks = (await provider.getChildren(categories[0])) as DiagnosticCheckNode[];
    expect(checks).toEqual([
      { kind: 'diagnostic-check', checkId: 'cli.found', index: 1 },
      { kind: 'diagnostic-check', checkId: 'cli.version-support', index: 2 },
      { kind: 'diagnostic-check', checkId: 'cli.version-skew', index: 3 },
    ]);
    expect(provider.getParent(checks[0]!)).toBe(categories[0]);
    expect(provider.getParent(categories[0]!)).toBeUndefined();
    expect(await provider.getChildren(checks[0])).toEqual([]);
  });

  it('renders a check with its localized title, severity text, tooltip and recovery command', async () => {
    provider.setReport(
      report([
        check({
          id: 'cli.version-support',
          severity: 'error',
          params: {
            version: '2.1.221',
            status: 'too-old',
            minimum: '2.1.317',
            maxTested: '2.1.334',
          },
          errorCode: 'AWM-CMP-002',
          recovery: 'installClaude',
        }),
      ]),
    );
    const [category] = await provider.getChildren();
    const [node] = await provider.getChildren(category);
    const entry = item(node!);
    expect(entry.label).toBe('Claude Code version');
    expect(entry.id).toBe('diagnostic-check:0:cli.version-support');
    expect(entry.description).toBe('error');
    expect((entry.iconPath as vscode.ThemeIcon).id).toBe('error');
    expect(themeColorId((entry.iconPath as vscode.ThemeIcon).color)).toBe(
      'problemsErrorIcon.foreground',
    );
    expect(entry.command).toEqual({
      command: COMMANDS.openSettings,
      title: 'Set the location of Claude Code',
    });
    expect(entry.contextValue).toBe('awm.diagnostic;check;error;recovery');
    const tooltip = (entry.tooltip as vscode.MarkdownString).value;
    expect(tooltip).toContain('**Claude Code version**');
    expect(tooltip).toContain('Version 2\\.1\\.221 is older than 2\\.1\\.317');
    expect(tooltip).toContain('Result\\: error');
    expect(tooltip).toContain('Error code\\: AWM\\-CMP\\-002');
    expect(tooltip).toContain('Select this item to run\\: Set the location of Claude Code');
    expect(entry.accessibilityInformation?.label).toBe(
      'Claude Code version: error. Version 2.1.221 is older than 2.1.317, the oldest supported version. Update Claude Code to verify accounts safely.',
    );
  });

  it('names the item of per-item results and shows data as plain text', async () => {
    const rlo = String.fromCharCode(0x202e);
    provider.setReport(
      report([
        check({
          id: 'account.permissions',
          category: 'accounts',
          severity: 'warning',
          params: { accountId: ACCOUNT_A, account: `Client${rlo} A`, mode: '755' },
          errorCode: 'AWM-PERM-003',
        }),
      ]),
    );
    const [category] = await provider.getChildren();
    const [node] = await provider.getChildren(category);
    const entry = item(node!);
    expect(entry.label).toBe('Account folder permissions: Client A');
    expect(entry.accessibilityInformation?.label).toBe(
      'Account folder permissions: Client A: warning. Other users can open the folder (permissions 755). Restrict it to your user.',
    );
    expect((entry.tooltip as vscode.MarkdownString).value).not.toContain(rlo);
  });

  it('gives passed checks no command and describes unknown checks generically', async () => {
    provider.setReport(
      report([
        check({ id: 'cli.found', recovery: 'runDiagnostics' }),
        check({ id: 'future.check', severity: 'warning' }),
      ]),
    );
    const [category] = await provider.getChildren();
    const [passed, unknown] = (await provider.getChildren(category)).map(item);
    expect(passed?.command).toBeUndefined();
    expect(passed?.contextValue).toBe('awm.diagnostic;check;ok');
    expect(unknown?.label).toBe('Check future.check');
    expect(unknown?.accessibilityInformation?.label).toBe('Check future.check: warning.');
  });

  it('forgets nodes of a replaced report and can be cleared', async () => {
    provider.setReport(report([check({ id: 'cli.found' })]));
    const [category] = await provider.getChildren();
    const [node] = (await provider.getChildren(category)) as DiagnosticCheckNode[];
    provider.setReport(report([check({ id: 'cli.selected' })]));
    expect(item(node!).label).toBe('cli.found');
    expect(provider.getParent(node!)).toBeUndefined();
    let changes = 0;
    provider.onDidChangeTreeData(() => changes++);
    provider.setReport(undefined);
    expect(changes).toBe(1);
    expect(await provider.getChildren(category)).toEqual([]);
    expect(item(category!).description).toBe('no problems');
    expect(await provider.getChildren()).toEqual([]);
  });
});

describe('diagnostic helpers', () => {
  it('maps every recovery action to a command', () => {
    expect(RECOVERY_COMMANDS).toEqual({
      verifyAccount: COMMANDS.accountsVerify,
      loginAccount: COMMANDS.accountsSignIn,
      reconnectAccount: COMMANDS.accountsSignIn,
      chooseAccount: COMMANDS.switchAccount,
      openSettings: COMMANDS.openSettings,
      installClaude: COMMANDS.openSettings,
      runDiagnostics: COMMANDS.diagnosticsRun,
      recoverOperations: COMMANDS.recoveryRecover,
      restoreBackup: COMMANDS.backupRestore,
      reloadWindow: 'workbench.action.reloadWindow',
      trustWorkspace: 'workbench.trust.manage',
      relinkWorkspace: COMMANDS.workspacesRelink,
      showLogs: COMMANDS.showLogs,
    } satisfies Record<RecoveryAction, string>);
  });

  it('passes the account (ids only) to account-scoped recovery commands', () => {
    expect(
      recoveryCommand(
        check({
          id: 'account.verification',
          severity: 'warning',
          recovery: 'loginAccount',
          params: { accountId: ACCOUNT_A },
        }),
      ),
    ).toEqual({
      command: COMMANDS.accountsSignIn,
      title: 'Sign in',
      arguments: [{ kind: 'account', accountId: ACCOUNT_A }],
    });
    expect(
      recoveryCommand(
        check({
          id: 'account.verification',
          severity: 'warning',
          recovery: 'loginAccount',
          params: { accountId: 'not-a-uuid' },
        }),
      )?.arguments,
    ).toBeUndefined();
    expect(
      recoveryCommand(
        check({
          id: 'recovery.incomplete-transactions',
          severity: 'error',
          recovery: 'recoverOperations',
          params: { accountId: ACCOUNT_A },
        }),
      )?.arguments,
    ).toBeUndefined();
    expect(recoveryCommand(check({ id: 'cli.found', severity: 'error' }))).toBeUndefined();
  });

  it('ranks severities and colours their icons', () => {
    expect(worstSeverity([])).toBe('ok');
    expect(
      worstSeverity([
        check({ id: 'a', severity: 'info' }),
        check({ id: 'b', severity: 'warning' }),
        check({ id: 'c', severity: 'info' }),
      ]),
    ).toBe('warning');
    expect(themeColorId(severityIcon('ok').color)).toBe('testing.iconPassed');
    expect(severityIcon('warning').id).toBe('warning');
    expect(themeColorId(severityIcon('info').color)).toBe('problemsInfoIcon.foreground');
  });
});
