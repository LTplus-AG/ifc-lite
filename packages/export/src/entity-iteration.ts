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
import { finishStepWork } from './step-work.js';
import { warnAboutRecords, type WarningSink } from './record-warnings.js';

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
  /** The primary and the deferred index of a combined view, each in ascending id order. */
  readonly parts?: readonly [CompleteEntityIndex, CompleteEntityIndex];
  [Symbol.iterator](): IterableIterator<[number, ExportEntityRef]>;
}

/**
 * Returns a view over the COMPLETE set of source entities — the primary
 * `entityIndex.byId` plus any `deferredEntityIndex`. A record is in one of the
 * two (deferred atoms are removed from `byId`), so the merged view yields an id
 * twice only when the file does. `get` then answers with the primary one, wherever
 * it stands in the file, while a save writes the last one ({@link replacedRecords}).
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
    parts: [byId, deferred],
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
 * GlobalIds, in source order (#12719), and `StepExporter` writes in it through
 * {@link writtenSourceRecords} (#14624). An index already in order is returned
 * as is. One already sorted for a single drop in offsets (the primary index,
 * then deferred atoms) is merged as two runs without a copy.
 */
export function inSourceOrder(index: CompleteEntityIndex): Iterable<[number, ExportEntityRef]> {
  return finishStepWork(orderSourceRecords(index));
}

function* orderSourceRecords(index: CompleteEntityIndex): Generator<void, Iterable<[number, ExportEntityRef]>> {
  let prev = -1, descents = 0, split = 0, position = 0;
  for (const [, ref] of index) {
    if (ref.byteOffset < prev && descents++ === 0) split = position;
    prev = ref.byteOffset;
    if ((++position & 4095) === 0) yield;
  }
  if (descents === 0) return index;
  return descents === 1 ? mergedRuns(index, split) : yield* sortedBySource(index);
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
function* sortedBySource(index: CompleteEntityIndex): Generator<void, Iterable<[number, ExportEntityRef]>> {
  const n = index.size, ids = new Uint32Array(n), offsets = new Float64Array(n), lengths = new Float64Array(n), types = new Array<string>(n);
  let i = 0;
  for (const [id, ref] of index) {
    ids[i] = id; offsets[i] = ref.byteOffset; lengths[i] = ref.byteLength; types[i++] = ref.type;
    if ((i & 4095) === 0) yield;
  }
  const order = new Uint32Array(n).map((_, k) => k).sort((x, y) => offsets[x] - offsets[y]);
  return {
    *[Symbol.iterator]() {
      for (const k of order) yield [ids[k], { type: types[k], byteOffset: offsets[k], byteLength: lengths[k] }];
    },
  };
}

/** `index` in ascending id order: its two parts, each in that order, walked side by side. */
function* byNumber(index: CompleteEntityIndex): Generator<[number, ExportEntityRef]> {
  if (!index.parts) return yield* index;
  const primary = index.parts[0][Symbol.iterator](), deferred = index.parts[1][Symbol.iterator]();
  let a = primary.next(), b = deferred.next();
  while (!a.done || !b.done) {
    if (b.done || (!a.done && a.value[0] <= b.value[0])) { yield a.value; a = primary.next(); }
    else { yield b.value; b = deferred.next(); }
  }
}

/**
 * The byte offsets of the records whose express id a later record of the file has
 * too: the LAST one counts, as in core's index (#7682, EXPORT-STEP-11; the Rust
 * twin is `step_index::RecordIndex`). `onReplaced` gets the id once per such record.
 */
export function replacedRecords(index: CompleteEntityIndex, onReplaced?: (id: number) => void): ReadonlySet<number> {
  return finishStepWork(findReplacedRecords(index, onReplaced));
}

function* findReplacedRecords(index: CompleteEntityIndex, onReplaced?: (id: number) => void): Generator<void, ReadonlySet<number>> {
  let scanned = 0;
  const replaced = new Set<number>();
  let heldId = -1, heldOffset = -1;
  for (const [id, { byteOffset }] of byNumber(index)) {
    if ((++scanned & 4095) === 0) yield;
    if (id === heldId && byteOffset !== heldOffset) {
      replaced.add(Math.min(heldOffset, byteOffset));
      onReplaced?.(id);
      heldOffset = Math.max(heldOffset, byteOffset);
    } else {
      heldId = id;
      heldOffset = byteOffset;
    }
  }
  return replaced;
}

/** What a writer reports for each record {@link replacedRecords} drops, in the words of the Rust writer. */
export function repeatedIdWarning(id: number): string {
  return `Entity #${id} appears more than once in the source; only its last record was written, and every earlier record with that id was dropped.`;
}

/**
 * The records of a source `index` that `StepExporter` writes, in source order
 * ({@link inSourceOrder}): the order readers list an element's property sets in,
 * so a save must not change it (#14624). Pass the source index, not one with the
 * session's own records in it: those have no place in the file, and would make an
 * ordered index look unordered and be sorted.
 *
 * A repeated express id keeps its last record ({@link replacedRecords}), and each
 * record dropped is reported in the warnings of `sink`. The Rust writer adds that ifc-lite
 * reads that record; here a reader can get the primary index's one instead.
 */
export function* writtenSourceRecords(
  index: CompleteEntityIndex,
  isDeleted: (id: number) => boolean,
  sink: WarningSink,
): Generator<[number, ExportEntityRef]> {
  yield* finishStepWork(prepareSourceRecords(index, isDeleted, sink));
}

export function* prepareSourceRecords(
  index: CompleteEntityIndex,
  isDeleted: (id: number) => boolean,
  sink: WarningSink,
): Generator<void, Iterable<[number, ExportEntityRef]>> {
  const replaced = yield* findReplacedRecords(index, (id) => {
    if (!isDeleted(id)) warnAboutRecords(sink, [id], repeatedIdWarning(id));
  });
  const ordered = yield* orderSourceRecords(index);
  return (function* () {
    for (const entry of ordered) {
      if (!replaced.has(entry[1].byteOffset) && !isDeleted(entry[0])) yield entry;
    }
  })();
}

/** Largest EXPRESS id across a (complete) entity index. */
export function getMaxExpressId(index: CompleteEntityIndex): number {
  return finishStepWork(scanMaxExpressId(index));
}

export function* scanMaxExpressId(index: CompleteEntityIndex): Generator<void, number> {
  let max = 0, scanned = 0;
  for (const [id] of index) {
    if ((++scanned & 4095) === 0) yield;
    if (id > max) max = id;
  }
  return max;
}
