/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exact CPU planning & compact payload packing for `gpu-vertex-expander.ts`.
 *
 * Guarantees bit-for-bit identical output to `quantizeInterleaved` (12B) and
 * `mergeGeometry` positions (28B f32) by combining raw-template dictionary
 * lookups with bias-coded IEEE-754 ULP deltas (2B/vert ±15 ULP, 4B/vert ±511
 * ULP) and 8-byte scalar `(dstWord, value)` patches for rare boundary/near-zero
 * outliers.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { packOct16x2 } from './gpu-geometry-codec-shaders.js';
import type { LatticeFrame } from './quantize.js';

const QUANT_STEP = 1 / 1024;
const MAX_QUANT_EXTENT = 65535 * QUANT_STEP;

/** Pack `mesh`'s 24-bit entity id and 8-bit Knuth material-colour salt identically to `scene-geometry.ts`. */
export function packMeshEntityLane(mesh: MeshData): number {
  const c = mesh.color;
  let salt = 0;
  if (c) {
    const r = (Math.round((c[0] ?? 0) * 255) & 0xff) >>> 0;
    const g = (Math.round((c[1] ?? 0) * 255) & 0xff) >>> 0;
    const b = (Math.round((c[2] ?? 0) * 255) & 0xff) >>> 0;
    salt = ((Math.imul(r, 73856093) ^ Math.imul(g, 19349663) ^ Math.imul(b, 83492791)) >>> 0) & 0xff;
  }
  return (((mesh.expressId >>> 0) & 0x00ffffff) | (salt << 24)) >>> 0;
}

/** `mesh.origin - origin` in f64 (identical to `frameShift` in `scene-geometry.ts`, preserving `+0` when both are zero). */
export function meshFrameShift(mesh: MeshData, origin: readonly [number, number, number]): [number, number, number] {
  const o = mesh.origin ?? [0, 0, 0];
  return [o[0] - origin[0], o[1] - origin[1], o[2] - origin[2]];
}

function octEncode(nx: number, ny: number, nz: number): [number, number] {
  const l1 = Math.abs(nx) + Math.abs(ny) + Math.abs(nz);
  let ox = 0, oy = 0;
  if (l1 >= 1e-12) {
    ox = nx / l1; oy = ny / l1;
    if (nz < 0) {
      const tx = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1);
      const ty = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1);
      ox = tx; oy = ty;
    }
  }
  return [
    Math.max(0, Math.min(255, Math.round((ox * 0.5 + 0.5) * 255))),
    Math.max(0, Math.min(255, Math.round((oy * 0.5 + 0.5) * 255))),
  ];
}

const TRANS_POS_TOL = 5e-5; // 50 µm shape-match candidate gate

/** Planned expansion mode: 0 = dict exact, 1 = raw, 2 = dict+u16 i5x3 ULP, 3 = dict+u32 i10x3 ULP. */
export type VertexExpandMode = 0 | 1 | 2 | 3;

export interface PlannedVertexMesh {
  readonly mesh: MeshData;
  readonly vc: number;
  readonly dstOff: number;
  readonly mode: VertexExpandMode;
  /** Dictionary vertex offset (modes 0/2/3) or raw vertex offset (mode 1). */
  readonly srcVertOff: number;
  /** Word offset into `rawVerts` for mode 2/3 ULP delta stream (0 otherwise). */
  readonly deltaWordOff: number;
  readonly entityLane: number;
  readonly offX: number;
  readonly offY: number;
  readonly offZ: number;
  /** Matched dictionary template positions when `mode !== 1` (used during payload packing). */
  readonly templatePos?: Float32Array;
  /** Frame shift `(dox, doy, doz)` used during raw / delta / patch packing. */
  readonly dox: number;
  readonly doy: number;
  readonly doz: number;
}

const f32Scratch = new Float32Array(1);
const u32Scratch = new Uint32Array(f32Scratch.buffer);

/** Map an f32 value to a monotonic u32 ordering (adjacent floats differ by 1). */
export function floatToOrd(f: number): number {
  f32Scratch[0] = f;
  const u = u32Scratch[0]!;
  return ((u & 0x80000000) !== 0 ? ~u : (u | 0x80000000)) >>> 0;
}

