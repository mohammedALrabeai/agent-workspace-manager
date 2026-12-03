/**
 * Retention information (FR-HIS-06): how long Claude Code keeps each account's transcripts before its
 * cleanup sweep deletes them silently (`cleanupPeriodDays`, default 30 days, minimum 1).
 *
 * Only the allow-listed `cleanupPeriodDays` key of the account folder's own `settings.json` (user level) is
 * read, through ClaudeLayout; nothing is ever written. A settings.json that is missing, unreadable or not
 * valid JSON, or that has no usable value, counts as "not set": the layout reports undefined and Claude
 * Code's default is assumed.
 *
 * That value is NOT necessarily the period Claude Code applies. The highest settings source that sets the
 * key wins: managed (organization) settings, command-line settings, then a project's
 * `.claude/settings.local.json` and `.claude/settings.json`, and only then the account's user settings. An
 * organization or a repository can therefore override the account value for every account
 * (docs/research/COMPATIBILITY_LIMITATIONS.md R8, V11). Callers must show the value with that caveat.
 */
import type { ClaudeLayout } from '../../adapters/claude/types';
import { toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { AccountService } from '../accounts/types';
import { distinctAccountIds } from './inputs';
import type { RetentionInfo } from './types';

/** Claude Code's documented default when no settings source sets `cleanupPeriodDays`. */
export const DEFAULT_CLEANUP_PERIOD_DAYS = 30;

/** Retention below this many days is flagged as short (COMPATIBILITY_LIMITATIONS.md §10.15). */
export const SHORT_RETENTION_DAYS = 90;

/** A usable `cleanupPeriodDays` value: a whole number of days, at least 1 (Claude Code's validation). */
export function isValidCleanupPeriod(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function shortWarning(days: number): Pick<RetentionInfo, 'warning'> {
  return days < SHORT_RETENTION_DAYS ? { warning: 'short' } : {};
}

/**
 * Retention of an account whose settings could be read: the configured value, or (undefined) Claude Code's
 * default, which is then assumed. A period shorter than SHORT_RETENTION_DAYS - the default included - is
 * flagged as short.
 */
export function retentionInfoOf(
  accountId: string,
  cleanupPeriodDays: number | undefined,
): RetentionInfo {
  if (cleanupPeriodDays === undefined) {
    return { accountId, assumedDefault: true, ...shortWarning(DEFAULT_CLEANUP_PERIOD_DAYS) };
  }
  return {
    accountId,
    cleanupPeriodDays,
    assumedDefault: false,
    ...shortWarning(cleanupPeriodDays),
  };
}

/** Retention of an account whose settings could not be read: unknown, so the default is assumed. */
export function unreadableRetention(accountId: string): RetentionInfo {
  return { accountId, assumedDefault: true, warning: 'unreadable' };
}

/**
 * Days after which the account's transcripts are deleted as far as is known: the configured value, else
 * the default. Used for comparisons such as "target retention shorter than the session age".
 */
export function effectiveRetentionDays(info: RetentionInfo): number {
  return info.cleanupPeriodDays ?? DEFAULT_CLEANUP_PERIOD_DAYS;
}

export interface RetentionReaderDeps {
  /** Resolves the folder used for reading (the default account resolves to <home>/.claude). */
  readonly accounts: Pick<AccountService, 'get'>;
  readonly layout: Pick<ClaudeLayout, 'readCleanupPeriodDays'>;
  readonly logger: Logger;
}

/**
 * Reads the user-level retention of accounts, one entry per distinct id in the order given. A failure is
 * reported per account as warning 'unreadable' (account not in the manager, unusable folder path, failed
 * read, or a value Claude Code would not accept) and never affects the other accounts. Only the account id
 * and an error code are logged - never a path or anything from the file.
 */
export class AccountRetentionReader {
  constructor(private readonly deps: RetentionReaderDeps) {}

  /** Rejects with AWM-VAL-001 when the list is not an array of non-empty strings. */
  async read(accountIds: readonly string[]): Promise<readonly RetentionInfo[]> {
    const distinct = distinctAccountIds(accountIds);
    return await Promise.all(distinct.map((accountId) => this.readOne(accountId)));
  }

  private async readOne(accountId: string): Promise<RetentionInfo> {
    let days: number | undefined;
    try {
      const account = await this.deps.accounts.get(accountId);
      days = await this.deps.layout.readCleanupPeriodDays(account.configDirPath);
    } catch (error) {
      this.deps.logger.warn('The retention setting of an account could not be read', {
        accountId,
        code: toAwmError(error).code,
      });
      return unreadableRetention(accountId);
    }
    if (days !== undefined && !isValidCleanupPeriod(days)) {
      this.deps.logger.warn('The retention setting of an account has an unusable value', {
        accountId,
      });
      return unreadableRetention(accountId);
    }
    return retentionInfoOf(accountId, days);
  }
}
