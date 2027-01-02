/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Transient positions/indices decoders and zero-allocation exact AABB
 * accumulation for compact mesh rows. Never touches `compact-shell.ts`'s
 * hydration cache.
 */

import {
  compactStep,
  COMPACT_FLAT_NORMAL_BIT,
  COMPACT_RECORD_BYTES,
  COMPACT_TABLE_STRIDE,
  type CompactRef,
} from './compact-geometry.js';

const MAX_SCRATCH_VERTS = 65_536;
let smoothStamp = new Int32Array(0);
let smoothVert = new Int32Array(0);
let smoothGen = 0;

/** Reusable growable arena for zero-garbage batch compact decoding. */
export interface CompactDecodeArena {
  positions: Float32Array;
  posLen: number;
  indices: Uint32Array;
  idxLen: number;
}

const singleDecodeArena: CompactDecodeArena = {
  positions: new Float32Array(0),
  posLen: 0,
  indices: new Uint32Array(0),
  idxLen: 0,
};

function validateCompactRow(ref: CompactRef): {
  records: Uint8Array;
  byteStart: number;
  vertexCount: number;
  source: Uint16Array;
  indexStart: number;
  triIdxCount: number;
  step: number;
  wx: number;
  wy: number;
  wz: number;
} | null {
  const { payload, row } = ref;
  const tBase = row * COMPACT_TABLE_STRIDE;
  if (!Number.isInteger(row) || row < 0 || tBase + COMPACT_TABLE_STRIDE > payload.table.length) {
    throw new RangeError(`Compact row ${row} out of table bounds`);
  }
  const table = payload.table;
  const vertexStart = table[tBase + 1];
  const vertexCount = table[tBase + 2];
  const indexStart = table[tBase + 3];
  const indexCount = table[tBase + 4];
  const level = table[tBase + 5];
  const triIdxCount = Math.floor(indexCount / 3) * 3;
  if (!(triIdxCount > 0)) return null;
  const { records, indices: source, windows } = payload;
  const w = row * 3;
  if (w + 2 >= windows.length) throw new RangeError(`Compact row ${row} window out of bounds`);
  if (indexStart + triIdxCount > source.length) throw new RangeError(`Compact row ${row} indices out of bounds`);
  const byteStart = vertexStart * COMPACT_RECORD_BYTES;
  const byteLen = vertexCount * COMPACT_RECORD_BYTES;
  if (byteStart + byteLen > records.byteLength) throw new RangeError(`Compact row ${row} records out of bounds`);
  return {
    records,
    byteStart,
    vertexCount,
    source,
    indexStart,
    triIdxCount,
    step: compactStep(level),
    wx: windows[w],
    wy: windows[w + 1],
    wz: windows[w + 2],
  };
}

/**
 * Append a compact row's decoded world `positions` and `indices` (offset by
 * `vertBase`) directly into a reusable `CompactDecodeArena`, allocating zero
 * per-mesh typed arrays and never touching the `cells` hydration cache.
 */
