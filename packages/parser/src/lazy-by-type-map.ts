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
  /** Keys in insertion order (live-mutation safe via JS Set semantics). */
  private readonly keyOrder = new Set<string>();
  /** Keys still backed lazily by `columns` rather than materialized in `super`. */
  private readonly unmaterialized = new Set<string>();
  /** Cached per-key counts over `columns` (computed lazily without allocating ID arrays). */
  private columnCounts: Map<string, number> | null = null;
  private mutated = false;

  constructor(columns: LazyByTypeColumns, orderedTypeKeys?: readonly string[]) {
    super();
    if (columns.expressIds.length !== columns.typeIndices.length) {
      throw new Error(
        `LazyByTypeMap: column-length mismatch (expressIds=${columns.expressIds.length}, typeIndices=${columns.typeIndices.length})`,
      );
    }
    this.columns = columns;
    if (columns.expressIds.length === 0) return;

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

    const keys = orderedTypeKeys ?? discoveredOrder;
    for (let i = 0; i < keys.length; i++) {
      const key = orderedTypeKeys ? keys[i].toUpperCase() : keys[i];
      const group = allGroups.get(key);
      if (!group || this.groups.has(key)) continue;
      this.groups.set(key, group);
      this.keyOrder.add(key);
      this.unmaterialized.add(key);
    }
  }

  /**
   * True while this map still represents the exact unmutated column view.
   * When any bucket was lazily materialized, verifies exact element-for-element
   * equality against `columns` (deterministic — never relies on hash equality).
   */
  get isPristineColumnsView(): boolean {
    if (this.mutated) return false;
    if (super.size === 0) return true;
    const counts = this.ensureColumnCounts();
    const checks = new Map<number, { arr: number[]; pos: number }>();
    for (const [key, arr] of super.entries()) {
      if (arr.length !== (counts.get(key) ?? -1)) return false;
      const group = this.groups.get(key);
      if (!group) return false;
      const entry = { arr, pos: 0 };
      for (let g = 0; g < group.length; g++) checks.set(group[g], entry);
    }
    const { expressIds, typeIndices } = this.columns;
    for (let i = 0; i < typeIndices.length; i++) {
      const entry = checks.get(typeIndices[i]);
      if (!entry) continue;
      if (entry.pos >= entry.arr.length || !Object.is(entry.arr[entry.pos++], expressIds[i])) return false;
    }
    return true;
  }

  /**
   * Materialize every remaining cold bucket in a single O(N) pass over `columns`,
   * avoiding K x N repeated column scans when packing all buckets eagerly.
   */
  materializeAll(): void {
    if (this.unmaterialized.size === 0) return;
    const counts = this.ensureColumnCounts();
    const { expressIds, typeIndices, typeStrings } = this.columns;
    const writeSlots: Array<{ arr: number[]; pos: number } | undefined> = new Array(typeStrings.length);
    for (const key of this.unmaterialized) {
      const group = this.groups.get(key);
      if (!group) continue;
      const arr = new Array<number>(counts.get(key) ?? 0);
      const slot = { arr, pos: 0 };
      for (let g = 0; g < group.length; g++) writeSlots[group[g]] = slot;
      super.set(key, arr);
    }
    this.unmaterialized.clear();
    for (let i = 0; i < expressIds.length; i++) {
      const slot = writeSlots[typeIndices[i]];
      if (slot) slot.arr[slot.pos++] = expressIds[i];
    }
  }

  /** Underlying columns this lazy view scans from. */
  get sourceColumns(): LazyByTypeColumns {
    return this.columns;
  }

  /** Ordered keys without triggering materialization. */
  getOrderedKeys(): string[] {
    return [...this.keyOrder];
  }

  private ensureColumnCounts(): Map<string, number> {
    if (this.columnCounts) return this.columnCounts;
    const { typeIndices, typeStrings } = this.columns;
    const byIdx = new Uint32Array(typeStrings.length);
    for (let i = 0; i < typeIndices.length; i++) {
      const idx = typeIndices[i];
      if (idx < byIdx.length) byIdx[idx]++;
    }
    const counts = new Map<string, number>();
    for (const [key, group] of this.groups) {
      let total = 0;
      for (let g = 0; g < group.length; g++) total += byIdx[group[g]];
      counts.set(key, total);
    }
    this.columnCounts = counts;
    return counts;
  }

  /**
   * Per-key entity counts without materializing any JS `number[]` buckets.
   * Scans `columns.typeIndices` once and caches the result.
   */
  getTypeCounts(): ReadonlyMap<string, number> {
    const columnCounts = this.ensureColumnCounts();
    if (!this.mutated && super.size === 0) return columnCounts;
    const out = new Map<string, number>();
    for (const key of this.keyOrder) {
      const materialized = super.get(key);
      out.set(key, materialized !== undefined ? materialized.length : (columnCounts.get(key) ?? 0));
    }
    return out;
  }

  /** Count of entities under `key` without materializing its ID array. */
  getCount(key: string): number {
    const materialized = super.get(key);
    if (materialized !== undefined) return materialized.length;
    if (!this.unmaterialized.has(key)) return 0;
    return this.ensureColumnCounts().get(key) ?? 0;
  }

  /** Visit every entity ID under `key` without allocating or caching a `number[]`. */
  forEachId(key: string, fn: (id: number) => void): void {
    const materialized = super.get(key);
    if (materialized !== undefined) {
      for (let i = 0; i < materialized.length; i++) fn(materialized[i]);
      return;
    }
    if (!this.unmaterialized.has(key)) return;
    const group = this.groups.get(key);
    if (!group) return;
    const { expressIds, typeIndices } = this.columns;
    const n = expressIds.length;
    if (group.length === 1) {
      const target = group[0];
      for (let i = 0; i < n; i++) if (typeIndices[i] === target) fn(expressIds[i]);
    } else {
      const targets = new Set(group);
      for (let i = 0; i < n; i++) if (targets.has(typeIndices[i])) fn(expressIds[i]);
    }
  }

  /**
   * Evenly strided sample of up to `max` entity IDs under `key` (excluding any
   * key present in `exclude`), computed directly over `columns` without
   * materializing multi-million-entry buckets such as `IFCCARTESIANPOINT`.
   */
  sampleIds(key: string, max: number, exclude?: ReadonlyMap<number, unknown>): number[] {
    if (!(max > 0)) return [];
    const limit = max === Infinity ? Infinity : Math.floor(max);
    if (limit <= 0) return [];
    const materialized = super.get(key);
    if (materialized !== undefined) {
      const filtered = exclude && exclude.size > 0 ? materialized.filter((id) => !exclude.has(id)) : materialized;
      if (filtered.length <= limit) return [...filtered];
      const step = filtered.length / limit;
      const out: number[] = [];
      for (let i = 0; i < limit; i++) out.push(filtered[Math.floor(i * step)]);
      return out;
    }
    if (!this.unmaterialized.has(key)) return [];
    const group = this.groups.get(key);
    if (!group) return [];
    const { expressIds, typeIndices } = this.columns;
    const n = expressIds.length;
    const single = group.length === 1 ? group[0] : -1;
    const targets = single >= 0 ? null : new Set(group);
    const hasExclude = exclude !== undefined && exclude.size > 0;
    let total = 0;
    for (let i = 0; i < n; i++) {
      if (single >= 0 ? typeIndices[i] !== single : !targets!.has(typeIndices[i])) continue;
      if (hasExclude && exclude!.has(expressIds[i])) continue;
      total++;
    }
    if (total === 0) return [];
    const take = Math.min(total, limit);
    const out = new Array<number>(take);
    if (total <= limit) {
      let at = 0;
      for (let i = 0; i < n; i++) {
        if (single >= 0 ? typeIndices[i] !== single : !targets!.has(typeIndices[i])) continue;
        const id = expressIds[i];
        if (hasExclude && exclude!.has(id)) continue;
        out[at++] = id;
      }
      return out;
    }
    const step = total / limit;
    let picked = 0;
    let nextTarget = 0;
    let matchIdx = 0;
    for (let i = 0; i < n && picked < take; i++) {
      if (single >= 0 ? typeIndices[i] !== single : !targets!.has(typeIndices[i])) continue;
      const id = expressIds[i];
      if (hasExclude && exclude!.has(id)) continue;
      if (matchIdx === nextTarget) {
        out[picked++] = id;
        nextTarget = Math.floor(picked * step);
      }
      matchIdx++;
    }
    return out;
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
    this.unmaterialized.delete(key);
    this.mutated = true;
    super.set(key, value);
    this.keyOrder.add(key);
    return this;
  }

  override delete(key: string): boolean {
    const hadLazy = this.unmaterialized.delete(key);
    const hadSuper = super.delete(key);
    if (!hadLazy && !hadSuper) return false;
    this.mutated = true;
    this.groups.delete(key);
    this.keyOrder.delete(key);
    return true;
  }

  override clear(): void {
    this.unmaterialized.clear();
    this.groups.clear();
    this.keyOrder.clear();
    this.mutated = true;
    super.clear();
  }

  override *keys(): MapIterator<string> {
    for (const key of this.keyOrder) {
      yield key;
    }
  }

  override *values(): MapIterator<number[]> {
    for (const key of this.keyOrder) {
      const list = this.get(key);
      if (list !== undefined) yield list;
    }
  }

  override *entries(): MapIterator<[string, number[]]> {
    for (const key of this.keyOrder) {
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
    for (const key of this.keyOrder) {
      const list = this.get(key);
      if (list !== undefined) callbackfn.call(thisArg, list, key, this);
    }
  }
}