/** Raw IEEE-754 u32 bit pattern of an f32 value. */
export function floatToBits(f: number): number {
  f32Scratch[0] = f;
  return u32Scratch[0]!;
}

export const quantAxis = (v: number): number => Math.min(65535, Math.max(0, Math.round(v / QUANT_STEP)));

/**
 * Compute the lattice-aligned quantization frame (`quantMin`, `step`) without
 * allocating or encoding the 12-byte quantized buffer on the CPU.
 */
export function computeQuantizedFrame(
  vertexData: Float32Array,
  strideFloats: number,
  lattice?: LatticeFrame,
): { quantMin: [number, number, number]; step: number } | null {
  const vertexCount = (vertexData.length / strideFloats) | 0;
  if (vertexCount === 0) return { quantMin: [0, 0, 0], step: QUANT_STEP };
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let v = 0; v < vertexCount; v++) {
    const b = v * strideFloats;
    const x = vertexData[b]!, y = vertexData[b + 1]!, z = vertexData[b + 2]!;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  let qminX = Math.floor(minX / QUANT_STEP) * QUANT_STEP;
  let qminY = Math.floor(minY / QUANT_STEP) * QUANT_STEP;
  let qminZ = Math.floor(minZ / QUANT_STEP) * QUANT_STEP;
  if ((maxX - qminX) > MAX_QUANT_EXTENT || (maxY - qminY) > MAX_QUANT_EXTENT || (maxZ - qminZ) > MAX_QUANT_EXTENT) return null;
  if (lattice) {
    const centred = (qmin: number, max: number): number =>
      qmin - Math.floor(Math.floor((MAX_QUANT_EXTENT - (max - qmin)) / QUANT_STEP) / 2) * QUANT_STEP;
    lattice.min ??= [centred(qminX, maxX), centred(qminY, maxY), centred(qminZ, maxZ)];
    const [px, py, pz] = lattice.min;
    if (px <= minX && py <= minY && pz <= minZ
      && maxX - px <= MAX_QUANT_EXTENT && maxY - py <= MAX_QUANT_EXTENT && maxZ - pz <= MAX_QUANT_EXTENT) {
      qminX = px; qminY = py; qminZ = pz;
    }
  }
  return { quantMin: [qminX, qminY, qminZ], step: QUANT_STEP };
}
export const gpuQuantAxis = (tVal: number, fOff: number): number =>
  Math.min(65535, Math.max(0, Math.floor(Math.fround(Math.fround(Math.fround(tVal + fOff) * 1024) + 0.5))));

/** Fast translation-invariant hash for candidate dictionary lookup. */
export function translationShapeKey(pos: Float32Array, vc: number): string {
  const x0 = pos[0]!, y0 = pos[1]!, z0 = pos[2]!;
  let h1 = 2166136261 >>> 0, h2 = vc >>> 0;
  const step = vc <= 12 ? 1 : Math.floor(vc / 12);
  for (let i = 1; i < vc; i += step) {
    const o = i * 3;
    const dx = Math.round((pos[o]! - x0) * 1000), dy = Math.round((pos[o + 1]! - y0) * 1000), dz = Math.round((pos[o + 2]! - z0) * 1000);
    h1 = Math.imul(h1 ^ dx, 16777619) >>> 0;
    h1 = Math.imul(h1 ^ dy, 16777619) >>> 0;
    h1 = Math.imul(h1 ^ dz, 16777619) >>> 0;
    h2 = (Math.imul(h2, 31) + dx + dy * 7 + dz * 13) >>> 0;
  }
  const lo = (vc - 1) * 3;
  h1 = Math.imul(h1 ^ Math.round((pos[lo]! - x0) * 1000), 16777619) >>> 0;
  h1 = Math.imul(h1 ^ Math.round((pos[lo + 1]! - y0) * 1000), 16777619) >>> 0;
  h1 = Math.imul(h1 ^ Math.round((pos[lo + 2]! - z0) * 1000), 16777619) >>> 0;
  return `${vc}:${h1}:${h2}`;
}

