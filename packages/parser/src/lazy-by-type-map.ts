/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Cold `get`s answered by a plain row scan before the map builds its grouped copy. */
const COLD_SCANS_BEFORE_GROUPING = 8;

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
 *
 * Built only when a caller opts in (`ParseOptions.lazyIndexes`); ordinary
 * parses keep a plain `Map`.
 *
 * Cost of cold reads: each of the first {@link COLD_SCANS_BEFORE_GROUPING}
 * cold `get`s scans the N rows once, keeping nothing extra (a reader of a few
 * types, such as georeferencing, pins no copy). The next cold `get` builds a
 * typed, key-grouped copy of the still-cold ids (about 4 bytes per entity) in
 * two O(N) passes, after which every cold `get` is O(bucket) and the copy is
 * dropped once no key is cold. So a caller that walks `keys()` and calls `get`
 * per type costs O(N), never types x N.
 *
 * NOT structured-cloneable: `structuredClone` / `postMessage` serialize the
 * internal Map slot and ignore these overrides, so the clone silently holds
 * only the buckets already materialized. No hook exists to guard the clone
 * itself; send the store through `toTransport` / the worker index publisher
 * (which read through the overrides), never the map directly.
 */

import type { CompactEntityIndexColumns } from './compact-entity-index-columns.js';
import { rowOrderByByteOffsets, sortIdsByRowOffsets } from './file-order.js';

