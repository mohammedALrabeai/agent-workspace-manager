/**
 * Registers the five tree views of the "Agent Workspace" container and returns the ViewsApi the
 * commands drive (refresh, session filter, diagnostics report, reveal). The views also maintain the
 * custom context keys (../context-keys.ts), the Restricted Mode / unsupported-environment notices
 * (TreeView.message) and the pending-recovery badge.
 *
 * Views re-render on the services' change events; session listings are re-read only when what they
 * depend on changes (window account, history policy, workspace folders, filter, list settings).
 */
import * as vscode from 'vscode';

import { DisposableStore } from '../../core/events';
import type { DiagnosticReport } from '../../modules/diagnostics/types';
import type { ExtensionSettingsSnapshot } from '../../modules/settings/types';
import type { WindowAccountState } from '../../modules/switching/types';
import { isUuid } from '../../shared/clock';
import { VIEWS } from '../../shared/ids';
import type { AppServices } from '../app-services';
import { ContextKeysController } from '../context-keys';
import * as msg from '../messages/views';
import { AccountsProvider } from './accounts-provider';
import { DiagnosticsProvider } from './diagnostics-provider';
import { TimeFormatter } from './format';
import type {
  AccountNode,
  BindingGroupNode,
  BindingNode,
  DiagnosticCategoryNode,
  DiagnosticCheckNode,
  MessageNode,
  SessionGroupNode,
  SessionNode,
  ToolNode,
} from './nodes';
import { SessionFilterStore, isSessionFilterActive } from './session-filter';
import { SessionsProvider } from './sessions-provider';
import { ToolsProvider } from './tools-provider';
import { environmentSupport, viewNotice, type EnvironmentSupport } from './view-notices';
import type { SessionFilterState, ViewsApi } from './views-api';
import { WorkspacesProvider } from './workspaces-provider';

export interface ViewsContext {
  readonly subscriptions: Array<{ dispose(): unknown }>;
  readonly workspaceState: Pick<vscode.Memento, 'get' | 'update'>;
}

/** Relative times in visible views ("verified · 2 hours ago") are refreshed this often. */
export const VIEW_REFRESH_MS = 60_000;

interface NoticeTarget {
  readonly onDidRenderRoot: vscode.Event<number>;
}

class ViewsController implements ViewsApi {
  private readonly store = new DisposableStore();
  private readonly time: TimeFormatter;
  private readonly support: EnvironmentSupport;
  private readonly filter: SessionFilterStore;
  private readonly contextKeys: ContextKeysController;
  private readonly accounts: AccountsProvider;
  private readonly workspaces: WorkspacesProvider;
  private readonly sessions: SessionsProvider;
  private readonly tools: ToolsProvider;
  private readonly diagnostics: DiagnosticsProvider;
  private readonly accountsView: vscode.TreeView<AccountNode | MessageNode>;
  private readonly workspacesView: vscode.TreeView<BindingGroupNode | BindingNode | MessageNode>;
  private readonly sessionsView: vscode.TreeView<SessionGroupNode | SessionNode | MessageNode>;
  private readonly toolsView: vscode.TreeView<ToolNode | MessageNode>;
  private readonly diagnosticsView: vscode.TreeView<
    DiagnosticCategoryNode | DiagnosticCheckNode | MessageNode
  >;
  private selectedAccountId: string | undefined;
  private listSettings: Pick<ExtensionSettingsSnapshot, 'showPreviews' | 'maxSessionsPerAccount'>;
  private recoveryGeneration = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;

  constructor(
    context: ViewsContext,
    private readonly services: AppServices,
  ) {
    this.time = new TimeFormatter(services.environment.language, services.clock);
    this.support = environmentSupport(services.environment);
    this.filter = new SessionFilterStore(context.workspaceState);
    this.contextKeys = this.store.add(new ContextKeysController(services));
    this.accounts = this.store.add(new AccountsProvider(services, this.time));
    this.workspaces = this.store.add(new WorkspacesProvider(services, this.time));
    this.sessions = this.store.add(new SessionsProvider(services, this.filter, this.time));
    this.tools = this.store.add(new ToolsProvider(services));
    this.diagnostics = this.store.add(new DiagnosticsProvider(services));
    this.accountsView = this.store.add(
      vscode.window.createTreeView(VIEWS.accounts, { treeDataProvider: this.accounts }),
    );
    this.workspacesView = this.store.add(
      vscode.window.createTreeView(VIEWS.workspaces, {
        treeDataProvider: this.workspaces,
        showCollapseAll: true,
      }),
    );
    this.sessionsView = this.store.add(
      vscode.window.createTreeView(VIEWS.sessions, {
        treeDataProvider: this.sessions,
        showCollapseAll: true,
      }),
    );
    this.toolsView = this.store.add(
      vscode.window.createTreeView(VIEWS.tools, { treeDataProvider: this.tools }),
    );
    this.diagnosticsView = this.store.add(
      vscode.window.createTreeView(VIEWS.diagnostics, {
        treeDataProvider: this.diagnostics,
        showCollapseAll: true,
      }),
    );
    this.selectedAccountId = services.windowAccount.state().selectedAccountId;
    this.listSettings = services.settings.current();
  }

  start(): void {
    this.watchNotice('accounts', this.accounts, this.accountsView);
    this.watchNotice('workspaces', this.workspaces, this.workspacesView);
    this.watchNotice('sessions', this.sessions, this.sessionsView);
    this.watchNotice('tools', this.tools, this.toolsView);
    this.watchNotice('diagnostics', this.diagnostics, this.diagnosticsView);
    this.followServices();
    this.contextKeys.start();
    this.applyFilterState();
    this.refreshRecovery();
    this.timer = setInterval(() => this.refreshRelativeTimes(), VIEW_REFRESH_MS);
  }

