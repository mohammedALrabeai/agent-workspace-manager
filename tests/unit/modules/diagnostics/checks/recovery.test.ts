import { describe, expect, it } from 'vitest';

import { RECOVERY_CHECKS } from '../../../../../src/modules/diagnostics/checks/recovery';
import { createHarness, journal, uuid } from '../support/diagnostics-harness';

describe('recovery checks', () => {
  it('lists its check', () => {
    expect(RECOVERY_CHECKS.map((check) => [check.id, check.category])).toEqual([
      ['recovery.incomplete-transactions', 'recovery'],
    ]);
  });

  it('is ok without interrupted transactions', async () => {
    const h = createHarness();
    expect(await h.run('recovery.incomplete-transactions')).toEqual([
      { severity: 'ok', params: { count: 0 } },
    ]);
  });

  it('reports every interrupted transaction (AWM-TX-001) with its progress', async () => {
    const h = createHarness();
    h.transactions.incomplete = [
      journal(uuid(1)),
      journal(uuid(2), { operation: 'settings.apply', status: 'rolling-back', steps: [] }),
    ];
    expect(await h.run('recovery.incomplete-transactions')).toEqual([
      {
        severity: 'warning',
        params: {
          journalId: uuid(1),
          operation: 'history.share',
          status: 'running',
          createdAt: '2026-12-02T12:00:00.000Z',
          stepsDone: 1,
          steps: 2,
        },
        errorCode: 'AWM-TX-001',
      },
      {
        severity: 'warning',
        params: {
          journalId: uuid(2),
          operation: 'settings.apply',
          status: 'rolling-back',
          createdAt: '2026-12-02T12:00:00.000Z',
          stepsDone: 0,
          steps: 0,
        },
        errorCode: 'AWM-TX-001',
      },
    ]);
  });
});
