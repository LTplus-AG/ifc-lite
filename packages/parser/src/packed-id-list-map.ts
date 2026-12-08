/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy `Map<number, number[]>` view over sorted CSR typed arrays (`keys`,
 * `offsets`, `values`).
 *
 * A 1 GB+ IFC model carries tens to hundreds of thousands of on-demand
 * property/quantity/material/classification association lists. Eagerly
 * unpacking them into a JS `Map<number, number[]>` on the main thread
 * allocates hundreds of thousands of V8 Map buckets and JS arrays upfront.
 * This `Map` subclass preserves full `Map<number, number[]>` semantics while
 * keeping untouched entries in three flat `Uint32Array`s with O(log N) binary
 * search lookup and on-demand per-entity array materialization.
 *
 * Produced only by the `columns-by-type-v1` worker transport, which
 * `WorkerParser` requests only under `lazyIndexes`; ordinary loads keep
 * plain `Map`s.
 *
 * NOT structured-cloneable: `structuredClone` / `postMessage` serialize the
 * internal Map slot and ignore these overrides, so the clone silently holds
 * only the entries already materialized by `get`. No hook exists to guard the
 * clone itself; re-send through `toTransport` / the worker index publisher
 * (which read through the overrides), never the map directly.
 */

import { PACKED_ID_LIST_BRAND } from './worker-index-types.js';

export interface PackedIdListColumns {
  /** Strictly ascending u32 keys. */
  keys: Uint32Array;
  /** Length `keys.length + 1`; row `i` spans `[offsets[i], offsets[i + 1])`. */
  offsets: Uint32Array;
  /** Concatenated u32 value lists. */
  values: Uint32Array;
  /**
   * Optional permutation of `0..keys.length - 1` preserving original Map
   * insertion order when the source map's keys were not strictly ascending.
   * Omitted when keys are already in insertion order.
   */
  order?: Uint32Array;
}

function isU32Key(key: number): boolean {
  return Number.isInteger(key) && key >= 0 && key <= 0xffff_ffff;
}

function normalizeKey(key: number): number {
  return key === 0 ? 0 : key;
}

export class LazyPackedIdListMap extends Map<number, number[]> {
  readonly [PACKED_ID_LIST_BRAND] = true as const;
  private readonly packedKeys: Uint32Array;
  private readonly packedOffsets: Uint32Array;
  private readonly packedValues: Uint32Array;
  private readonly packedOrder: Uint32Array | undefined;
  /** Base keys deleted at least once (detached from their original sorted slot). */
  private readonly tombstonedBase = new Set<number>();
  private materializedFromBase = 0;
  private cleared = false;
  private mutated = false;

