/**
 * Registers every command of package.json `contributes.commands` (ids from src/shared/ids.ts). Each
 * command runs through one runner that (1) asserts Workspace Trust for mutating commands before anything
 * is shown, (2) runs the handler of its area and (3) presents any failure as one localized notification
 * (never a stack trace). The handler table is typed so that a missing command is a compile error.
 */
import * as vscode from 'vscode';
import { COMMANDS, type CommandId } from '../../shared/ids';
import type { AppServices } from '../app-services';
import { presentError } from '../notifications/error-presenter';
import type { ViewsApi } from '../views/views-api';
import { accountCommands } from './accounts';
import { backupCommands } from './backup';
import type { CommandContext, CommandHandler, CommandHooks } from './context';
import { diagnosticsCommands } from './diagnostics';
import { generalCommands } from './general';
import { COMMAND_GUARDS } from './guards';
import { historyCommands } from './history';
import { sessionCommands } from './sessions';
import { createSettingsAccess } from './settings-access';
import { switchingCommands } from './switching';
import { workspaceCommands } from './workspaces';

export type { CommandHooks } from './context';
export { COMMAND_GUARDS } from './guards';

/** Every command id mapped to its handler. */
export function commandTable(ctx: CommandContext): { readonly [Id in CommandId]: CommandHandler } {
  return {
    ...accountCommands(ctx),
    ...switchingCommands(ctx),
    ...workspaceCommands(ctx),
    ...sessionCommands(ctx),
    ...historyCommands(ctx),
    ...backupCommands(ctx),
    ...diagnosticsCommands(ctx),
    ...generalCommands(ctx),
  };
}

/** Trust gate, handler, error presentation. Never rejects. */
export async function runCommand(
  ctx: CommandContext,
  id: CommandId,
  handler: CommandHandler,
  arg: unknown,
): Promise<void> {
  try {
    const operation = COMMAND_GUARDS[id];
    if (operation !== undefined) ctx.services.trust.assert(operation);
    await handler(arg);
  } catch (error) {
    await presentError(error, ctx.services, id);
  }
}

export function registerCommands(
  context: { readonly subscriptions: Array<{ dispose(): unknown }> },
  services: AppServices,
  views: ViewsApi,
  hooks: CommandHooks = {},
): void {
  const ctx: CommandContext = { services, views, settings: createSettingsAccess(), hooks };
  const table = commandTable(ctx);
  for (const id of Object.values(COMMANDS)) {
    const handler = table[id];
    context.subscriptions.push(
      vscode.commands.registerCommand(id, (arg?: unknown) => runCommand(ctx, id, handler, arg)),
    );
  }
}