export function decodeCompactPositionsIndicesInto(
  ref: CompactRef,
  decodeOrigin: readonly [number, number, number],
  placedOrigin: readonly [number, number, number] | undefined,
  arena: CompactDecodeArena,
  vertBase = 0,
): number {
  const validated = validateCompactRow(ref);
  if (!validated) return 0;
  const { records, byteStart, vertexCount, source, indexStart, triIdxCount, step, wx, wy, wz } = validated;
  const dx = decodeOrigin[0], dy = decodeOrigin[1], dz = decodeOrigin[2];
  const applyPlaced = placedOrigin !== undefined
    && (placedOrigin[0] !== 0 || placedOrigin[1] !== 0 || placedOrigin[2] !== 0);
  const px = applyPlaced ? placedOrigin[0] : 0;
  const py = applyPlaced ? placedOrigin[1] : 0;
  const pz = applyPlaced ? placedOrigin[2] : 0;

  const needPos = arena.posLen + triIdxCount * 3;
  if (arena.positions.length < needPos) {
    const next = new Float32Array(Math.max(needPos, arena.positions.length * 2, 65536));
    if (arena.posLen > 0) next.set(arena.positions.subarray(0, arena.posLen));
    arena.positions = next;
  }
  const needIdx = arena.idxLen + triIdxCount;
  if (arena.indices.length < needIdx) {
    const next = new Uint32Array(Math.max(needIdx, arena.indices.length * 2, 65536));
    if (arena.idxLen > 0) next.set(arena.indices.subarray(0, arena.idxLen));
    arena.indices = next;
  }
  const positions = arena.positions;
  const indices = arena.indices;
  const posBase = arena.posLen;
  const idxBase = arena.idxLen;
  const modes = ref.payload.normalModes === true;
  let flatShared: Map<number, number> | null = null;
  let stamp = smoothStamp;
  let vert = smoothVert;
  let gen = 0;
  if (modes) {
    if (vertexCount > MAX_SCRATCH_VERTS) {
      stamp = new Int32Array(vertexCount);
      vert = new Int32Array(vertexCount);
      gen = 1;
    } else {
      if (smoothStamp.length < vertexCount) {
        const cap = Math.min(MAX_SCRATCH_VERTS, Math.max(vertexCount, smoothStamp.length * 2, 1024));
        smoothStamp = new Int32Array(cap);
        smoothVert = new Int32Array(cap);
        smoothGen = 0;
      }
      smoothGen += 1;
      if (smoothGen >= 0x7fff_fffe) {
        smoothStamp.fill(0);
        smoothGen = 1;
      }
      stamp = smoothStamp;
      vert = smoothVert;
      gen = smoothGen;
    }
  }
  let vertices = 0;
  for (let t = 0; t < triIdxCount; t += 3) {
    const leadRecord = source[indexStart + t];
    if (leadRecord >= vertexCount) throw new RangeError(`Compact index ${leadRecord} out of vertex bounds (${vertexCount})`);
    const leadAt = byteStart + leadRecord * COMPACT_RECORD_BYTES;
    const flat = modes && ((records[leadAt + 6] | (records[leadAt + 7] << 8)) & COMPACT_FLAT_NORMAL_BIT) !== 0;
    for (let k = 0; k < 3; k++) {
      const record = source[indexStart + t + k];
      if (record >= vertexCount) throw new RangeError(`Compact index ${record} out of vertex bounds (${vertexCount})`);
      if (modes) {
        if (!flat || record === leadRecord) {
          if (stamp[record] === gen) { indices[idxBase + t + k] = vertBase + vert[record]; continue; }
          stamp[record] = gen;
          vert[record] = vertices;
        } else {
          if (!flatShared) flatShared = new Map<number, number>();
          const key = record * 0x10000 + leadRecord;
          const known = flatShared.get(key);
          if (known !== undefined) { indices[idxBase + t + k] = vertBase + known; continue; }
          flatShared.set(key, vertices);
        }
      }
      const at = byteStart + record * COMPACT_RECORD_BYTES;
      const o = posBase + vertices * 3;
      const lx = Math.fround((wx + (records[at] | (records[at + 1] << 8))) * step - dx);
      const ly = Math.fround((wy + (records[at + 2] | (records[at + 3] << 8))) * step - dy);
      const lz = Math.fround((wz + (records[at + 4] | (records[at + 5] << 8))) * step - dz);
      if (applyPlaced) {
        positions[o] = lx + px;
        positions[o + 1] = ly + py;
        positions[o + 2] = lz + pz;
      } else {
        positions[o] = lx;
        positions[o + 1] = ly;
        positions[o + 2] = lz;
      }
      indices[idxBase + t + k] = vertBase + vertices++;
    }
  }
  arena.posLen = posBase + vertices * 3;
  arena.idxLen = idxBase + triIdxCount;
  return vertices;
}

