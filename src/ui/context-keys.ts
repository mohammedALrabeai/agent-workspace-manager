/**
 * Custom when-clause context keys (src/shared/ids.ts CONTEXT_KEYS) used by the manifest's menus and
 * viewsWelcome. Values are published with `setContext` only when they change. Values that need a
 * service call are computed asynchronously; a newer computation always wins over an older one, and a
 * failing service is logged and leaves the previous value in place.
 */
import * as vscode from 'vscode';

import { DisposableStore, type Disposable } from '../core/events';
import type { Logger } from '../core/logger';
import { CONTEXT_KEYS } from '../shared/ids';
import type { AppServices } from './app-services';
import { environmentSupport } from './views/view-notices';

export type ContextKeyName = (typeof CONTEXT_KEYS)[keyof typeof CONTEXT_KEYS];
export type ContextKeyValue = boolean | number | string;

type ExecuteCommand = (command: string, ...args: unknown[]) => Thenable<unknown>;

/** Publishes context keys, skipping values that did not change. */
export class ContextKeys {
  private readonly values = new Map<ContextKeyName, ContextKeyValue>();

  constructor(
    private readonly logger: Logger,
    private readonly execute: ExecuteCommand = vscode.commands.executeCommand,
  ) {}

  get(key: ContextKeyName): ContextKeyValue | undefined {
    return this.values.get(key);
  }

  set(key: ContextKeyName, value: ContextKeyValue): void {
    if (this.values.get(key) === value) return;
    this.values.set(key, value);
    Promise.resolve(this.execute('setContext', key, value)).catch((error: unknown) => {
      this.logger.error('A context key could not be set', error, { key });
    });
  }
}

export type ContextKeyServices = Pick<
  AppServices,
  | 'accounts'
  | 'bindings'
  | 'windowAccount'
  | 'official'
  | 'panelAccount'
  | 'workspace'
  | 'environment'
  | 'logger'
>;

/**
 * Keeps every CONTEXT_KEYS entry in sync with the services. The two view-owned keys (sessionsFiltered,
 * pendingRecovery) are published by the views through setSessionsFiltered / setPendingRecovery.
 */
export class ContextKeysController implements Disposable {
  private readonly subscriptions = new DisposableStore();
  private readonly generations = new Map<ContextKeyName, number>();

  constructor(
    private readonly services: ContextKeyServices,
    readonly keys: ContextKeys = new ContextKeys(services.logger),
  ) {}

  /** Publishes the initial values and follows the services' change events. */
  start(): void {
    const { services } = this;
    this.keys.set(
      CONTEXT_KEYS.environmentSupported,
      environmentSupport(services.environment).supported,
    );
    this.updateWindowPhase();
    this.updateOfficialExtension();
    this.updateAccountCount();
    this.updateWorkspaceBound();
    this.subscriptions.add(services.windowAccount.onDidChange(() => this.updateWindowPhase()));
    this.subscriptions.add(services.official.onDidChange(() => this.updateOfficialExtension()));
    this.subscriptions.add(services.accounts.onDidChange(() => this.updateAccountCount()));
    this.subscriptions.add(services.bindings.onDidChange(() => this.updateWorkspaceBound()));
    this.subscriptions.add(services.workspace.onDidChange(() => this.updateWorkspaceBound()));
  }

  setSessionsFiltered(filtered: boolean): void {
    this.keys.set(CONTEXT_KEYS.sessionsFiltered, filtered);
  }

  setPendingRecovery(count: number): void {
    this.keys.set(CONTEXT_KEYS.pendingRecovery, count > 0);
  }

  updateAccountCount(): void {
    this.compute(
      CONTEXT_KEYS.accountCount,
      async () => (await this.services.accounts.list()).length,
    );
  }

  updateWorkspaceBound(): void {
    this.compute(CONTEXT_KEYS.workspaceBound, async () => {
      const resolution = await this.services.bindings.resolve(this.services.workspace.describe());
      return resolution.status === 'bound' || resolution.status === 'account-unavailable';
    });
  }

  dispose(): void {
    this.subscriptions.dispose();
  }

  private updateWindowPhase(): void {
    this.keys.set(CONTEXT_KEYS.windowPhase, this.services.windowAccount.state().phase);
  }

  private updateOfficialExtension(): void {
    this.keys.set(
      CONTEXT_KEYS.officialExtensionInstalled,
      this.services.official.detect().installed,
    );
    this.compute(CONTEXT_KEYS.panelSwitchAvailable, async () => {
      const preflight = await this.services.panelAccount.preflight();
      return (
        preflight.officialExtensionInstalled &&
        preflight.versionSupported &&
        preflight.environmentSupported
      );
    });
  }

  /** Runs a computation; only the newest one per key may publish its result. */
  private compute(key: ContextKeyName, read: () => Promise<ContextKeyValue>): void {
    const generation = (this.generations.get(key) ?? 0) + 1;
    this.generations.set(key, generation);
    read().then(
      (value) => {
        if (this.generations.get(key) === generation) this.keys.set(key, value);
      },
      (error: unknown) => {
        this.services.logger.error('A context key could not be computed', error, { key });
      },
    );
  }
}
