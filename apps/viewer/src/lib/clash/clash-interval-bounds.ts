/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Step-by-step outward-rounded interval arithmetic for zero-materialization
 * clash broad phase (closes adversarial Finding #1: f32 rounding cancellation).
 *
 * Example: with q = 2^25, transformed local x = q + 1, origin = -q, a naive
 * corner calculation gives 1, while materializeInstances (f32 store -> q)
 * followed by +origin (f32 store -> 0) gives 0. Stepping outward through EVERY
 * f32 rounding boundary guarantees [lo, hi] strictly encloses every materialized
 * vertex coordinate -> 0 false negatives.
 */

const F32_SCRATCH = new ArrayBuffer(4);
const F32_VIEW = new Float32Array(F32_SCRATCH);
const U32_VIEW = new Uint32Array(F32_SCRATCH);
const MIN_SUBNORMAL_F32 = 1.401298464324817e-45; // 2^-149

/** Largest finite f32 strictly <= Math.fround(x) (stepped down 1 ULP). */
export function nextDownF32(x: number): number {
  if (!Number.isFinite(x)) return x;
  const f = Math.fround(x);
  if (!Number.isFinite(f)) return f;
  if (f === 0) return -MIN_SUBNORMAL_F32;
  F32_VIEW[0] = f;
  const bits = U32_VIEW[0];
  U32_VIEW[0] = f > 0 ? bits - 1 : bits + 1;
  return F32_VIEW[0];
}

/** Smallest finite f32 strictly >= Math.fround(x) (stepped up 1 ULP). */
export function nextUpF32(x: number): number {
  if (!Number.isFinite(x)) return x;
  const f = Math.fround(x);
  if (!Number.isFinite(f)) return f;
  if (f === 0) return MIN_SUBNORMAL_F32;
  F32_VIEW[0] = f;
  const bits = U32_VIEW[0];
  U32_VIEW[0] = f > 0 ? bits + 1 : bits - 1;
  return F32_VIEW[0];
}

export interface TemplateLike {
  readonly modelIndex: number;
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly instanceData: ArrayBuffer;
  readonly canonicalAnchors?: Float64Array;
  readonly canonicalMatrixTranslations?: Float32Array;
}

/** Must match `INSTANCE_STRIDE_BYTES` in `packages/renderer/src/instanced-render.ts`. */
const INSTANCE_STRIDE_BYTES = 88;

/**
 * Mirrors `occurrenceOrigin` (`packages/renderer/src/scene-instance-materialization.ts:8`):
 * returns canonical f64 anchors when unedited, else live edited f32 matrix translation.
 */
export function readOccurrenceOrigin(
  tpl: TemplateLike,
  byteOffset: number,
  dv: DataView,
): [number, number, number] {
  const anchorOffset = (byteOffset / INSTANCE_STRIDE_BYTES) * 3;
  const raw12 = dv.getFloat32(byteOffset + 48, true);
  const raw13 = dv.getFloat32(byteOffset + 52, true);
  const raw14 = dv.getFloat32(byteOffset + 56, true);
  const anchors = tpl.canonicalAnchors;
  const baseline = tpl.canonicalMatrixTranslations;
  const canonical =
    anchors !== undefined &&
    baseline !== undefined &&
    raw12 === baseline[anchorOffset] &&
    raw13 === baseline[anchorOffset + 1] &&
    raw14 === baseline[anchorOffset + 2];
  return [
    canonical ? anchors[anchorOffset] : raw12,
    canonical ? anchors[anchorOffset + 1] : raw13,
    canonical ? anchors[anchorOffset + 2] : raw14,
  ];
}

/**
 * Compute exact local f32 bounds of a prototype template, plus whether all
 * vertex coordinates are finite. Returns `null` if empty or any axis is wholly non-finite.
 */
export function computeTemplateLocalBounds(
  positions: Float32Array,
): { min: [number, number, number]; max: [number, number, number]; allFinite: boolean } | null {
  if (positions.length < 3) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let allFinite = true;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (Number.isFinite(x)) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    } else {
      allFinite = false;
    }
    if (Number.isFinite(y)) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    } else {
      allFinite = false;
    }
    if (Number.isFinite(z)) {
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    } else {
      allFinite = false;
    }
  }
  if (minX === Infinity || minY === Infinity || minZ === Infinity) return null;
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ], allFinite };
}

