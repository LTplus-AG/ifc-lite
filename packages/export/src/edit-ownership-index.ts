/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Complete-index helpers shared by full-scan and targeted reverse-reference
 * lookup in `edit-ownership.ts` (#15459).
 */

import { CompactEntityIndex, type IfcSourceBytes } from '@ifc-lite/parser';
import type { CompleteEntityIndex, ExportEntityRef } from './entity-iteration.js';

/** One exact STEP class (already uppercase), or a predicate over uppercase class names. */
export type NormalizedClassScope = string | ((sourceClass: string) => boolean);

export interface ResolvedSourceRecord {
  readonly partIdx: number;
  readonly rowIdx: number;
  readonly id: number;
  readonly type: string;
  readonly byteOffset: number;
  readonly byteLength: number;
}

type CompactColumns = ReturnType<CompactEntityIndex['getColumns']>;
export interface PreparedPart {
  readonly part: CompleteEntityIndex;
  readonly cols: CompactColumns | null;
}

const BACKWARD_SCAN_BYTES = 4096;
const BOUNDARY_OVERLAP_BYTES = 32;
const HASH = 0x23, ZERO = 0x30, NINE = 0x39, EQ = 0x3d;
const mapRowOrders = new WeakMap<CompleteEntityIndex, Map<number, number>>();

export const isAsciiSpace = (byte: number): boolean =>
  byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;

const classAnswers = new WeakMap<(sourceClass: string) => boolean, Map<string, boolean>>();

/** Whether `type` is in `scope`. A test is asked once per class name: the placement test walks three schemas (#15459). */
function classInScope(type: string, scope: NormalizedClassScope): boolean {
  if (typeof scope === 'string') return type.toUpperCase() === scope;
  let answers = classAnswers.get(scope);
  if (!answers) classAnswers.set(scope, answers = new Map());
  let answer = answers.get(type);
  if (answer === undefined) answers.set(type, answer = scope(type.toUpperCase()));
  return answer;
}

const partsOf = (index: CompleteEntityIndex): readonly CompleteEntityIndex[] => index.parts ?? [index];

function mapOrderFor(part: CompleteEntityIndex): Map<number, number> {
  let order = mapRowOrders.get(part);
  if (!order) {
    order = new Map();
    let i = 0;
    for (const [id] of part) order.set(id, i++);
    mapRowOrders.set(part, order);
  }
  return order;
}

function findCompactRange(expressIds: Uint32Array, id: number): readonly [number, number] | null {
  let lo = 0, hi = expressIds.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const val = expressIds[mid];
    if (val === id) {
      let first = mid, last = mid;
      while (first > 0 && expressIds[first - 1] === id) first--;
      while (last + 1 < expressIds.length && expressIds[last + 1] === id) last++;
      return [first, last];
    }
    if (val < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

export function prepareParts(index: CompleteEntityIndex): PreparedPart[] {
  return partsOf(index).map((part) => ({
    part,
    cols: part instanceof CompactEntityIndex ? part.getColumns() : null,
  }));
}

/**
 * Index lookup by id loses earlier duplicates. Keep every occurrence of a
 * matching id, in the same order as the complete scan, even across indexes.
 */
export function* classRecords(index: CompleteEntityIndex, scope: NormalizedClassScope): Iterable<[number, ExportEntityRef]> {
  const parts = partsOf(index);
  if (parts.every((part): part is CompactEntityIndex => part instanceof CompactEntityIndex)) {
    const partCols = parts.map((part) => part.getColumns());
    const partMatches = partCols.map((cols) => cols.typeStrings.map((type) => classInScope(type, scope)));
    let crossMatched: Set<number> | undefined;
    if (partCols.length === 2) {
      const a = partCols[0].expressIds, b = partCols[1].expressIds;
      const aMatch = partMatches[0], bMatch = partMatches[1];
      const aTypes = partCols[0].typeIndices, bTypes = partCols[1].typeIndices;
      let i = 0, j = 0;
      while (i < a.length && j < b.length) {
        if (a[i] < b[j]) { i++; continue; }
        if (a[i] > b[j]) { j++; continue; }
        const id = a[i];
        let matched = false;
        while (i < a.length && a[i] === id) { if (aMatch[aTypes[i]]) matched = true; i++; }
        while (j < b.length && b[j] === id) { if (bMatch[bTypes[j]]) matched = true; j++; }
        if (matched) (crossMatched ??= new Set()).add(id);
      }
    }
    for (let p = 0; p < partCols.length; p++) {
      const { expressIds, typeIndices, typeStrings, byteOffsets, byteLengths } = partCols[p];
      const matches = partMatches[p];
      for (let i = 0; i < expressIds.length; i++) {
        const id = expressIds[i];
        if (!matches[typeIndices[i]] && !crossMatched?.has(id)) continue;
        while (i > 0 && expressIds[i - 1] === id) i--;
        do {
          yield [id, { type: typeStrings[typeIndices[i]], byteOffset: byteOffsets[i], byteLength: byteLengths[i] }];
          i++;
        } while (i < expressIds.length && expressIds[i] === id);
        i--;
      }
    }
    return;
  }
  const ids = new Set<number>(), matches = new Map<string, boolean>();
  for (const [id, { type }] of index) {
    let match = matches.get(type);
    if (match === undefined) matches.set(type, match = classInScope(type, scope));
    if (match) ids.add(id);
  }
  for (const entry of index) if (ids.has(entry[0])) yield entry;
}

/** True when any indexed row of `id` across all parts of `index` matches `scope` (matching `classRecords`). */
export function idMatchesScope(index: CompleteEntityIndex, id: number, scope: NormalizedClassScope | undefined): boolean {
  if (scope === undefined) return true;
  for (const part of partsOf(index)) {
    if (part instanceof CompactEntityIndex) {
      const cols = part.getColumns();
      const range = findCompactRange(cols.expressIds, id);
      if (!range) continue;
      for (let r = range[0]; r <= range[1]; r++) {
        if (classInScope(cols.typeStrings[cols.typeIndices[r]], scope)) return true;
      }
    } else {
      const rec = part.get(id);
      if (rec && classInScope(rec.type, scope)) return true;
    }
  }
  return false;
}

/** Filter cached unfiltered records by `scope`, preserving exact `CompleteEntityIndex` order and duplicate multiplicity. */
export function filterRecordsByScope(
  index: CompleteEntityIndex,
  records: readonly ResolvedSourceRecord[],
  scope: NormalizedClassScope | undefined,
): number[] {
  if (scope === undefined) return records.map((r) => r.id);
  const idMatch = new Map<number, boolean>();
  const out: number[] = [];
  for (const rec of records) {
    let matched = idMatch.get(rec.id);
    if (matched === undefined) idMatch.set(rec.id, matched = idMatchesScope(index, rec.id, scope));
    if (matched) out.push(rec.id);
  }
  return out;
}

function lookupContainingCandidate(
  prepared: readonly PreparedPart[],
  candId: number,
  hitOffset: number,
): ResolvedSourceRecord | null {
  for (let p = 0; p < prepared.length; p++) {
    const { part, cols } = prepared[p];
    if (cols) {
      const range = findCompactRange(cols.expressIds, candId);
      if (!range) continue;
      for (let r = range[0]; r <= range[1]; r++) {
        const start = cols.byteOffsets[r], length = cols.byteLengths[r];
        if (hitOffset >= start && hitOffset < start + length) {
          return { partIdx: p, rowIdx: r, id: candId, type: cols.typeStrings[cols.typeIndices[r]], byteOffset: start, byteLength: length };
        }
      }
    } else {
      const rec: ExportEntityRef | undefined = part.get(candId);
      if (rec && hitOffset >= rec.byteOffset && hitOffset < rec.byteOffset + rec.byteLength) {
        return { partIdx: p, rowIdx: mapOrderFor(part).get(candId) ?? 0, id: candId, type: rec.type, byteOffset: rec.byteOffset, byteLength: rec.byteLength };
      }
    }
  }
  return null;
}

function scanBackwardForEntity(
  buf: Uint8Array,
  fromPos: number,
  floorPos: number,
  prepared: readonly PreparedPart[],
  hitOffset: number,
): ResolvedSourceRecord | null {
  const len = buf.length;
  for (let p = fromPos; p >= floorPos; p--) {
    if (buf[p] !== HASH) continue;
    let q = p + 1;
    if (q >= len || buf[q] < ZERO || buf[q] > NINE) continue;
    let candId = buf[q++] - ZERO;
    while (q < len && buf[q] >= ZERO && buf[q] <= NINE) candId = candId * 10 + (buf[q++] - ZERO);
    while (q < len && isAsciiSpace(buf[q])) q++;
    if (q >= len || buf[q] !== EQ) continue;
    const found = lookupContainingCandidate(prepared, candId, hitOffset);
    if (found) return found;
  }
  return null;
}

function scanIndexRamForOffset(prepared: readonly PreparedPart[], hitOffset: number): ResolvedSourceRecord | null {
  for (let p = 0; p < prepared.length; p++) {
    const { part, cols } = prepared[p];
    if (cols) {
      const { expressIds, byteOffsets, byteLengths, typeIndices, typeStrings } = cols;
      for (let r = 0; r < expressIds.length; r++) {
        const start = byteOffsets[r];
        if (hitOffset >= start && hitOffset < start + byteLengths[r]) {
          return { partIdx: p, rowIdx: r, id: expressIds[r], type: typeStrings[typeIndices[r]], byteOffset: start, byteLength: byteLengths[r] };
        }
      }
    } else {
      let rowIdx = 0;
      for (const [id, rec] of part) {
        if (hitOffset >= rec.byteOffset && hitOffset < rec.byteOffset + rec.byteLength) {
          return { partIdx: p, rowIdx, id, type: rec.type, byteOffset: rec.byteOffset, byteLength: rec.byteLength };
        }
        rowIdx++;
      }
    }
  }
  return null;
}

/** Resolve the indexed entity record whose `[byteOffset, byteOffset + byteLength)` contains `hitOffset`. */
export function findEnclosingRecord(
  source: IfcSourceBytes,
  prepared: readonly PreparedPart[],
  hitOffset: number,
  curBuf: Uint8Array,
  curBufStart: number,
): ResolvedSourceRecord | null {
  const relHit = hitOffset - curBufStart;
  if (relHit > 0 && relHit <= curBuf.length) {
    const local = scanBackwardForEntity(curBuf, Math.min(relHit - 1, curBuf.length - 1), Math.max(0, relHit - BACKWARD_SCAN_BYTES), prepared, hitOffset);
    if (local) return local;
  }
  const windowStart = Math.max(0, hitOffset - BACKWARD_SCAN_BYTES);
  if (windowStart < curBufStart) {
    const prefix = source.slice(windowStart, Math.min(source.byteLength, curBufStart + BOUNDARY_OVERLAP_BYTES));
    const fromPos = Math.min(hitOffset - windowStart - 1, prefix.length - 1);
    if (fromPos >= 0) {
      const cross = scanBackwardForEntity(prefix, fromPos, 0, prepared, hitOffset);
      if (cross) return cross;
    }
  }
  return scanIndexRamForOffset(prepared, hitOffset);
}

export const compareRecords = (a: ResolvedSourceRecord, b: ResolvedSourceRecord): number =>
  a.partIdx !== b.partIdx ? a.partIdx - b.partIdx : a.rowIdx - b.rowIdx;

export const recordKey = (rec: ResolvedSourceRecord): number => rec.partIdx * 0x100000000 + rec.rowIdx;
