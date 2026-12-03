import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../../src/core/errors';
import type { VerificationRecord } from '../../../../../src/domain/account';
import { accountPathRisks } from '../../../../../src/modules/diagnostics';
import { ACCOUNT_CHECKS } from '../../../../../src/modules/diagnostics/checks/accounts';
import { ALL_CAPABILITIES } from '../../../../support/fakes';
import {
  createHarness,
  errnoError,
  uuid,
  verification,
  type DiagnosticsHarness,
} from '../support/diagnostics-harness';

const EMAIL = 'jane.doe@example.com';

function customAccount(h: DiagnosticsHarness, name: string, managed = true, label = name) {
  const path = h.inHome('.claude-clients', name);
  return h.accounts.add({ label, path, managed });
}

describe('account checks', () => {
  it('lists its checks in report order', () => {
    expect(ACCOUNT_CHECKS.map((check) => check.id)).toEqual([
      'account.directory',
      'account.permissions',
      'account.last-verification',
      'account.verification',
      'account.duplicate',
      'account.path-risk',
    ]);
  });

  describe('account.directory', () => {
    it('is ok for an existing folder and shows it with "~"', async () => {
      const h = createHarness();
      const view = customAccount(h, 'work', true, 'Work');
      h.fs.dir(view.configDirPath);
      expect(await h.run('account.directory')).toEqual([
        {
          severity: 'ok',
          params: {
            accountId: view.record.id,
            account: 'Work',
            kind: 'custom',
            path: '~/.claude-clients/work',
          },
        },
      ]);
    });

    it('is an error (AWM-CFG-001) for a missing custom folder, information for the default one', async () => {
      const h = createHarness();
      customAccount(h, 'gone');
      h.accounts.add({ label: 'Default' });
      const [custom, standard] = await h.run('account.directory');
      expect(custom).toMatchObject({ severity: 'error', errorCode: 'AWM-CFG-001' });
      expect(standard).toEqual({
        severity: 'info',
        params: {
          accountId: uuid(2),
          account: 'Default',
          kind: 'default',
          path: '~/.claude',
          exists: false,
        },
      });
    });

    it('is an error for a file in place of the folder and for an unreadable folder', async () => {
      const h = createHarness();
      const file = customAccount(h, 'file');
      const locked = customAccount(h, 'locked');
      h.fs.file(file.configDirPath, 'not a folder');
      h.fs.fail(locked.configDirPath, errnoError('EACCES'));
      const [notFolder, denied] = await h.run('account.directory');
      expect(notFolder).toMatchObject({ severity: 'error', errorCode: 'AWM-CFG-002' });
      expect(denied).toMatchObject({ severity: 'error', errorCode: 'AWM-PERM-001' });
    });

    it('returns nothing without accounts', async () => {
      expect(await createHarness().run('account.directory')).toEqual([]);
    });
  });

  describe('account.permissions', () => {
    it('checks managed POSIX folders for group/other bits (AWM-PERM-003)', async () => {
      const h = createHarness();
      const strict = customAccount(h, 'strict');
      const open = customAccount(h, 'open');
      const imported = customAccount(h, 'imported', false);
      h.fs.dir(strict.configDirPath, 0o700);
      h.fs.dir(open.configDirPath, 0o755);
      h.fs.dir(imported.configDirPath, 0o777);
      expect(await h.run('account.permissions')).toEqual([
        { severity: 'ok', params: { accountId: strict.record.id, account: 'strict', mode: '700' } },
        {
          severity: 'warning',
          params: { accountId: open.record.id, account: 'open', mode: '755' },
          errorCode: 'AWM-PERM-003',
        },
      ]);
    });

    it('leaves missing folders to account.directory and isolates a failing stat', async () => {
      const h = createHarness();
      customAccount(h, 'missing');
      const failing = customAccount(h, 'failing');
      const file = customAccount(h, 'file');
      h.fs.file(file.configDirPath);
      h.fs.fail(failing.configDirPath, errnoError('EIO'));
      expect(await h.run('account.permissions')).toEqual([
        {
          severity: 'error',
          params: { accountId: failing.record.id, account: 'failing', errno: 'EIO' },
          errorCode: 'AWM-INT-001',
          recovery: 'showLogs',
        },
      ]);
    });

    it('is skipped on Windows', async () => {
      const h = createHarness({ platform: 'win32' });
      const view = customAccount(h, 'win');
      h.fs.dir(view.configDirPath, 0o777);
      expect(await h.run('account.permissions')).toEqual([]);
    });
  });

  describe('account.last-verification', () => {
    it('suggests a verification when none is known', async () => {
      const h = createHarness();
      const view = h.accounts.add({ label: 'New' });
      expect(await h.run('account.last-verification')).toEqual([
        {
          severity: 'info',
          params: { accountId: view.record.id, account: 'New', outcome: 'never' },
          recovery: 'verifyAccount',
        },
      ]);
    });

    it('is ok for a recent successful verification and never shows the identity', async () => {
      const h = createHarness();
      h.clock.advance(90 * 60_000);
      h.accounts.add({
        label: 'Work',
        lastVerification: verification('authenticated', {
          identity: { email: EMAIL, orgName: 'Acme' },
        }),
      });
      const results = await h.run('account.last-verification');
      expect(results).toEqual([
        {
          severity: 'ok',
          params: {
            accountId: uuid(1),
            account: 'Work',
            outcome: 'authenticated',
            at: '2026-12-02T12:00:00.000Z',
            ageMinutes: 90,
            cliVersion: '2.1.334',
          },
        },
      ]);
      expect(JSON.stringify(results)).not.toMatch(/jane|Acme/);
    });

    it('uses the stored record when the window holds no newer verification', async () => {
      const h = createHarness();
      h.accounts.add({ record: { lastVerification: verification('expired') } });
      expect((await h.run('account.last-verification'))[0]).toMatchObject({
        severity: 'warning',
        errorCode: 'AWM-AUTH-009',
      });
    });

    it('flags a successful verification older than the maximum age as stale', async () => {
      const h = createHarness();
      h.clock.advance(1441 * 60_000);
      h.accounts.add({ lastVerification: verification('authenticated') });
      expect((await h.run('account.last-verification'))[0]).toMatchObject({
        severity: 'info',
        params: { stale: true, ageMinutes: 1441 },
        recovery: 'verifyAccount',
      });
    });

    it.each([
      ['unauthenticated', undefined, 'warning', 'AWM-AUTH-001'],
      ['mismatch', 'AWM-AUTH-008', 'error', 'AWM-AUTH-008'],
      ['mismatch', undefined, 'error', 'AWM-AUTH-002'],
      ['unsupported-auth', undefined, 'warning', 'AWM-AUTH-006'],
      ['env-override', 'AWM-AUTH-007', 'warning', 'AWM-AUTH-007'],
      ['missing-directory', 'AWM-CFG-001', 'error', 'AWM-CFG-001'],
      ['error', 'AWM-CMP-002', 'warning', 'AWM-CMP-002'],
      ['error', 'garbage', 'warning', 'AWM-INT-001'],
    ] as const)('maps %s (code %s) to %s %s', async (outcome, recordCode, severity, errorCode) => {
      const h = createHarness();
      h.accounts.add({
        lastVerification: verification(
          outcome,
          recordCode === undefined ? {} : { errorCode: recordCode },
        ),
      });
      expect((await h.run('account.last-verification'))[0]).toMatchObject({ severity, errorCode });
    });

    it('treats a well-formed but impossible timestamp as unknown age', async () => {
      const h = createHarness();
      h.accounts.add({
        lastVerification: verification('unauthenticated', { at: '2026-13-45T99:99:99Z' }),
      });
      expect((await h.run('account.last-verification'))[0]).toEqual({
        severity: 'warning',
        params: {
          accountId: uuid(1),
          account: 'Account 1',
          outcome: 'unauthenticated',
          at: '2026-13-45T99:99:99Z',
          cliVersion: '2.1.334',
        },
        errorCode: 'AWM-AUTH-001',
      });
    });

    it('drops malformed timestamps, versions and outcomes (registry data is untrusted)', async () => {
      const h = createHarness();
      h.accounts.add({
        lastVerification: verification('authenticated', { at: 'yesterday', cliVersion: 'evil<b>' }),
      });
      h.accounts.add({
        lastVerification: {
          at: '2026-12-02T11:00:00Z',
          outcome: 'hacked',
        } as unknown as VerificationRecord,
      });
      const [stale, unknown] = await h.run('account.last-verification');
      expect(stale).toEqual({
        severity: 'info',
        params: { accountId: uuid(1), account: 'Account 1', outcome: 'authenticated', stale: true },
        recovery: 'verifyAccount',
      });
      expect(unknown).toEqual({
        severity: 'warning',
        params: {
          accountId: uuid(2),
          account: 'Account 2',
          outcome: 'unknown',
          at: '2026-12-02T11:00:00Z',
          ageMinutes: 60,
        },
        errorCode: 'AWM-INT-001',
      });
    });
  });

  describe('account.verification', () => {
    it('never runs `auth status` unless the run asks for it', async () => {
      const h = createHarness();
      h.accounts.add();
      expect(await h.run('account.verification', false)).toEqual([]);
      expect(h.accounts.verifyCalls).toEqual([]);
    });

    it('returns nothing without accounts', async () => {
      const h = createHarness();
      expect(await h.run('account.verification', true)).toEqual([]);
      expect(h.runtime.refreshCount).toBe(0);
    });

    it('verifies accounts one at a time with reason "diagnostics"', async () => {
      const h = createHarness();
      const a = h.accounts.add({ label: 'A' });
      const b = h.accounts.add({ label: 'B', path: '/data/b' });
      let running = 0;
      let overlapped = false;
      for (const [view, record] of [
        [a, verification('authenticated', { identity: { email: EMAIL, orgName: 'Acme Corp' } })],
        [b, verification('unauthenticated')],
      ] as const) {
        h.accounts.verifyResults.set(
          view.record.id,
          (async () => {
            await Promise.resolve();
            return record;
          })(),
        );
      }
      const original = h.accounts.verify.bind(h.accounts);
      h.accounts.verify = async (id, options) => {
        running++;
        if (running > 1) overlapped = true;
        try {
          return await original(id, options);
        } finally {
          running--;
        }
      };
      const context = h.context(true);
      const check = ACCOUNT_CHECKS.find((entry) => entry.id === 'account.verification');
      const results = await check?.run(context);
      expect(overlapped).toBe(false);
      expect(h.accounts.verifyCalls).toEqual([
        { id: a.record.id, reason: 'diagnostics' },
        { id: b.record.id, reason: 'diagnostics' },
      ]);
      expect(results).toEqual([
        {
          severity: 'ok',
          params: {
            accountId: a.record.id,
            account: 'A',
            outcome: 'authenticated',
            at: '2026-12-02T12:00:00.000Z',
            ageMinutes: 0,
            cliVersion: '2.1.334',
          },
        },
        expect.objectContaining({ severity: 'warning', errorCode: 'AWM-AUTH-001' }),
      ]);
      expect(context.identitySecrets()).toEqual(expect.arrayContaining([EMAIL, 'Acme Corp']));
    });

    it('isolates a failing or hanging verification and continues with the next account', async () => {
      const h = createHarness();
      const failing = h.accounts.add({ label: 'Failing' });
      const hanging = h.accounts.add({ label: 'Hanging' });
      const fine = h.accounts.add({ label: 'Fine' });
      h.accounts.verifyResults.set(failing.record.id, new AwmError('AWM-CONC-003'));
      h.accounts.verifyResults.set(
        hanging.record.id,
        new Promise<VerificationRecord>(() => undefined),
      );
      h.accounts.verifyResults.set(fine.record.id, verification('authenticated'));
      h.deps = { ...h.deps, verificationTimeoutMs: 20 };
      const results = await h.run('account.verification', true);
      expect(
        results.map((result) => [result.params.account, result.severity, result.errorCode]),
      ).toEqual([
        ['Failing', 'error', 'AWM-CONC-003'],
        ['Hanging', 'error', 'AWM-PROC-002'],
        ['Fine', 'ok', undefined],
      ]);
      expect(results[1]?.params.reason).toBe('diagnostic-check-timeout');
    });

    it('skips every account (no CLI run, nothing overwritten) when the CLI cannot verify', async () => {
      const h = createHarness();
      const view = h.accounts.add({ label: 'A' });
      h.runtime.installationValue = { candidates: [], selectionReason: 'none' };
      expect(await h.run('account.verification', true)).toEqual([
        {
          severity: 'warning',
          params: { accountId: view.record.id, account: 'A', skipped: true },
          errorCode: 'AWM-CMP-001',
        },
      ]);
      h.runtime.installationValue = (await import('../../../../support/fakes')).installation(
        '2.1.221',
      );
      h.runtime.capabilitiesValue = { ...ALL_CAPABILITIES, safeAuthStatus: false };
      expect((await h.run('account.verification', true))[0]?.errorCode).toBe('AWM-CMP-002');
      h.runtime.capabilitiesValue = { ...ALL_CAPABILITIES, authSubcommands: false };
      expect((await h.run('account.verification', true))[0]?.errorCode).toBe('AWM-CMP-002');
      expect(h.accounts.verifyCalls).toEqual([]);
    });
  });

  describe('account.duplicate', () => {
    it('is ok when every account has its own folder and identity', async () => {
      const h = createHarness();
      customAccount(h, 'a');
      customAccount(h, 'b');
      expect(await h.run('account.duplicate')).toEqual([
        { severity: 'ok', params: { accounts: 2 } },
      ]);
    });

    it('finds two accounts on one folder (default account and an explicit ~/.claude)', async () => {
      const h = createHarness();
      const standard = h.accounts.add({ label: 'Default' });
      const explicit = h.accounts.add({ label: 'Explicit', path: h.inHome('.claude') });
      expect(await h.run('account.duplicate')).toEqual([
        {
          severity: 'warning',
          params: {
            reason: 'same-folder',
            accounts: 'Default, Explicit',
            accountIds: `${standard.record.id},${explicit.record.id}`,
          },
          errorCode: 'AWM-CFG-005',
        },
      ]);
    });

    it('groups accounts signed in to the same identity, without showing it', async () => {
      const h = createHarness();
      h.accounts.add({ label: 'One', path: '/a', identity: { email: EMAIL, orgId: 'org-1' } });
      h.accounts.add({
        label: 'Two',
        path: '/b',
        lastVerification: verification('authenticated', {
          identity: { email: ` ${EMAIL.toUpperCase()} ` },
        }),
      });
      h.accounts.add({
        label: 'Three',
        path: '/c',
        record: { expectedIdentity: { email: EMAIL } },
      });
      h.accounts.add({
        label: 'Other org',
        path: '/d',
        identity: { email: EMAIL, orgId: 'org-2' },
      });
      h.accounts.add({ label: 'No mail', path: '/e', identity: { orgId: 'org-1' } });
      const results = await h.run('account.duplicate');
      expect(results).toEqual([
        {
          severity: 'warning',
          params: {
            reason: 'same-identity',
            accounts: 'One, Two, Three',
            accountIds: [uuid(1), uuid(2), uuid(3)].join(','),
          },
        },
      ]);
      expect(JSON.stringify(results)).not.toContain('example.com');
    });

    it('falls back to lexical keys for folders that cannot be resolved', async () => {
      const h = createHarness();
      h.deps = {
        ...h.deps,
        platform: {
          info: h.platform.info,
          paths: {
            ...h.platform.paths,
            canonicalize: () => Promise.reject(new AwmError('AWM-FS-002')),
          },
        },
      };
      h.accounts.add({ label: 'A', path: '/same' });
      h.accounts.add({ label: 'B', path: '/same' });
      expect((await h.run('account.duplicate'))[0]?.params.reason).toBe('same-folder');
    });
  });

  describe('account.path-risk', () => {
    it('is ok for ASCII paths', async () => {
      const h = createHarness();
      const view = customAccount(h, 'plain');
      expect(await h.run('account.path-risk')).toEqual([
        { severity: 'ok', params: { accountId: view.record.id, account: 'plain' } },
      ]);
    });

    it('informs about non-ASCII folders on macOS and Linux (folder-name collisions)', async () => {
      const h = createHarness({ platform: 'darwin' });
      const view = h.accounts.add({ label: 'Arabic', path: h.inHome('حسابات', 'عمل') });
      expect(await h.run('account.path-risk')).toEqual([
        {
          severity: 'info',
          params: {
            accountId: view.record.id,
            account: 'Arabic',
            path: '~/حسابات/عمل',
            risks: 'non-ascii',
          },
        },
      ]);
    });

    it('warns about OneDrive, UNC and RTL paths on Windows with an old CLI', async () => {
      const h = createHarness({ platform: 'win32' });
      h.runtime.capabilitiesValue = { ...ALL_CAPABILITIES, rtlPathsSafeOnWindows: false };
      h.accounts.add({ label: 'Cloud', path: h.inHome('OneDrive - Contoso', 'claude') });
      h.accounts.add({ label: 'Share', path: '\\\\server\\share\\claude' });
      h.accounts.add({ label: 'RTL', path: 'D:\\עבודה\\claude' });
      const [cloud, share, rtl] = await h.run('account.path-risk');
      expect(cloud).toMatchObject({ severity: 'warning', params: { risks: 'onedrive' } });
      expect(cloud?.errorCode).toBeUndefined();
      expect(share).toMatchObject({ severity: 'warning', params: { risks: 'unc' } });
      expect(rtl).toEqual({
        severity: 'warning',
        params: {
          accountId: uuid(3),
          account: 'RTL',
          path: 'D:\\עבודה\\claude',
          risks: 'non-ascii,rtl-unsupported-cli',
        },
        errorCode: 'AWM-CMP-006',
        recovery: 'installClaude',
      });
    });

    it('does not flag RTL paths on Windows when the CLI handles them, nor when capabilities fail', async () => {
      const h = createHarness({ platform: 'win32' });
      h.accounts.add({ path: 'D:\\عمل' });
      expect((await h.run('account.path-risk'))[0]?.params.risks).toBe('non-ascii');
      h.deps = {
        ...h.deps,
        runtime: {
          refresh: () => Promise.reject(new AwmError('AWM-FS-003')),
          capabilities: h.runtime.capabilities.bind(h.runtime),
        },
      };
      expect((await h.run('account.path-risk'))[0]?.params.risks).toBe(
        'non-ascii,rtl-unsupported-cli',
      );
      expect(h.logText()).toContain('AWM-FS-003');
    });
  });
});

describe('accountPathRisks', () => {
  it('reports only non-ASCII text outside Windows', () => {
    expect(accountPathRisks('/home/u/claude', 'linux', false)).toEqual([]);
    expect(accountPathRisks('/home/u/é', 'linux', false)).toEqual(['non-ascii']);
    expect(accountPathRisks('//server/share/OneDrive', 'darwin', false)).toEqual([]);
  });

  it('reports Windows risks', () => {
    expect(accountPathRisks('C:\\Users\\u\\OneDrive\\x', 'win32', true)).toEqual(['onedrive']);
    expect(accountPathRisks('C:\\Users\\u\\OneDriveTemp\\x', 'win32', true)).toEqual([]);
    expect(accountPathRisks('//server/share', 'win32', true)).toEqual(['unc']);
    expect(accountPathRisks('C:\\مستخدم', 'win32', true)).toEqual(['non-ascii']);
    expect(accountPathRisks('C:\\مستخدم', 'win32', false)).toEqual([
      'non-ascii',
      'rtl-unsupported-cli',
    ]);
    expect(accountPathRisks('C:\\Users\\😀', 'win32', false)).toEqual(['non-ascii']);
  });
});
