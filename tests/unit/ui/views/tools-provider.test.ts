import { beforeEach, describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { AwmError } from '../../../../src/core/errors';
import { COMMANDS, SETTINGS } from '../../../../src/shared/ids';
import type { ToolNode } from '../../../../src/ui/views/nodes';
import {
  CONFIGURE_LOCALE_COMMAND,
  OPEN_SETTINGS_COMMAND,
  TOOL_ACTIONS,
  TOOL_IDS,
  ToolsProvider,
  settingsQuery,
} from '../../../../src/ui/views/tools-provider';
import { createUiHarness, type UiHarness } from './support/ui-services';

let harness: UiHarness;
let provider: ToolsProvider;

async function items(): Promise<Map<string, vscode.TreeItem>> {
  const nodes = (await provider.getChildren()) as ToolNode[];
  return new Map(nodes.map((node) => [node.toolId, provider.getTreeItem(node)]));
}

beforeEach(() => {
  harness = createUiHarness();
  harness.bindings.identity = {
    bindable: true,
    key: 'key:/work/app',
    path: '/work/app',
    kind: 'folder',
    displayName: 'app',
  };
  provider = new ToolsProvider(harness.services);
});

describe('ToolsProvider', () => {
  it('lists every tool in the documented order', async () => {
    const nodes = (await provider.getChildren()) as ToolNode[];
    expect(nodes.map((node) => node.toolId)).toEqual([...TOOL_IDS]);
    expect(nodes.every((node) => node.kind === 'tool')).toBe(true);
  });

  it('gives every tool a label, icon, tooltip, command and contextValue', async () => {
    const rendered = await items();
    for (const tool of TOOL_IDS) {
      const entry = rendered.get(tool);
      expect(entry?.id).toBe(`tool:${tool}`);
      expect(entry?.label).toBeTruthy();
      expect(typeof entry?.tooltip).toBe('string');
      expect((entry?.iconPath as vscode.ThemeIcon).id).toBeTruthy();
      expect(entry?.contextValue).toBe(`awm.tool;${tool}`);
      expect(entry?.command?.command).toBe(TOOL_ACTIONS[tool].command);
      expect(entry?.command?.title).toBe(entry?.label);
      expect(entry?.accessibilityInformation?.label).toContain(String(entry?.label));
    }
  });

  it('maps tools to the documented commands', () => {
    expect(TOOL_ACTIONS['history-policy'].command).toBe(COMMANDS.historyShowPolicy);
    expect(TOOL_ACTIONS.retention.command).toBe(COMMANDS.historyShowRetention);
    expect(TOOL_ACTIONS.backups.command).toBe(COMMANDS.backupOpenFolder);
    expect(TOOL_ACTIONS['restore-settings'].command).toBe(COMMANDS.backupRestoreOriginalSettings);
    expect(TOOL_ACTIONS.recovery.command).toBe(COMMANDS.recoveryRecover);
    expect(TOOL_ACTIONS.language.command).toBe(CONFIGURE_LOCALE_COMMAND);
    expect(TOOL_ACTIONS.about.command).toBe(COMMANDS.about);
    for (const tool of ['account-preferences', 'platform-settings', 'advanced'] as const) {
      expect(TOOL_ACTIONS[tool].command).toBe(OPEN_SETTINGS_COMMAND);
      expect(String(TOOL_ACTIONS[tool].args?.[0])).toMatch(
        /^@ext:Intshar\.agent-workspace-manager @id:agentWorkspaceManager\./,
      );
    }
  });

  it('filters the Settings editor to sections that together cover every setting once', () => {
    const queried = (['account-preferences', 'platform-settings', 'advanced'] as const).flatMap(
      (tool) =>
        String(TOOL_ACTIONS[tool].args?.[0])
          .split(' ')
          .filter((part) => part.startsWith('@id:'))
          .map((part) => part.slice('@id:agentWorkspaceManager.'.length)),
    );
    expect([...queried].sort()).toEqual(Object.values(SETTINGS).sort());
    expect(settingsQuery([SETTINGS.statusBarEnabled])).toBe(
      '@ext:Intshar.agent-workspace-manager @id:agentWorkspaceManager.statusBar.enabled',
    );
  });

  it('passes the settings query as the command argument', async () => {
    const entry = (await items()).get('advanced');
    expect(entry?.command?.arguments).toEqual([TOOL_ACTIONS.advanced.args?.[0]]);
    expect((await items()).get('about')?.command?.arguments).toBeUndefined();
  });

  it('describes the history policy, language and version', async () => {
    harness.history.mode = 'per-project';
    const rendered = await items();
    expect(rendered.get('history-policy')?.description).toBe('shared for this project');
    expect(harness.history.policyCalls).toEqual([{ key: 'key:/work/app', path: '/work/app' }]);
    expect(rendered.get('language')?.description).toBe('English');
    expect(rendered.get('about')?.description).toBe('version 0.1.0');
    expect(rendered.get('backups')?.description).toBeUndefined();
    expect(rendered.get('recovery')?.description).toBeUndefined();
  });

  it('omits the policy when the window cannot be assigned or the policy fails', async () => {
    harness.bindings.identity = { bindable: false, reason: 'empty-window' };
    expect((await items()).get('history-policy')?.description).toBeUndefined();
    harness.bindings.identity = {
      bindable: true,
      key: 'k',
      path: '/p',
      kind: 'folder',
      displayName: 'p',
    };
    harness.history.failure = new AwmError('AWM-CFG-004');
    expect((await items()).get('history-policy')?.description).toBeUndefined();
    expect(harness.logs.lines.some((line) => line.level === 'error')).toBe(true);
  });

  it('shows pending recovery on the recovery entry and refreshes only on change', async () => {
    let changes = 0;
    provider.onDidChangeTreeData(() => changes++);
    provider.setPendingRecovery(2);
    provider.setPendingRecovery(2);
    expect(changes).toBe(1);
    const entry = (await items()).get('recovery');
    expect(entry?.description).toBe('needs attention: 2');
    expect(entry?.accessibilityInformation?.label).toBe(
      'Recover interrupted operations, needs attention: 2',
    );
    provider.setPendingRecovery(0);
    expect((await items()).get('recovery')?.description).toBeUndefined();
  });
});
