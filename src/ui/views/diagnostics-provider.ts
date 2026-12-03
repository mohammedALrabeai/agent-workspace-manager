/**
 * Diagnostics view (UX_GUIDELINES.md §2): the last report set through ViewsApi.setDiagnosticsReport,
 * grouped by category (worst severity as the category icon) with one item per check. Titles and
 * details come from describeCheck (shared with the report exporter); titles of per-item results name the
 * item (an account label, a file, a folder), so they are shown as plain text. A failing check with a
 * recovery action runs the matching command when selected. Until a report exists the view is empty, so
 * the manifest's viewsWelcome ("Run Diagnostics") is shown.
 */
import * as vscode from 'vscode';

import type { RecoveryAction } from '../../core/errors';
import type {
  CheckCategory,
  CheckSeverity,
  DiagnosticCheck,
  DiagnosticReport,
} from '../../modules/diagnostics/types';
import { isUuid } from '../../shared/clock';
import { COMMANDS, CONTEXT_VALUES, contextValue } from '../../shared/ids';
import type { AppServices } from '../app-services';
import * as msg from '../messages/views';
import { TooltipBuilder, plainText } from './format';
import type {
  AccountNode,
  DiagnosticCategoryNode,
  DiagnosticCheckNode,
  MessageNode,
} from './nodes';
import { TreeProvider } from './tree-provider';

export type DiagnosticsViewServices = Pick<AppServices, 'logger'>;

type DiagnosticsNode = DiagnosticCategoryNode | DiagnosticCheckNode;

export const CATEGORY_ORDER: readonly CheckCategory[] = [
  'installation',
  'compatibility',
  'environment',
  'accounts',
  'settings',
  'workspace',
  'history',
  'backups',
  'recovery',
];

const SEVERITY_RANK: Readonly<Record<CheckSeverity, number>> = {
  ok: 0,
  info: 1,
  warning: 2,
  error: 3,
};

const SEVERITY_ICONS: Readonly<
  Record<CheckSeverity, { readonly id: string; readonly color: string }>
> = {
  ok: { id: 'pass', color: 'testing.iconPassed' },
  info: { id: 'info', color: 'problemsInfoIcon.foreground' },
  warning: { id: 'warning', color: 'problemsWarningIcon.foreground' },
  error: { id: 'error', color: 'problemsErrorIcon.foreground' },
};

/** Command run for each recovery action (ids from src/shared/ids.ts, or built-in workbench ones). */
export const RECOVERY_COMMANDS: Readonly<Record<RecoveryAction, string>> = {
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
};

/** Recovery commands that act on one account receive it (ids only) when the check names one. */
const ACCOUNT_COMMANDS: ReadonlySet<string> = new Set([
  COMMANDS.accountsVerify,
  COMMANDS.accountsSignIn,
]);

export function worstSeverity(checks: readonly DiagnosticCheck[]): CheckSeverity {
  return checks.reduce<CheckSeverity>(
    (worst, check) =>
      SEVERITY_RANK[check.severity] > SEVERITY_RANK[worst] ? check.severity : worst,
    'ok',
  );
}

export function severityIcon(severity: CheckSeverity): vscode.ThemeIcon {
  const icon = SEVERITY_ICONS[severity];
  return new vscode.ThemeIcon(icon.id, new vscode.ThemeColor(icon.color));
}

/** The command a check's item runs, or undefined (passed checks and checks without an action). */
export function recoveryCommand(check: DiagnosticCheck): vscode.Command | undefined {
  if (check.recovery === undefined || check.severity === 'ok') return undefined;
  const command = RECOVERY_COMMANDS[check.recovery];
  const accountId = check.params.accountId;
  const account: AccountNode | undefined =
    ACCOUNT_COMMANDS.has(command) && typeof accountId === 'string' && isUuid(accountId)
      ? { kind: 'account', accountId }
      : undefined;
  return {
    command,
    title: msg.recoveryActionLabel(check.recovery),
    ...(account === undefined ? {} : { arguments: [account] }),
  };
}

export class DiagnosticsProvider extends TreeProvider<DiagnosticsNode> {
  private report: DiagnosticReport | undefined;
  private categories = new Map<CheckCategory, DiagnosticCategoryNode>();

