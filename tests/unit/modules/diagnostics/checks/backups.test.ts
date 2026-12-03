import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../../src/core/errors';
import { BACKUP_INTEGRITY_TIMEOUT_MS } from '../../../../../src/modules/diagnostics';
import { BACKUP_CHECKS } from '../../../../../src/modules/diagnostics/checks/backups';
import { backupSummary, createHarness, errnoError, uuid } from '../support/diagnostics-harness';

describe('backup checks', () => {
  it('lists its checks in report order; integrity gets a long deadline', () => {
    expect(BACKUP_CHECKS.map((check) => [check.id, check.timeoutMs])).toEqual([
      ['backups.integrity', BACKUP_INTEGRITY_TIMEOUT_MS],
      ['backups.count', undefined],
    ]);
  });

  describe('backups.integrity', () => {
    it('is ok when there is nothing to verify (no backups folder yet)', async () => {
      const h = createHarness();
      expect(await h.run('backups.integrity')).toEqual([
        { severity: 'ok', params: { verified: 0 } },
      ]);
    });

    it('verifies every listed backup', async () => {
      const h = createHarness();
      h.backup.summaries = [backupSummary(uuid(1)), backupSummary(uuid(2), 'manual')];
      h.fs.dir(h.backup.rootPath);
      expect(await h.run('backups.integrity')).toEqual([
        { severity: 'ok', params: { verified: 2 } },
      ]);
      expect(h.backup.verifyCalls).toEqual([uuid(1), uuid(2)]);
    });

    it('reports each failing backup (AWM-BAK-002) and how many others verified', async () => {
      const h = createHarness();
      h.backup.summaries = [backupSummary(uuid(1)), backupSummary(uuid(2))];
      h.backup.verifyResults.set(uuid(2), {
        id: uuid(2),
        ok: false,
        missing: ['a'],
        mismatched: ['b', 'c'],
        manifestValid: true,
      });
      expect(await h.run('backups.integrity')).toEqual([
        {
          severity: 'error',
          params: { backupId: uuid(2), manifestValid: true, missing: 1, mismatched: 2 },
          errorCode: 'AWM-BAK-002',
        },
        { severity: 'ok', params: { verified: 1 } },
      ]);
    });

    it('also verifies backup folders the list hides (corrupt or unfinished)', async () => {
      const h = createHarness();
      const root = h.backup.rootPath;
      h.fs.dir(root);
      h.fs.dir(h.lib.join(root, uuid(5)));
      h.fs.link(h.lib.join(root, uuid(6)));
      h.fs.dir(h.lib.join(root, 'not-a-backup'));
      h.fs.file(h.lib.join(root, uuid(7)));
      h.backup.verifyResults.set(uuid(5), {
        id: uuid(5),
        ok: false,
        missing: [],
        mismatched: [],
        manifestValid: false,
      });
      h.backup.verifyResults.set(uuid(6), new AwmError('AWM-BAK-003'));
      expect(await h.run('backups.integrity')).toEqual([
        {
          severity: 'error',
          params: { backupId: uuid(5), manifestValid: false, missing: 0, mismatched: 0 },
          errorCode: 'AWM-BAK-002',
        },
        { severity: 'info', params: { backupId: uuid(6), state: 'incomplete' } },
      ]);
      expect(h.backup.verifyCalls).toEqual([uuid(5), uuid(6)]);
    });

    it('isolates a backup whose verification fails unexpectedly', async () => {
      const h = createHarness();
      h.backup.summaries = [backupSummary(uuid(1))];
      h.backup.verifyResults.set(uuid(1), errnoError('EACCES'));
      expect(await h.run('backups.integrity')).toEqual([
        {
          severity: 'error',
          params: { backupId: uuid(1), errno: 'EACCES' },
          errorCode: 'AWM-PERM-001',
        },
      ]);
    });

    it('fails as a whole when the backups folder cannot be listed', async () => {
      const h = createHarness();
      h.fs.fail(h.backup.rootPath, new AwmError('AWM-PERM-001'));
      await expect(h.run('backups.integrity')).rejects.toMatchObject({ code: 'AWM-PERM-001' });
    });
  });

  describe('backups.count', () => {
    it('counts backups per kind with their size', async () => {
      const h = createHarness();
      h.backup.summaries = [
        backupSummary(uuid(1), 'automatic', 100),
        backupSummary(uuid(2), 'manual', 50),
        backupSummary(uuid(3), 'automatic', 1),
      ];
      expect(await h.run('backups.count')).toEqual([
        {
          severity: 'ok',
          params: { total: 3, automatic: 2, manual: 1, totalBytes: 151, maxAutomatic: 20 },
        },
      ]);
    });

    it('informs when more automatic backups exist than the retention setting keeps', async () => {
      const h = createHarness();
      h.settings.snapshot = { ...h.settings.snapshot, maxAutomaticBackups: 1 };
      h.backup.summaries = [backupSummary(uuid(1)), backupSummary(uuid(2))];
      expect((await h.run('backups.count'))[0]).toMatchObject({
        severity: 'info',
        params: { automatic: 2, maxAutomatic: 1 },
      });
    });

    it('lists the backups once per run for both checks', async () => {
      const h = createHarness();
      let lists = 0;
      const list = h.backup.list.bind(h.backup);
      h.backup.list = () => {
        lists++;
        return list();
      };
      const context = h.context();
      for (const check of BACKUP_CHECKS) await check.run(context);
      expect(lists).toBe(1);
    });
  });
});
