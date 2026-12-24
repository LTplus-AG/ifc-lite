/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Complete entity iteration for STEP exporters.
 *
 * The parser can defer high-cardinality property *atoms*
 * (IfcPropertySingleValue, IfcQuantity*, IfcPropertyEnumeratedValue, …) out of
 * `entityIndex.byId` and into a secondary `deferredEntityIndex` to cap memory
 * on huge files (the `deferPropertyAtomIndex` parse option). Those atoms are
 * still referenced by the IfcPropertySet / IfcElementQuantity *containers* that
 * remain in `byId`.
 *
 * Any exporter that copies source entities by walking `entityIndex.byId` alone
 * therefore silently drops every deferred atom while keeping the references to
 * them — producing STEP output with dangling `#`-references that strict viewers
 * (e.g. BIM Vision) reject, and that makes lenient viewers fall geometry back to
 * the origin when a placement/type/material chain resolves to a dropped entity.
 *
 * `getCompleteEntityIndex` exposes a single Map-like view over BOTH indexes so
 * exporters preserve referential integrity regardless of how the source was
 * parsed. When nothing was deferred it returns the primary index unchanged, so
 * the common path keeps its existing behaviour and cost.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { EffectiveEntityIndex } from './effective-index.js';
import type { WarningSink } from './record-warnings.js';

/** The subset of an entity reference the exporters read. */
export interface ExportEntityRef {
  type: string;
  byteOffset: number;
  byteLength: number;
}

/**
 * Map-like view over a set of entities. Matches the slice of the
 * `Map` / `CompactEntityIndex` surface the exporters depend on.
 */
export interface CompleteEntityIndex {
  get(id: number): ExportEntityRef | undefined;
  has(id: number): boolean;
  readonly size: number;
  [Symbol.iterator](): IterableIterator<[number, ExportEntityRef]>;
}

/**
 * Returns a view over the COMPLETE set of source entities — the primary
 * `entityIndex.byId` plus any `deferredEntityIndex`. The two indexes are
 * disjoint by construction (deferred atoms are removed from `byId`), so the
 * merged view never yields a duplicate id.
 *
 * Fast path: when there is no deferred index the primary index is returned
 * directly (no wrapper allocation, identical iteration order and cost).
 */
export function getCompleteEntityIndex(dataStore: Pick<IfcDataStore, 'entityIndex' | 'deferredEntityIndex'>): CompleteEntityIndex {
  // @raw-entity-enumeration-ok combines primary and deferred SOURCE records; createEffectiveEntityIndex folds in the overlay afterward
  const byId: CompleteEntityIndex = dataStore.entityIndex.byId;
  const deferred: CompleteEntityIndex | undefined = dataStore.deferredEntityIndex;
  if (!deferred || deferred.size === 0) {
    return byId;
  }

  return {
    get: (id: number) => byId.get(id) ?? deferred.get(id),
    has: (id: number) => byId.has(id) || deferred.has(id),
    get size() {
      return byId.size + deferred.size;
    },
    *[Symbol.iterator](): IterableIterator<[number, ExportEntityRef]> {
      yield* byId;
      yield* deferred;
    },
  };
}

/**
 * `index` in source byte order, Rust's `ModelIndex::order`. `CompactEntityIndex`
 * iterates by ascending express id, which differs when a model's DATA section
 * is not in ascending id order; the merged writers emit, and mint re-stamped
 * GlobalIds, in source order (#12719). An index already in order is returned
 * as is. One already sorted for a single drop in offsets (the primary index,
 * then deferred atoms) is merged as two runs without a copy.
 */
export function inSourceOrder(index: CompleteEntityIndex): Iterable<[number, ExportEntityRef]> {
  let prev = -1, descents = 0, split = 0, position = 0;
  for (const [, ref] of index) {
    if (ref.byteOffset < prev && descents++ === 0) split = position;
    prev = ref.byteOffset;
    position++;
  }
  if (descents === 0) return index;
  return descents === 1 ? mergedRuns(index, split) : sortedBySource(index);
}

