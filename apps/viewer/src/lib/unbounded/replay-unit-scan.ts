/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DecodedStepRecord } from './step-record-decode.js';
import { skipStepTriviaBytes } from './step-record-lexing.js';
import { UNIT_RECORD_TYPES } from './step-unit-decode.js';

const UTF8_DECODER = new TextDecoder('utf-8');

const EXACT_ID_LIMIT = 32;
const MAX_BLOOM_BITS = 524_288; // 64 KiB max per block (~1.5% FP even at 50k uncached records)
const MAX_TOTAL_BLOOM_BYTES = 2 * 1024 * 1024;

/** Negative-evidence summary of records in a scanned block that were not stored in `cachedUnits`. */
export type BlockPresence =
  | { readonly kind: 'empty' }
  | { readonly kind: 'exact'; readonly ids: ReadonlySet<number> }
  | { readonly kind: 'bloom'; readonly bits: Uint32Array; readonly mask: number }
  | null; // total Bloom memory cap reached: conservatively treated as possibly present

const EMPTY_PRESENCE: BlockPresence = { kind: 'empty' };

function nextPow2(value: number): number {
  let n = 64;
  while (n < value && n < MAX_BLOOM_BITS) n <<= 1;
  return n;
}

export function buildBlockPresence(uncachedIds: readonly number[], bloomBudget: { remainingBytes: number }): BlockPresence {
  if (uncachedIds.length === 0) return EMPTY_PRESENCE;
  if (uncachedIds.length <= EXACT_ID_LIMIT) return { kind: 'exact', ids: new Set(uncachedIds) };
  const bitCount = nextPow2(Math.max(256, uncachedIds.length * 16));
  const bytes = bitCount >>> 3;
  if (bloomBudget.remainingBytes < bytes) return null;
  bloomBudget.remainingBytes -= bytes;
  const bits = new Uint32Array(bitCount >>> 5);
  const mask = bitCount - 1;
  for (let i = 0; i < uncachedIds.length; i++) {
    const id = uncachedIds[i]!;
    const h1 = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
    const h2 = Math.imul(h1 ^ (h1 >>> 13), 0xc2b2ae35) >>> 0;
    for (let k = 0; k < 3; k++) {
      const bit = (h1 + Math.imul(k, h2)) & mask;
      bits[bit >>> 5]! |= 1 << (bit & 31);
    }
  }
  return { kind: 'bloom', bits, mask };
}

export function createBloomBudget(maxBytes = MAX_TOTAL_BLOOM_BYTES): { remainingBytes: number } {
  return { remainingBytes: maxBytes };
}

export function blockMayHaveUncachedId(presence: BlockPresence, id: number): boolean {
  if (presence === null) return true;
  if (presence.kind === 'empty') return false;
  if (presence.kind === 'exact') return presence.ids.has(id);
  const h1 = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  const h2 = Math.imul(h1 ^ (h1 >>> 13), 0xc2b2ae35) >>> 0;
  for (let k = 0; k < 3; k++) {
    const bit = (h1 + Math.imul(k, h2)) & presence.mask;
    if ((presence.bits[bit >>> 5]! & (1 << (bit & 31))) === 0) return false;
  }
  return true;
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
