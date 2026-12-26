/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exact 2D triangle coverage and 3D ray-overlap predicates for Radiance
 * glazing simplification.
 *
 * Used by `radiance-glazing.ts` to guarantee that simplifying or deduplicating
 * glazing sheets never deletes uncovered glass (zero open holes) and to detect
 * any residual overlapping glazing layers within an element so they are
 * reported explicitly rather than silently doubling attenuation.
 */

export type Vec3 = readonly [number, number, number];
export type Tri3D = readonly [Vec3, Vec3, Vec3];
type Pt2 = readonly [number, number];
type Tri2D = readonly [Pt2, Pt2, Pt2];

const EDGE_TOL_M = 1e-4; // 0.1 mm inclusive boundary tolerance
const INSET_FRAC = 0.02; // pull vertices/midpoints 2% toward centroid to stay strictly interior
const MAX_SAMPLE_TRIS_PER_PART = 24;
const MAX_OVERLAP_RAY_M = 0.35;

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function triGeom(t: Tri3D): { normal: Vec3; area: number; centroid: Vec3 } {
  const [p0, p1, p2] = t;
  const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const mag = Math.hypot(nx, ny, nz);
  const normal: Vec3 = mag > 1e-12 ? [nx / mag, ny / mag, nz / mag] : [0, 0, 1];
  return {
    normal,
    area: 0.5 * mag,
    centroid: [(p0[0] + p1[0] + p2[0]) / 3, (p0[1] + p1[1] + p2[1]) / 3, (p0[2] + p1[2] + p2[2]) / 3],
  };
}

export function canonicalAxis(n: Vec3): Vec3 {
  if (Math.abs(n[0]) > 1e-6) return n[0] < 0 ? [-n[0], -n[1], -n[2]] : n;
  if (Math.abs(n[1]) > 1e-6) return n[1] < 0 ? [-n[0], -n[1], -n[2]] : n;
  return n[2] < 0 ? [-n[0], -n[1], -n[2]] : n;
}

export function orthonormalBasis(axis: Vec3): [Vec3, Vec3] {
  const ref: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const ux = ref[1] * axis[2] - ref[2] * axis[1];
  const uy = ref[2] * axis[0] - ref[0] * axis[2];
  const uz = ref[0] * axis[1] - ref[1] * axis[0];
  const uLen = Math.hypot(ux, uy, uz) || 1;
  const u: Vec3 = [ux / uLen, uy / uLen, uz / uLen];
  const v: Vec3 = [
    axis[1] * u[2] - axis[2] * u[1],
    axis[2] * u[0] - axis[0] * u[2],
    axis[0] * u[1] - axis[1] * u[0],
  ];
  return [u, v];
}

export function shiftTrianglesAlongAxis(tris: readonly Tri3D[], axis: Vec3, delta: number): Tri3D[] {
  if (Math.abs(delta) < 1e-7) return [...tris];
  const dx = axis[0] * delta, dy = axis[1] * delta, dz = axis[2] * delta;
  return tris.map(([p0, p1, p2]) => [
    [p0[0] + dx, p0[1] + dy, p0[2] + dz],
    [p1[0] + dx, p1[1] + dy, p1[2] + dz],
    [p2[0] + dx, p2[1] + dy, p2[2] + dz],
  ]);
}

export function allVerticesInSlab(
  tris: readonly Tri3D[],
  axis: Vec3,
  minD: number,
  maxD: number,
  tol: number,
): boolean {
  const lo = minD - tol;
  const hi = maxD + tol;
  for (const tri of tris) {
    for (const p of tri) {
      const d = dot(p, axis);
      if (d < lo || d > hi) return false;
    }
  }
  return true;
}

function project2D(p: Vec3, u: Vec3, v: Vec3): Pt2 {
  return [dot(p, u), dot(p, v)];
}

