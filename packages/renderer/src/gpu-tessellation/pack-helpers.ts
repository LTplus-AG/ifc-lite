/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared hardened affine packing (double-single translation), conservative
 * WGSL-error-enclosing AABB transform, f32 invertibility / non-degeneracy
 * guards, and 2D ring sanitization helpers.
 */

import type { Affine3x4 } from './types.js';

export const MAX_U32 = 0xFFFFFFFF;
export const f32Finite = (x: number): boolean => Number.isFinite(x) && Number.isFinite(Math.fround(x));
export const f32Pos = (x: number): boolean => f32Finite(x) && Math.fround(x) > 1e-12;

/**
 * Transform local AABB using packed f32 affine coefficients + double-single `tLo`,
 * enclosing any WGSL `dot(m.r.xyz, p) + tLo + tHi` rounding or reassociation error
 * (scaled by the sum of absolute intermediate terms so cancellation is covered)
 * while staying exact when at most two terms are non-zero and every operation is exact in f32.
 */
export function transformAabb(
  m: Affine3x4, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number,
): [[number, number, number], [number, number, number]] {
  const m32 = m.map(Math.fround);
  const tLoX = Math.fround(m[3] - m32[3]!), tLoY = Math.fround(m[7] - m32[7]!), tLoZ = Math.fround(m[11] - m32[11]!);
  // 8 * 2^-24 (~4.77e-7): forward error bound for 3-term WGSL dot (any order / FMA) + tLo + tHi.
  const ERR_SCALE = 8 * 5.960464477539063e-8;
  const axisRange = (
    r: number, x: number, y: number, z: number, x32: number, y32: number, z32: number, exactIn: boolean, tLo: number,
  ): [number, number] => {
    const a0 = m32[r]!, a1 = m32[r + 1]!, a2 = m32[r + 2]!, tHi = m32[r + 3]!;
    const w64 = m[r]! * x + m[r + 1]! * y + m[r + 2]! * z + m[r + 3]!;
    const p0 = a0 * x32, p1 = a1 * y32, p2 = a2 * z32; // exact in f64 (24+24 <= 53 bits)
    const exactSum = p0 + p1 + p2 + tLo + tHi;
    const nz = (p0 !== 0 ? 1 : 0) + (p1 !== 0 ? 1 : 0) + (p2 !== 0 ? 1 : 0) + (tLo !== 0 ? 1 : 0) + (tHi !== 0 ? 1 : 0);
    const rowExact = a0 === m[r] && a1 === m[r + 1] && a2 === m[r + 2] && tHi === m[r + 3];
    if (exactIn && rowExact && nz <= 2
      && Math.fround(p0) === p0 && Math.fround(p1) === p1 && Math.fround(p2) === p2
      && Math.fround(w64) === w64 && w64 === exactSum) {
      return [w64, w64];
    }
    const absSum = Math.abs(p0) + Math.abs(p1) + Math.abs(p2) + Math.abs(tLo) + Math.abs(tHi);
    const err = absSum * ERR_SCALE + 1e-37;
    return [Math.min(w64, exactSum - err), Math.max(w64, exactSum + err)];
  };
  let bx0 = Infinity, by0 = Infinity, bz0 = Infinity, bx1 = -Infinity, by1 = -Infinity, bz1 = -Infinity;
  for (let c = 0; c < 8; c++) {
    const x = (c & 1) ? maxX : minX, y = (c & 2) ? maxY : minY, z = (c & 4) ? maxZ : minZ;
    const x32 = Math.fround(x), y32 = Math.fround(y), z32 = Math.fround(z);
    const exactIn = x32 === x && y32 === y && z32 === z;
    const [xLo, xHi] = axisRange(0, x, y, z, x32, y32, z32, exactIn, tLoX);
    const [yLo, yHi] = axisRange(4, x, y, z, x32, y32, z32, exactIn, tLoY);
    const [zLo, zHi] = axisRange(8, x, y, z, x32, y32, z32, exactIn, tLoZ);
    if (xLo < bx0) bx0 = xLo; if (xHi > bx1) bx1 = xHi;
    if (yLo < by0) by0 = yLo; if (yHi > by1) by1 = yHi;
    if (zLo < bz0) bz0 = zLo; if (zHi > bz1) bz1 = zHi;
  }
  return [[bx0, by0, bz0], [bx1, by1, bz1]];
}

