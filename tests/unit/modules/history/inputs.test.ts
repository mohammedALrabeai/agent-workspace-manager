/**
 * Input validation of the history policy service: workspace refs and account ids are checked before the
 * registry is touched, and errors never echo the rejected value.
 */
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import {
  MIN_GRANT_ACCOUNTS,
  distinctAccountIds,
  requireAccountId,
  requireAccountSelection,
  requireWorkspaceKey,
  requireWorkspaceRef,
} from '../../../../src/modules/history/inputs';
import type { WorkspaceRef } from '../../../../src/modules/history/types';
import { ACCOUNT_A, ACCOUNT_B, ACCOUNT_C, BILLING, WORK_ROOT } from './history-test-support';

/** Calls `fn` and returns the AwmError it throws (fails the test when it throws nothing or something else). */
function thrownBy(fn: () => unknown): AwmError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AwmError);
    return error as AwmError;
  }
  throw new Error('expected an AwmError to be thrown');
}

/** Values arriving through command arguments are untyped. */
function untyped<T>(value: unknown): T {
  return value as T;
}

describe('requireWorkspaceKey', () => {
  it('returns the canonical key unchanged', () => {
    expect(requireWorkspaceKey(BILLING)).toBe(BILLING.key);
    expect(
      requireWorkspaceKey({ key: 'workspace:C:\\Work\\Team.code-workspace', path: 'unused' }),
    ).toBe('workspace:C:\\Work\\Team.code-workspace');
  });

  it.each([
    ['no workspace', undefined, 'not-a-string'],
    ['null', null, 'not-a-string'],
    ['a plain string', BILLING.key, 'not-a-string'],
    ['a numeric key', { key: 42, path: BILLING.path }, 'not-a-string'],
    ['an empty key', { key: '', path: BILLING.path }, 'empty'],
    ['a key with NUL', { key: 'folder:/work\0/x', path: BILLING.path }, 'contains-nul'],
  ])('rejects %s with AWM-VAL-001', (_name, workspace, reason) => {
    const error = thrownBy(() => requireWorkspaceKey(untyped<WorkspaceRef>(workspace)));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ field: 'workspace.key', reason });
  });
});

describe('requireWorkspaceRef', () => {
  it('keeps the key and returns the absolute path in NFC', () => {
    const decomposed = path.join(WORK_ROOT, 'cafe\u0301');
    expect(requireWorkspaceRef({ key: 'folder:cafe', path: decomposed })).toEqual({
      key: 'folder:cafe',
      path: path.join(WORK_ROOT, 'caf\u00e9'),
    });
  });

  it('validates the key before the path', () => {
    const error = thrownBy(() =>
      requireWorkspaceRef(untyped<WorkspaceRef>({ key: '', path: 'relative' })),
    );
    expect(error.details).toEqual({ field: 'workspace.key', reason: 'empty' });
  });

  it('rejects a missing path', () => {
    const error = thrownBy(() => requireWorkspaceRef(untyped<WorkspaceRef>({ key: BILLING.key })));
    expect(error.details).toEqual({ field: 'workspace.path', reason: 'not-a-string' });
  });

  it.each([
    ['relative', 'work/billing', 'relative'],
    ['home-relative', '~/work/billing', 'tilde'],
    ['empty', '', 'empty'],
    ['NUL', `${BILLING.path}\0x`, 'nul-byte'],
  ])('rejects a %s path with AWM-VAL-001 without echoing it', (_name, value, reason) => {
    const error = thrownBy(() => requireWorkspaceRef({ key: BILLING.key, path: value }));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ field: 'path', reason });
    expect(JSON.stringify(error.details)).not.toContain('billing');
  });
});

describe('requireAccountId', () => {
  it('accepts any non-empty string (unknown ids simply match nothing later)', () => {
    expect(requireAccountId(ACCOUNT_A, 'sourceAccountId')).toBe(ACCOUNT_A);
    expect(requireAccountId('not-a-uuid', 'sourceAccountId')).toBe('not-a-uuid');
  });

  it.each([
    [undefined, 'not-a-string'],
    [7, 'not-a-string'],
    [{ id: ACCOUNT_A }, 'not-a-string'],
    ['', 'empty'],
  ])('rejects %j with AWM-VAL-001 naming the field', (value, reason) => {
    const error = thrownBy(() => requireAccountId(value, 'targetAccountId'));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ field: 'targetAccountId', reason });
  });
});

describe('distinctAccountIds', () => {
  it('drops repeated ids and keeps the order of first appearance', () => {
    expect(distinctAccountIds([ACCOUNT_B, ACCOUNT_A, ACCOUNT_B, ACCOUNT_C, ACCOUNT_A])).toEqual([
      ACCOUNT_B,
      ACCOUNT_A,
      ACCOUNT_C,
    ]);
    expect(distinctAccountIds([])).toEqual([]);
  });

  it.each([
    ['not an array', ACCOUNT_A, 'not-an-array'],
    ['an object', { 0: ACCOUNT_A, length: 1 }, 'not-an-array'],
    ['a non-string item', [ACCOUNT_A, 5], 'not-a-string'],
    ['an empty item', [ACCOUNT_A, ''], 'empty'],
  ])('rejects %s', (_name, value, reason) => {
    const error = thrownBy(() => distinctAccountIds(untyped<readonly string[]>(value)));
    expect(error.details).toEqual({ field: 'accountIds', reason });
  });
});

describe('requireAccountSelection', () => {
  it('needs at least two distinct accounts', () => {
    expect(MIN_GRANT_ACCOUNTS).toBe(2);
    expect(requireAccountSelection([ACCOUNT_A, ACCOUNT_B])).toEqual([ACCOUNT_A, ACCOUNT_B]);
    expect(requireAccountSelection([ACCOUNT_A, ACCOUNT_A, ACCOUNT_C])).toEqual([
      ACCOUNT_A,
      ACCOUNT_C,
    ]);
  });

  it.each([
    ['no account', []],
    ['one account', [ACCOUNT_A]],
    ['one account twice', [ACCOUNT_A, ACCOUNT_A]],
  ])('rejects %s with AWM-VAL-001', (_name, ids) => {
    const error = thrownBy(() => requireAccountSelection(ids));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ field: 'accountIds', reason: 'fewer-than-two-accounts' });
  });
});
