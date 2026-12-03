import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import {
  accountParams,
  asErrorCode,
  compactParams,
  DEFAULT_VERIFICATION_TIMEOUT_MS,
  eachIsolated,
  failureOutcome,
  isolated,
  outcome,
  timeoutOrDefault,
  withDeadline,
} from '../../../../src/modules/diagnostics/context';
import { createHarness, errnoError, verification } from './support/diagnostics-harness';

describe('RunContext', () => {
  it('captures the start time, platform and verification deadline', () => {
    const h = createHarness({ platform: 'win32' });
    const context = h.context(true);
    expect(context.now.toISOString()).toBe('2026-12-02T12:00:00.000Z');
    expect(context.platformId).toBe('win32');
    expect(context.includeAccountVerification).toBe(true);
    expect(context.verificationTimeoutMs).toBe(DEFAULT_VERIFICATION_TIMEOUT_MS);
    h.deps = { ...h.deps, verificationTimeoutMs: 5 };
    expect(h.context().verificationTimeoutMs).toBe(5);
    for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      h.deps = { ...h.deps, verificationTimeoutMs: invalid };
      expect(h.context().verificationTimeoutMs).toBe(DEFAULT_VERIFICATION_TIMEOUT_MS);
    }
  });

  it('accepts only positive, finite timeouts', () => {
    expect(timeoutOrDefault(1, 9)).toBe(1);
    expect(timeoutOrDefault(undefined, 9)).toBe(9);
    expect(timeoutOrDefault(0, 9)).toBe(9);
    expect(timeoutOrDefault('5' as never, 9)).toBe(9);
  });

  it('reads every shared fact at most once', async () => {
    const h = createHarness();
    const context = h.context();
    await Promise.all([context.accounts(), context.accounts(), context.installation()]);
    await Promise.all([context.resolution(), context.identity(), context.bindingViews()]);
    await Promise.all([context.resolution(), context.identity(), context.bindingViews()]);
    expect(await context.capabilities()).toBeDefined();
    expect(context.hostEnvironment()).toBe(context.hostEnvironment());
    expect(context.official()).toBe(context.official());
    expect(context.environmentFindings()).toBe(context.environmentFindings());
    expect(h.accounts.listCalls).toBe(1);
    expect(h.runtime.refreshCount).toBe(1);
    expect(h.bindings.calls.sort()).toEqual(['identify', 'list', 'resolve']);
  });

  it('remembers a failure of a synchronous fact instead of retrying it', () => {
    const h = createHarness();
    let calls = 0;
    h.deps = {
      ...h.deps,
      workspace: {
        describe: () => {
          calls++;
          throw new AwmError('AWM-INT-001');
        },
      },
    };
    const context = h.context();
    expect(() => context.descriptor()).toThrow(AwmError);
    expect(() => context.descriptor()).toThrow(AwmError);
    expect(calls).toBe(1);
  });

  it('copies the host environment snapshot', () => {
    const h = createHarness();
    h.hostEnv.vars.CLAUDECODE = '1';
    const context = h.context();
    const snapshot = context.hostEnvironment();
    h.hostEnv.vars.CLAUDECODE = '2';
    expect(snapshot).toEqual({ CLAUDECODE: '1' });
    expect(context.environmentFindings()).toEqual([
      { variable: 'CLAUDECODE', kind: 'nested-session-marker' },
    ]);
  });

  it('collects identity values of listed accounts and of noted identities, trimmed and unique', async () => {
    const h = createHarness();
    h.accounts.add({
      identity: { email: 'a@example.com', orgName: 'Acme', orgId: 'org-1' },
      lastVerification: verification('authenticated', { identity: { email: ' b@example.com ' } }),
      record: {
        expectedIdentity: { email: 'a@example.com' },
        lastVerification: verification('authenticated', { identity: { orgName: 'Old Org' } }),
      },
    });
    const context = h.context();
    expect(context.identitySecrets()).toEqual([]);
    await context.accounts();
    context.noteIdentity({ email: '', orgName: '  ' });
    context.noteIdentity(undefined);
    context.noteIdentity({ orgId: 'org-2' });
    expect(context.identitySecrets()).toEqual([
      'a@example.com',
      'Acme',
      'org-1',
      'b@example.com',
      'Old Org',
      'org-2',
    ]);
  });

  it('shows paths below the home folder with "~"', () => {
    const h = createHarness();
    expect(h.context().display(h.inHome('a', 'b'))).toBe('~/a/b');
    expect(h.context().display('/etc/x')).toBe('/etc/x');
  });
});

