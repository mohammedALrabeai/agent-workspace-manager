import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import {
  ALL_CHECKS,
  DEFAULT_CHECK_TIMEOUT_MS,
  DefaultDiagnosticsService,
  DIAGNOSTIC_CHECKS,
  type CheckDefinition,
  type CheckCategory,
} from '../../../../src/modules/diagnostics';
import { outcome } from '../../../../src/modules/diagnostics/context';
import { createHarness, verification } from './support/diagnostics-harness';

const CATEGORY_ORDER: readonly CheckCategory[] = [
  'installation',
  'compatibility',
  'environment',
  'accounts',
  'settings',
  'workspace',
  'history',
  'backups',
  'recovery',
];

function check(
  id: string,
  run: CheckDefinition['run'],
  timeoutMs?: number | null,
): CheckDefinition {
  return { id, category: 'recovery', run, ...(timeoutMs === undefined ? {} : { timeoutMs }) };
}

describe('DefaultDiagnosticsService', () => {
  it('runs every built-in check and builds the report header', async () => {
    const h = createHarness();
    h.accounts.add({ label: 'Default', isDefault: true });
    const service = new DefaultDiagnosticsService(h.deps);
    const report = await service.run({ includeAccountVerification: false });
    expect(report).toMatchObject({
      generatedAt: '2026-12-02T12:00:00.000Z',
      extensionVersion: '0.1.0',
      vscodeVersion: '1.148.0',
      platform: 'linux x64 test',
    });
    const categories = report.checks.map((entry) => CATEGORY_ORDER.indexOf(entry.category));
    expect(categories).toEqual([...categories].sort((a, b) => a - b));
    const ids = new Set(report.checks.map((entry) => entry.id));
    for (const id of [
      'cli.found',
      'official.installed',
      'env.supported',
      'shell.exports-config-dir',
      'account.directory',
      'settings.panel-config-dir-invalid',
      'workspace.binding',
      'history.retention',
      'backups.integrity',
      'recovery.incomplete-transactions',
    ]) {
      expect(ids).toContain(id);
    }
    expect(ids).not.toContain('account.verification');
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.checks)).toBe(true);
    expect(h.logText()).toContain('Diagnostics finished');
  });

  it('describes every check id once in DIAGNOSTIC_CHECKS', () => {
    expect(DIAGNOSTIC_CHECKS).toHaveLength(ALL_CHECKS.length);
    expect(new Set(DIAGNOSTIC_CHECKS.map((entry) => entry.id)).size).toBe(ALL_CHECKS.length);
    expect(DIAGNOSTIC_CHECKS).toHaveLength(33);
  });

  it('isolates checks that throw (asynchronously or synchronously) and keeps the others', async () => {
    const h = createHarness();
    const service = new DefaultDiagnosticsService(h.deps, [
      check('a.ok', () => [outcome('ok', { n: 1 })]),
      check('b.async', () =>
        Promise.reject(new AwmError('AWM-FS-002', { details: { errno: 'EIO' } })),
      ),
      check('c.sync', () => {
        throw new TypeError('bug');
      }),
      check('d.ok', async () => [outcome('info')]),
    ]);
    const report = await service.run({ includeAccountVerification: false });
    expect(report.checks).toEqual([
      { id: 'a.ok', category: 'recovery', severity: 'ok', params: { n: 1 } },
      {
        id: 'b.async',
        category: 'recovery',
        severity: 'error',
        params: { errno: 'EIO' },
        errorCode: 'AWM-FS-002',
      },
      {
        id: 'c.sync',
        category: 'recovery',
        severity: 'error',
        params: {},
        errorCode: 'AWM-INT-001',
        recovery: 'showLogs',
      },
      { id: 'd.ok', category: 'recovery', severity: 'info', params: {} },
    ]);
    expect(h.logText()).toContain('A diagnostic check failed {check=b.async, code=AWM-FS-002}');
    expect(h.logText()).not.toContain('bug');
  });

  it('gives up on a check after its deadline (AWM-PROC-002) unless the check bounds itself', async () => {
    const h = createHarness();
    h.deps = { ...h.deps, checkTimeoutMs: 20 };
    let release: (() => void) | undefined;
    const service = new DefaultDiagnosticsService(h.deps, [
      check('hangs', () => new Promise(() => undefined)),
      check('own-deadline', () => new Promise(() => undefined), 10),
      check(
        'unbounded',
        () =>
          new Promise((resolve) => {
            release = () => resolve([outcome('ok')]);
            setTimeout(() => release?.(), 60);
          }),
        null,
      ),
    ]);
    const report = await service.run({ includeAccountVerification: false });
    expect(report.checks.map((entry) => [entry.id, entry.severity, entry.errorCode])).toEqual([
      ['hangs', 'error', 'AWM-PROC-002'],
      ['own-deadline', 'error', 'AWM-PROC-002'],
      ['unbounded', 'ok', undefined],
    ]);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'falls back to the default deadline for checkTimeoutMs=%s',
    async (value) => {
      expect(DEFAULT_CHECK_TIMEOUT_MS).toBe(60_000);
      const h = createHarness();
      h.deps = { ...h.deps, checkTimeoutMs: value };
      const service = new DefaultDiagnosticsService(h.deps, [
        check('quick', () => [outcome('ok')]),
      ]);
      expect((await service.run({ includeAccountVerification: false })).checks[0]?.severity).toBe(
        'ok',
      );
    },
  );

  it("adds the error code's recovery action when a check does not choose one", async () => {
    const h = createHarness();
    const service = new DefaultDiagnosticsService(h.deps, [
      check('with-default', () => [outcome('warning', {}, { errorCode: 'AWM-TX-001' })]),
      check('explicit', () => [
        outcome('error', {}, { errorCode: 'AWM-TX-001', recovery: 'showLogs' }),
      ]),
      check('no-recovery', () => [outcome('error', {}, { errorCode: 'AWM-FS-001' })]),
    ]);
    const report = await service.run({ includeAccountVerification: false });
    expect(report.checks.map((entry) => entry.recovery)).toEqual([
      'recoverOperations',
      'showLogs',
      undefined,
    ]);
  });

  it('runs `auth status` only when includeAccountVerification is exactly true', async () => {
    const h = createHarness();
    const view = h.accounts.add({ label: 'A' });
    h.accounts.verifyResults.set(view.record.id, verification('authenticated'));
    const service = new DefaultDiagnosticsService(h.deps);
    for (const options of [
      { includeAccountVerification: false },
      { includeAccountVerification: 'yes' },
      {},
      undefined,
    ]) {
      await service.run(options as never);
    }
    expect(h.accounts.verifyCalls).toEqual([]);
    const report = await service.run({ includeAccountVerification: true });
    expect(h.accounts.verifyCalls).toEqual([{ id: view.record.id, reason: 'diagnostics' }]);
    expect(report.checks.filter((entry) => entry.id === 'account.verification')).toHaveLength(1);
  });

  it('shares a running report with concurrent requests of the same kind', async () => {
    const h = createHarness();
    let runs = 0;
    const service = new DefaultDiagnosticsService(h.deps, [
      check('count', async () => {
        runs++;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return [outcome('ok')];
      }),
    ]);
    const [a, b] = await Promise.all([
      service.run({ includeAccountVerification: false }),
      service.run({ includeAccountVerification: false }),
    ]);
    expect(a).toBe(b);
    expect(runs).toBe(1);
    await Promise.all([
      service.run({ includeAccountVerification: true }),
      service.run({ includeAccountVerification: false }),
    ]);
    expect(runs).toBe(3);
  });

  it('keeps the identity values of the latest run for redaction, never in results or logs', async () => {
    const h = createHarness();
    const view = h.accounts.add({
      label: 'Work',
      identity: { email: 'jane@example.com', orgName: 'Acme Corp' },
    });
    h.accounts.verifyResults.set(
      view.record.id,
      verification('authenticated', { identity: { email: 'jane@example.com', orgId: 'org-77' } }),
    );
    const service = new DefaultDiagnosticsService(h.deps);
    expect(service.redactionSecrets()).toEqual([]);
    const report = await service.run({ includeAccountVerification: true });
    expect(service.redactionSecrets()).toEqual(['jane@example.com', 'Acme Corp', 'org-77']);
    const everything = JSON.stringify(report) + h.logText();
    for (const secret of ['jane@example.com', 'Acme Corp', 'org-77']) {
      expect(everything).not.toContain(secret);
    }
  });

  it('omits empty platform parts', async () => {
    const h = createHarness();
    h.deps = {
      ...h.deps,
      platform: { info: { id: 'darwin', arch: 'arm64', release: '' }, paths: h.platform.paths },
    };
    const service = new DefaultDiagnosticsService(h.deps, []);
    expect((await service.run({ includeAccountVerification: false })).platform).toBe(
      'darwin arm64',
    );
  });
});