/** Check whether `pos`/`norm` is a translated copy of `tPos`/`tNorm` with exact matching normals. */
export function shapeCandidateMatches(
  pos: Float32Array, norm: Float32Array, tPos: Float32Array, tNorm: Float32Array, vc: number, isQuant: boolean,
): boolean {
  if (pos.length !== tPos.length) return false;
  const hasN = norm.length >= vc * 3;
  if (hasN !== (tNorm.length >= vc * 3)) return false;
  const x0 = pos[0]!, y0 = pos[1]!, z0 = pos[2]!, tx0 = tPos[0]!, ty0 = tPos[1]!, tz0 = tPos[2]!;
  for (let i = 0; i < vc; i++) {
    const o = i * 3;
    if (!(Math.abs((pos[o]! - x0) - (tPos[o]! - tx0)) <= TRANS_POS_TOL)
      || !(Math.abs((pos[o + 1]! - y0) - (tPos[o + 1]! - ty0)) <= TRANS_POS_TOL)
      || !(Math.abs((pos[o + 2]! - z0) - (tPos[o + 2]! - tz0)) <= TRANS_POS_TOL)) return false;
    if (hasN && (norm[o] !== tNorm[o] || norm[o + 1] !== tNorm[o + 1] || norm[o + 2] !== tNorm[o + 2])) {
      if (isQuant) {
        const [bx, by] = octEncode(norm[o]!, norm[o + 1]!, norm[o + 2]!);
        const [tbx, tby] = octEncode(tNorm[o]!, tNorm[o + 1]!, tNorm[o + 2]!);
        if (bx !== tbx || by !== tby) return false;
      } else if (packOct16x2(norm[o]!, norm[o + 1]!, norm[o + 2]!) !== packOct16x2(tNorm[o]!, tNorm[o + 1]!, tNorm[o + 2]!)) {
        return false;
      }
    }
  }
  return true;
}

/** Pick per-axis f32 offset maximizing exact/tight ULP predictions against raw `tPos`. */
function bestAxisOffset(pos: Float32Array, tPos: Float32Array, vc: number, axis: number, doAxis: number): number {
  let minAbs = Infinity;
  let cand = Math.fround(Math.fround(pos[axis]! + doAxis) - tPos[axis]!);
  for (let i = 0; i < vc; i++) {
    const o = i * 3 + axis;
    const ex = Math.fround(pos[o]! + doAxis);
    const a = Math.abs(ex);
    if (a > 1e-4 && a < minAbs) {
      minAbs = a;
      cand = Math.fround(ex - tPos[o]!);
    }
  }
  return cand;
}

export interface ExactDictPlan {
  readonly mode: VertexExpandMode;
  readonly offX: number;
  readonly offY: number;
  readonly offZ: number;
  /** Words required in `rawVerts` for mode 2/3 ULP deltas (0 for modes 0/1). */
  readonly deltaWords: number;
  /** Number of 8-byte `(dstWord, value)` scalar patches required for exact bit parity. */
  readonly patchCount: number;
}