describe('result helpers', () => {
  it('drops undefined params', () => {
    expect(compactParams({ a: 1, b: undefined, c: false, d: '' })).toEqual({
      a: 1,
      c: false,
      d: '',
    });
    expect(outcome('ok')).toEqual({ severity: 'ok', params: {} });
    expect(
      outcome('error', { x: undefined }, { errorCode: 'AWM-FS-001', recovery: 'showLogs' }),
    ).toEqual({
      severity: 'error',
      params: {},
      errorCode: 'AWM-FS-001',
      recovery: 'showLogs',
    });
  });

  it('accepts only known error codes', () => {
    expect(asErrorCode('AWM-CFG-001')).toBe('AWM-CFG-001');
    expect(asErrorCode('AWM-NOPE-001')).toBeUndefined();
    expect(asErrorCode('toString')).toBeUndefined();
    expect(asErrorCode(undefined)).toBeUndefined();
  });

  it('turns an error into an error result with only safe detail tokens', () => {
    expect(
      failureOutcome(
        new AwmError('AWM-FS-002', { details: { errno: 'EIO', reason: 'bad read' } }),
        {
          accountId: 'x',
        },
      ),
    ).toEqual({
      severity: 'error',
      params: { accountId: 'x', errno: 'EIO' },
      errorCode: 'AWM-FS-002',
    });
    expect(
      failureOutcome(
        new AwmError('AWM-TX-001', { details: { reason: 'journal-active', errno: 5 } }),
      ),
    ).toEqual({
      severity: 'error',
      params: { reason: 'journal-active' },
      errorCode: 'AWM-TX-001',
      recovery: 'recoverOperations',
    });
    const long = 'x'.repeat(65);
    expect(
      failureOutcome(new AwmError('AWM-INT-001', { details: { reason: long } })).params,
    ).toEqual({});
  });

  it('isolates throwing items and keeps the others', async () => {
    const results = await eachIsolated(
      [1, 2, 3],
      (item) => ({ item }),
      async (item) => {
        if (item === 2) throw errnoError('ENOENT');
        return [outcome('ok', { item })];
      },
    );
    expect(results).toEqual([
      { severity: 'ok', params: { item: 1 } },
      { severity: 'error', params: { item: 2, errno: 'ENOENT' }, errorCode: 'AWM-FS-001' },
      { severity: 'ok', params: { item: 3 } },
    ]);
    expect(
      await isolated({ step: 'sync' }, () => {
        throw new Error('boom');
      }),
    ).toEqual([
      {
        severity: 'error',
        params: { step: 'sync' },
        errorCode: 'AWM-INT-001',
        recovery: 'showLogs',
      },
    ]);
  });

  it('identifies accounts by id and label only', () => {
    const h = createHarness();
    const view = h.accounts.add({ label: 'Work', identity: { email: 'x@example.com' } });
    expect(accountParams(view)).toEqual({ accountId: view.record.id, account: 'Work' });
  });
});

describe('withDeadline', () => {
  it('returns results that arrive in time and passes failures through', async () => {
    await expect(withDeadline(Promise.resolve(7), 50)).resolves.toBe(7);
    await expect(
      withDeadline(Promise.reject(new AwmError('AWM-FS-001')), 50),
    ).rejects.toMatchObject({
      code: 'AWM-FS-001',
    });
  });

  it('rejects with AWM-PROC-002 when the work takes too long', async () => {
    await expect(withDeadline(new Promise(() => undefined), 5)).rejects.toMatchObject({
      code: 'AWM-PROC-002',
      details: { reason: 'diagnostic-check-timeout' },
    });
  });
});