  constructor(columns: PackedIdListColumns) {
    super();
    const n = columns.keys.length;
    if (
      columns.offsets.length !== n + 1
      || columns.offsets[0] !== 0
      || columns.offsets[n] !== columns.values.length
    ) {
      throw new Error('LazyPackedIdListMap: invalid CSR offsets');
    }
    for (let i = 0; i < n; i++) {
      if (i > 0 && columns.keys[i] <= columns.keys[i - 1]) {
        throw new Error('LazyPackedIdListMap: CSR keys must be strictly ascending');
      }
      if (columns.offsets[i + 1] < columns.offsets[i]) {
        throw new Error('LazyPackedIdListMap: CSR offsets must be non-decreasing');
      }
    }
    if (columns.order !== undefined) {
      if (columns.order.length !== n) {
        throw new Error('LazyPackedIdListMap: invalid insertion order length');
      }
      const seen = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const row = columns.order[i];
        if (row >= n || seen[row]) {
          throw new Error('LazyPackedIdListMap: invalid insertion order permutation');
        }
        seen[row] = 1;
      }
    }
    this.packedKeys = columns.keys;
    this.packedOffsets = columns.offsets;
    this.packedValues = columns.values;
    this.packedOrder = columns.order;
  }

  /**
   * True while untouched by `set`/`delete`/`clear`. Re-exporting raw columns
   * without scanning entries additionally requires `materializedCount === 0`,
   * because callers may mutate a returned value array in place after `get()`.
   */
  get isPristine(): boolean {
    return !this.mutated;
  }

  /** Number of entries currently materialized in the JS heap cache. */
  get materializedCount(): number {
    return super.size;
  }

  /** Underlying CSR columns for pristine transport without materialization. */
  get packedColumns(): PackedIdListColumns {
    return {
      keys: this.packedKeys,
      offsets: this.packedOffsets,
      values: this.packedValues,
      ...(this.packedOrder ? { order: this.packedOrder } : {}),
    };
  }

  private findRow(key: number): number {
    const k = normalizeKey(key);
    if (!isU32Key(k)) return -1;
    const keys = this.packedKeys;
    let lo = 0;
    let hi = keys.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const v = keys[mid];
      if (v === k) return mid;
      if (v < k) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  override get size(): number {
    if (this.cleared) return super.size;
    return (this.packedKeys.length - this.tombstonedBase.size) + (super.size - this.materializedFromBase);
  }

  override has(key: number): boolean {
    const k = normalizeKey(key);
    if (super.has(k)) return true;
    if (this.cleared || this.tombstonedBase.has(k)) return false;
    return this.findRow(k) >= 0;
  }

  override get(key: number): number[] | undefined {
    const k = normalizeKey(key);
    const cached = super.get(k);
    if (cached !== undefined || super.has(k)) return cached;
    if (this.cleared || this.tombstonedBase.has(k)) return undefined;
    const row = this.findRow(k);
    if (row < 0) return undefined;
    const start = this.packedOffsets[row];
    const end = this.packedOffsets[row + 1];
    const list = new Array<number>(end - start);
    for (let i = start; i < end; i++) list[i - start] = this.packedValues[i];
    super.set(k, list);
    this.materializedFromBase++;
    return list;
  }

  override set(key: number, value: number[]): this {
    const k = normalizeKey(key);
    this.mutated = true;
    if (this.cleared) {
      super.set(k, value);
      return this;
    }
    if (!this.tombstonedBase.has(k) && this.findRow(k) >= 0 && !super.has(k)) {
      this.materializedFromBase++;
    }
    super.set(k, value);
    return this;
  }

  override delete(key: number): boolean {
    const k = normalizeKey(key);
    if (this.cleared || this.tombstonedBase.has(k)) {
      const removed = super.delete(k);
      if (removed) this.mutated = true;
      return removed;
    }
    if (this.findRow(k) >= 0) {
      if (super.delete(k)) this.materializedFromBase--;
      this.tombstonedBase.add(k);
      this.mutated = true;
      return true;
    }
    const removed = super.delete(k);
    if (removed) this.mutated = true;
    return removed;
  }

  override clear(): void {
    this.cleared = true;
    this.mutated = true;
    this.tombstonedBase.clear();
    this.materializedFromBase = 0;
    super.clear();
  }

  override *keys(): MapIterator<number> {
    if (!this.cleared) {
      const keys = this.packedKeys;
      const order = this.packedOrder;
      for (let i = 0; i < keys.length; i++) {
        if (this.cleared) break;
        const k = order ? keys[order[i]] : keys[i];
        if (!this.tombstonedBase.has(k)) yield k;
      }
    }
    if (!this.cleared && super.size === this.materializedFromBase) return;
    for (const k of super.keys()) {
      if (this.cleared || this.tombstonedBase.has(k) || this.findRow(k) < 0) yield k;
    }
  }

  override *values(): MapIterator<number[]> {
    for (const k of this.keys()) {
      const v = this.get(k);
      if (v !== undefined || super.has(k)) yield v as number[];
    }
  }

  override *entries(): MapIterator<[number, number[]]> {
    for (const k of this.keys()) {
      const v = this.get(k);
      if (v !== undefined || super.has(k)) yield [k, v as number[]];
    }
  }

  override [Symbol.iterator](): MapIterator<[number, number[]]> {
    return this.entries();
  }

  override forEach(
    callbackfn: (value: number[], key: number, map: Map<number, number[]>) => void,
    thisArg?: unknown,
  ): void {
    for (const [k, v] of this.entries()) {
      callbackfn.call(thisArg, v, k, this);
    }
  }
}