/** Transient single-mesh compact decoder (delegates to `decodeCompactPositionsIndicesInto`). */
export function decodeCompactPositionsIndices(
  ref: CompactRef,
  decodeOrigin: readonly [number, number, number] = [0, 0, 0],
  placedOrigin?: readonly [number, number, number],
): { positions: Float32Array; indices: Uint32Array } {
  singleDecodeArena.posLen = 0;
  singleDecodeArena.idxLen = 0;
  try {
    decodeCompactPositionsIndicesInto(ref, decodeOrigin, placedOrigin, singleDecodeArena, 0);
    return {
      positions: singleDecodeArena.positions.slice(0, singleDecodeArena.posLen),
      indices: singleDecodeArena.indices.slice(0, singleDecodeArena.idxLen),
    };
  } finally {
    singleDecodeArena.posLen = 0;
    singleDecodeArena.idxLen = 0;
    if (singleDecodeArena.positions.length > 524_288 || singleDecodeArena.indices.length > 524_288) {
      singleDecodeArena.positions = new Float32Array(0);
      singleDecodeArena.indices = new Uint32Array(0);
    }
  }
}

/**
 * Only the positions of a compact row, relative to `origin`: every record its
 * triangles use, once. For a bounds pass, which needs no indices or normals.
 */
export function decodeCompactPositions(ref: CompactRef, origin: readonly [number, number, number]): Float32Array {
  const validated = validateCompactRow(ref);
  if (!validated) return new Float32Array(0);
  const { records, byteStart, vertexCount, source, indexStart, triIdxCount, step, wx, wy, wz } = validated;
  let stamp = smoothStamp;
  let gen = 1;
  if (vertexCount > MAX_SCRATCH_VERTS) {
    stamp = new Int32Array(vertexCount);
  } else {
    if (smoothStamp.length < vertexCount) {
      const cap = Math.min(MAX_SCRATCH_VERTS, Math.max(vertexCount, smoothStamp.length * 2, 1024));
      smoothStamp = new Int32Array(cap);
      smoothVert = new Int32Array(cap);
      smoothGen = 0;
    }
    smoothGen += 1;
    if (smoothGen >= 0x7fff_fffe) {
      smoothStamp.fill(0);
      smoothGen = 1;
    }
    stamp = smoothStamp;
    gen = smoothGen;
  }
  const ox = origin[0], oy = origin[1], oz = origin[2];
  const positions = new Float32Array(vertexCount * 3);
  let o = 0;
  for (let t = 0; t < triIdxCount; t++) {
    const record = source[indexStart + t];
    if (record >= vertexCount) throw new RangeError(`Compact index ${record} out of vertex bounds (${vertexCount})`);
    if (stamp[record] === gen) continue;
    stamp[record] = gen;
    const at = byteStart + record * COMPACT_RECORD_BYTES;
    positions[o++] = (wx + (records[at] | (records[at + 1] << 8))) * step - ox;
    positions[o++] = (wy + (records[at + 2] | (records[at + 3] << 8))) * step - oy;
    positions[o++] = (wz + (records[at + 4] | (records[at + 5] << 8))) * step - oz;
  }
  return positions.subarray(0, o);
}

/**
 * Zero-allocation bounds scan over a compact row's triangle vertices against `limit`,
 * preserving `decodeCompactPositions(ref, [ox, oy, oz])` + `scanBounds` relative-f32 rounding.
 */
export function scanCompactRowBounds(
  ref: CompactRef,
  ox: number,
  oy: number,
  oz: number,
  limit: number,
  acc: Float64Array,
): boolean {
  const validated = validateCompactRow(ref);
  if (!validated) return false;
  const { records, byteStart, vertexCount, source, indexStart, triIdxCount, step, wx, wy, wz } = validated;
  const negLimit = -limit;
  let min0 = acc[0], min1 = acc[1], min2 = acc[2];
  let max0 = acc[3], max1 = acc[4], max2 = acc[5];
  let dropped = false;
  for (let t = 0; t < triIdxCount; t++) {
    const record = source[indexStart + t];
    if (record >= vertexCount) throw new RangeError(`Compact index ${record} out of vertex bounds (${vertexCount})`);
    const at = byteStart + record * COMPACT_RECORD_BYTES;
    const x = Math.fround((wx + (records[at] | (records[at + 1] << 8))) * step - ox) + ox;
    const y = Math.fround((wy + (records[at + 2] | (records[at + 3] << 8))) * step - oy) + oy;
    const z = Math.fround((wz + (records[at + 4] | (records[at + 5] << 8))) * step - oz) + oz;
    if (x > negLimit && x < limit && y > negLimit && y < limit && z > negLimit && z < limit) {
      if (x < min0) min0 = x;
      if (x > max0) max0 = x;
      if (y < min1) min1 = y;
      if (y > max1) max1 = y;
      if (z < min2) min2 = z;
      if (z > max2) max2 = z;
    } else {
      dropped = true;
    }
  }
  acc[0] = min0; acc[1] = min1; acc[2] = min2;
  acc[3] = max0; acc[4] = max1; acc[5] = max2;
  return dropped;
}

