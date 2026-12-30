/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Entity table - columnar storage for IFC entities
 * Uses TypedArrays for cache-efficient bulk operations
 */

import type { StringTable } from './string-table.js';
import { IfcTypeEnum, EntityFlags, IfcTypeEnumFromString, IfcTypeEnumToString } from './types.js';
import { IFC_ENTITY_NAMES } from './ifc-entity-names.js';
import { exactNameOfRow } from './exact-type-name.js';
import { idRowLookup } from './id-row-lookup.js';

/** Convert UPPERCASE IFC type name to PascalCase using the generated schema name map */
function normalizeIfcUpperCase(upper: string): string {
  return Object.hasOwn(IFC_ENTITY_NAMES, upper) ? IFC_ENTITY_NAMES[upper] : upper;
}

export interface EntityTable {
  readonly count: number;
  /** Bumped by every {@link setTypeOverride}, so a cache keyed on class can tell a retype happened. Optional. */
  readonly typeRevision?: number;

  expressId: Uint32Array;
  typeEnum: Uint16Array;
  globalId: Uint32Array;
  name: Uint32Array;
  description: Uint32Array;
  objectType: Uint32Array;
  flags: Uint8Array;

  containedInStorey: Int32Array;
  definedByType: Int32Array;
  geometryIndex: Int32Array;
  /** Interned raw IFC type names, for the `getTypeName` fallback. Optional:
   *  absent (older cache reads, server hydration) means enum-only display. */
  rawTypeName?: Uint32Array;

  typeRanges: Map<IfcTypeEnum, { start: number; end: number }>;

  getGlobalId(expressId: number): string;
  getName(expressId: number): string;
  /** Like {@link getName}, but `undefined` for a genuinely ABSENT `Name`
   *  (STEP `$`) instead of folding it into `''`. `getName` keeps doing that
   *  fold — display callers want it — so selector matching (#4930) uses
   *  this one instead. */
  getNameOrUndefined(expressId: number): string | undefined;
  getDescription(expressId: number): string;
  getObjectType(expressId: number): string;
  getTypeName(expressId: number): string;
  /** The class the file actually declares, vs {@link getTypeName}'s GROUPING
   *  answer. Optional; read via `exactTypeName()` in `exact-type-name.ts`. */
  getExactTypeName?(expressId: number): string;
  /** Element Tag, '' when absent. Optional: server-parsed stores only (#1765). */
  getTag?(expressId: number): string;
  /** PredefinedType token, '' when absent. Optional, same provenance as {@link getTag}. */
  getPredefinedType?(expressId: number): string;
  hasGeometry(expressId: number): boolean;
  getByType(type: IfcTypeEnum): number[];

  /** Get IfcTypeEnum for an expressId using internal index. Returns IfcTypeEnum.Unknown if not found. */
  getTypeEnum(expressId: number): IfcTypeEnum;

  /** Override the displayed class (additive; original columnar type intact).
   *  `null` clears it. Does NOT re-bucket `getByType`/`typeIndices`. */
  setTypeOverride(expressId: number, typeName: string | null): void;
  /** Drops every override above, e.g. when the edits behind them are discarded. Optional. */ clearTypeOverrides?(): void;

  /** Get expressId by IFC GlobalId string (22-char GUID). Returns -1 if not found. */
  getExpressIdByGlobalId(globalId: string): number;
}

export class EntityTableBuilder {
  private count: number = 0;
  private strings: StringTable;

  expressId: Uint32Array;
  typeEnum: Uint16Array;
  globalId: Uint32Array;
  name: Uint32Array;
  description: Uint32Array;
  objectType: Uint32Array;
  flags: Uint8Array;
  containedInStorey: Int32Array;
  definedByType: Int32Array;
  geometryIndex: Int32Array;
  /** Raw type name string index (for fallback display of unknown types) */
  rawTypeName: Uint32Array;

  private typeStarts: Map<IfcTypeEnum, number> = new Map();
  /** Last row index seen per type. `typeRanges` is a SPAN [firstRow,
   *  lastRow+1], not a count — IFC streams interleave types freely. */
  private typeEnds: Map<IfcTypeEnum, number> = new Map();