/**
 * Exact O(1) world-frame AABB when `mat3` is the identity matrix and all
 * prototype vertices are finite. Because `x -> Math.fround(x + origin)` is
 * monotonically non-decreasing, the exact min/max of transformed vertices
 * equals the transformed `tplMin`/`tplMax` bit-for-bit.
 */
export function tryExactIdentityInstancedBounds(
  tplMin: readonly [number, number, number],
  tplMax: readonly [number, number, number],
  allFinite: boolean,
  mat3: readonly number[],
  origin: readonly [number, number, number],
  out: Float64Array,
  outOffset: number,
): boolean {
  if (!allFinite) return false;
  if (
    mat3[0] !== 1 || mat3[1] !== 0 || mat3[2] !== 0 ||
    mat3[3] !== 0 || mat3[4] !== 1 || mat3[5] !== 0 ||
    mat3[6] !== 0 || mat3[7] !== 0 || mat3[8] !== 1
  ) {
    return false;
  }
  const applyOrigin = origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const lo = applyOrigin ? Math.fround(tplMin[axis] + origin[axis]) : tplMin[axis];
    const hi = applyOrigin ? Math.fround(tplMax[axis] + origin[axis]) : tplMax[axis];
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
    out[outOffset + axis] = lo;
    out[outOffset + 3 + axis] = hi;
  }
  return true;
}

/**
 * Provably conservative outward interval bounds for an instanced occurrence
 * undergoing Step 1 (`Math.fround(m*v)`) and optional Step 2 (`Math.fround(s1 + origin)`).
 * Returns `false` if any arithmetic overflows to non-finite (caller runs exact scan).
 */
export function writeInstancedOutwardBounds(
  tplMin: readonly [number, number, number],
  tplMax: readonly [number, number, number],
  mat3: readonly number[],
  origin: readonly [number, number, number],
  out: Float64Array,
  outOffset: number,
): boolean {
  const applyOrigin = origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0;
  for (let row = 0; row < 3; row += 1) {
    const a = mat3[row];
    const b = mat3[3 + row];
    const c = mat3[6 + row];
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return false;

    const p0a = a * tplMin[0], p0b = a * tplMax[0];
    const p1a = b * tplMin[1], p1b = b * tplMax[1];
    const p2a = c * tplMin[2], p2b = c * tplMax[2];

    const absSum =
      Math.max(Math.abs(p0a), Math.abs(p0b)) +
      Math.max(Math.abs(p1a), Math.abs(p1b)) +
      Math.max(Math.abs(p2a), Math.abs(p2b));
    const err1 = 4 * Number.EPSILON * absSum;
    const linLo = Math.min(p0a, p0b) + Math.min(p1a, p1b) + Math.min(p2a, p2b) - err1;
    const linHi = Math.max(p0a, p0b) + Math.max(p1a, p1b) + Math.max(p2a, p2b) + err1;

    let lo = nextDownF32(linLo);
    let hi = nextUpF32(linHi);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;

    if (applyOrigin) {
      const o = origin[row];
      if (!Number.isFinite(o)) return false;
      const err2 = 2 * Number.EPSILON * (Math.max(Math.abs(lo), Math.abs(hi)) + Math.abs(o));
      lo = nextDownF32(lo + o - err2);
      hi = nextUpF32(hi + o + err2);
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
    }

    out[outOffset + row] = lo;
    out[outOffset + 3 + row] = hi;
  }
  return true;
}

/**
 * Provably conservative outward interval bounds for a flat compact mesh undergoing
 * lattice quantization (`±halfStep`), Step 1 (`Math.fround(corner - decodeOrigin)`),
 * and optional Step 2 (`Math.fround(s1 + placedOrigin)`).
 */