/** First vertex of a compact row's triangle stream with relative-f32 rounding; false when empty. */
export function firstCompactRowVertex(
  ref: CompactRef,
  ox: number,
  oy: number,
  oz: number,
  out: Float64Array,
): boolean {
  const validated = validateCompactRow(ref);
  if (!validated) return false;
  const { records, byteStart, vertexCount, source, indexStart, step, wx, wy, wz } = validated;
  const record = source[indexStart];
  if (record >= vertexCount) throw new RangeError(`Compact index ${record} out of vertex bounds (${vertexCount})`);
  const at = byteStart + record * COMPACT_RECORD_BYTES;
  out[0] = Math.fround((wx + (records[at] | (records[at + 1] << 8))) * step - ox) + ox;
  out[1] = Math.fround((wy + (records[at + 2] | (records[at + 3] << 8))) * step - oy) + oy;
  out[2] = Math.fround((wz + (records[at + 4] | (records[at + 5] << 8))) * step - oz) + oz;
  return true;
}

/**
 * Zero-allocation exact world-space AABB accumulation for a compact mesh row,
 * applying the identical two-step f32 rounding as `decodeCompactPositionsIndices`
 * without allocating a Map, Float32Array, or Uint32Array (or touching hydration).
 */
export function absorbCompactExactBounds(
  ref: CompactRef,
  decodeOrigin: readonly [number, number, number],
  placedOrigin: readonly [number, number, number] | undefined,
  acc: Float64Array,
): void {
  const validated = validateCompactRow(ref);
  if (!validated) return;
  const { records, byteStart, vertexCount, source, indexStart, triIdxCount, step, wx, wy, wz } = validated;
  const dx = decodeOrigin[0], dy = decodeOrigin[1], dz = decodeOrigin[2];
  const applyPlaced = placedOrigin !== undefined
    && (placedOrigin[0] !== 0 || placedOrigin[1] !== 0 || placedOrigin[2] !== 0);
  const px = applyPlaced ? placedOrigin[0] : 0;
  const py = applyPlaced ? placedOrigin[1] : 0;
  const pz = applyPlaced ? placedOrigin[2] : 0;

  let min0 = acc[0], min1 = acc[1], min2 = acc[2];
  let max0 = acc[3], max1 = acc[4], max2 = acc[5];
  for (let t = 0; t < triIdxCount; t += 1) {
    const record = source[indexStart + t];
    if (record >= vertexCount) throw new RangeError(`Compact index ${record} out of vertex bounds (${vertexCount})`);
    const at = byteStart + record * COMPACT_RECORD_BYTES;
    let x = Math.fround((wx + (records[at] | (records[at + 1] << 8))) * step - dx);
    let y = Math.fround((wy + (records[at + 2] | (records[at + 3] << 8))) * step - dy);
    let z = Math.fround((wz + (records[at + 4] | (records[at + 5] << 8))) * step - dz);
    if (applyPlaced) {
      x = Math.fround(x + px);
      y = Math.fround(y + py);
      z = Math.fround(z + pz);
    }
    if (Number.isFinite(x)) { if (x < min0) min0 = x; if (x > max0) max0 = x; }
    if (Number.isFinite(y)) { if (y < min1) min1 = y; if (y > max1) max1 = y; }
    if (Number.isFinite(z)) { if (z < min2) min2 = z; if (z > max2) max2 = z; }
  }
  acc[0] = min0; acc[1] = min1; acc[2] = min2;
  acc[3] = max0; acc[4] = max1; acc[5] = max2;
}
