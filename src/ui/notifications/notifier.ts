/**
 * Information and warning notifications with optional follow-up actions (UX_GUIDELINES.md §2): exactly one
 * notification per call, buttons with explicit verbs, and the chosen follow-up runs after the user clicked
 * it. Errors are not shown here: they go through the error presenter.
 */
import * as vscode from 'vscode';

export interface NotificationAction {
  /** Button label (localized, verb first). */
  readonly title: string;
  readonly run: () => unknown;
}

export type NotificationLevel = 'info' | 'warning';

/** Shows one notification and runs the chosen action (awaited when it returns a promise). */
export async function notify(
  level: NotificationLevel,
  message: string,
  ...actions: readonly NotificationAction[]
): Promise<void> {
  const titles = actions.map((action) => action.title);
  const choice =
    level === 'info'
      ? await vscode.window.showInformationMessage(message, ...titles)
      : await vscode.window.showWarningMessage(message, ...titles);
  const chosen = actions.find((action) => action.title === choice);
  if (chosen !== undefined) await chosen.run();
}

export function notifyInfo(
  message: string,
  ...actions: readonly NotificationAction[]
): Promise<void> {
  return notify('info', message, ...actions);
}

export function notifyWarning(
  message: string,
  ...actions: readonly NotificationAction[]
): Promise<void> {
  return notify('warning', message, ...actions);
}

/** A follow-up that runs another command of this extension (which validates its own arguments). */
export function commandAction(
  title: string,
  command: string,
  ...args: readonly unknown[]
): NotificationAction {
  return { title, run: () => vscode.commands.executeCommand(command, ...args) };
}