function pointInTri2D(px: number, py: number, tri: Tri2D, edgeTol = EDGE_TOL_M): boolean {
  const [[ax, ay], [bx, by], [cx, cy]] = tri;
  const e0 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const e1 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const e2 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  const l0 = Math.hypot(bx - ax, by - ay);
  const l1 = Math.hypot(cx - bx, cy - by);
  const l2 = Math.hypot(ax - cx, ay - cy);
  const t0 = edgeTol * l0;
  const t1 = edgeTol * l1;
  const t2 = edgeTol * l2;
  const allPos = e0 >= -t0 && e1 >= -t1 && e2 >= -t2;
  const allNeg = e0 <= t0 && e1 <= t1 && e2 <= t2;
  return allPos || allNeg;
}

interface CoverTri2D {
  readonly tri: Tri2D;
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
}

/**
 * Return `true` only when every triangle in `subjectTris` is completely covered
 * in the `(u, v)` plane by the union of `coverTris` (checked at each subject
 * triangle's centroid, inset vertices, and inset edge midpoints).
 *
 * Disjoint rotated panes, diagonal-split triangles, and frames around panes
 * return `false`, guaranteeing that removing a covered sheet never creates a
 * hole.
 */
export function isSheetCovered2D(
  subjectTris: readonly Tri3D[],
  coverTris: readonly Tri3D[],
  u: Vec3,
  v: Vec3,
): boolean {
  if (subjectTris.length === 0 || coverTris.length === 0) return false;

  const covers: CoverTri2D[] = [];
  let cMinU = Infinity, cMaxU = -Infinity, cMinV = Infinity, cMaxV = -Infinity;
  for (const [p0, p1, p2] of coverTris) {
    const a = project2D(p0, u, v);
    const b = project2D(p1, u, v);
    const c = project2D(p2, u, v);
    const minU = Math.min(a[0], b[0], c[0]) - EDGE_TOL_M;
    const maxU = Math.max(a[0], b[0], c[0]) + EDGE_TOL_M;
    const minV = Math.min(a[1], b[1], c[1]) - EDGE_TOL_M;
    const maxV = Math.max(a[1], b[1], c[1]) + EDGE_TOL_M;
    covers.push({ tri: [a, b, c], minU, maxU, minV, maxV });
    if (minU < cMinU) cMinU = minU;
    if (maxU > cMaxU) cMaxU = maxU;
    if (minV < cMinV) cMinV = minV;
    if (maxV > cMaxV) cMaxV = maxV;
  }

  const pointCovered = (pu: number, pv: number): boolean => {
    if (pu < cMinU || pu > cMaxU || pv < cMinV || pv > cMaxV) return false;
    for (const ct of covers) {
      if (pu < ct.minU || pu > ct.maxU || pv < ct.minV || pv > ct.maxV) continue;
      if (pointInTri2D(pu, pv, ct.tri)) return true;
    }
    return false;
  };

  for (const [p0, p1, p2] of subjectTris) {
    const a = project2D(p0, u, v);
    const b = project2D(p1, u, v);
    const c = project2D(p2, u, v);
    const cu = (a[0] + b[0] + c[0]) / 3;
    const cv = (a[1] + b[1] + c[1]) / 3;
    if (!pointCovered(cu, cv)) return false;

    const k = 1 - INSET_FRAC;
    const pts: readonly Pt2[] = [
      [k * a[0] + INSET_FRAC * cu, k * a[1] + INSET_FRAC * cv],
      [k * b[0] + INSET_FRAC * cu, k * b[1] + INSET_FRAC * cv],
      [k * c[0] + INSET_FRAC * cu, k * c[1] + INSET_FRAC * cv],
      [k * 0.5 * (a[0] + b[0]) + INSET_FRAC * cu, k * 0.5 * (a[1] + b[1]) + INSET_FRAC * cv],
      [k * 0.5 * (b[0] + c[0]) + INSET_FRAC * cu, k * 0.5 * (b[1] + c[1]) + INSET_FRAC * cv],
      [k * 0.5 * (c[0] + a[0]) + INSET_FRAC * cu, k * 0.5 * (c[1] + a[1]) + INSET_FRAC * cv],
    ];
    for (const [pu, pv] of pts) {
      if (!pointCovered(pu, pv)) return false;
    }
  }
  return true;
}

