/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared affine packing (with double-single translation), analytical AABB, and 2D ring sanitization helpers. */

import type { Affine3x4 } from './types.js';

export function transformAabb(
  m: Affine3x4,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
): [[number, number, number], [number, number, number]] {
  let bx0 = Infinity, by0 = Infinity, bz0 = Infinity;
  let bx1 = -Infinity, by1 = -Infinity, bz1 = -Infinity;
  for (let c = 0; c < 8; c++) {
    const x = (c & 1) ? maxX : minX;
    const y = (c & 2) ? maxY : minY;
    const z = (c & 4) ? maxZ : minZ;
    const wx = m[0] * x + m[1] * y + m[2] * z + m[3];
    const wy = m[4] * x + m[5] * y + m[6] * z + m[7];
    const wz = m[8] * x + m[9] * y + m[10] * z + m[11];
    if (wx < bx0) bx0 = wx; if (wx > bx1) bx1 = wx;
    if (wy < by0) by0 = wy; if (wy > by1) by1 = wy;
    if (wz < bz0) bz0 = wz; if (wz > bz1) bz1 = wz;
  }
  return [[bx0, by0, bz0], [bx1, by1, bz1]];
}

/**
 * Write 3x4 affine matrix (12 floats) plus compensated double-single translation
 * residuals `(txLo, tyLo, tzLo, 0)` at `wordOff + 12..15` (16 floats total).
 * Preserves exact f64-to-f32 rounding at building/georef coordinates.
 */
export function writeAffine(f: Float32Array, wordOff: number, m: Affine3x4): void {
  for (let i = 0; i < 12; i++) f[wordOff + i] = m[i]!;
  const txHi = Math.fround(m[3]);
  const tyHi = Math.fround(m[7]);
  const tzHi = Math.fround(m[11]);
  f[wordOff + 12] = m[3] - txHi;
  f[wordOff + 13] = m[7] - tyHi;
  f[wordOff + 14] = m[11] - tzHi;
  f[wordOff + 15] = 0;
}

/**
 * Strip consecutive/closing duplicate vertices and strictly forward-collinear
 * interior vertices from a flat 2D ring `[x0, y0, x1, y1, ...]`.
 * Eliminates degenerate zero-area cap triangles and collinear side/cap T-junctions
 * while leaving geometry, bbox, and volume bit-identical.
 */
export function sanitizeRing2d(raw: readonly number[]): number[] {
  const nIn = Math.floor(raw.length / 2);
  if (nIn < 3) return [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < nIn; i++) {
    const x = raw[i * 2]!, y = raw[i * 2 + 1]!;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1e-6);
  const dupSq = (span * 1e-6) * (span * 1e-6);

  // Pass 1: strip consecutive & closing duplicates.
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
    if (dx * dx + dy * dy <= dupSq) {
      dedup.length -= 2;
    } else {
      break;
    }
  }
  const m = dedup.length / 2;
  if (m < 3) return [];

  // Pass 2: strip strictly forward-collinear interior vertices (keep 180-deg spikes/corners).
  const out: number[] = [];
  for (let i = 0; i < m; i++) {
    const ip = (i + m - 1) % m;
    const inx = (i + 1) % m;
    const ax = dedup[ip * 2]!, ay = dedup[ip * 2 + 1]!;
    const bx = dedup[i * 2]!, by = dedup[i * 2 + 1]!;
    const cx = dedup[inx * 2]!, cy = dedup[inx * 2 + 1]!;
    const e1x = bx - ax, e1y = by - ay;
    const e2x = cx - bx, e2y = cy - by;
    const l1 = Math.hypot(e1x, e1y);
    const l2 = Math.hypot(e2x, e2y);
    const cross = Math.abs(e1x * e2y - e1y * e2x);
    const dot = e1x * e2x + e1y * e2y;
    if (l1 > 0 && l2 > 0 && cross <= 1e-6 * l1 * l2 && dot > 0) continue;
    out.push(bx, by);
  }
  return out.length >= 6 ? out : dedup;
}

/** Ensure a flat 2D ring `[x0, y0, ...]` has CCW (`ccw=true`) or CW (`ccw=false`) orientation in-place. */
export function ensureRingWinding2d(ring: number[], ccw: boolean): number[] {
  const n = ring.length / 2;
  if (n < 3) return ring;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1;
    area2 += ring[i * 2]! * ring[j * 2 + 1]! - ring[j * 2]! * ring[i * 2 + 1]!;
  }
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