export type LazyByTypeColumns = Pick<CompactEntityIndexColumns, 'expressIds' | 'typeStrings'> & {
  typeIndices: Uint16Array | Uint32Array;
  byteOffsets?: Uint32Array;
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
  /** Cold `get` calls answered by a direct row scan (at most one, see the class doc). */
  private coldScans = 0;
  private dropGroupedIfDone(): void {
    if (this.unmaterialized.size === 0) this.grouped = null;
  }
  /** Still-cold ids grouped by key in row order; dropped once every key is materialized. */
  private grouped: { slots: Map<string, number>; offsets: Uint32Array; ids: Uint32Array } | null = null;
  /** Lazily cached file-order permutation when `byteOffsets` is non-monotonic; null when monotonic or absent. */
  private rowOrderCache: Uint32Array | null | undefined;
  private fileRowOrder(): Uint32Array | null {
    if (this.rowOrderCache === undefined) {
      this.rowOrderCache = this.columns.byteOffsets ? (rowOrderByByteOffsets(this.columns.byteOffsets) ?? null) : null;
    }
    return this.rowOrderCache;
  }

  /**
   * When `orderedTypeKeys` is omitted, keys are discovered from
   * `columns.typeStrings`; any `typeStrings` entry with zero rows in
   * `typeIndices` still appears as a key with count 0 (`has(T) === true`,
   * `get(T) === []`). Pass `orderedTypeKeys` (as the parser does) to expose
   * only types observed in the primary index.
   */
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
    const { expressIds, typeIndices, typeStrings } = this.columns;
    const checks: Array<{ arr: number[]; pos: number } | undefined> = new Array(typeStrings.length);
    for (const [key, arr] of super.entries()) {
      if (arr === undefined || arr.length !== (counts.get(key) ?? -1)) return false;
      const group = this.groups.get(key);
      if (!group) return false;
      const entry = { arr, pos: 0 };
      for (let g = 0; g < group.length; g++) checks[group[g]] = entry;
    }
    const rowOrder = this.fileRowOrder();
    for (let step = 0; step < typeIndices.length; step++) {
      const i = rowOrder ? rowOrder[step] : step;
      const entry = checks[typeIndices[i]];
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
    this.grouped = null;
    const rowOrder = this.fileRowOrder();
    for (let step = 0; step < expressIds.length; step++) {
      const i = rowOrder ? rowOrder[step] : step;
      const slot = writeSlots[typeIndices[i]];
      if (slot) slot.arr[slot.pos++] = expressIds[i];
    }
  }

  /** Underlying columns this lazy view scans from. */
  get sourceColumns(): LazyByTypeColumns {
    return this.columns;
  }

  /** Column `typeStrings` indices for `key` while it is still cold (unmaterialized), else `undefined`. */
  getColdTypeIndices(key: string): readonly number[] | undefined {
    return this.unmaterialized.has(key) ? this.groups.get(key) : undefined;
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
      if (super.has(key)) {
        const materialized = super.get(key);
        out.set(key, materialized !== undefined ? materialized.length : 0);
      } else {
        out.set(key, columnCounts.get(key) ?? 0);
      }
    }
    return out;
  }

  /** Count of entities under `key` without materializing its ID array. */
  getCount(key: string): number {
    if (super.has(key)) {
      const materialized = super.get(key);
      return materialized !== undefined ? materialized.length : 0;
    }
    if (!this.unmaterialized.has(key)) return 0;
    return this.ensureColumnCounts().get(key) ?? 0;
  }

  override get size(): number {
    return super.size + this.unmaterialized.size;
  }

  override has(key: string): boolean {
    return super.has(key) || this.unmaterialized.has(key);
  }

  override get(key: string): number[] | undefined {
    const cached = super.get(key);
    if (cached !== undefined || super.has(key)) return cached;
    if (!this.unmaterialized.has(key)) return undefined;

    const group = this.groups.get(key);
    if (!group) {
      this.unmaterialized.delete(key);
      return undefined;
    }

    let ids: number[];
    if (this.grouped === null && this.coldScans < COLD_SCANS_BEFORE_GROUPING) {
      this.coldScans++;
      ids = this.scanRows(group);
    } else {
      const grouped = this.grouped ?? (this.grouped = this.buildGroupedIndex());
      const slot = grouped.slots.get(key);
      ids = slot === undefined
        ? this.scanRows(group)
        : Array.from(grouped.ids.subarray(grouped.offsets[slot], grouped.offsets[slot + 1]));
    }
    this.unmaterialized.delete(key);
    this.dropGroupedIfDone();
    super.set(key, ids);
    return ids;
  }

  private scanRows(group: readonly number[]): number[] {
    const ids: number[] = [];
    const { expressIds, byteOffsets, typeIndices } = this.columns;
    const n = expressIds.length;
    let prevOffset = -1;
    let outOfOrder = false;
    const target = group.length === 1 ? group[0] : -1;
    const targets = group.length === 1 ? null : new Set(group);
    for (let i = 0; i < n; i++) {
      const ti = typeIndices[i];
      if (targets ? targets.has(ti) : ti === target) {
        ids.push(expressIds[i]);
        if (byteOffsets) {
          const off = byteOffsets[i];
          if (off < prevOffset) outOfOrder = true;
          prevOffset = off;
        }
      }
    }
    return outOfOrder && byteOffsets ? sortIdsByRowOffsets(expressIds, byteOffsets, typeIndices, target, targets) : ids;
  }

  /** One count pass (cached) plus one fill pass: every still-cold key's ids, grouped by key in row order. */
  private buildGroupedIndex(): { slots: Map<string, number>; offsets: Uint32Array; ids: Uint32Array } {
    const counts = this.ensureColumnCounts();
    const { expressIds, typeIndices, typeStrings } = this.columns;
    const slotOfType = new Int32Array(typeStrings.length).fill(-1);
    const slots = new Map<string, number>();
    const offsets = new Uint32Array(this.unmaterialized.size + 1);
    let total = 0;
    for (const key of this.unmaterialized) {
      const slot = slots.size;
      slots.set(key, slot);
      offsets[slot] = total;
      total += counts.get(key) ?? 0;
      for (const typeIndex of this.groups.get(key) ?? []) slotOfType[typeIndex] = slot;
    }
    offsets[slots.size] = total;
    const cursor = offsets.slice(0, slots.size);
    const ids = new Uint32Array(total);
    const rowOrder = this.fileRowOrder();
    for (let step = 0; step < typeIndices.length; step++) {
      const i = rowOrder ? rowOrder[step] : step;
      const typeIndex = typeIndices[i];
      const slot = typeIndex < slotOfType.length ? slotOfType[typeIndex] : -1;
      if (slot >= 0) ids[cursor[slot]++] = expressIds[i];
    }
    return { slots, offsets, ids };
  }

  override set(key: string, value: number[]): this {
    this.unmaterialized.delete(key);
    this.dropGroupedIfDone();
    this.mutated = true;
    super.set(key, value);
    this.keyOrder.add(key);
    return this;
  }

  override delete(key: string): boolean {
    const hadLazy = this.unmaterialized.delete(key);
    this.dropGroupedIfDone();
    const hadSuper = super.delete(key);
    if (!hadLazy && !hadSuper) return false;
    this.mutated = true;
    this.groups.delete(key);
    this.keyOrder.delete(key);
    return true;
  }

  override clear(): void {
    this.unmaterialized.clear();
    this.grouped = null;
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
    let coldMaterialized = 0;
    for (const key of this.keyOrder) {
      if (this.unmaterialized.has(key) && ++coldMaterialized > 1) {
        this.materializeAll();
      }
      const list = this.get(key);
      if (list !== undefined || super.has(key)) yield list as number[];
    }
  }

  override *entries(): MapIterator<[string, number[]]> {
    let coldMaterialized = 0;
    for (const key of this.keyOrder) {
      if (this.unmaterialized.has(key) && ++coldMaterialized > 1) {
        this.materializeAll();
      }
      const list = this.get(key);
      if (list !== undefined || super.has(key)) yield [key, list as number[]];
    }
  }

  override [Symbol.iterator](): MapIterator<[string, number[]]> {
    return this.entries();
  }

  override forEach(
    callbackfn: (value: number[], key: string, map: Map<string, number[]>) => void,
    thisArg?: unknown,
  ): void {
    let coldMaterialized = 0;
    for (const key of this.keyOrder) {
      if (this.unmaterialized.has(key) && ++coldMaterialized > 1) {
        this.materializeAll();
      }
      const list = this.get(key);
      if (list !== undefined || super.has(key)) callbackfn.call(thisArg, list as number[], key, this);
    }
  }
}
