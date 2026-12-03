/**
 * Everything the UI layer (views, status bar, commands) needs, built once by the composition root
 * (src/extension.ts). UI code depends on these interfaces only, which keeps it testable with fakes.
 */
import type { ClaudeRuntime, LaunchSpecBuilder } from '../adapters/claude/types';
import type { PlatformAdapter } from '../adapters/platforms/types';
import type {
  EnvironmentInfo,
  MementoPort,
  OfficialExtensionPort,
  SettingsPort,
  TerminalPort,
  WorkspacePort,
} from '../adapters/vscode/ports';
import type { Logger } from '../core/logger';
import type { AccountService } from '../modules/accounts/types';
import type { LoginService } from '../modules/authentication/types';
import type { BackupService } from '../modules/backup/types';
import type { DiagnosticsService, ReportExporter } from '../modules/diagnostics/types';
import type { HistoryPolicyService } from '../modules/history/types';
import type { TransactionManager } from '../modules/recovery/types';
import type { TrustGuard } from '../modules/security/trust-guard';
import type {
  ResumeService,
  SessionCatalog,
  SessionImportService,
} from '../modules/sessions/types';
import type { ExtensionSettings } from '../modules/settings/types';
import type { PanelAccountService, WindowAccountService } from '../modules/switching/types';
import type { WorkspaceBindingService } from '../modules/workspaces/types';
import type { Clock } from '../shared/clock';

export interface AppServices {
  readonly accounts: AccountService;
  readonly login: LoginService;
  readonly windowAccount: WindowAccountService;
  readonly panelAccount: PanelAccountService;
  readonly bindings: WorkspaceBindingService;
  readonly sessions: SessionCatalog;
  readonly resume: ResumeService;
  readonly imports: SessionImportService;
  readonly history: HistoryPolicyService;
  readonly backup: BackupService;
  readonly transactions: TransactionManager;
  readonly diagnostics: DiagnosticsService;
  readonly reportExporter: ReportExporter;
  readonly settings: ExtensionSettings;
  readonly runtime: ClaudeRuntime;
  readonly launchSpecs: LaunchSpecBuilder;
  readonly trust: TrustGuard;
  readonly workspace: WorkspacePort;
  readonly terminal: TerminalPort;
  /** VS Code settings access with explicit targets (backup/restore of settings). */
  readonly settingsPort: SettingsPort;
  readonly official: OfficialExtensionPort;
  readonly platform: PlatformAdapter;
  readonly environment: EnvironmentInfo;
  /** ExtensionContext.workspaceState (per workspace): view filters, manual choices. */
  readonly workspaceState: MementoPort;
  readonly logger: Logger;
  readonly clock: Clock;
  /** Absolute path of ~/.agent-workspace-manager. */
  readonly dataRoot: string;
  /** Absolute path of the quarantine folder inside the data root. */
  readonly quarantineRoot: string;
  readonly extensionVersion: string;
  /** Reveals the extension's log output channel. */
  showLogs(): void;
}
