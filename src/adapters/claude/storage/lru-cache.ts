/**
 * Small least-recently-used map (Map iteration order = insertion order: a hit is re-inserted at the end and
 * the first key is the eviction candidate).
 */
import { AwmError } from '../../../core/errors';

export class LruCache<K, V> {
  private readonly entries = new Map<K, V>();

  constructor(readonly capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new AwmError('AWM-VAL-001', { details: { field: 'capacity', reason: 'not-positive' } });
    }
  }

  get size(): number {
    return this.entries.size;
  }

  /** The value for `key` (marking it as most recently used), or undefined. */
  get(key: K): V | undefined {
    if (!this.entries.has(key)) return undefined;
    const value = this.entries.get(key) as V;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  /** Stores `value` as most recently used; evicts the least recently used entry beyond capacity. */
  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > this.capacity) {
      // Non-empty here (size > capacity >= 1), so the first key exists.
      this.entries.delete(this.entries.keys().next().value as K);
    }
  }
}
