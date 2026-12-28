/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { scanStepRecordsBytes, type DecodedStepRecord } from './step-record-decode.js';
import { skipStepTriviaBytes } from './step-record-lexing.js';
import { projectUnitReferences, UNIT_RECORD_TYPES } from './step-unit-decode.js';

const UTF8_DECODER = new TextDecoder('utf-8');

/** Cap on exact per-block negative-evidence storage across one call (2 MiB = 524,288 exact u32 IDs, 0% false positives). */
const MAX_TOTAL_PRESENCE_BYTES = 2 * 1024 * 1024;

/** Exact negative-evidence summary of records in a scanned block that were not stored in `cachedUnits`. */
export type BlockPresence =
  | { readonly kind: 'empty' }
  | { readonly kind: 'sorted'; readonly ids: Uint32Array }
  | null; // total exact-presence memory cap reached: conservatively treated as possibly present

const EMPTY_PRESENCE: BlockPresence = { kind: 'empty' };

export function createPresenceBudget(maxBytes = MAX_TOTAL_PRESENCE_BYTES): { remainingBytes: number } {
  return { remainingBytes: maxBytes };
}

export function buildBlockPresence(uncachedIds: readonly number[], budget: { remainingBytes: number }): BlockPresence {
  if (uncachedIds.length === 0) return EMPTY_PRESENCE;
  const bytes = uncachedIds.length * 4;
  if (budget.remainingBytes < bytes) return null;
  budget.remainingBytes -= bytes;
  const ids = Uint32Array.from(uncachedIds).sort();
  return { kind: 'sorted', ids };
}