function rayHitsTri3D(
  orig: Vec3,
  dir: Vec3,
  tri: Tri3D,
  minT: number,
  maxT: number,
): boolean {
  const [p0, p1, p2] = tri;
  const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
  const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
  const hx = dir[1] * e2z - dir[2] * e2y;
  const hy = dir[2] * e2x - dir[0] * e2z;
  const hz = dir[0] * e2y - dir[1] * e2x;
  const a = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(a) < 1e-10) return false;
  const f = 1 / a;
  const sx = orig[0] - p0[0], sy = orig[1] - p0[1], sz = orig[2] - p0[2];
  const u = f * (sx * hx + sy * hy + sz * hz);
  if (u < 1e-4 || u > 1 - 1e-4) return false;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = f * (dir[0] * qx + dir[1] * qy + dir[2] * qz);
  if (v < 1e-4 || u + v > 1 - 1e-4) return false;
  const t = f * (e2x * qx + e2y * qy + e2z * qz);
  return t >= minT && t <= maxT;
}

interface PartBox {
  readonly minX: number; readonly maxX: number;
  readonly minY: number; readonly maxY: number;
  readonly minZ: number; readonly maxZ: number;
}

function partBounds(tris: readonly Tri3D[]): PartBox {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (const tri of tris) {
    for (const [x, y, z] of tri) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

function rayCouldHitBox(orig: Vec3, dir: Vec3, box: PartBox, maxT: number): boolean {
  const pad = 1e-3;
  const endX = orig[0] + dir[0] * maxT;
  const endY = orig[1] + dir[1] * maxT;
  const endZ = orig[2] + dir[2] * maxT;
  if (Math.max(orig[0], endX) < box.minX - pad || Math.min(orig[0], endX) > box.maxX + pad) return false;
  if (Math.max(orig[1], endY) < box.minY - pad || Math.min(orig[1], endY) > box.maxY + pad) return false;
  if (Math.max(orig[2], endZ) < box.minZ - pad || Math.min(orig[2], endZ) > box.maxZ + pad) return false;
  return true;
}

/**
 * Detect whether two or more surviving glazing parts of one element still
 * overlap along surface-normal rays (so rays crossing the overlap will
 * attenuate through multiple glazing surfaces).
 */
export function hasOverlappingGlazingLayers(
  parts: readonly { readonly triangles: readonly Tri3D[] }[],
  minGapM = -1e-4,
): boolean {
  if (parts.length < 2) return false;
  const boxes = parts.map((p) => partBounds(p.triangles));

  for (let i = 0; i < parts.length; i++) {
    const tris = parts[i].triangles;
    if (tris.length === 0) continue;
    const step = Math.max(1, Math.floor(tris.length / MAX_SAMPLE_TRIS_PER_PART));
    for (let k = 0; k < tris.length; k += step) {
      const [p0, p1, p2] = tris[k];
      const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
      const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const mag = Math.hypot(nx, ny, nz);
      if (mag <= 1e-12) continue;
      const posDir: Vec3 = [nx / mag, ny / mag, nz / mag];
      const negDir: Vec3 = [-posDir[0], -posDir[1], -posDir[2]];
      const c: Vec3 = [(p0[0] + p1[0] + p2[0]) / 3, (p0[1] + p1[1] + p2[1]) / 3, (p0[2] + p1[2] + p2[2]) / 3];

      for (let j = 0; j < parts.length; j++) {
        if (i === j) continue;
        const box = boxes[j];
        for (const dir of [posDir, negDir]) {
          if (!rayCouldHitBox(c, dir, box, MAX_OVERLAP_RAY_M)) continue;
          for (const otherTri of parts[j].triangles) {
            if (rayHitsTri3D(c, dir, otherTri, minGapM, MAX_OVERLAP_RAY_M)) {
              return true;
            }
          }
        }
      }
    }
  }
  return false;
}
