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
 */

export interface PackedIdListColumns {
  /** Strictly ascending u32 keys. */
  keys: Uint32Array;
  /** Length `keys.length + 1`; row `i` spans `[offsets[i], offsets[i + 1])`. */
  offsets: Uint32Array;
  /** Concatenated u32 value lists. */
  values: Uint32Array;
}

function isU32Key(key: number): boolean {
  return Number.isInteger(key) && key >= 0 && key <= 0xffff_ffff && !Object.is(key, -0);
}

export class LazyPackedIdListMap extends Map<number, number[]> {
  private readonly packedKeys: Uint32Array;
  private readonly packedOffsets: Uint32Array;
  private readonly packedValues: Uint32Array;
  private readonly deleted = new Set<number>();
  private materializedFromBase = 0;
  private cleared = false;
  private mutated = false;

  constructor(columns: PackedIdListColumns) {
    super();
    this.packedKeys = columns.keys;
    this.packedOffsets = columns.offsets;
    this.packedValues = columns.values;
  }

  /** True while untouched by `set`/`delete`/`clear` (safe to re-export raw columns). */
  get isPristine(): boolean {
    return !this.mutated;
  }

  /** Number of entries currently materialized in the JS heap cache. */
  get materializedCount(): number {
    return super.size;
  }

  /** Underlying CSR columns for pristine transport without materialization. */
  get packedColumns(): PackedIdListColumns {
    return { keys: this.packedKeys, offsets: this.packedOffsets, values: this.packedValues };
  }

  private findRow(key: number): number {
    if (!isU32Key(key)) return -1;
    const keys = this.packedKeys;
    let lo = 0;
    let hi = keys.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const v = keys[mid];
      if (v === key) return mid;
      if (v < key) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  override get size(): number {
    if (this.cleared) return super.size;
    return (this.packedKeys.length - this.deleted.size) + (super.size - this.materializedFromBase);
  }

  override has(key: number): boolean {
    if (super.has(key)) return true;
    if (this.cleared || this.deleted.has(key)) return false;
    return this.findRow(key) >= 0;
  }

  override get(key: number): number[] | undefined {
    const cached = super.get(key);
    if (cached !== undefined) return cached;
    if (this.cleared || this.deleted.has(key)) return undefined;
    const row = this.findRow(key);
    if (row < 0) return undefined;
    const start = this.packedOffsets[row];
    const end = this.packedOffsets[row + 1];
    const list = new Array<number>(end - start);
    for (let i = start; i < end; i++) list[i - start] = this.packedValues[i];
    super.set(key, list);
    this.materializedFromBase++;
    return list;
  }

  override set(key: number, value: number[]): this {
    this.mutated = true;
    if (this.cleared) {
      super.set(key, value);
      return this;
    }
    const inBase = this.findRow(key) >= 0;
    if (inBase) {
      if (this.deleted.delete(key)) {
        super.set(key, value);
        this.materializedFromBase++;
      } else if (!super.has(key)) {
        super.set(key, value);
        this.materializedFromBase++;
      } else {
        super.set(key, value);
      }
    } else {
      super.set(key, value);
    }
    return this;
  }

  override delete(key: number): boolean {
    if (this.cleared) {
      const removed = super.delete(key);
      if (removed) this.mutated = true;
      return removed;
    }
    if (this.findRow(key) >= 0) {
      if (this.deleted.has(key)) return false;
      if (super.delete(key)) this.materializedFromBase--;
      this.deleted.add(key);
      this.mutated = true;
      return true;
    }
    const removed = super.delete(key);
    if (removed) this.mutated = true;
    return removed;
  }

  override clear(): void {
    this.cleared = true;
    this.mutated = true;
    this.deleted.clear();
    this.materializedFromBase = 0;
    super.clear();
  }

  override *keys(): MapIterator<number> {
    if (!this.cleared) {
      const keys = this.packedKeys;
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (!this.deleted.has(k)) yield k;
      }
    }
    for (const k of super.keys()) {
      if (this.cleared || this.findRow(k) < 0) yield k;
    }
  }

  override *values(): MapIterator<number[]> {
    for (const k of this.keys()) {
      const v = this.get(k);
      if (v !== undefined) yield v;
    }
  }

  override *entries(): MapIterator<[number, number[]]> {
    for (const k of this.keys()) {
      const v = this.get(k);
      if (v !== undefined) yield [k, v];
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