/** Write 3x4 affine matrix (12 floats) + compensated double-single residuals `(txLo, tyLo, tzLo, 0)` (16 floats). */
export function writeAffine(f: Float32Array, wordOff: number, m: Affine3x4): void {
  for (let i = 0; i < 12; i++) f[wordOff + i] = m[i]!;
  f[wordOff + 12] = m[3] - Math.fround(m[3]);
  f[wordOff + 13] = m[7] - Math.fround(m[7]);
  f[wordOff + 14] = m[11] - Math.fround(m[11]);
  f[wordOff + 15] = 0;
}

/** Verify the packed f32 3x3 linear matrix stays finite and non-singular across WGSL `cross`/`dot` products and sums. */
export function isF32AffineInvertible(m: Affine3x4): boolean {
  const m0 = Math.fround(m[0]), m1 = Math.fround(m[1]), m2 = Math.fround(m[2]);
  const m4 = Math.fround(m[4]), m5 = Math.fround(m[5]), m6 = Math.fround(m[6]);
  const m8 = Math.fround(m[8]), m9 = Math.fround(m[9]), m10 = Math.fround(m[10]);
  const cross32 = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): [number, number, number] | null => {
    const p0 = Math.fround(ay * bz), p1 = Math.fround(az * by);
    const p2 = Math.fround(az * bx), p3 = Math.fround(ax * bz);
    const p4 = Math.fround(ax * by), p5 = Math.fround(ay * bx);
    const x = Math.fround(p0 - p1), y = Math.fround(p2 - p3), z = Math.fround(p4 - p5);
    return Number.isFinite(p0) && Number.isFinite(p1) && Number.isFinite(p2) && Number.isFinite(p3)
      && Number.isFinite(p4) && Number.isFinite(p5) && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
      ? [x, y, z] : null;
  };
  const cof0 = cross32(m1, m5, m9, m2, m6, m10);
  const cof1 = cross32(m2, m6, m10, m0, m4, m8);
  const cof2 = cross32(m0, m4, m8, m1, m5, m9);
  if (!cof0 || !cof1 || !cof2) return false;
  const d0 = Math.fround(m0 * cof0[0]), d1 = Math.fround(m4 * cof0[1]), d2 = Math.fround(m8 * cof0[2]);
  const s01 = Math.fround(d0 + d1), s12 = Math.fround(d1 + d2), s02 = Math.fround(d0 + d2);
  const det32 = Math.fround(s01 + d2);
  const det64 = m0 * (m5 * m10 - m6 * m9) - m1 * (m4 * m10 - m6 * m8) + m2 * (m4 * m9 - m5 * m8);
  return Number.isFinite(d0) && Number.isFinite(d1) && Number.isFinite(d2)
    && Number.isFinite(s01) && Number.isFinite(s12) && Number.isFinite(s02) && Number.isFinite(det32)
    && Math.abs(det32) > 1e-24 && Math.abs(det64) > 1e-24 && Math.sign(det32) === Math.sign(det64);
}

/** Evaluate placed point in f32 matching WGSL `transformPos`. */
export function evalPlacedF32(m: Affine3x4, x: number, y: number, z: number): [number, number, number] {
  const m32 = m.map(Math.fround);
  const tLoX = Math.fround(m[3] - m32[3]!), tLoY = Math.fround(m[7] - m32[7]!), tLoZ = Math.fround(m[11] - m32[11]!);
  const x32 = Math.fround(x), y32 = Math.fround(y), z32 = Math.fround(z);
  const ax = (r: number, tLo: number) =>
    Math.fround(Math.fround(Math.fround(Math.fround(Math.fround(m32[r]! * x32) + Math.fround(m32[r + 1]! * y32)) + Math.fround(m32[r + 2]! * z32)) + tLo) + m32[r + 3]!);
  return [ax(0, tLoX), ax(4, tLoY), ax(8, tLoZ)];
}

