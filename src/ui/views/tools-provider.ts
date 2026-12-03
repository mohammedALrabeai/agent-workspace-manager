/**
 * Settings & Tools view (UX_GUIDELINES.md §2): fixed entries, each running one command or opening the
 * Settings editor filtered to this extension (`@ext:`) and to one section (`@id:` filters). The
 * recovery entry shows how many interrupted operations wait for recovery; index.ts also shows that
 * count as the view badge.
 */
import * as vscode from 'vscode';

import type { HistoryPolicyMode } from '../../domain/history';
import {
  COMMANDS,
  CONTEXT_VALUES,
  EXTENSION_ID,
  PREFIX,
  SETTINGS,
  contextValue,
} from '../../shared/ids';
import type { AppServices } from '../app-services';
import * as msg from '../messages/views';
import { languageName } from './format';
import type { MessageNode, ToolId, ToolNode } from './nodes';
import { TreeProvider } from './tree-provider';

export type ToolsViewServices = Pick<
  AppServices,
  'history' | 'bindings' | 'workspace' | 'environment' | 'extensionVersion' | 'logger'
>;

export const TOOL_IDS: readonly ToolId[] = [
  'history-policy',
  'retention',
  'backups',
  'restore-settings',
  'recovery',
  'account-preferences',
  'platform-settings',
  'language',
  'advanced',
  'about',
];

export const OPEN_SETTINGS_COMMAND = 'workbench.action.openSettings';
export const CONFIGURE_LOCALE_COMMAND = 'workbench.action.configureLocale';

type SettingKey = (typeof SETTINGS)[keyof typeof SETTINGS];

/** Settings editor query: this extension's settings, restricted to the given setting ids. */
export function settingsQuery(keys: readonly SettingKey[]): string {
  return [`@ext:${EXTENSION_ID}`, ...keys.map((key) => `@id:${PREFIX}.${key}`)].join(' ');
}

export interface ToolAction {
  readonly command: string;
  readonly args?: readonly unknown[];
}

export const TOOL_ACTIONS: Readonly<Record<ToolId, ToolAction>> = {
  'history-policy': { command: COMMANDS.historyShowPolicy },
  retention: { command: COMMANDS.historyShowRetention },
  backups: { command: COMMANDS.backupOpenFolder },
  'restore-settings': { command: COMMANDS.backupRestoreOriginalSettings },
  recovery: { command: COMMANDS.recoveryRecover },
  'account-preferences': {
    command: OPEN_SETTINGS_COMMAND,
    args: [
      settingsQuery([
        SETTINGS.accountsRoot,
        SETTINGS.verificationVerifyOnWindowOpen,
        SETTINGS.verificationMaxAgeMinutes,
        SETTINGS.statusBarEnabled,
        SETTINGS.statusBarShowIdentityInTooltip,
        SETTINGS.sessionsShowPreviews,
        SETTINGS.sessionsMaxPerAccount,
      ]),
    ],
  },
  'platform-settings': {
    command: OPEN_SETTINGS_COMMAND,
    args: [
      settingsQuery([
        SETTINGS.claudeExecutablePath,
        SETTINGS.claudeUseOfficialExtensionBinary,
        SETTINGS.terminalApplyToNewTerminals,
        SETTINGS.terminalSkipIdeAutoInstall,
      ]),
    ],
  },
  language: { command: CONFIGURE_LOCALE_COMMAND },
  advanced: {
    command: OPEN_SETTINGS_COMMAND,
    args: [
      settingsQuery([
        SETTINGS.historyEnableGlobalSharing,
        SETTINGS.backupMaxAutomaticBackups,
        SETTINGS.backupMaxAgeDays,
        SETTINGS.diagnosticsRedactReports,
      ]),
    ],
  },
  about: { command: COMMANDS.about },
};

const TOOL_ICONS: Readonly<Record<ToolId, string>> = {
  'history-policy': 'shield',
  retention: 'history',
  backups: 'save',
  'restore-settings': 'discard',
  recovery: 'debug-restart',
  'account-preferences': 'account',
  'platform-settings': 'tools',
  language: 'globe',
  advanced: 'settings-gear',
  about: 'law',
};

export class ToolsProvider extends TreeProvider<ToolNode> {
  private readonly nodes: readonly ToolNode[] = TOOL_IDS.map((toolId) => ({
    kind: 'tool',
    toolId,
  }));
  private policyMode: HistoryPolicyMode | undefined;
  private pendingRecovery = 0;

  constructor(private readonly services: ToolsViewServices) {
    super(services.logger);
  }

  /** Number of interrupted operations (shown on the recovery entry). */
  setPendingRecovery(count: number): void {
    if (count === this.pendingRecovery) return;
    this.pendingRecovery = count;
    this.refresh();
  }

  protected async rootNodes(): Promise<Array<ToolNode | MessageNode>> {
    this.policyMode = await this.currentPolicy();
    return [...this.nodes];
  }

  protected nodeId(node: ToolNode): string {
    return `tool:${node.toolId}`;
  }

  protected treeItem(node: ToolNode): vscode.TreeItem {
    const label = msg.toolLabel(node.toolId);
    const description = this.description(node.toolId);
    const action = TOOL_ACTIONS[node.toolId];
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    item.description = description;
    item.iconPath = new vscode.ThemeIcon(TOOL_ICONS[node.toolId]);
    item.tooltip = msg.toolTooltip(node.toolId);
    item.command = {
      command: action.command,
      title: label,
      ...(action.args === undefined ? {} : { arguments: [...action.args] }),
    };
    item.contextValue = contextValue(CONTEXT_VALUES.tool, [node.toolId]);
    item.accessibilityInformation = { label: msg.toolAccessibility(label, description) };
    return item;
  }

  private description(tool: ToolId): string | undefined {
    switch (tool) {
      case 'history-policy':
        return this.policyMode === undefined ? undefined : msg.policyModeText(this.policyMode);
      case 'recovery':
        return this.pendingRecovery > 0 ? msg.recoveryPendingText(this.pendingRecovery) : undefined;
      case 'language':
        return languageName(this.services.environment.language);
      case 'about':
        return msg.versionText(this.services.extensionVersion);
      case 'retention':
      case 'backups':
      case 'restore-settings':
      case 'account-preferences':
      case 'platform-settings':
      case 'advanced':
        return undefined;
    }
  }

  /** History policy of this workspace; undefined when the window cannot be assigned or on errors. */
  private async currentPolicy(): Promise<HistoryPolicyMode | undefined> {
    try {
      const identity = await this.services.bindings.identify(this.services.workspace.describe());
      if (!identity.bindable) return undefined;
      const policy = await this.services.history.policyFor({
        key: identity.key,
        path: identity.path,
      });
      return policy.mode;
    } catch (error) {
      this.logger.error('The history policy could not be read for the tools view', error);
      return undefined;
    }
  }
}
