/**
 * The window-account status bar item (UX_GUIDELINES.md §2, FR-UX-02): one left-aligned item that opens
 * the account switcher. It re-renders when the window state, the settings or the accounts change, and
 * once a minute so relative times ("verified 2 hours ago") stay true. Hidden when
 * `agentWorkspaceManager.statusBar.enabled` is off.
 */
import * as vscode from 'vscode';

import { DisposableStore } from '../../core/events';
import type { AccountView } from '../../modules/accounts/types';
import { COMMANDS } from '../../shared/ids';
import type { AppServices } from '../app-services';
import * as msg from '../messages/views';
import { TimeFormatter } from '../views/format';
import { presentStatus } from './status-presentation';

export const STATUS_BAR_ITEM_ID = 'agentWorkspaceManager.account';
/** Left side, high priority: the window's account concerns the whole window. */
export const STATUS_BAR_PRIORITY = 100;
/** Refresh interval of the relative times in the tooltip and the accessible label. */
export const STATUS_REFRESH_MS = 60_000;

export type StatusBarServices = Pick<
  AppServices,
  'windowAccount' | 'accounts' | 'settings' | 'platform' | 'environment' | 'clock' | 'logger'
>;

export class StatusBarController implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly subscriptions = new DisposableStore();
  private readonly time: TimeFormatter;
  private readonly timer: ReturnType<typeof setInterval>;
  private generation = 0;
  private disposed = false;

  constructor(private readonly services: StatusBarServices) {
    this.time = new TimeFormatter(services.environment.language, services.clock);
    this.item = vscode.window.createStatusBarItem(
      STATUS_BAR_ITEM_ID,
      vscode.StatusBarAlignment.Left,
      STATUS_BAR_PRIORITY,
    );
    this.item.name = msg.statusBarName();
    this.item.command = COMMANDS.switchAccount;
    this.subscriptions.add(services.windowAccount.onDidChange(() => this.update()));
    this.subscriptions.add(services.settings.onDidChange(() => this.update()));
    this.subscriptions.add(services.accounts.onDidChange(() => this.update()));
    this.timer = setInterval(() => this.update(), STATUS_REFRESH_MS);
  }

  /** Schedules a render (fire-and-forget; failures are logged). */
  update(): void {
    void this.render();
  }

  /** Renders the current state; a newer render always wins over an older one still loading. */
  async render(): Promise<void> {
    const generation = ++this.generation;
    try {
      const settings = this.services.settings.current();
      if (!settings.statusBarEnabled) {
        this.item.hide();
        return;
      }
      const accounts = await this.readAccounts();
      if (this.disposed || generation !== this.generation) return;
      const presentation = presentStatus(
        {
          state: this.services.windowAccount.state(),
          accounts,
          showIdentity: settings.showIdentityInTooltip,
          displayPath: (path) => this.services.platform.paths.toDisplayPath(path),
        },
        this.time,
      );
      this.item.text = presentation.text;
      this.item.tooltip = presentation.tooltip;
      this.item.backgroundColor =
        presentation.backgroundColorId === undefined
          ? undefined
          : new vscode.ThemeColor(presentation.backgroundColorId);
      this.item.accessibilityInformation = { label: presentation.accessibilityLabel };
      this.item.show();
    } catch (error) {
      this.services.logger.error('The status bar could not be updated', error);
    }
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
    this.subscriptions.dispose();
    this.item.dispose();
  }

  private async readAccounts(): Promise<readonly AccountView[] | undefined> {
    try {
      return await this.services.accounts.list();
    } catch (error) {
      this.services.logger.error('Accounts are not available for the status bar', error);
      return undefined;
    }
  }
}

/** Creates the status bar item, renders it once and registers it for disposal. */
export function registerStatusBar(
  context: { readonly subscriptions: Array<{ dispose(): unknown }> },
  services: StatusBarServices,
): StatusBarController {
  const controller = new StatusBarController(services);
  context.subscriptions.push(controller);
  controller.update();
  return controller;
}
