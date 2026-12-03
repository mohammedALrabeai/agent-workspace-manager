/**
 * Contract between the views (which implement it) and the commands (which drive it). Built by
 * `registerViews()` in src/ui/views/index.ts and handed to `registerCommands()`.
 */
import type { Disposable } from '../../core/events';
import type { DiagnosticReport } from '../../modules/diagnostics/types';

export interface SessionFilterState {
  /** Case-insensitive text matched against title, preview, branch and session id. */
  readonly text?: string;
  /** Restrict to these accounts (must still be allowed by the history policy). */
  readonly accountIds?: readonly string[];
}

export interface ViewsApi extends Disposable {
  refreshAccounts(): void;
  refreshWorkspaces(): void;
  /** Drops cached session listings and re-renders the Sessions view. */
  refreshSessions(): void;
  refreshTools(): void;
  /** Persists the filter (workspaceState) and updates the `sessionsFiltered` context key. */
  setSessionFilter(filter: SessionFilterState): Promise<void>;
  getSessionFilter(): SessionFilterState;
  /** Shows a diagnostics report in the Diagnostics view (undefined clears it). */
  setDiagnosticsReport(report: DiagnosticReport | undefined): void;
  getDiagnosticsReport(): DiagnosticReport | undefined;
  /** Reveals and selects an account in the Accounts view (e.g. after adding it). */
  revealAccount(accountId: string): Promise<void>;
}