export function lowerBoundU32(sorted: Uint32Array, target: number): number {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function blockMayHaveUncachedId(presence: BlockPresence, id: number): boolean {
  if (presence === null) return true;
  if (presence.kind === 'empty') return false;
  const idx = lowerBoundU32(presence.ids, id);
  return idx < presence.ids.length && presence.ids[idx] === id;
}

export function hasAnyLiveIdInRange(sorted: Uint32Array, minId: number, maxId: number, live: ReadonlySet<number>): boolean {
  for (let i = lowerBoundU32(sorted, minId); i < sorted.length; i++) {
    const id = sorted[i]!;
    if (id > maxId) return false;
    if (live.has(id)) return true;
  }
  return false;
}

export function compactSortedIds(sorted: Uint32Array, live: ReadonlySet<number>, exact = false): Uint32Array {
  const dead = sorted.length - live.size;
  if (dead === 0 || (!exact && sorted.length > 64 && dead < 16)) return sorted;
  const next = new Uint32Array(live.size);
  let n = 0;
  for (let i = 0; i < sorted.length; i++) {
    const id = sorted[i]!;
    if (live.has(id)) next[n++] = id;
  }
  return next;
}

/** Collect live IDs from `sortedIds` covered by any block starting before `maxStart`, via merged intervals in O(K log K + P). */
export function collectIdsCoveredByBlocks(
  blocks: readonly { start: number; minId: number; maxId: number }[],
  maxStart: number,
  sortedIds: Uint32Array,
  live: ReadonlySet<number>,
): { set: Set<number>; sorted: Uint32Array } {
  const ranges: { minId: number; maxId: number }[] = [];
  for (const b of blocks) if (b.start < maxStart) ranges.push(b);
  const set = new Set<number>();
  const out: number[] = [];
  if (ranges.length === 0 || sortedIds.length === 0) return { set, sorted: new Uint32Array(0) };
  ranges.sort((a, b) => a.minId - b.minId);
  let i = 0, curMin = ranges[0]!.minId, curMax = ranges[0]!.maxId;
  const flush = (lo: number, hi: number) => {
    if (i < sortedIds.length && sortedIds[i]! < lo) i = lowerBoundU32(sortedIds, lo);
    while (i < sortedIds.length && sortedIds[i]! <= hi) {
      const id = sortedIds[i++]!;
      if (live.has(id)) { set.add(id); out.push(id); }
    }
  };
  for (let r = 1; r < ranges.length; r++) {
    const { minId, maxId } = ranges[r]!;
    if (minId <= curMax + 1) { if (maxId > curMax) curMax = maxId; }
    else { flush(curMin, curMax); curMin = minId; curMax = maxId; }
  }
  flush(curMin, curMax);
  return { set, sorted: Uint32Array.from(out) };
}

function isIdentCode(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 95;
}

/** Fast zero-allocation filter for the 9 IFC unit-graph record types before UTF-8 decoding. */
function isPossibleUnitType(bytes: Uint8Array, typeStart: number, typeEnd: number): boolean {
  const len = typeEnd - typeStart;
  if (len < 9 || len > 32) return false;
  if ((bytes[typeStart]! | 32) !== 105 || (bytes[typeStart + 1]! | 32) !== 102 || (bytes[typeStart + 2]! | 32) !== 99) return false;
  const c3 = bytes[typeStart + 3]! | 32, c4 = bytes[typeStart + 4]! | 32;
  return (c3 === 112 && c4 === 114) // IFCPROJECT
    || (c3 === 117 && c4 === 110)   // IFCUNITASSIGNMENT
    || (c3 === 115 && c4 === 105)   // IFCSIUNIT
    || (c3 === 99 && c4 === 111)    // IFCCONVERSIONBASEDUNIT*, IFCCONTEXTDEPENDENTUNIT
    || (c3 === 109 && (c4 === 101 || c4 === 111)) // IFCMEASUREWITHUNIT, IFCMONETARYUNIT
    || (c3 === 100 && c4 === 101);  // IFCDERIVEDUNIT
}

export function decodeReplayUnitSpan(
  bytes: Uint8Array,
  expressId: number,
  start: number,
  end: number,
  requireUnitType: boolean,
): DecodedStepRecord | null {
  let p = start + 1;
  while (p < end && bytes[p]! >= 48 && bytes[p]! <= 57) p++;
  p = skipStepTriviaBytes(bytes, p);
  if (bytes[p] !== 61 /* = */) return null;
  const typeStart = skipStepTriviaBytes(bytes, p + 1);
  p = typeStart;
  while (p < end && isIdentCode(bytes[p]!)) p++;
  const typeEnd = p;
  if (requireUnitType && !isPossibleUnitType(bytes, typeStart, typeEnd)) return null;
  p = skipStepTriviaBytes(bytes, p);
  if (bytes[p] !== 40 /* ( */) return null;
  const upperType = UTF8_DECODER.decode(bytes.subarray(typeStart, typeEnd)).toUpperCase();
  const isUnitType = UNIT_RECORD_TYPES.has(upperType);
  if (requireUnitType && !isUnitType) return null;
  // Non-unit records only need their type (never their body), avoiding large allocations on replaced geometry records.
  return { expressId, upperType, body: isUnitType ? UTF8_DECODER.decode(bytes.subarray(p, end - 1)) : '()', localOffset: start };
}

export interface ScanReplayBlockContext {
  wantedIds: ReadonlySet<number>;
  skipCache: boolean;
  cachedUnits: Map<number, DecodedStepRecord>;
  maxCachedUnits: number;
  resolvedByRef: Map<number, DecodedStepRecord>;
  units: ReadonlyMap<number, DecodedStepRecord>;
  maxUnitIds: number;
  presenceBudget: { remainingBytes: number };
  existingPresence: BlockPresence | undefined;
  noteProvenMiss: (id: number) => void;
  recordWantedMisses: boolean;
  hasMissRoom: () => boolean;
}

/** Decode wanted IDs, cache unit records, build exact negative evidence, and follow same-block unit references. */
export function scanReplayUnitBlockBytes(
  bytes: Uint8Array,
  ctx: ScanReplayBlockContext,
): { found: Map<number, DecodedStepRecord>; presence: BlockPresence } {
  const found = new Map<number, DecodedStepRecord>();
  const spanIds: number[] = [], spanStarts: number[] = [], spanEnds: number[] = [];
  const uncachedIds: number[] = [];
  scanStepRecordsBytes(bytes, {
    onSpan(idVal, spanStart, spanEnd) {
      spanIds.push(idVal); spanStarts.push(spanStart); spanEnds.push(spanEnd);
      const wanted = ctx.wantedIds.has(idVal) && !found.has(idVal);
      const rec = wanted
        ? decodeReplayUnitSpan(bytes, idVal, spanStart, spanEnd, false)
        : (ctx.skipCache ? null : decodeReplayUnitSpan(bytes, idVal, spanStart, spanEnd, true));
      if (wanted && rec) found.set(idVal, rec);
      if (!ctx.skipCache) {
        if (rec && UNIT_RECORD_TYPES.has(rec.upperType) && (ctx.cachedUnits.has(idVal) || ctx.cachedUnits.size < ctx.maxCachedUnits)) {
          ctx.cachedUnits.set(idVal, rec);
        } else {
          uncachedIds.push(idVal);
        }
      }
      return false;
    },
  });
  const presence = ctx.skipCache ? (ctx.existingPresence ?? null) : buildBlockPresence(uncachedIds, ctx.presenceBudget);

  // Transitively follow unit references inside this same block so cache overflow on unrelated IFCSIUNITs
  // never forces a re-read, and same-block non-unit replacements (e.g. `#21=IFCPERSON`) are captured immediately.
  if (found.size > 0 && ctx.resolvedByRef.size < ctx.maxUnitIds) {
    const follow: number[] = [], queued = new Set<number>();
    const pushRefs = (rec: DecodedStepRecord) => {
      for (const ref of projectUnitReferences(rec)) {
        if (queued.has(ref) || ctx.resolvedByRef.has(ref) || ctx.units.has(ref) || queued.size >= ctx.maxUnitIds) continue;
        queued.add(ref);
        follow.push(ref);
      }
    };
    for (const rec of found.values()) pushRefs(rec);
    if (follow.length > 0) {
      const byId = new Map<number, number>();
      for (let i = 0; i < spanIds.length; i++) byId.set(spanIds[i]!, i);
      for (let i = 0; i < follow.length && ctx.resolvedByRef.size < ctx.maxUnitIds; i++) {
        const refId = follow[i]!, idx = byId.get(refId);
        if (idx === undefined) {
          if (presence === null) ctx.noteProvenMiss(refId);
          continue;
        }
        const rec = decodeReplayUnitSpan(bytes, refId, spanStarts[idx]!, spanEnds[idx]!, false);
        if (!rec) continue;
        ctx.resolvedByRef.set(refId, rec);
        pushRefs(rec);
      }
    }
  }
  if (presence === null && ctx.recordWantedMisses && ctx.hasMissRoom()) {
    for (const id of ctx.wantedIds) {
      if (!ctx.hasMissRoom()) break;
      if (!found.has(id)) ctx.noteProvenMiss(id);
    }
  }
  return { found, presence };
}