/** Verify placed f32 local box `[minX..maxX] x [minY..maxY] x [0..depth]` retains non-zero 3D volume. */
export function isPlacedBoxNonDegenerateInF32(
  m: Affine3x4, minX: number, maxX: number, minY: number, maxY: number, depth: number,
): boolean {
  const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, zMid = depth * 0.5;
  const pX0 = evalPlacedF32(m, minX, cy, zMid), pX1 = evalPlacedF32(m, maxX, cy, zMid);
  const pY0 = evalPlacedF32(m, cx, minY, zMid), pY1 = evalPlacedF32(m, cx, maxY, zMid);
  const pZ0 = evalPlacedF32(m, cx, cy, 0), pZ1 = evalPlacedF32(m, cx, cy, depth);
  const ex = [pX1[0] - pX0[0], pX1[1] - pX0[1], pX1[2] - pX0[2]] as const;
  const ey = [pY1[0] - pY0[0], pY1[1] - pY0[1], pY1[2] - pY0[2]] as const;
  const ez = [pZ1[0] - pZ0[0], pZ1[1] - pZ0[1], pZ1[2] - pZ0[2]] as const;
  const vol = ex[0] * (ey[1] * ez[2] - ey[2] * ez[1]) - ex[1] * (ey[0] * ez[2] - ey[2] * ez[0]) + ex[2] * (ey[0] * ez[1] - ey[1] * ez[0]);
  return Math.abs(vol) > 0;
}

/**
 * Strip consecutive/closing duplicate vertices and strictly forward-collinear
 * interior vertices from a flat 2D ring `[x0, y0, x1, y1, ...]`.
 * Rejects any ring with odd length or non-finite f32 coordinates by returning `[]`.
 */
export function sanitizeRing2d(raw: readonly number[]): number[] {
  if (raw.length % 2 !== 0) return [];
  const nIn = raw.length / 2;
  if (nIn < 3) return [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < nIn; i++) {
    const x = raw[i * 2]!, y = raw[i * 2 + 1]!;
    if (!f32Finite(x) || !f32Finite(y)) return [];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1e-6);
  const dupSq = (span * 1e-6) * (span * 1e-6);

  const dedup: number[] = [];
  for (let i = 0; i < nIn; i++) {
    const x = raw[i * 2]!, y = raw[i * 2 + 1]!;
    const len = dedup.length;
    if (len >= 2) {
      const dx = x - dedup[len - 2]!, dy = y - dedup[len - 1]!;
      if (dx * dx + dy * dy <= dupSq) continue;
    }
    dedup.push(x, y);
  }
  while (dedup.length >= 6) {
    const dx = dedup[dedup.length - 2]! - dedup[0]!;
    const dy = dedup[dedup.length - 1]! - dedup[1]!;
    if (dx * dx + dy * dy <= dupSq) dedup.length -= 2;
    else break;
  }
  const m = dedup.length / 2;
  if (m < 3) return [];

  const out: number[] = [];
  for (let i = 0; i < m; i++) {
    const ip = (i + m - 1) % m, inx = (i + 1) % m;
    const ax = dedup[ip * 2]!, ay = dedup[ip * 2 + 1]!;
    const bx = dedup[i * 2]!, by = dedup[i * 2 + 1]!;
    const cx = dedup[inx * 2]!, cy = dedup[inx * 2 + 1]!;
    const e1x = bx - ax, e1y = by - ay, e2x = cx - bx, e2y = cy - by;
    const l1 = Math.hypot(e1x, e1y), l2 = Math.hypot(e2x, e2y);
    const cross = Math.abs(e1x * e2y - e1y * e2x), dot = e1x * e2x + e1y * e2y;
    if (l1 > 0 && l2 > 0 && cross <= 1e-6 * l1 * l2 && dot > 0) continue;
    out.push(bx, by);
  }
  return out.length >= 6 ? out : dedup;
}

/** Twice the signed 2D area of a flat ring evaluated in f64 coordinates. */
export function ringSignedArea2(ring: readonly number[]): number {
  const n = ring.length / 2;
  if (n < 3) return 0;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1;
    area2 += ring[i * 2]! * ring[j * 2 + 1]! - ring[j * 2]! * ring[i * 2 + 1]!;
  }
  return area2;
}