  constructor(services: DiagnosticsViewServices) {
    super(services.logger);
  }

  setReport(report: DiagnosticReport | undefined): void {
    this.report = report;
    this.refresh();
  }

  getReport(): DiagnosticReport | undefined {
    return this.report;
  }

  getParent(node: DiagnosticsNode | MessageNode): DiagnosticCategoryNode | undefined {
    if (node.kind !== 'diagnostic-check') return undefined;
    const check = this.checkOf(node);
    return check === undefined ? undefined : this.categories.get(check.category);
  }

  protected rootNodes(): DiagnosticCategoryNode[] {
    const checks = this.report?.checks ?? [];
    const present = CATEGORY_ORDER.filter((category) =>
      checks.some((check) => check.category === category),
    );
    this.categories = new Map(
      present.map((category) => [category, { kind: 'diagnostic-category', category }]),
    );
    return [...this.categories.values()];
  }

  protected override childNodes(node: DiagnosticsNode): DiagnosticCheckNode[] {
    if (node.kind !== 'diagnostic-category') return [];
    return (this.report?.checks ?? []).flatMap((check, index) =>
      check.category === node.category
        ? [{ kind: 'diagnostic-check' as const, checkId: check.id, index }]
        : [],
    );
  }

  protected nodeId(node: DiagnosticsNode): string {
    return node.kind === 'diagnostic-category'
      ? `diagnostic-category:${node.category}`
      : `diagnostic-check:${node.index}:${node.checkId}`;
  }

  protected treeItem(node: DiagnosticsNode): vscode.TreeItem {
    if (node.kind === 'diagnostic-category') return this.categoryItem(node.category);
    const check = this.checkOf(node);
    return check === undefined
      ? new vscode.TreeItem(node.checkId, vscode.TreeItemCollapsibleState.None)
      : this.checkItem(check);
  }

  /** The check a node points at, if the current report still has it at that index. */
  private checkOf(node: DiagnosticCheckNode): DiagnosticCheck | undefined {
    const check = this.report?.checks[node.index];
    return check?.id === node.checkId ? check : undefined;
  }

  private categoryItem(category: CheckCategory): vscode.TreeItem {
    const checks = (this.report?.checks ?? []).filter((check) => check.category === category);
    const worst = worstSeverity(checks);
    const label = msg.diagnosticCategoryLabel(category);
    const summary = msg.categorySummary(
      checks.filter((check) => check.severity === 'error').length,
      checks.filter((check) => check.severity === 'warning').length,
    );
    const item = new vscode.TreeItem(
      label,
      SEVERITY_RANK[worst] >= SEVERITY_RANK.warning
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed,
    );
    item.description = summary;
    item.iconPath = severityIcon(worst);
    item.tooltip = msg.categoryAccessibility(label, summary);
    item.contextValue = contextValue(CONTEXT_VALUES.diagnostic, ['category', worst]);
    item.accessibilityInformation = { label: msg.categoryAccessibility(label, summary) };
    return item;
  }

  private checkItem(check: DiagnosticCheck): vscode.TreeItem {
    const description = msg.describeCheck(check);
    const title = plainText(description.title);
    const detail =
      description.detail === undefined
        ? undefined
        : plainText(description.detail, Number.MAX_SAFE_INTEGER);
    const severity = msg.severityText(check.severity);
    const command = recoveryCommand(check);
    const item = new vscode.TreeItem(title, vscode.TreeItemCollapsibleState.None);
    item.description = severity;
    item.iconPath = severityIcon(check.severity);
    const tooltip = new TooltipBuilder()
      .title(title)
      .line(detail)
      .line(msg.checkSeverityLine(severity));
    if (check.errorCode !== undefined) tooltip.line(msg.checkErrorCodeLine(check.errorCode));
    if (command !== undefined) tooltip.line(msg.checkActionLine(command.title));
    item.tooltip = tooltip.build();
    if (command !== undefined) item.command = command;
    item.contextValue = contextValue(CONTEXT_VALUES.diagnostic, [
      'check',
      check.severity,
      command === undefined ? '' : 'recovery',
    ]);
    item.accessibilityInformation = { label: msg.checkAccessibility(title, severity, detail) };
    return item;
  }
}
