/**
 * Retention helpers: the shape of RetentionInfo for configured, default and unreadable values, the
 * "short" threshold and the effective period used for comparisons. Reading through the AccountService and
 * the layout is covered by policy-service.test.ts and, on real folders, by the integration test.
 */
import { describe, expect, it } from 'vitest';

import * as history from '../../../../src/modules/history';
import {
  DEFAULT_CLEANUP_PERIOD_DAYS,
  SHORT_RETENTION_DAYS,
  effectiveRetentionDays,
  isValidCleanupPeriod,
  retentionInfoOf,
  unreadableRetention,
} from '../../../../src/modules/history/retention';
import { ACCOUNT_A } from './history-test-support';

describe('retention constants', () => {
  it("use Claude Code's default of 30 days and flag anything below 90 days", () => {
    expect(DEFAULT_CLEANUP_PERIOD_DAYS).toBe(30);
    expect(SHORT_RETENTION_DAYS).toBe(90);
  });
});

describe('isValidCleanupPeriod', () => {
  it('accepts whole numbers of days from 1', () => {
    expect(isValidCleanupPeriod(1)).toBe(true);
    expect(isValidCleanupPeriod(30)).toBe(true);
    expect(isValidCleanupPeriod(99_999)).toBe(true);
  });

  it.each([0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, '30', null, undefined, {}])(
    'rejects %j',
    (value) => {
      expect(isValidCleanupPeriod(value)).toBe(false);
    },
  );
});

describe('retentionInfoOf', () => {
  it('reports a configured period, flagged as short below the threshold', () => {
    expect(retentionInfoOf(ACCOUNT_A, 7)).toEqual({
      accountId: ACCOUNT_A,
      cleanupPeriodDays: 7,
      assumedDefault: false,
      warning: 'short',
    });
    expect(retentionInfoOf(ACCOUNT_A, SHORT_RETENTION_DAYS)).toEqual({
      accountId: ACCOUNT_A,
      cleanupPeriodDays: SHORT_RETENTION_DAYS,
      assumedDefault: false,
    });
  });

  it('assumes the default when nothing is set, which is itself short', () => {
    expect(retentionInfoOf(ACCOUNT_A, undefined)).toEqual({
      accountId: ACCOUNT_A,
      assumedDefault: true,
      warning: 'short',
    });
  });
});

describe('unreadableRetention', () => {
  it('reports an unknown period with the default assumed', () => {
    expect(unreadableRetention(ACCOUNT_A)).toEqual({
      accountId: ACCOUNT_A,
      assumedDefault: true,
      warning: 'unreadable',
    });
  });
});

describe('effectiveRetentionDays', () => {
  it('is the configured period, else the default', () => {
    expect(effectiveRetentionDays(retentionInfoOf(ACCOUNT_A, 400))).toBe(400);
    expect(effectiveRetentionDays(retentionInfoOf(ACCOUNT_A, undefined))).toBe(30);
    expect(effectiveRetentionDays(unreadableRetention(ACCOUNT_A))).toBe(30);
  });
});

describe('module index', () => {
  it('exports the service and the helpers other modules use', () => {
    expect(Object.keys(history).sort()).toEqual([
      'DEFAULT_CLEANUP_PERIOD_DAYS',
      'GLOBAL_SHARING_SETTING',
      'MIN_GRANT_ACCOUNTS',
      'RegistryHistoryPolicyService',
      'SHORT_RETENTION_DAYS',
      'effectiveRetentionDays',
    ]);
    expect(history.effectiveRetentionDays).toBe(effectiveRetentionDays);
  });
});