/** Compute 2D bounding box of a flat ring `[x0, y0, ...]`. */
export function ringBounds2d(ring: readonly number[]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    const x = ring[i]!, y = ring[i + 1]!;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

/** Verify a ring has non-sliver area relative to its own bounding-box span (in rebased f32 coords). */
export function hasNonDegenerateRingArea2d(ring: readonly number[], cx = 0, cy = 0): boolean {
  const n = ring.length / 2;
  if (n < 3) return false;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1;
    const xi = Math.fround(ring[i * 2]! - cx), yi = Math.fround(ring[i * 2 + 1]! - cy);
    const xj = Math.fround(ring[j * 2]! - cx), yj = Math.fround(ring[j * 2 + 1]! - cy);
    if (!Number.isFinite(xi) || !Number.isFinite(yi)) return false;
    if (xi < minX) minX = xi; if (xi > maxX) maxX = xi;
    if (yi < minY) minY = yi; if (yi > maxY) maxY = yi;
    area2 += xi * yj - xj * yi;
  }
  const span = Math.max(maxX - minX, maxY - minY);
  return span > 0 && Math.abs(area2) > Math.max(1e-24, span * span * 1e-6);
}

/** Strictly-inside point-in-polygon check (even-odd ray cast; boundary / coincident points return `false`). */
function isPointStrictlyInsideRing2d(px: number, py: number, outer: readonly number[], eps: number): boolean {
  const n = outer.length / 2;
  const epsSq = eps * eps;
  let inside = false;
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1;
    const ax = outer[i * 2]!, ay = outer[i * 2 + 1]!;
    const bx = outer[j * 2]!, by = outer[j * 2 + 1]!;
    const dx = bx - ax, dy = by - ay, lenSq = dx * dx + dy * dy;
    if (lenSq > 0) {
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
      const rx = px - (ax + t * dx), ry = py - (ay + t * dy);
      if (rx * rx + ry * ry <= epsSq) return false;
    }
    if ((ay > py) !== (by > py) && px < ax + ((py - ay) * (bx - ax)) / (by - ay)) inside = !inside;
  }
  return inside;
}

/** Verify every vertex of `hole` lies strictly inside `outer` and `|holeArea| < |outerArea|`. */
export function isHoleStrictlyInsideOuter2d(
  hole: readonly number[], outer: readonly number[], outerBounds: { minX: number; maxX: number; minY: number; maxY: number },
): boolean {
  const span = Math.max(outerBounds.maxX - outerBounds.minX, outerBounds.maxY - outerBounds.minY);
  const eps = Math.max(1e-12, span * 1e-7);
  for (let i = 0; i < hole.length; i += 2) {
    const x = hole[i]!, y = hole[i + 1]!;
    if (x <= outerBounds.minX + eps || x >= outerBounds.maxX - eps || y <= outerBounds.minY + eps || y >= outerBounds.maxY - eps) return false;
    if (!isPointStrictlyInsideRing2d(x, y, outer, eps)) return false;
  }
  return Math.abs(ringSignedArea2(hole)) < Math.abs(ringSignedArea2(outer));
}

/** Fold local 2D origin shift `(cx, cy, 0)` into a 3x4 affine transform in f64. */
export function rebaseAffineTranslation2d(m: Affine3x4, cx: number, cy: number): Affine3x4 {
  return [
    m[0], m[1], m[2], m[3] + m[0] * cx + m[1] * cy,
    m[4], m[5], m[6], m[7] + m[4] * cx + m[5] * cy,
    m[8], m[9], m[10], m[11] + m[8] * cx + m[9] * cy,
  ];
}

/** Ensure a flat 2D ring `[x0, y0, ...]` has CCW (`ccw=true`) or CW (`ccw=false`) orientation in-place. */
export function ensureRingWinding2d(ring: number[], ccw: boolean): number[] {
  const n = ring.length / 2;
  if (n < 3) return ring;
  const area2 = ringSignedArea2(ring);
  if ((ccw && area2 < 0) || (!ccw && area2 > 0)) {
    for (let i = 0; i < Math.floor(n / 2); i++) {
      const k = n - 1 - i;
      const tx = ring[i * 2]!, ty = ring[i * 2 + 1]!;
      ring[i * 2] = ring[k * 2]!; ring[i * 2 + 1] = ring[k * 2 + 1]!;
      ring[k * 2] = tx; ring[k * 2 + 1] = ty;
    }
  }
  return ring;
}
