/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Transient positions/indices decoders and zero-allocation exact AABB
 * accumulation for compact mesh rows. Never touches `compact-shell.ts`'s
 * hydration cache.
 */

import {
  compactRow,
  compactStep,
  COMPACT_FLAT_NORMAL_BIT,
  COMPACT_RECORD_BYTES,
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
  const { vertexStart, vertexCount, indexStart, indexCount, level } = compactRow(ref);
  const triIdxCount = Math.floor(indexCount / 3) * 3;
  if (triIdxCount === 0) return 0;
  const { records, indices: source, windows } = ref.payload;
  const view = new DataView(records.buffer, records.byteOffset + vertexStart * COMPACT_RECORD_BYTES);
  const step = compactStep(level);
  const w = ref.row * 3;
  const wx = windows[w], wy = windows[w + 1], wz = windows[w + 2];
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
    const flat = modes
      && (view.getUint16(leadRecord * COMPACT_RECORD_BYTES + 6, true) & COMPACT_FLAT_NORMAL_BIT) !== 0;
    for (let k = 0; k < 3; k++) {
      const record = source[indexStart + t + k];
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
      const at = record * COMPACT_RECORD_BYTES;
      const o = posBase + vertices * 3;
      const lx = Math.fround((wx + view.getUint16(at, true)) * step - dx);
      const ly = Math.fround((wy + view.getUint16(at + 2, true)) * step - dy);
      const lz = Math.fround((wz + view.getUint16(at + 4, true)) * step - dz);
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
  decodeCompactPositionsIndicesInto(ref, decodeOrigin, placedOrigin, singleDecodeArena, 0);
  const positions = singleDecodeArena.positions.slice(0, singleDecodeArena.posLen);
  const indices = singleDecodeArena.indices.slice(0, singleDecodeArena.idxLen);
  if (singleDecodeArena.positions.length > 524_288 || singleDecodeArena.indices.length > 524_288) {
    singleDecodeArena.positions = new Float32Array(0);
    singleDecodeArena.indices = new Uint32Array(0);
  }
  return { positions, indices };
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
  const { vertexStart, indexStart, indexCount, level } = compactRow(ref);
  const triIdxCount = Math.floor(indexCount / 3) * 3;
  if (triIdxCount === 0) return;
  const { records, indices: source, windows } = ref.payload;
  const view = new DataView(records.buffer, records.byteOffset + vertexStart * COMPACT_RECORD_BYTES);
  const step = compactStep(level);
  const w = ref.row * 3;
  const wx = windows[w], wy = windows[w + 1], wz = windows[w + 2];
  const dx = decodeOrigin[0], dy = decodeOrigin[1], dz = decodeOrigin[2];
  const applyPlaced = placedOrigin !== undefined
    && (placedOrigin[0] !== 0 || placedOrigin[1] !== 0 || placedOrigin[2] !== 0);
  const px = applyPlaced ? placedOrigin[0] : 0;
  const py = applyPlaced ? placedOrigin[1] : 0;
  const pz = applyPlaced ? placedOrigin[2] : 0;

  for (let t = 0; t < triIdxCount; t += 1) {
    const at = source[indexStart + t] * COMPACT_RECORD_BYTES;
    let x = Math.fround((wx + view.getUint16(at, true)) * step - dx);
    let y = Math.fround((wy + view.getUint16(at + 2, true)) * step - dy);
    let z = Math.fround((wz + view.getUint16(at + 4, true)) * step - dz);
    if (applyPlaced) {
      x = Math.fround(x + px);
      y = Math.fround(y + py);
      z = Math.fround(z + pz);
    }
    if (Number.isFinite(x)) { if (x < acc[0]) acc[0] = x; if (x > acc[3]) acc[3] = x; }
    if (Number.isFinite(y)) { if (y < acc[1]) acc[1] = y; if (y > acc[4]) acc[4] = y; }
    if (Number.isFinite(z)) { if (z < acc[2]) acc[2] = z; if (z > acc[5]) acc[5] = z; }
  }
}