export function writeCompactOutwardBounds(
  compactBox: Float64Array,
  decodeOrigin: readonly [number, number, number],
  placedOrigin: readonly [number, number, number],
  out: Float64Array,
  outOffset: number,
  latticePad = 0,
): boolean {
  const applyPlaced = placedOrigin[0] !== 0 || placedOrigin[1] !== 0 || placedOrigin[2] !== 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const cMin = compactBox[axis] - latticePad;
    const cMax = compactBox[3 + axis] + latticePad;
    const d = decodeOrigin[axis];
    if (!Number.isFinite(cMin) || !Number.isFinite(cMax) || !Number.isFinite(d)) return false;

    const err1 = 2 * Number.EPSILON * (Math.max(Math.abs(cMin), Math.abs(cMax)) + Math.abs(d));
    let lo = nextDownF32(cMin - d - err1);
    let hi = nextUpF32(cMax - d + err1);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;

    if (applyPlaced) {
      const p = placedOrigin[axis];
      if (!Number.isFinite(p)) return false;
      const err2 = 2 * Number.EPSILON * (Math.max(Math.abs(lo), Math.abs(hi)) + Math.abs(p));
      lo = nextDownF32(lo + p - err2);
      hi = nextUpF32(hi + p + err2);
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
    }

    out[outOffset + axis] = lo;
    out[outOffset + 3 + axis] = hi;
  }
  return true;
}

/**
 * Exact world-frame AABB for a flat f32 mesh piece, matching `worldFramePositions`
 * + `fromPositions` (axis-by-axis finite skip, returning `false` when wholly non-finite).
 */
export function absorbF32WorldBounds(
  positions: Float32Array,
  origin: readonly [number, number, number] | undefined,
  acc: Float64Array,
): void {
  const applyOrigin = origin !== undefined && (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0);
  const ox = applyOrigin ? origin[0] : 0;
  const oy = applyOrigin ? origin[1] : 0;
  const oz = applyOrigin ? origin[2] : 0;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = applyOrigin ? Math.fround(positions[i] + ox) : positions[i];
    const y = applyOrigin ? Math.fround(positions[i + 1] + oy) : positions[i + 1];
    const z = applyOrigin ? Math.fround(positions[i + 2] + oz) : positions[i + 2];
    if (Number.isFinite(x)) {
      if (x < acc[0]) acc[0] = x;
      if (x > acc[3]) acc[3] = x;
    }
    if (Number.isFinite(y)) {
      if (y < acc[1]) acc[1] = y;
      if (y > acc[4]) acc[4] = y;
    }
    if (Number.isFinite(z)) {
      if (z < acc[2]) acc[2] = z;
      if (z > acc[5]) acc[5] = z;
    }
  }
}

/** Exact world-frame AABB for one instanced occurrence via exact two-step f32 vertex scan. */
export function exactInstancedBoundsScan(
  protoPositions: Float32Array,
  mat3: readonly number[],
  origin: readonly [number, number, number],
  out: Float64Array,
  outOffset: number,
): boolean {
  const applyOrigin = origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0;
  const m0 = mat3[0], m1 = mat3[1], m2 = mat3[2];
  const m4 = mat3[3], m5 = mat3[4], m6 = mat3[5];
  const m8 = mat3[6], m9 = mat3[7], m10 = mat3[8];
  const ox = origin[0], oy = origin[1], oz = origin[2];

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < protoPositions.length; i += 3) {
    const x = protoPositions[i], y = protoPositions[i + 1], z = protoPositions[i + 2];
    let wx = Math.fround(m0 * x + m4 * y + m8 * z);
    let wy = Math.fround(m1 * x + m5 * y + m9 * z);
    let wz = Math.fround(m2 * x + m6 * y + m10 * z);
    if (applyOrigin) {
      wx = Math.fround(wx + ox);
      wy = Math.fround(wy + oy);
      wz = Math.fround(wz + oz);
    }
    if (Number.isFinite(wx)) { if (wx < minX) minX = wx; if (wx > maxX) maxX = wx; }
    if (Number.isFinite(wy)) { if (wy < minY) minY = wy; if (wy > maxY) maxY = wy; }
    if (Number.isFinite(wz)) { if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz; }
  }
  if (minX === Infinity || minY === Infinity || minZ === Infinity) return false;
  out[outOffset] = minX; out[outOffset + 1] = minY; out[outOffset + 2] = minZ;
  out[outOffset + 3] = maxX; out[outOffset + 4] = maxY; out[outOffset + 5] = maxZ;
  return true;
}
