import { describe, expect, it } from 'vitest';

import {
  MAX_FILTER_ACCOUNTS,
  MAX_FILTER_TEXT_LENGTH,
  SESSION_FILTER_KEY,
  SessionFilterStore,
  isSessionFilterActive,
  normalizeSessionFilter,
} from '../../../../src/ui/views/session-filter';
import { MemoryMemento } from '../../../support/fakes';
import { ACCOUNT_A, ACCOUNT_B } from './support/ui-services';

describe('normalizeSessionFilter', () => {
  it.each([undefined, null, 'text', 42, []])('treats %o as no filter', (value) => {
    expect(normalizeSessionFilter(value)).toEqual({});
  });

  it('keeps trimmed, control-free text and distinct account UUIDs', () => {
    const nul = String.fromCharCode(0);
    expect(
      normalizeSessionFilter({
        text: `  fix${nul}login  `,
        accountIds: [ACCOUNT_A, 'not-a-uuid', 7, ACCOUNT_A, ACCOUNT_B],
      }),
    ).toEqual({ text: 'fix login', accountIds: [ACCOUNT_A, ACCOUNT_B] });
  });

  it('drops empty parts and invalid shapes', () => {
    expect(normalizeSessionFilter({ text: '   ', accountIds: [] })).toEqual({});
    expect(normalizeSessionFilter({ text: 12, accountIds: 'x' })).toEqual({});
  });

  it('bounds the text and the number of accounts', () => {
    const ids = Array.from(
      { length: MAX_FILTER_ACCOUNTS + 5 },
      (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    );
    const filter = normalizeSessionFilter({ text: 'x'.repeat(1000), accountIds: ids });
    expect(Array.from(filter.text ?? '')).toHaveLength(MAX_FILTER_TEXT_LENGTH);
    expect(filter.accountIds).toHaveLength(MAX_FILTER_ACCOUNTS);
  });
});

describe('isSessionFilterActive', () => {
  it('is active with text or accounts only', () => {
    expect(isSessionFilterActive({})).toBe(false);
    expect(isSessionFilterActive({ accountIds: [] })).toBe(false);
    expect(isSessionFilterActive({ text: 'a' })).toBe(true);
    expect(isSessionFilterActive({ accountIds: [ACCOUNT_A] })).toBe(true);
  });
});

describe('SessionFilterStore', () => {
  it('restores a valid stored filter and ignores tampered values', () => {
    const memento = new MemoryMemento();
    memento.store.set(SESSION_FILTER_KEY, { text: 'bug', accountIds: ['../../etc'] });
    expect(new SessionFilterStore(memento).get()).toEqual({ text: 'bug' });
  });

  it('persists the normalized filter under awm.sessions.filter and removes empty filters', async () => {
    const memento = new MemoryMemento();
    const store = new SessionFilterStore(memento);
    expect(store.get()).toEqual({});
    expect(await store.set({ text: ' login ', accountIds: [ACCOUNT_B] })).toEqual({
      text: 'login',
      accountIds: [ACCOUNT_B],
    });
    expect(memento.store.get('awm.sessions.filter')).toEqual({
      text: 'login',
      accountIds: [ACCOUNT_B],
    });
    expect(new SessionFilterStore(memento).get()).toEqual({
      text: 'login',
      accountIds: [ACCOUNT_B],
    });
    await store.set({ text: '' });
    expect(memento.store.has(SESSION_FILTER_KEY)).toBe(false);
    expect(store.get()).toEqual({});
  });
});
