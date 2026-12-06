/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy `Map<string, number[]>` view over `CompactEntityIndex` numeric columns.
 *
 * A 1 GB+ IFC model carries 13–18 million entities, 90%+ of which are low-level
 * geometry/property atoms (`IFCCARTESIANPOINT`, `IFCPROPERTYSINGLEVALUE`,
 * `IFCFACE`, …) that UI and on-demand paths never look up by type. Eagerly
 * allocating JS `number[]` arrays for every class costs ~300–500 MiB in both
 * the parser worker and the main thread. This `Map` subclass preserves full
 * `Map<string, number[]>` compatibility while materializing each class's ID
 * array only on first read.
 */

import type { CompactEntityIndexColumns } from './compact-entity-index-columns.js';

export type LazyByTypeColumns = Pick<CompactEntityIndexColumns, 'expressIds' | 'typeStrings'> & {
  typeIndices: Uint16Array | Uint32Array;
};

export class LazyByTypeMap extends Map<string, number[]> {
  private readonly columns: LazyByTypeColumns;
  /** Uppercase type key -> matching indices into `columns.typeStrings`. */
  private readonly groups = new Map<string, number[]>();
  /** Keys in original insertion order (updated on set/delete/clear). */
  private keyOrder: string[];
  /** Keys still backed lazily by `columns` rather than materialized in `super`. */
  private readonly unmaterialized = new Set<string>();
  /** Cached per-key counts over `columns` (computed lazily without allocating ID arrays). */
  private columnCounts: Map<string, number> | null = null;
  private mutated = false;

  constructor(columns: LazyByTypeColumns, orderedTypeKeys?: readonly string[]) {
    super();
    this.columns = columns;

    // Group `typeStrings` indices by their uppercase key (usually 1:1, occasionally mixed-case spellings).
    const allGroups = new Map<string, number[]>();
    const discoveredOrder: string[] = [];
    for (let i = 0; i < columns.typeStrings.length; i++) {
      const upper = columns.typeStrings[i].toUpperCase();
      let list = allGroups.get(upper);
      if (!list) {
        list = [];
        allGroups.set(upper, list);
        discoveredOrder.push(upper);
      }
      list.push(i);
    }

    const keys = orderedTypeKeys ? [...orderedTypeKeys] : discoveredOrder;
    this.keyOrder = [];
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const group = allGroups.get(key);
      if (!group || this.groups.has(key)) continue;
      this.groups.set(key, group);
      this.keyOrder.push(key);
      this.unmaterialized.add(key);
    }
  }

  /** True while this map still represents the exact unmutated column view. */
  get isPristineColumnsView(): boolean {
    return !this.mutated;
  }

  /** Underlying columns this lazy view scans from. */
  get sourceColumns(): LazyByTypeColumns {
    return this.columns;
  }

  /** Ordered keys without triggering materialization. */
  getOrderedKeys(): string[] {
    return this.keyOrder.slice();
  }

  /**
   * Per-key entity counts without materializing any JS `number[]` buckets.
   * Scans `columns.typeIndices` once and caches the result.
   */
  getTypeCounts(): ReadonlyMap<string, number> {
    if (!this.columnCounts) {
      const { typeIndices, typeStrings } = this.columns;
      const byIdx = new Uint32Array(typeStrings.length);
      for (let i = 0; i < typeIndices.length; i++) {
        const idx = typeIndices[i];
        if (idx < byIdx.length) byIdx[idx]++;
      }
      const counts = new Map<string, number>();
      for (let i = 0; i < this.keyOrder.length; i++) {
        const key = this.keyOrder[i];
        const group = this.groups.get(key);
        let total = 0;
        if (group) {
          for (let g = 0; g < group.length; g++) total += byIdx[group[g]];
        }
        counts.set(key, total);
      }
      this.columnCounts = counts;
    }
    if (!this.mutated && super.size === 0) return this.columnCounts;
    const out = new Map<string, number>();
    for (let i = 0; i < this.keyOrder.length; i++) {
      const key = this.keyOrder[i];
      const materialized = super.get(key);
      out.set(key, materialized !== undefined ? materialized.length : (this.columnCounts.get(key) ?? 0));
    }
    return out;
  }

  /** Count of entities under `key` without materializing its ID array. */
  getCount(key: string): number {
    const materialized = super.get(key);
    if (materialized !== undefined) return materialized.length;
    if (!this.unmaterialized.has(key)) return 0;
    return this.getTypeCounts().get(key) ?? 0;
  }

  override get size(): number {
    return super.size + this.unmaterialized.size;
  }

  override has(key: string): boolean {
    return super.has(key) || this.unmaterialized.has(key);
  }

  override get(key: string): number[] | undefined {
    const cached = super.get(key);
    if (cached !== undefined) return cached;
    if (!this.unmaterialized.has(key)) return undefined;

    const group = this.groups.get(key);
    if (!group) {
      this.unmaterialized.delete(key);
      return undefined;
    }

    const ids: number[] = [];
    const { expressIds, typeIndices } = this.columns;
    const n = expressIds.length;
    if (group.length === 1) {
      const target = group[0];
      for (let i = 0; i < n; i++) {
        if (typeIndices[i] === target) ids.push(expressIds[i]);
      }
    } else {
      const targets = new Set(group);
      for (let i = 0; i < n; i++) {
        if (targets.has(typeIndices[i])) ids.push(expressIds[i]);
      }
    }
    this.unmaterialized.delete(key);
    super.set(key, ids);
    return ids;
  }

  override set(key: string, value: number[]): this {
    const existed = super.has(key) || this.unmaterialized.has(key);
    this.unmaterialized.delete(key);
    this.mutated = true;
    super.set(key, value);
    if (!existed) this.keyOrder.push(key);
    return this;
  }

  override delete(key: string): boolean {
    const hadLazy = this.unmaterialized.delete(key);
    const hadSuper = super.delete(key);
    if (!hadLazy && !hadSuper) return false;
    this.mutated = true;
    this.groups.delete(key);
    const idx = this.keyOrder.indexOf(key);
    if (idx >= 0) this.keyOrder.splice(idx, 1);
    return true;
  }

  override clear(): void {
    this.unmaterialized.clear();
    this.groups.clear();
    this.keyOrder = [];
    this.mutated = true;
    super.clear();
  }

  override *keys(): MapIterator<string> {
    for (let i = 0; i < this.keyOrder.length; i++) {
      yield this.keyOrder[i];
    }
  }

  override *values(): MapIterator<number[]> {
    for (let i = 0; i < this.keyOrder.length; i++) {
      const list = this.get(this.keyOrder[i]);
      if (list !== undefined) yield list;
    }
  }

  override *entries(): MapIterator<[string, number[]]> {
    for (let i = 0; i < this.keyOrder.length; i++) {
      const key = this.keyOrder[i];
      const list = this.get(key);
      if (list !== undefined) yield [key, list];
    }
  }

  override [Symbol.iterator](): MapIterator<[string, number[]]> {
    return this.entries();
  }

  override forEach(
    callbackfn: (value: number[], key: string, map: Map<string, number[]>) => void,
    thisArg?: unknown,
  ): void {
    for (let i = 0; i < this.keyOrder.length; i++) {
      const key = this.keyOrder[i];
      const list = this.get(key);
      if (list !== undefined) callbackfn.call(thisArg, list, key, this);
    }
  }
}
