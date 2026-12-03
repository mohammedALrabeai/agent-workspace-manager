/**
 * Facts about the managed accounts that synchronous callers need, kept up to date from
 * AccountService.list() whenever the accounts change (in this or another window):
 *  - the colour of an account's terminal tab (LaunchSpecBuilder.colorOf), matched by the EXACT stored
 *    config-dir string (ADR-0009);
 *  - the identity values (e-mail addresses, organization names and ids) that exported diagnostic reports
 *    must hide (ReportExporterDeps.secrets).
 * Reads never wait for I/O; until the first refresh finished they answer from an empty list.
 */
import { toAwmError } from '../core/errors';
import type { Disposable } from '../core/events';
import type { Logger } from '../core/logger';
import type { AccountColor, AccountIdentity, ConfigDirRef } from '../domain/account';
import type { AccountService, AccountView } from '../modules/accounts/types';

export interface AccountFactsDeps {
  readonly accounts: Pick<AccountService, 'list' | 'onDidChange'>;
  readonly logger: Logger;
}

function sameConfigDir(a: ConfigDirRef, b: ConfigDirRef): boolean {
  if (a.kind === 'default' || b.kind === 'default') return a.kind === b.kind;
  return a.path === b.path;
}

/** Every identity value an account view carries (remembered, verified or held in memory). */
function identitiesOf(view: AccountView): ReadonlyArray<AccountIdentity | undefined> {
  return [
    view.identity,
    view.lastVerification?.identity,
    view.record.lastVerification?.identity,
    view.record.expectedIdentity,
  ];
}

export class AccountFacts implements Disposable {
  private readonly logger: Logger;
  private readonly subscription: Disposable;
  private views: readonly AccountView[] = [];
  private generation = 0;
  private disposed = false;

  constructor(private readonly deps: AccountFactsDeps) {
    this.logger = deps.logger.child('account-facts');
    this.subscription = deps.accounts.onDidChange(() => void this.refresh());
  }

  /** Re-reads the accounts; the newest refresh wins. Never rejects (failures keep the last facts). */
  async refresh(): Promise<void> {
    const generation = ++this.generation;
    try {
      const views = await this.deps.accounts.list();
      if (!this.disposed && generation === this.generation) this.views = views;
    } catch (error) {
      this.logger.warn('Accounts could not be read', { code: toAwmError(error).code });
    }
  }

  /** Colour of the account stored with exactly this config dir (undefined: none or unknown). */
  colorOf(configDir: ConfigDirRef): AccountColor | undefined {
    return this.views.find((view) => sameConfigDir(view.record.configDir, configDir))?.record.color;
  }

  /** E-mail addresses, organization names and organization ids of the managed accounts. */
  identitySecrets(): readonly string[] {
    const secrets = new Set<string>();
    for (const view of this.views) {
      for (const identity of identitiesOf(view)) {
        for (const value of [identity?.email, identity?.orgName, identity?.orgId]) {
          const trimmed = typeof value === 'string' ? value.trim() : '';
          if (trimmed !== '') secrets.add(trimmed);
        }
      }
    }
    return [...secrets];
  }

  dispose(): void {
    this.disposed = true;
    this.subscription.dispose();
  }
}
