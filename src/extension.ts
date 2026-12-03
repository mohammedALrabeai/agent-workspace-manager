/**
 * Extension entry point (ARCHITECTURE.md §4, ADR-0015). VS Code activates the extension once start-up has
 * finished, or earlier through one of its commands, views or its walkthrough.
 *
 * activate():
 *  1. logging: the "Agent Workspace Manager" log channel behind the redacting logger (home folder as "~");
 *  2. services: createAppServices() builds every implementation once - no CLI run, no transcript read;
 *  3. UI: the views (which keep the custom context keys up to date), the commands, the status bar item;
 *  4. in a local desktop window:
 *     a. the window account (binding, terminal environment, conflicts, presence). A failure is logged and
 *        shown through the error presenter; activation goes on;
 *     b. a registry that could not be loaded (damaged file kept aside, newer schema) is reported, with
 *        "Restore Backup" and "Show Logs";
 *     c. interrupted operations are reported with "Recover Operations" - never rolled back here
 *        (ADR-0004: recovery is always the user's choice);
 *     d. retention of automatic backups runs in the background; the backups of interrupted operations
 *        and those the panel account may still restore are protected;
 *     e. the getting-started walkthrough opens once per VS Code profile.
 *     A remote or web window runs in limited mode instead: views and commands exist, the window account
 *     is never initialized, and the limited-mode message is shown;
 *  5. returns the test API ({ services, views }) only in VS Code's test harness with AWM_TEST_MODE=1.
 * Activation never throws. deactivate() disposes everything and withdraws this window's presence.
 */
import * as os from 'node:os';
import * as vscode from 'vscode';

import { OutputChannelLogSink } from './adapters/vscode';
import { createAppServices, type AppComposition } from './composition';
import { toAwmError } from './core/errors';
import { createLogger, NULL_LOGGER, type Logger } from './core/logger';
import type { RedactionContext } from './core/redaction';
import type { TransactionJournal } from './domain/transactions';
import { evaluateEnvironment, type EnvironmentSupport } from './modules/compatibility';
import { COMMANDS, WALKTHROUGH } from './shared/ids';
import type { AppServices } from './ui/app-services';
import { registerCommands } from './ui/commands';
import { errorMessages, RECOVERY_LABELS } from './ui/messages/errors';
import { unsupportedRemoteNotice, unsupportedWebNotice } from './ui/messages/views';
import { presentError, WORKBENCH_COMMANDS } from './ui/notifications/error-presenter';
import { commandAction, notifyInfo, notifyWarning } from './ui/notifications/notifier';
import { registerStatusBar } from './ui/status-bar/status-bar-controller';
import { registerViews } from './ui/views';
import type { ViewsApi } from './ui/views/views-api';

/** globalState key (per VS Code profile): the getting-started walkthrough was opened once. */
export const WALKTHROUGH_SHOWN_KEY = 'awm.walkthroughShown';
/** Environment variable that makes activate() return the test API (end-to-end tests only). */
export const TEST_MODE_VARIABLE = 'AWM_TEST_MODE';

/** Returned by activate() only in VS Code's test harness with AWM_TEST_MODE=1 (see isTestHarness). */
export interface ExtensionTestApi {
  readonly services: AppServices;
  readonly views: ViewsApi;
}

type Subscription = { dispose(): unknown };

/** What one activation created. Closed by deactivate(), or when VS Code disposes the subscriptions. */
class ActivationScope implements vscode.Disposable {
  /** Views, commands and the status bar item: disposed first. */
  readonly ui: Subscription[] = [];
  composition: AppComposition | undefined;
  private closing: Promise<void> | undefined;

  constructor(
    readonly sink: OutputChannelLogSink,
    readonly logger: Logger,
  ) {}

  /** UI, then services (this window's presence is withdrawn), then the log channel. Idempotent. */
  close(): Promise<void> {
    return (this.closing ??= this.closeNow());
  }

  dispose(): void {
    void this.close();
  }

  private async closeNow(): Promise<void> {
    for (const item of this.ui.splice(0).reverse()) {
      try {
        item.dispose();
      } catch (error) {
        this.logger.warn('A view or command could not be disposed', {
          code: toAwmError(error).code,
        });
      }
    }
    const composition = this.composition;
    this.composition = undefined;
    if (composition !== undefined) {
      composition.disposables.dispose();
      try {
        await composition.services.windowAccount.settled();
      } catch (error) {
        this.logger.warn('Window presence could not be withdrawn', {
          code: toAwmError(error).code,
        });
      }
    }
    this.sink.dispose();
  }
}

let current: ActivationScope | undefined;

export async function activate(
  context: vscode.ExtensionContext,
): Promise<ExtensionTestApi | undefined> {
  // Only tests activate twice in one extension host: the previous activation is closed first.
  await deactivate();
  let scope: ActivationScope | undefined;
  try {
    const sink = new OutputChannelLogSink();
    scope = new ActivationScope(sink, createLogger(sink, redactionContext()));
    current = scope;
    context.subscriptions.push(scope);
    return await start(scope, context);
  } catch (error) {
    // Every step handles its own failures; this is the last line of defence (e.g. no home folder).
    void presentError(error, { logger: scope?.logger ?? NULL_LOGGER }, 'activation');
    return undefined;
  }
}

export async function deactivate(): Promise<void> {
  const scope = current;
  current = undefined;
  await scope?.close();
}