  // ----------------------------------------------------------------------------------------------
  // ViewsApi
  // ----------------------------------------------------------------------------------------------

  refreshAccounts(): void {
    this.accounts.refresh();
    this.contextKeys.updateAccountCount();
  }

  refreshWorkspaces(): void {
    this.workspaces.refresh();
    this.contextKeys.updateWorkspaceBound();
  }

  refreshSessions(): void {
    this.sessions.refresh();
  }

  refreshTools(): void {
    this.tools.refresh();
    this.refreshRecovery();
  }

  async setSessionFilter(filter: SessionFilterState): Promise<void> {
    // The filter applies at once; persisting it may fail (reported to the caller) without leaving the
    // view and the context key out of step with what is shown.
    const persisted = this.filter.set(filter);
    this.applyFilterState();
    this.sessions.refresh();
    await persisted;
  }

  getSessionFilter(): SessionFilterState {
    return this.filter.get();
  }

  setDiagnosticsReport(report: DiagnosticReport | undefined): void {
    this.diagnostics.setReport(report);
    this.diagnosticsView.description =
      report === undefined
        ? undefined
        : msg.diagnosticsReportDescription(
            this.time.absoluteTime(report.generatedAt) ?? report.generatedAt,
          );
  }

  getDiagnosticsReport(): DiagnosticReport | undefined {
    return this.diagnostics.getReport();
  }

  async revealAccount(accountId: string): Promise<void> {
    if (!isUuid(accountId) || !(await this.accounts.contains(accountId))) return;
    await this.accountsView.reveal(this.accounts.nodeFor(accountId), {
      select: true,
      focus: true,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.timer);
    this.store.dispose();
  }

  // ----------------------------------------------------------------------------------------------
  // Internals
  // ----------------------------------------------------------------------------------------------

  private followServices(): void {
    const { services } = this;
    this.store.add(
      services.accounts.onDidChange(() => {
        this.accounts.refresh();
        this.workspaces.refresh();
        this.sessions.rerender();
      }),
    );
    this.store.add(
      services.bindings.onDidChange(() => {
        this.workspaces.refresh();
        this.accounts.refresh();
      }),
    );
    this.store.add(services.windowAccount.onDidChange((state) => this.onWindowAccount(state)));
    this.store.add(
      services.history.onDidChange(() => {
        this.sessions.refresh();
        this.tools.refresh();
      }),
    );
    this.store.add(
      services.workspace.onDidChange(() => {
        this.workspaces.refresh();
        this.sessions.refresh();
        this.tools.refresh();
      }),
    );
    this.store.add(services.workspace.onDidGrantTrust(() => this.refreshAll()));
    this.store.add(services.settings.onDidChange((settings) => this.onSettings(settings)));
  }

  /** Session listings depend on the selected account only, not on every phase transition. */
  private onWindowAccount(state: WindowAccountState): void {
    if (state.selectedAccountId === this.selectedAccountId) return;
    this.selectedAccountId = state.selectedAccountId;
    this.sessions.refresh();
    this.accounts.refresh();
  }

  private onSettings(settings: ExtensionSettingsSnapshot): void {
    const changed =
      settings.showPreviews !== this.listSettings.showPreviews ||
      settings.maxSessionsPerAccount !== this.listSettings.maxSessionsPerAccount;
    this.listSettings = settings;
    if (changed) this.sessions.refresh();
  }

  private refreshAll(): void {
    this.accounts.refresh();
    this.workspaces.refresh();
    this.sessions.refresh();
    this.tools.refresh();
    this.diagnostics.refresh();
    this.refreshRecovery();
  }

  private refreshRelativeTimes(): void {
    if (this.accountsView.visible) this.accounts.refresh();
    if (this.sessionsView.visible) this.sessions.rerender();
  }

  /** Shows the view's notice while it has items (an empty view keeps its welcome content). */
  private watchNotice(
    view: msg.NoticeView,
    provider: NoticeTarget,
    treeView: { message?: string },
  ): void {
    this.store.add(
      provider.onDidRenderRoot((rootItems) => {
        treeView.message =
          rootItems > 0
            ? viewNotice(view, this.services.workspace.describe().trusted, this.support)
            : undefined;
      }),
    );
  }

  private applyFilterState(): void {
    const filter = this.filter.get();
    const active = isSessionFilterActive(filter);
    this.contextKeys.setSessionsFiltered(active);
    this.sessionsView.description = active
      ? msg.sessionsFilterDescription(filter.text, (filter.accountIds?.length ?? 0) > 0)
      : undefined;
  }

  /** Counts interrupted operations for the tools badge, the recovery entry and the context key. */
  private refreshRecovery(): void {
    const generation = ++this.recoveryGeneration;
    this.services.transactions.findIncomplete().then(
      (journals) => {
        if (this.disposed || generation !== this.recoveryGeneration) return;
        const count = journals.length;
        this.toolsView.badge =
          count > 0 ? { value: count, tooltip: msg.recoveryBadgeTooltip(count) } : undefined;
        this.tools.setPendingRecovery(count);
        this.contextKeys.setPendingRecovery(count);
      },
      (error: unknown) => {
        this.services.logger.error('Interrupted operations could not be checked', error);
      },
    );
  }
}

/** Creates the views, registers them for disposal and returns the API the commands use. */
export function registerViews(context: ViewsContext, services: AppServices): ViewsApi {
  const controller = new ViewsController(context, services);
  context.subscriptions.push(controller);
  controller.start();
  return controller;
}
