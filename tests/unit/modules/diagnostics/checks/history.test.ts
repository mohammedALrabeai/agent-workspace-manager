import { describe, expect, it } from 'vitest';

import { MAX_LINK_SCAN_ENTRIES } from '../../../../../src/modules/diagnostics';
import { HISTORY_CHECKS } from '../../../../../src/modules/diagnostics/checks/history';
import {
  bindingRecord,
  createHarness,
  errnoError,
  grant,
  uuid,
  type DiagnosticsHarness,
} from '../support/diagnostics-harness';

function bindWorkspace(h: DiagnosticsHarness, accountId: string): void {
  const folder = h.inHome('project');
  h.workspace.change({ kind: 'folder', folders: [folder] });
  h.bindings.bindFolder(folder, accountId);
}

describe('history checks', () => {
  it('lists its checks in report order', () => {
    expect(HISTORY_CHECKS.map((check) => check.id)).toEqual([
      'history.policy',
      'history.retention',
      'history.link-anomalies',
    ]);
  });

  describe('history.policy', () => {
    it('does not apply to a window without a bindable workspace', async () => {
      const h = createHarness();
      expect(await h.run('history.policy')).toEqual([]);
      expect(h.history.policyRequests).toEqual([]);
    });

    it('asks the policy of the canonical workspace and grades isolated, per-project and global', async () => {
      const h = createHarness();
      bindWorkspace(h, uuid(1));
      expect(await h.run('history.policy')).toEqual([
        { severity: 'ok', params: { mode: 'isolated' } },
      ]);
      expect(h.history.policyRequests).toEqual([
        { key: `folder:${h.inHome('project')}`, path: h.inHome('project') },
      ]);
      h.history.policy = { mode: 'per-project', grant: grant([uuid(1), uuid(2)], 'per-project') };
      expect(await h.run('history.policy')).toEqual([
        { severity: 'info', params: { mode: 'per-project', accounts: 2 } },
      ]);
      h.history.policy = { mode: 'global', grant: grant([uuid(1), uuid(2), uuid(3)], 'global') };
      expect(await h.run('history.policy')).toEqual([
        { severity: 'warning', params: { mode: 'global', accounts: 3 } },
      ]);
      h.history.policy = { mode: 'per-project' };
      expect(await h.run('history.policy')).toEqual([
        { severity: 'info', params: { mode: 'per-project' } },
      ]);
    });
  });

  describe('history.retention', () => {
    it('does not apply without accounts', async () => {
      const h = createHarness();
      expect(await h.run('history.retention')).toEqual([]);
      expect(h.history.retentionRequests).toEqual([]);
    });

    it('reports every account: short periods warn, unreadable ones inform', async () => {
      const h = createHarness();
      const long = h.accounts.add({ label: 'Long' });
      const short = h.accounts.add({ label: 'Short', path: '/b' });
      const unknown = h.accounts.add({ label: 'Unknown', path: '/c' });
      const missing = h.accounts.add({ label: 'Missing', path: '/d' });
      h.history.retentionInfos = [
        { accountId: long.record.id, cleanupPeriodDays: 365, assumedDefault: false },
        { accountId: short.record.id, assumedDefault: true, warning: 'short' },
        { accountId: unknown.record.id, assumedDefault: true, warning: 'unreadable' },
      ];
      expect(await h.run('history.retention')).toEqual([
        {
          severity: 'ok',
          params: { accountId: long.record.id, account: 'Long', days: 365, assumedDefault: false },
        },
        {
          severity: 'warning',
          params: {
            accountId: short.record.id,
            account: 'Short',
            assumedDefault: true,
            warning: 'short',
          },
        },
        {
          severity: 'info',
          params: {
            accountId: unknown.record.id,
            account: 'Unknown',
            assumedDefault: true,
            warning: 'unreadable',
          },
        },
      ]);
      expect(h.history.retentionRequests).toEqual([
        [long.record.id, short.record.id, unknown.record.id, missing.record.id],
      ]);
    });
  });

  describe('history.link-anomalies', () => {
    it('does not apply when the window has no account', async () => {
      const h = createHarness();
      h.accounts.add({ label: 'Not default' });
      expect(await h.run('history.link-anomalies')).toEqual([]);
    });

    it('scans the projects folder of the account bound to the workspace', async () => {
      const h = createHarness();
      const bound = h.accounts.add({ label: 'Bound', path: '/data/bound' });
      h.accounts.add({ label: 'Default', isDefault: true });
      bindWorkspace(h, bound.record.id);
      h.fs.dir('/data/bound/projects');
      h.fs.dir('/data/bound/projects/-home-tester-project');
      h.fs.link('/data/bound/projects/-shared-a', 'symlink');
      h.fs.link('/data/bound/projects/-shared-b', 'junction');
      h.fs.file('/data/bound/projects/notes.txt');
      expect(await h.run('history.link-anomalies')).toEqual([
        {
          severity: 'warning',
          params: {
            accountId: bound.record.id,
            account: 'Bound',
            accountSource: 'workspace-binding',
            scanned: 4,
            links: 2,
          },
        },
      ]);
    });

    it('falls back to the default account (also when the bound account is gone)', async () => {
      const h = createHarness();
      const fallback = h.accounts.add({ label: 'Default', path: '/data/default', isDefault: true });
      bindWorkspace(h, uuid(99));
      expect(await h.run('history.link-anomalies')).toEqual([
        {
          severity: 'ok',
          params: {
            accountId: fallback.record.id,
            account: 'Default',
            accountSource: 'default-account',
            scanned: 0,
            links: 0,
          },
        },
      ]);
    });

    it('never follows a linked projects folder and flags a file in its place', async () => {
      const h = createHarness();
      h.accounts.add({ label: 'Default', path: '/data/a', isDefault: true });
      h.fs.link('/data/a/projects', 'symlink', '/elsewhere');
      h.fs.dir('/elsewhere');
      h.fs.link('/elsewhere/x');
      expect((await h.run('history.link-anomalies'))[0]).toMatchObject({
        severity: 'warning',
        params: { problem: 'projects-folder-is-link' },
      });
      expect(h.fs.calls).not.toContain('readdir /data/a/projects');
      const other = createHarness();
      other.accounts.add({ label: 'Default', path: '/data/b', isDefault: true });
      other.fs.file('/data/b/projects');
      expect((await other.run('history.link-anomalies'))[0]).toMatchObject({
        severity: 'warning',
        params: { problem: 'projects-not-a-folder' },
      });
    });

    it('counts unreadable entries and stops after the scan limit', async () => {
      const h = createHarness();
      h.accounts.add({ label: 'Default', path: '/data/many', isDefault: true });
      h.fs.dir('/data/many/projects');
      for (let index = 0; index <= MAX_LINK_SCAN_ENTRIES; index++) {
        h.fs.dir(`/data/many/projects/p${String(index).padStart(5, '0')}`);
      }
      h.fs.fail('/data/many/projects/p00001', errnoError('EACCES'));
      h.fs.link(`/data/many/projects/p${String(MAX_LINK_SCAN_ENTRIES).padStart(5, '0')}`);
      expect((await h.run('history.link-anomalies'))[0]).toEqual({
        severity: 'ok',
        params: {
          accountId: uuid(1),
          account: 'Default',
          accountSource: 'default-account',
          scanned: MAX_LINK_SCAN_ENTRIES,
          links: 0,
          unreadable: 1,
          truncated: true,
        },
      });
    });

    it('uses Windows path rules for entries', async () => {
      const h = createHarness({ platform: 'win32' });
      h.accounts.add({ label: 'Default', path: 'D:\\claude\\a', isDefault: true });
      h.fs.dir('D:\\claude\\a\\projects');
      h.fs.link('D:\\claude\\a\\projects\\C--x', 'junction');
      expect((await h.run('history.link-anomalies'))[0]?.params).toMatchObject({
        scanned: 1,
        links: 1,
      });
      expect(h.fs.calls).toContain('lstat D:\\claude\\a\\projects\\C--x');
    });

    it('reports the bound account even when another binding view is current elsewhere', async () => {
      const h = createHarness();
      const view = h.accounts.add({ label: 'A', path: '/data/a' });
      h.bindings.resolution = {
        status: 'bound',
        binding: bindingRecord({ path: '/w', accountId: view.record.id }),
        via: 'worktree',
      };
      expect((await h.run('history.link-anomalies'))[0]?.params.accountSource).toBe(
        'workspace-binding',
      );
    });
  });
});