/** Select the lowest-byte bit-exact encoding for a mesh matched to dictionary template `tPos`. */
export function chooseExactDictPlan(
  pos: Float32Array, tPos: Float32Array, vc: number,
  dox: number, doy: number, doz: number, qMin: readonly [number, number, number] | undefined,
): ExactDictPlan {
  if (qMin) {
    const [qx0, qy0, qz0] = qMin;
    const offX = Math.fround((pos[0]! - tPos[0]!) + dox - qx0);
    const offY = Math.fround((pos[1]! - tPos[1]!) + doy - qy0);
    const offZ = Math.fround((pos[2]! - tPos[2]!) + doz - qz0);
    let patchWords = 0;
    for (let i = 0; i < vc; i++) {
      const o = i * 3;
      const gx = gpuQuantAxis(tPos[o]!, offX), cx = quantAxis(Math.fround(pos[o]! + dox) - qx0);
      const gy = gpuQuantAxis(tPos[o + 1]!, offY), cy = quantAxis(Math.fround(pos[o + 1]! + doy) - qy0);
      const gz = gpuQuantAxis(tPos[o + 2]!, offZ), cz = quantAxis(Math.fround(pos[o + 2]! + doz) - qz0);
      if (gx !== cx || gy !== cy) patchWords++;
      if (gz !== cz) patchWords++;
    }
    if (patchWords * 8 < vc * 8) {
      return { mode: 0, offX, offY, offZ, deltaWords: 0, patchCount: patchWords };
    }
    return { mode: 1, offX: dox, offY: doy, offZ: doz, deltaWords: 0, patchCount: 0 };
  }

  const offX = bestAxisOffset(pos, tPos, vc, 0, dox);
  const offY = bestAxisOffset(pos, tPos, vc, 1, doy);
  const offZ = bestAxisOffset(pos, tPos, vc, 2, doz);
  let p0 = 0, p2 = 0, p3 = 0;
  for (let i = 0; i < vc; i++) {
    const o = i * 3;
    const ux = Math.abs(floatToOrd(Math.fround(pos[o]! + dox)) - floatToOrd(Math.fround(tPos[o]! + offX)));
    const uy = Math.abs(floatToOrd(Math.fround(pos[o + 1]! + doy)) - floatToOrd(Math.fround(tPos[o + 1]! + offY)));
    const uz = Math.abs(floatToOrd(Math.fround(pos[o + 2]! + doz)) - floatToOrd(Math.fround(tPos[o + 2]! + offZ)));
    if (ux > 0) p0++; if (uy > 0) p0++; if (uz > 0) p0++;
    if (ux > 15) p2++; if (uy > 15) p2++; if (uz > 15) p2++;
    if (ux > 511) p3++; if (uy > 511) p3++; if (uz > 511) p3++;
  }
  const w2 = (vc + 1) >> 1;
  const cRaw = vc * 16;
  const c0 = p0 * 8;
  const c2 = w2 * 4 + p2 * 8;
  const c3 = vc * 4 + p3 * 8;
  const best = Math.min(cRaw, c0, c2, c3);
  if (best === c0) return { mode: 0, offX, offY, offZ, deltaWords: 0, patchCount: p0 };
  if (best === c2) return { mode: 2, offX, offY, offZ, deltaWords: w2, patchCount: p2 };
  if (best === c3) return { mode: 3, offX, offY, offZ, deltaWords: vc, patchCount: p3 };
  return { mode: 1, offX: dox, offY: doy, offZ: doz, deltaWords: 0, patchCount: 0 };
}