/** The ascending runs `[0, split)` and `[split, size)` of `index`, merged by byte offset. */
function mergedRuns(index: CompleteEntityIndex, split: number): Iterable<[number, ExportEntityRef]> {
  return {
    *[Symbol.iterator]() {
      const first = index[Symbol.iterator](), second = index[Symbol.iterator]();
      for (let skip = 0; skip < split; skip++) second.next();
      let a = first.next(), b = second.next(), left = split;
      while (left > 0 || !b.done) {
        if (left > 0 && (b.done || a.value[1].byteOffset < b.value[1].byteOffset)) { yield a.value; a = first.next(); left--; }
        else { yield b.value; b = second.next(); }
      }
    },
  };
}

/** `index` sorted by byte offset, held as columns rather than one ref object per record. */
function sortedBySource(index: CompleteEntityIndex): Iterable<[number, ExportEntityRef]> {
  const n = index.size, ids = new Uint32Array(n), offsets = new Float64Array(n), lengths = new Float64Array(n), types = new Array<string>(n);
  let i = 0;
  for (const [id, ref] of index) { ids[i] = id; offsets[i] = ref.byteOffset; lengths[i] = ref.byteLength; types[i++] = ref.type; }
  const order = new Uint32Array(n).map((_, k) => k).sort((x, y) => offsets[x] - offsets[y]);
  return {
    *[Symbol.iterator]() {
      for (const k of order) yield [ids[k], { type: types[k], byteOffset: offsets[k], byteLength: lengths[k] }];
    },
  };
}

/**
 * The records of `index` that `read` yields (ascending by id), with each
 * `IfcRelDefinesByProperties` in the place of the one the file has at that
 * turn. Everything else stays put. `read` runs a second time, with a list of
 * warnings that is thrown away, when the relations are not in order already.
 *
 * A reader takes an element's property sets in the order of their relations,
 * and a relation an earlier save split off stands right beside its original
 * under a high number. Written by number it would move behind later relations,
 * and an edit by name would reach another of two sets with one name (#14588).
 */
export function propertyRelationsInFileOrder(
  index: EffectiveEntityIndex,
  read: (index: EffectiveEntityIndex, sink: WarningSink) => Iterable<[number, ExportEntityRef]>,
  sink: WarningSink,
): Iterable<[number, ExportEntityRef]> {
  const records = read(index, sink);
  // Nearly every file has them in order already, which takes no copy to see.
  let lastId = -1, lastOffset = -1;
  const inOrder = (index.byType.get('IFCRELDEFINESBYPROPERTIES') ?? []).every(id => {
    const ref = index.isOverlayCreated(id) ? undefined : index.get(id);
    if (!ref) return true;
    const follows = id > lastId && ref.byteOffset > lastOffset;
    lastId = id;
    lastOffset = ref.byteOffset;
    return follows;
  });
  if (inOrder) return records;
  // Taken from the records themselves: for a number the file repeats, the list
  // above can name a record that is not written, or one written as a wall.
  const isRelation = ([id, ref]: [number, ExportEntityRef]) =>
    index.effectiveType(id, ref.type) === 'IFCRELDEFINESBYPROPERTIES' && !index.isOverlayCreated(id);
  const inFile: [number, ExportEntityRef][] = [];
  for (const record of read(index, { warnings: [], recordWarnings: [] })) if (isRelation(record)) inFile.push(record);
  inFile.sort(([, a], [, b]) => a.byteOffset - b.byteOffset);
  return {
    *[Symbol.iterator]() {
      let turn = 0;
      for (const record of records) yield isRelation(record) ? inFile[turn++] : record;
    },
  };
}

/** Largest EXPRESS id across a (complete) entity index. */
export function getMaxExpressId(index: CompleteEntityIndex): number {
  let max = 0;
  for (const [id] of index) {
    if (id > max) max = id;
  }
  return max;
}