  constructor(capacity: number, strings: StringTable) {
    this.strings = strings;
    const cap = Number.isInteger(capacity) && capacity > 0 ? capacity : 0;

    this.expressId = new Uint32Array(cap);
    this.typeEnum = new Uint16Array(cap);
    this.globalId = new Uint32Array(cap);
    this.name = new Uint32Array(cap);
    this.description = new Uint32Array(cap);
    this.objectType = new Uint32Array(cap);
    this.flags = new Uint8Array(cap);
    this.containedInStorey = new Int32Array(cap).fill(-1);
    this.definedByType = new Int32Array(cap).fill(-1);
    this.geometryIndex = new Int32Array(cap).fill(-1);
    this.rawTypeName = new Uint32Array(cap);
  }

  private grow(): void {
    const next = Math.max(this.expressId.length * 2, 16);
    const copy = <T extends TypedArray>(src: T, dst: T, fill?: number): T => {
      if (fill !== undefined) dst.fill(fill, src.length);
      dst.set(src);
      return dst;
    };
    this.expressId = copy(this.expressId, new Uint32Array(next));
    this.typeEnum = copy(this.typeEnum, new Uint16Array(next));
    this.globalId = copy(this.globalId, new Uint32Array(next));
    this.name = copy(this.name, new Uint32Array(next));
    this.description = copy(this.description, new Uint32Array(next));
    this.objectType = copy(this.objectType, new Uint32Array(next));
    this.flags = copy(this.flags, new Uint8Array(next));
    this.containedInStorey = copy(this.containedInStorey, new Int32Array(next), -1);
    this.definedByType = copy(this.definedByType, new Int32Array(next), -1);
    this.geometryIndex = copy(this.geometryIndex, new Int32Array(next), -1);
    this.rawTypeName = copy(this.rawTypeName, new Uint32Array(next));
  }

  add(
    expressId: number, type: string, globalId: string, name: string | undefined,
    description: string, objectType: string, hasGeometry: boolean = false, isType: boolean = false,
  ): void {
    if (this.count >= this.expressId.length) this.grow();
    const i = this.count++;

    this.expressId[i] = expressId;
    const typeEnum = IfcTypeEnumFromString(type);
    this.typeEnum[i] = typeEnum;
    this.globalId[i] = this.strings.intern(globalId);
    this.name[i] = this.strings.intern(name);
    this.description[i] = this.strings.intern(description);
    this.objectType[i] = this.strings.intern(objectType);
    // Store normalized raw type name for fallback display of unknown types
    this.rawTypeName[i] = this.strings.intern(normalizeIfcUpperCase(type));
    
    let flags = 0;
    if (hasGeometry) flags |= EntityFlags.HAS_GEOMETRY;
    if (isType) flags |= EntityFlags.IS_TYPE;
    this.flags[i] = flags;
    
    // Track type ranges
    if (!this.typeStarts.has(typeEnum)) {
      this.typeStarts.set(typeEnum, i);
    }
    this.typeEnds.set(typeEnum, i);
  }
  
  build(): EntityTable {
    // Trim arrays to actual size
    const trim = <T extends TypedArray>(arr: T): T => {
      return arr.subarray(0, this.count) as T;
    };

    // Build type ranges (kept for cache serialization backward compat).
    // Same [firstRow, lastRow+1] span `entityTableFromColumns` derives when a
    // caller omits them — see `typeEnds`.
    const typeRanges = new Map<IfcTypeEnum, { start: number; end: number }>();
    for (const [type, start] of this.typeStarts) {
      typeRanges.set(type, { start, end: this.typeEnds.get(type)! + 1 });
    }

    return entityTableFromColumns(
      {
        count: this.count,
        expressId: trim(this.expressId),
        typeEnum: trim(this.typeEnum),
        globalId: trim(this.globalId),
        name: trim(this.name),
        description: trim(this.description),
        objectType: trim(this.objectType),
        flags: trim(this.flags),
        containedInStorey: trim(this.containedInStorey),
        definedByType: trim(this.definedByType),
        geometryIndex: trim(this.geometryIndex),
        rawTypeName: trim(this.rawTypeName),
        typeRanges,
      },
      this.strings,
    );
  }
}

type TypedArray = Uint32Array | Uint16Array | Uint8Array | Int32Array;

