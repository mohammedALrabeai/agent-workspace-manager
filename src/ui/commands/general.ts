/**
 * General commands: logs, settings, the getting-started walkthrough and the About & legal notice
 * (LEGAL_COMPLIANCE.md §9.3/§9.4, English or Arabic by the VS Code display language).
 */
import * as vscode from 'vscode';
import { COMMANDS, EXTENSION_ID, PREFIX, WALKTHROUGH } from '../../shared/ids';
import { WORKBENCH_COMMANDS } from '../notifications/error-presenter';
import { settingArg } from './args';
import type { CommandContext, CommandTable } from './context';
import { aboutMarkdown, openMarkdownDocument } from './documents';

/** Output view of the workbench (fallback when no log channel hook was wired). */
export const OUTPUT_VIEW_FOCUS_COMMAND = 'workbench.panel.output.focus';

async function showLogs(ctx: CommandContext): Promise<void> {
  if (ctx.hooks.showLogs !== undefined) {
    ctx.hooks.showLogs();
    return;
  }
  await vscode.commands.executeCommand(OUTPUT_VIEW_FOCUS_COMMAND);
}

/** Opens this extension's settings, or one of them when `{ setting }` names a known key. */
async function openSettings(arg: unknown): Promise<void> {
  const setting = settingArg(arg);
  const query = setting === undefined ? `@ext:${EXTENSION_ID}` : `${PREFIX}.${setting}`;
  await vscode.commands.executeCommand(WORKBENCH_COMMANDS.openSettings, query);
}

async function getStarted(): Promise<void> {
  await vscode.commands.executeCommand(WORKBENCH_COMMANDS.openWalkthrough, WALKTHROUGH, false);
}

async function about(ctx: CommandContext): Promise<void> {
  await openMarkdownDocument(
    aboutMarkdown(ctx.services.extensionVersion, ctx.services.environment.language),
  );
}

export function generalCommands(ctx: CommandContext) {
  return {
    [COMMANDS.showLogs]: () => showLogs(ctx),
    [COMMANDS.openSettings]: (arg?: unknown) => openSettings(arg),
    [COMMANDS.getStarted]: () => getStarted(),
    [COMMANDS.about]: () => about(ctx),
  } satisfies CommandTable;
}