/** Pack raw vertices, ULP delta streams, and trailing scalar exactness patches into one u32 buffer. */
export function packCombinedRawPayload(
  planned: readonly PlannedVertexMesh[],
  totalRawVerts: number,
  totalDeltaWords: number,
  totalPatches: number,
  qMin: readonly [number, number, number] | undefined,
): { buffer: ArrayBuffer; patchWordOff: number } {
  const isQuant = qMin !== undefined;
  const rawWords = totalRawVerts * (isQuant ? 2 : 4);
  const patchWordOff = rawWords + totalDeltaWords;
  const totalWords = patchWordOff + totalPatches * 2;
  const buf = new ArrayBuffer(totalWords * 4);
  const ru = new Uint32Array(buf);
  const rf = new Float32Array(buf);
  let patchCursor = patchWordOff;

  for (let p = 0; p < planned.length; p++) {
    const item = planned[p]!;
    const pos = item.mesh.positions, norm = item.mesh.normals, hasN = norm.length >= item.vc * 3;
    if (item.mode === 1) {
      if (isQuant) {
        const [qx0, qy0, qz0] = qMin;
        let out = item.srcVertOff * 2;
        for (let i = 0; i < item.vc; i++) {
          const s = i * 3;
          const qx = quantAxis(Math.fround(pos[s]! + item.dox) - qx0);
          const qy = quantAxis(Math.fround(pos[s + 1]! + item.doy) - qy0);
          const qz = quantAxis(Math.fround(pos[s + 2]! + item.doz) - qz0);
          const [ox, oy] = hasN ? octEncode(norm[s]!, norm[s + 1]!, norm[s + 2]!) : [128, 128];
          ru[out++] = ((qy << 16) | qx) >>> 0;
          ru[out++] = ((((ox << 8) | oy) << 16) | qz) >>> 0;
        }
      } else {
        let out = item.srcVertOff * 4;
        for (let i = 0; i < item.vc; i++) {
          const s = i * 3;
          rf[out] = pos[s]! + item.dox; rf[out + 1] = pos[s + 1]! + item.doy; rf[out + 2] = pos[s + 2]! + item.doz;
          ru[out + 3] = hasN ? packOct16x2(norm[s]!, norm[s + 1]!, norm[s + 2]!) : 0xffffffff;
          out += 4;
        }
      }
      continue;
    }

    const tPos = item.templatePos!;
    if (isQuant) {
      const [qx0, qy0, qz0] = qMin;
      for (let i = 0; i < item.vc; i++) {
        const s = i * 3;
        const gx = gpuQuantAxis(tPos[s]!, item.offX), cx = quantAxis(Math.fround(pos[s]! + item.dox) - qx0);
        const gy = gpuQuantAxis(tPos[s + 1]!, item.offY), cy = quantAxis(Math.fround(pos[s + 1]! + item.doy) - qy0);
        const gz = gpuQuantAxis(tPos[s + 2]!, item.offZ), cz = quantAxis(Math.fround(pos[s + 2]! + item.doz) - qz0);
        const dstBase = (item.dstOff + i) * 3;
        if (gx !== cx || gy !== cy) {
          ru[patchCursor++] = dstBase;
          ru[patchCursor++] = ((cy << 16) | cx) >>> 0;
        }
        if (gz !== cz) {
          const [ox, oy] = hasN ? octEncode(norm[s]!, norm[s + 1]!, norm[s + 2]!) : [128, 128];
          ru[patchCursor++] = dstBase + 1;
          ru[patchCursor++] = ((((ox << 8) | oy) << 16) | cz) >>> 0;
        }
      }
      continue;
    }

    // f32 dictionary modes: 0 (exact+patch), 2 (i5x3 ULP+patch), 3 (i10x3 ULP+patch)
    const maxD = item.mode === 2 ? 15 : (item.mode === 3 ? 511 : 0);
    const deltaBase = rawWords + item.deltaWordOff;
    for (let i = 0; i < item.vc; i++) {
      const s = i * 3;
      const ex = Math.fround(pos[s]! + item.dox), ey = Math.fround(pos[s + 1]! + item.doy), ez = Math.fround(pos[s + 2]! + item.doz);
      const dx = floatToOrd(ex) - floatToOrd(Math.fround(tPos[s]! + item.offX));
      const dy = floatToOrd(ey) - floatToOrd(Math.fround(tPos[s + 1]! + item.offY));
      const dz = floatToOrd(ez) - floatToOrd(Math.fround(tPos[s + 2]! + item.offZ));
      const dstBase = (item.dstOff + i) * 7;
      let qdx = dx, qdy = dy, qdz = dz;
      if (Math.abs(dx) > maxD) { ru[patchCursor++] = dstBase; ru[patchCursor++] = floatToBits(ex); qdx = 0; }
      if (Math.abs(dy) > maxD) { ru[patchCursor++] = dstBase + 1; ru[patchCursor++] = floatToBits(ey); qdy = 0; }
      if (Math.abs(dz) > maxD) { ru[patchCursor++] = dstBase + 2; ru[patchCursor++] = floatToBits(ez); qdz = 0; }
      if (item.mode === 2) {
        const packed16 = ((qdx + 15) | ((qdy + 15) << 5) | ((qdz + 15) << 10)) & 0xffff;
        const w = deltaBase + (i >> 1);
        if ((i & 1) === 0) ru[w] = packed16;
        else ru[w] = (ru[w]! | (packed16 << 16)) >>> 0;
      } else if (item.mode === 3) {
        ru[deltaBase + i] = ((qdx + 511) | ((qdy + 511) << 10) | ((qdz + 511) << 20)) >>> 0;
      }
    }
  }
  return { buffer: buf, patchWordOff };
}