/**
 * Plain-data column representation of an `EntityTable`.
 *
 * Holds only typed arrays + a small `typeRanges` map (used for cache
 * serialization). Crucially has no closures, so it can be structured-cloned
 * across worker boundaries with the underlying buffers in the transfer list.
 *
 * `rawTypeName` carries the interned-string index for the raw IFC type so
 * `getTypeName()` can fall back when the type isn't in the generated enum.
 */
export interface EntityTableColumns {
  count: number;
  expressId: Uint32Array;
  typeEnum: Uint16Array;
  globalId: Uint32Array;
  name: Uint32Array;
  description: Uint32Array;
  objectType: Uint32Array;
  flags: Uint8Array;
  containedInStorey: Int32Array;
  definedByType: Int32Array;
  geometryIndex: Int32Array;
  rawTypeName?: Uint32Array;
  typeRanges?: Map<IfcTypeEnum, { start: number; end: number }>;
}

/**
 * Build a live `EntityTable` (with closures) from raw columnar data and a
 * `StringTable`. Mirrors the closure block previously inlined in
 * `EntityTableBuilder.build()` so worker transports and cache loaders share
 * one source of truth.
 */
export function entityTableFromColumns(columns: EntityTableColumns, strings: StringTable): EntityTable {
  const { count, expressId, typeEnum, globalId, name, description, objectType, flags, containedInStorey, definedByType, geometryIndex } = columns;
  const minLen = Math.min(
    expressId.length, typeEnum.length, globalId.length, name.length, description.length,
    objectType.length, flags.length, containedInStorey.length, definedByType.length, geometryIndex.length,
    columns.rawTypeName ? columns.rawTypeName.length : count,
  );
  if (!Number.isInteger(count) || count < 0 || count > minLen) {
    throw new RangeError(`Invalid EntityTable column count: ${count}`);
  }
  const rawTypeName = columns.rawTypeName ?? new Uint32Array(count);

  // Lazy per-type index, typeRanges, id lookup, and GlobalId map (avoid eager O(N) Map builds on hydration).
  let typeIndices: Map<IfcTypeEnum, number[]> | null = null;
  const ensureTypeIndices = (): Map<IfcTypeEnum, number[]> => {
    if (typeIndices) return typeIndices;
    const map = new Map<IfcTypeEnum, number[]>();
    for (let i = 0; i < count; i++) {
      const t = typeEnum[i] as IfcTypeEnum;
      let arr = map.get(t);
      if (!arr) { arr = []; map.set(t, arr); }
      arr.push(i);
    }
    return (typeIndices = map);
  };
  let typeRanges = columns.typeRanges ?? null;
  const ensureTypeRanges = (): Map<IfcTypeEnum, { start: number; end: number }> => {
    if (typeRanges) return typeRanges;
    const map = new Map<IfcTypeEnum, { start: number; end: number }>();
    for (const [type, indices] of ensureTypeIndices()) map.set(type, { start: indices[0] ?? 0, end: (indices[indices.length - 1] ?? -1) + 1 });
    return (typeRanges = map);
  };
  let idsSorted = true;
  for (let i = 1; i < count; i++) { if (expressId[i] <= expressId[i - 1]) { idsSorted = false; break; } }
  let rowOfId: ((id: number) => number) | null = null;
  const indexOfId = (id: number): number => {
    if (idsSorted) {
      let lo = 0, hi = count - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const v = expressId[mid];
        if (v === id) return mid;
        if (v < id) lo = mid + 1; else hi = mid - 1;
      }
      return -1;
    }
    return (rowOfId ??= idRowLookup(expressId, count))(id);
  };
  const typeOverrides = new Map<number, string>();
  let typeRevision = 0;
  let globalIdToExpressId: Map<string, number> | null = null;
  const ensureGlobalIdMap = (): Map<string, number> => {
    if (globalIdToExpressId) return globalIdToExpressId;
    const map = new Map<string, number>();
    for (let i = 0; i < count; i++) { const gid = strings.get(globalId[i]); if (gid) map.set(gid, expressId[i]); }
    return (globalIdToExpressId = map);
  };

  return {
    count, get typeRevision() { return typeRevision; },
    expressId, typeEnum, globalId, name, description, objectType, flags,
    containedInStorey, definedByType, geometryIndex, rawTypeName,
    get typeRanges() { return ensureTypeRanges(); },
    set typeRanges(next: Map<IfcTypeEnum, { start: number; end: number }>) { typeRanges = next; },

    getGlobalId: (id) => {
      const idx = indexOfId(id);
      return idx >= 0 ? strings.get(globalId[idx]) : '';
    },
    getName: (id) => {
      const idx = indexOfId(id);
      return idx >= 0 ? strings.get(name[idx]) : '';
    },
    // `intern(undefined)` -> `NULL_INDEX` (-1), stored here as 0xFFFFFFFF —
    // distinct from index 0 (`''`). `getName` folds both; this doesn't (#4930).
    getNameOrUndefined: (id) => {
      const idx = indexOfId(id);
      if (idx < 0) return undefined;
      const raw = name[idx];
      return raw === 0xffffffff ? undefined : strings.get(raw);
    },
    getDescription: (id) => {
      const idx = indexOfId(id);
      return idx >= 0 ? strings.get(description[idx]) : '';
    },
    getObjectType: (id) => {
      const idx = indexOfId(id);
      return idx >= 0 ? strings.get(objectType[idx]) : '';
    },
    getTypeName: (id) => {
      const override = typeOverrides.get(id);
      if (override !== undefined) return override;
      const idx = indexOfId(id);
      if (idx < 0) return 'Unknown';
      const enumName = IfcTypeEnumToString(typeEnum[idx]);
      if (enumName !== 'Unknown') return enumName;
      return strings.get(rawTypeName[idx]) || 'Unknown';
    },
    // A retype is a deliberate restatement of the class, so it outranks the
    // parsed one here exactly as it does in `getTypeName` above — and
    // `setTypeOverride` already stored it PascalCase-canonicalised.
    getExactTypeName: (id) =>
      typeOverrides.get(id) ?? exactNameOfRow(strings, rawTypeName, typeEnum, indexOfId(id)),
    hasGeometry: (id) => {
      const idx = indexOfId(id);
      return idx >= 0 ? (flags[idx] & EntityFlags.HAS_GEOMETRY) !== 0 : false;
    },
    getByType: (type) => {
      const indices = ensureTypeIndices().get(type);
      if (!indices) return [];
      const ids: number[] = new Array(indices.length);
      for (let i = 0; i < indices.length; i++) {
        ids[i] = expressId[indices[i]];
      }
      return ids;
    },

    getTypeEnum: (id) => {
      const override = typeOverrides.get(id);
      if (override !== undefined) return IfcTypeEnumFromString(override);
      const idx = indexOfId(id);
      return idx >= 0 ? typeEnum[idx] as IfcTypeEnum : IfcTypeEnum.Unknown;
    },

    setTypeOverride: (id, typeName) => {
      typeRevision++;
      if (typeName === null) typeOverrides.delete(id);
      // Canonicalise to PascalCase on the way in: callers (a UI "change
      // class" action) hand this a raw UPPERCASE IFC class token, but
      // `getTypeName` echoes the override straight back, and consumers
      // (e.g. `isSpatialStructureTypeName`) match against the PascalCase
      // form. Storing the raw casing made every retyped entity invisible
      // to those case-sensitive name predicates.
      else typeOverrides.set(id, normalizeIfcUpperCase(typeName.toUpperCase()));
    },
    clearTypeOverrides: () => { if (typeOverrides.size > 0) { typeRevision++; typeOverrides.clear(); } },

    getExpressIdByGlobalId: (gid) => ensureGlobalIdMap().get(gid) ?? -1,
  };
}

/**
 * Extract the column buffers (no closures) from an `EntityTable`. Used by
 * the parser worker → main transport path and any other consumer that
 * needs to hand the table to a different realm.
 *
 * Returned typed arrays alias the same `ArrayBuffer`s as the source table
 * — when used in a `postMessage` transfer list those buffers detach.
 */
export function entityTableToColumns(table: EntityTable): EntityTableColumns {
  return {
    count: table.count,
    expressId: table.expressId,
    typeEnum: table.typeEnum,
    globalId: table.globalId,
    name: table.name,
    description: table.description,
    objectType: table.objectType,
    flags: table.flags,
    containedInStorey: table.containedInStorey,
    definedByType: table.definedByType,
    geometryIndex: table.geometryIndex,
    rawTypeName: table.rawTypeName ?? new Uint32Array(table.count),
    typeRanges: table.typeRanges,
  };
}
