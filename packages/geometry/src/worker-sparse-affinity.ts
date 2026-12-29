/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure-TS mapped-item content-affinity extraction for the sparse pre-pass.
 *
 * Traces `IfcMappedItem` (#repMap) -> `IfcShapeRepresentation` (Items) ->
 * `IfcProductDefinitionShape` (Representations) -> `IfcProduct` (slot 6) using
 * sequential reads over the load's `OutOfCoreByteSource` so repeated mapped
 * geometry routes to the same worker for per-batch instancing without loading
 * the whole file into a pre-pass WASM arena. Unique non-mapped products get
 * affinity `0` so the pool's hybrid dispatcher routes them through the
 * contiguous file-order locality queue.
 */

import type { OutOfCoreByteSource } from './out-of-core.js';

const BYTE_HASH = 35; // '#'
const BYTE_QUOTE = 39; // '\''
const BYTE_LPAREN = 40; // '('
const BYTE_RPAREN = 41; // ')'
const BYTE_STAR = 42; // '*'
const BYTE_COMMA = 44; // ','
const BYTE_SLASH = 47; // '/'
const BYTE_ZERO = 48; // '0'
const BYTE_EQ = 61; // '='
const BYTE_BACKSLASH = 92; // '\\'
const BYTE_UPPER_S = 83; // 'S'
const MAX_U32 = 0xffff_ffff;
const MAX_SCRATCH_BYTES = 2 * 1024 * 1024;
const MAX_RELATIONSHIP_PAIRS = 4_000_000;

/** Within a STEP string literal, `\S\` (PAGE) consumes its next character, including `'`. */
function isPageQuoteOperand(bytes: Uint8Array, i: number): boolean {
  return i >= 3 && bytes[i - 1] === BYTE_BACKSLASH && bytes[i - 2] === BYTE_UPPER_S && bytes[i - 3] === BYTE_BACKSLASH;
}

/** Skip a STEP `'...'` string (with `\S\` PAGE and `''` escapes); returns index of closing quote or `end`. */
function skipStepString(bytes: Uint8Array, i: number, end: number): number {
  i++;
  while (i < end) {
    if (bytes[i] === BYTE_QUOTE) {
      if (isPageQuoteOperand(bytes, i)) { i++; continue; }
      if (i + 1 < end && bytes[i + 1] === BYTE_QUOTE) { i += 2; continue; }
      return i;
    }
    i++;
  }
  return end;
}

/** Skip a STEP `/* ... *\/` comment; returns index of closing `/` or `end`. */
function skipStepComment(bytes: Uint8Array, i: number, end: number): number {
  i += 2;
  while (i + 1 < end) {
    if (bytes[i] === BYTE_STAR && bytes[i + 1] === BYTE_SLASH) return i + 1;
    i++;
  }
  return end;
}

/**
 * Locate byte bounds `[start, end)` of top-level attribute `attrIndex` inside
 * a raw STEP entity record `#id = IFCFOO(a0, a1, ...);`.
 */
export function extractStepAttrBounds(
  bytes: Uint8Array,
  attrIndex: number,
  out: Int32Array,
  len = bytes.length,
): boolean {
  let i = 0;
  // Find '=' first, then the opening '(' of the argument tuple.
  while (i < len && bytes[i] !== BYTE_EQ) {
    if (bytes[i] === BYTE_SLASH && i + 1 < len && bytes[i + 1] === BYTE_STAR) i = skipStepComment(bytes, i, len);
    i++;
  }
  while (i < len && bytes[i] !== BYTE_LPAREN) {
    if (bytes[i] === BYTE_SLASH && i + 1 < len && bytes[i + 1] === BYTE_STAR) i = skipStepComment(bytes, i, len);
    i++;
  }
  if (i >= len) return false;
  i++; // move past outer '('
  let depth = 1;
  let current = 0;
  let valStart = i;
  for (; i < len && depth > 0; i++) {
    const b = bytes[i];
    if (b === BYTE_QUOTE) { i = skipStepString(bytes, i, len); continue; }
    if (b === BYTE_SLASH && i + 1 < len && bytes[i + 1] === BYTE_STAR) { i = skipStepComment(bytes, i, len); continue; }
    if (b === BYTE_LPAREN) { depth++; continue; }
    if (b === BYTE_RPAREN) {
      depth--;
      if (depth === 0) {
        if (current === attrIndex) { out[0] = valStart; out[1] = i; return true; }
        return false;
      }
      continue;
    }
    if (b === BYTE_COMMA && depth === 1) {
      if (current === attrIndex) { out[0] = valStart; out[1] = i; return true; }
      current++;
      valStart = i + 1;
    }
  }
  return false;
}

/** Parse a single `#u32` entity reference from `bytes[start..end)`; returns `0` if absent/invalid. */
export function parseSingleStepRef(bytes: Uint8Array, start: number, end: number): number {
  let i = start;
  while (i < end) {
    const b = bytes[i];
    if (b === BYTE_SLASH && i + 1 < end && bytes[i + 1] === BYTE_STAR) { i = skipStepComment(bytes, i, end) + 1; continue; }
    if (b === BYTE_HASH) {
      i++;
      let val = 0;
      let digits = 0;
      while (i < end) {
        const d = bytes[i] - BYTE_ZERO;
        if (d < 0 || d > 9) break;
        val = val * 10 + d;
        digits++;
        if (val > MAX_U32) return 0;
        i++;
      }
      return digits > 0 ? val >>> 0 : 0;
    }
    if (b > 32) return 0; // '$', '*', literal, or nested tuple instead of a ref
    i++;
  }
  return 0;
}

/** Append all `#u32` refs found inside `bytes[start..end)` into `out` (clears `out` first). */
export function parseStepRefList(bytes: Uint8Array, start: number, end: number, out: number[]): void {
  out.length = 0;
  for (let i = start; i < end; i++) {
    const b = bytes[i];
    if (b === BYTE_QUOTE) { i = skipStepString(bytes, i, end); continue; }
    if (b === BYTE_SLASH && i + 1 < end && bytes[i + 1] === BYTE_STAR) { i = skipStepComment(bytes, i, end); continue; }
    if (b !== BYTE_HASH) continue;
    i++;
    let val = 0;
    let digits = 0;
    while (i < end) {
      const d = bytes[i] - BYTE_ZERO;
      if (d < 0 || d > 9) break;
      val = val * 10 + d;
      digits++;
      i++;
    }
    if (digits > 0 && val > 0 && val <= MAX_U32) out.push(val >>> 0);
    i--; // outer loop increments
  }
}

function mixAffinityKey(prev: number, next: number): number {
  const h = prev === 0 ? (0x811c9dc5 ^ next) : Math.imul(prev ^ next, 0x01000193);
  const u = h >>> 0;
  return u === 0 ? 1 : u;
}

type AffinityByteSource = Pick<OutOfCoreByteSource, 'read' | 'readInto'>;

function createRecordReader(source: AffinityByteSource, maxScratchBytes: number) {
  let scratch = new Uint8Array(4096);
  const readInto = source.readInto;
  // Reused mutable result avoids a per-record wrapper object across hundreds of thousands of STEP records.
  const out: { bytes: Uint8Array; len: number } = { bytes: scratch, len: 0 };
  return (offset: number, length: number): { bytes: Uint8Array; len: number } | null => {
    if (length > maxScratchBytes) return null;
    if (readInto) {
      if (length > scratch.byteLength) {
        let cap = scratch.byteLength;
        while (cap < length && cap < maxScratchBytes) cap *= 2;
        scratch = new Uint8Array(Math.min(cap, maxScratchBytes));
      }
      out.bytes = scratch;
      out.len = readInto(offset, length, scratch, 0);
      return out;
    }
    const bytes = source.read(offset, length);
    out.bytes = bytes;
    out.len = bytes.byteLength;
    return out;
  };
}

/** Compact growable pair columns for large relationship tables without boxed JS `number[]` arrays. */
class U32PairList {
  owners = new Uint32Array(256);
  targets = new Uint32Array(256);
  length = 0;

  push(owner: number, target: number): void {
    const idx = this.length;
    if (idx === this.owners.length) {
      const nextCap = idx * 2;
      const nextOwners = new Uint32Array(nextCap);
      const nextTargets = new Uint32Array(nextCap);
      nextOwners.set(this.owners);
      nextTargets.set(this.targets);
      this.owners = nextOwners;
      this.targets = nextTargets;
    }
    this.owners[idx] = owner;
    this.targets[idx] = target;
    this.length = idx + 1;
  }
}

export interface AffinityBudgets {
  maxScratchBytes?: number;
  maxRelationshipPairs?: number;
}

/**
 * Single-pass file-order mapped-item affinity computation for all post-first-wave
 * geometry jobs. Walks `mappedItemRows`, `shapeRepRows`, `pdsRows`, and
 * `geomJobRows[firstWave..]` via a 4-way monotonic merge so each compressed
 * source block is decompressed at most once, then resolves
 * `IfcMappedItem -> IfcShapeRepresentation -> IfcProductDefinitionShape -> Job`
 * in memory. Returns `null` when no post-first-wave job is mapped or when
 * auxiliary memory budgets are exceeded (caller falls back to ordinary locality).
 */
export function computeAllSparseJobAffinities(
  source: AffinityByteSource,
  fileIds: Uint32Array,
  fileStarts: Uint32Array,
  fileLengths: Uint32Array,
  mappedItemRows: readonly number[],
  shapeRepRows: readonly number[],
  pdsRows: readonly number[],
  geomJobRows: readonly number[],
  firstWaveCount: number,
  budgets?: AffinityBudgets,
): Uint32Array | null {
  const jobCount = geomJobRows.length - firstWaveCount;
  if (mappedItemRows.length === 0 || shapeRepRows.length === 0 || pdsRows.length === 0 || jobCount <= 0) {
    return null;
  }
  const maxScratchBytes = budgets?.maxScratchBytes ?? MAX_SCRATCH_BYTES;
  const maxRelationshipPairs = budgets?.maxRelationshipPairs ?? MAX_RELATIONSHIP_PAIRS;
  const readRec = createRecordReader(source, maxScratchBytes);
  const bounds = new Int32Array(2);
  const refs: number[] = [];

  const mappedToRepMap = new Map<number, number>();
  const shapePairs = new U32PairList();
  const pdsPairs = new U32PairList();
  const jobPds = new Uint32Array(jobCount);

  let im = 0, is = 0, ip = 0, ig = firstWaveCount;
  const nm = mappedItemRows.length, ns = shapeRepRows.length, np = pdsRows.length, ng = geomJobRows.length;
  const INF = 0x7fff_ffff;
  while (im < nm || is < ns || ip < np || ig < ng) {
    const rm = im < nm ? mappedItemRows[im] : INF;
    const rs = is < ns ? shapeRepRows[is] : INF;
    const rp = ip < np ? pdsRows[ip] : INF;
    const rg = ig < ng ? geomJobRows[ig] : INF;
    const row = Math.min(rm, rs, rp, rg);
    const rec = readRec(fileStarts[row], fileLengths[row]);
    if (!rec) return null;
    const { bytes, len } = rec;
    if (rm === row) {
      if (extractStepAttrBounds(bytes, 0, bounds, len)) {
        const repMapId = parseSingleStepRef(bytes, bounds[0], bounds[1]);
        if (repMapId !== 0) {
          const mappedId = fileIds[row];
          if (!mappedToRepMap.has(mappedId) && mappedToRepMap.size + shapePairs.length + pdsPairs.length + 1 > maxRelationshipPairs) {
            return null;
          }
          mappedToRepMap.set(mappedId, repMapId);
        }
      }
      im++;
    } else if (rs === row) {
      if (extractStepAttrBounds(bytes, 3, bounds, len)) {
        parseStepRefList(bytes, bounds[0], bounds[1], refs);
        if (mappedToRepMap.size + shapePairs.length + pdsPairs.length + refs.length > maxRelationshipPairs) return null;
        const owner = fileIds[row];
        for (let j = 0; j < refs.length; j++) shapePairs.push(owner, refs[j]);
      }
      is++;
    } else if (rp === row) {
      if (extractStepAttrBounds(bytes, 2, bounds, len)) {
        parseStepRefList(bytes, bounds[0], bounds[1], refs);
        if (mappedToRepMap.size + shapePairs.length + pdsPairs.length + refs.length > maxRelationshipPairs) return null;
        const owner = fileIds[row];
        for (let j = 0; j < refs.length; j++) pdsPairs.push(owner, refs[j]);
      }
      ip++;
    } else {
      if (extractStepAttrBounds(bytes, 6, bounds, len)) {
        jobPds[ig - firstWaveCount] = parseSingleStepRef(bytes, bounds[0], bounds[1]);
      }
      ig++;
    }
  }
  if (mappedToRepMap.size === 0) return null;

  const shapeRepToKey = new Map<number, number>();
  const shapeOwners = shapePairs.owners;
  const shapeItems = shapePairs.targets;
  for (let i = 0; i < shapePairs.length; i++) {
    const repMap = mappedToRepMap.get(shapeItems[i]);
    if (repMap === undefined) continue;
    const owner = shapeOwners[i];
    shapeRepToKey.set(owner, mixAffinityKey(shapeRepToKey.get(owner) ?? 0, repMap));
  }
  if (shapeRepToKey.size === 0) return null;

  const pdsToKey = new Map<number, number>();
  const pdsOwners = pdsPairs.owners;
  const pdsReps = pdsPairs.targets;
  for (let i = 0; i < pdsPairs.length; i++) {
    const repKey = shapeRepToKey.get(pdsReps[i]);
    if (repKey === undefined) continue;
    const owner = pdsOwners[i];
    pdsToKey.set(owner, mixAffinityKey(pdsToKey.get(owner) ?? 0, repKey));
  }
  if (pdsToKey.size === 0) return null;

  const affinity = new Uint32Array(jobCount);
  let hasMapped = false;
  for (let k = 0; k < jobCount; k++) {
    const pdsId = jobPds[k];
    if (pdsId === 0) continue;
    const key = pdsToKey.get(pdsId);
    if (key !== undefined) { affinity[k] = key; hasMapped = true; }
  }
  return hasMapped ? affinity : null;
}