async function start(
  scope: ActivationScope,
  context: vscode.ExtensionContext,
): Promise<ExtensionTestApi | undefined> {
  const { logger } = scope;
  const composition = createAppServices(context, {
    logger,
    showLogs: () => scope.sink.show(),
  });
  scope.composition = composition;
  const { services } = composition;
  const views = registerViews(
    { subscriptions: scope.ui, workspaceState: context.workspaceState },
    services,
  );
  registerCommands({ subscriptions: scope.ui }, services, views);
  registerStatusBar({ subscriptions: scope.ui }, services);

  const support = evaluateEnvironment(services.environment);
  logger.info('Agent Workspace Manager activated', {
    version: services.extensionVersion,
    platform: services.platform.info.id,
    vscode: services.environment.vscodeVersion,
    supported: support.supported,
    reason: support.reason,
  });
  if (support.supported) {
    await startWindow(composition, context.globalState, logger);
  } else {
    announceLimitedMode(support, logger);
  }
  return isTestHarness(context) ? { services, views } : undefined;
}

/**
 * The test API is exposed only inside VS Code's own test harness (an extension-test run started with
 * `--extensionTestsPath`) that also sets AWM_TEST_MODE=1. A normally installed extension never returns it,
 * whatever the environment of the VS Code process contains, so other extensions cannot reach the
 * services through `extensions.getExtension(...).exports` (THREAT_MODEL.md T19).
 */
function isTestHarness(context: vscode.ExtensionContext): boolean {
  return (
    context.extensionMode === vscode.ExtensionMode.Test && process.env[TEST_MODE_VARIABLE] === '1'
  );
}

/** Steps 4a-4e of a local desktop window. */
async function startWindow(
  composition: AppComposition,
  globalState: vscode.Memento,
  logger: Logger,
): Promise<void> {
  const { services } = composition;
  await composition.prepare();
  await initializeWindowAccount(services);
  reportRegistryProblem(composition, logger);
  const incomplete = await interruptedOperations(services, logger);
  if (incomplete !== undefined) {
    if (incomplete.length > 0) offerRecovery(incomplete.length, logger);
    // Without the list of interrupted operations their backups cannot be protected: no retention then.
    void applyRetention(composition, incomplete, logger);
  }
  await openWalkthroughOnce(globalState, logger);
}

async function initializeWindowAccount(services: AppServices): Promise<void> {
  try {
    await services.windowAccount.initialize();
  } catch (error) {
    // The presenter logs the failure; the window stays usable without an account.
    void presentError(error, services, 'window-account');
  }
}

function reportRegistryProblem(composition: AppComposition, logger: Logger): void {
  const problem = composition.registry.lastLoadError;
  if (problem === undefined) return;
  // A file written by a newer version of the extension is not damaged: restoring an old backup over
  // it is never offered (and would be refused); the remedy is to update the extension.
  const newerVersion = problem.details.reason === 'newer-schema';
  logger.warn('The registry could not be loaded', { code: problem.code, newerVersion });
  const actions = [
    ...(newerVersion
      ? []
      : [commandAction(RECOVERY_LABELS.restoreBackup(), COMMANDS.backupRestore)]),
    commandAction(RECOVERY_LABELS.showLogs(), COMMANDS.showLogs),
  ];
  showNotification(notifyWarning(errorMessages.notification(problem.code), ...actions), logger);
}

async function interruptedOperations(
  services: AppServices,
  logger: Logger,
): Promise<readonly TransactionJournal[] | undefined> {
  try {
    return await services.transactions.findIncomplete();
  } catch (error) {
    logger.error('Interrupted operations could not be looked up', error);
    return undefined;
  }
}

/** Offers recovery; rolling back is left to the user (recovery.recover asks before it changes files). */
function offerRecovery(count: number, logger: Logger): void {
  logger.warn('Interrupted operations found; recovery is offered to the user', { count });
  showNotification(
    notifyWarning(
      errorMessages.notification('AWM-TX-001'),
      commandAction(RECOVERY_LABELS.recoverOperations(), COMMANDS.recoveryRecover),
    ),
    logger,
  );
}

async function applyRetention(
  composition: AppComposition,
  incomplete: readonly TransactionJournal[],
  logger: Logger,
): Promise<void> {
  try {
    await composition.services.backup.applyRetention(composition.retentionPolicy(incomplete));
  } catch (error) {
    logger.error('Backup retention failed', error);
  }
}

async function openWalkthroughOnce(globalState: vscode.Memento, logger: Logger): Promise<void> {
  if (globalState.get<unknown>(WALKTHROUGH_SHOWN_KEY) !== undefined) return;
  try {
    // Recorded first: a walkthrough that cannot be opened is never retried at every start-up.
    await globalState.update(WALKTHROUGH_SHOWN_KEY, true);
    await vscode.commands.executeCommand(WORKBENCH_COMMANDS.openWalkthrough, WALKTHROUGH, false);
  } catch (error) {
    logger.warn('The getting-started walkthrough could not be opened', {
      code: toAwmError(error).code,
    });
  }
}

function announceLimitedMode(support: EnvironmentSupport, logger: Logger): void {
  logger.info('Limited mode: accounts are not managed in this window', { reason: support.reason });
  const notice =
    support.reason === 'remote' && support.remoteName !== undefined
      ? unsupportedRemoteNotice(support.remoteName)
      : unsupportedWebNotice();
  showNotification(notifyInfo(notice), logger);
}

/** Shows a notification without waiting for the user; a failing follow-up action is logged. */
function showNotification(notification: Promise<void>, logger: Logger): void {
  notification.catch((error: unknown) => {
    logger.error('A notification action failed', error);
  });
}

/** The home folder is replaced by "~" in every log line (when it can be determined). */
function redactionContext(): RedactionContext {
  try {
    return { homeDir: os.homedir() };
  } catch {
    return {};
  }
}
