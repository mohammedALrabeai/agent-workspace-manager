/**
 * Shared plumbing of the command handlers: the context every handler receives and small helpers for the
 * current window (workspace identity, window account, progress). Handlers never keep state of their own.
 */
import type { PlatformPath } from 'node:path';
import * as vscode from 'vscode';
import type { AccountView } from '../../modules/accounts/types';
import type { WorkspaceRef } from '../../modules/history/types';
import { pathLibrary } from '../../modules/workspaces/workspace-identity';
import type { CommandId } from '../../shared/ids';
import type { AppServices } from '../app-services';
import { WORKBENCH_COMMANDS } from '../notifications/error-presenter';
import type { AccountNode } from '../views/nodes';
import type { ViewsApi } from '../views/views-api';

/** Handlers receive the first command argument (a tree node or a structured automation argument). */
export type CommandHandler = (arg?: unknown) => Promise<void>;

export type CommandTable = { readonly [Id in CommandId]?: CommandHandler };

export interface CommandContext {
  readonly services: AppServices;
  readonly views: ViewsApi;
}

export function accountNode(accountId: string): AccountNode {
  return { kind: 'account', accountId };
}

export function windowAccountId(ctx: CommandContext): string | undefined {
  return ctx.services.windowAccount.state().selectedAccountId;
}

/** Key and canonical path of the workspace open in this window; undefined when it cannot be bound. */
export async function currentWorkspaceRef(ctx: CommandContext): Promise<WorkspaceRef | undefined> {
  const identity = await ctx.services.bindings.identify(ctx.services.workspace.describe());
  return identity.bindable ? { key: identity.key, path: identity.path } : undefined;
}

/** Canonical folder paths of this window (matched against the recorded cwd of sessions). */
export async function canonicalWorkspaceFolders(ctx: CommandContext): Promise<readonly string[]> {
  const { folders } = ctx.services.workspace.describe();
  return Promise.all(folders.map((folder) => ctx.services.platform.paths.canonicalize(folder)));
}

/**
 * `node:path` flavour of the platform the services were created for. Commands build and split paths with
 * it instead of the host's `node:path`, so path syntax always follows the injected PlatformAdapter.
 */
export function platformPath(ctx: CommandContext): PlatformPath {
  return pathLibrary(ctx.services.platform.info.id);
}

/** Home-relative display form of a path ("~/…"). */
export function displayPath(ctx: CommandContext, path: string): string {
  return ctx.services.platform.paths.toDisplayPath(path);
}

/** Display path of an account's configuration folder. */
export function accountFolder(ctx: CommandContext, view: AccountView): string {
  return displayPath(ctx, view.configDirPath);
}

/** Display language, clock and path display for documents and time formatting. */
export function documentEnvironment(ctx: CommandContext): {
  readonly language: string;
  readonly now: Date;
  readonly displayPath: (path: string) => string;
} {
  return {
    language: ctx.services.environment.language,
    now: ctx.services.clock.now(),
    displayPath: (path) => displayPath(ctx, path),
  };
}

/** Discreet progress in the status bar (background work the user does not wait for actively). */
export function withWindowProgress<T>(title: string, task: () => Promise<T>): Promise<T> {
  return Promise.resolve(
    vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title }, task),
  );
}

/** Progress notification for work the user waits for; `task` may honour cancellation between steps. */
export function withNotificationProgress<T>(
  title: string,
  task: (report: (message: string) => void, isCancelled: () => boolean) => Promise<T>,
  cancellable = false,
): Promise<T> {
  return Promise.resolve(
    vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable },
      (progress, token) =>
        task(
          (message) => progress.report({ message }),
          () => token.isCancellationRequested,
        ),
    ),
  );
}

/** Reveals a file or folder in the operating system's file manager. */
export async function revealInOS(path: string): Promise<void> {
  await vscode.commands.executeCommand(WORKBENCH_COMMANDS.revealFileInOS, vscode.Uri.file(path));
}
