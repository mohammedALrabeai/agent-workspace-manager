import { describe, expect, it } from 'vitest';

import { LruCache } from '../../../../../src/adapters/claude/storage/lru-cache';
import { expectThrownAwmError } from '../../../../fixtures/transcripts/support';

describe('LruCache', () => {
  it('returns stored values and undefined for unknown keys', () => {
    const cache = new LruCache<string, number>(2);
    cache.set('a', 1);
    expect(cache.get('a')).toBe(1);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.size).toBe(1);
  });

  it('evicts the least recently used entry beyond capacity', () => {
    const cache = new LruCache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.get('a')).toBe(1); // "a" is now the most recently used
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    expect(cache.size).toBe(2);
  });

  it('replaces an existing key without growing and refreshes its recency', () => {
    const cache = new LruCache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 10);
    cache.set('c', 3);
    expect(cache.get('a')).toBe(10);
    expect(cache.get('b')).toBeUndefined();
  });

  it('keeps falsy values (undefined is never confused with a miss for stored zeros)', () => {
    const cache = new LruCache<string, number>(1);
    cache.set('zero', 0);
    expect(cache.get('zero')).toBe(0);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('refuses capacity %s', (capacity) => {
    expectThrownAwmError(() => new LruCache<string, number>(capacity), 'AWM-VAL-001');
  });
});
