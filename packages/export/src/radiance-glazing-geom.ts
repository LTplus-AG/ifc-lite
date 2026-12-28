/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exact 2D triangle-clipping coverage (within 0.1 mm edge tolerance) and
 * sampled 3D ray-overlap detection for Radiance glazing simplification.
 *
 * Used by `radiance-glazing.ts` to verify that simplifying or deduplicating
 * glazing sheets leaves no uncovered glass openings (including cutouts inside
 * a kept sheet) and to detect residual overlapping glazing layers within an
 * element so they are reported explicitly.
 */

export type Vec3 = readonly [number, number, number];
export type Tri3D = readonly [Vec3, Vec3, Vec3];
type Pt2 = readonly [number, number];
type Poly2D = readonly Pt2[];

const EDGE_TOL_M = 1e-4; // 0.1 mm inclusive boundary tolerance
const UNCOVERED_AREA_TOL_M2 = 1e-6; // 1 mm² residual sliver tolerance
const MAX_CLIP_POLYS = 512;
const MAX_SAMPLE_TRIS_PER_PART = 24;
const MAX_OVERLAP_RAY_M = 0.35;
const SELF_OVERLAP_MIN_GAP_M = 1e-3;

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

export function axisExtent(tris: readonly Tri3D[], axis: Vec3): [number, number] {
  let minD = Infinity;
  let maxD = -Infinity;
  for (const tri of tris) {
    for (const p of tri) {
      const d = dot(p, axis);
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
  }
  return [minD, maxD];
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

function polyArea2D(poly: Poly2D): number {
  let sum = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    sum += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }
  return 0.5 * Math.abs(sum);
}

function polyBounds2D(poly: Poly2D): { minU: number; maxU: number; minV: number; maxV: number } {
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const [u, v] of poly) {
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  return { minU, maxU, minV, maxV };
}

function clipConvexHalfPlane(
  poly: Poly2D,
  ax: number,
  ay: number,
  dx: number,
  dy: number,
  invLen: number,
  edgeTol: number,
  keepSign: 1 | -1,
): Pt2[] {
  const out: Pt2[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const curr = poly[i];
    const next = poly[(i + 1) % n];
    const dc = keepSign * (((dx * (curr[1] - ay) - dy * (curr[0] - ax)) * invLen) + edgeTol);
    const dn = keepSign * (((dx * (next[1] - ay) - dy * (next[0] - ax)) * invLen) + edgeTol);
    const cIn = dc >= 0;
    const nIn = dn >= 0;
    if (cIn) out.push(curr);
    if (cIn !== nIn) {
      const denom = dc - dn;
      const t = Math.abs(denom) > 1e-15 ? dc / denom : 0;
      const ix = curr[0] + t * (next[0] - curr[0]);
      const iy = curr[1] + t * (next[1] - curr[1]);
      const prev = out[out.length - 1];
      if (!prev || Math.hypot(ix - prev[0], iy - prev[1]) > 1e-12) {
        out.push([ix, iy]);
      }
    }
  }
  if (out.length >= 2) {
    const first = out[0], last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-12) out.pop();
  }
  return out.length >= 3 ? out : [];
}

interface CoverTriEdge {
  readonly ax: number;
  readonly ay: number;
  readonly dx: number;
  readonly dy: number;
  readonly invLen: number;
}

interface CoverTri2D {
  readonly edges: readonly [CoverTriEdge, CoverTriEdge, CoverTriEdge];
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
}

function makeEdge(a: Pt2, b: Pt2): CoverTriEdge {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  return { ax: a[0], ay: a[1], dx, dy, invLen: len > 1e-12 ? 1 / len : 0 };
}

function subtractCoverTri(poly: Poly2D, cover: CoverTri2D, out: Poly2D[]): void {
  const b = polyBounds2D(poly);
  if (b.maxU < cover.minU || b.minU > cover.maxU || b.maxV < cover.minV || b.minV > cover.maxV) {
    out.push(poly);
    return;
  }
  // Check whether `poly` genuinely intersects the expanded cover triangle before splitting.
  let overlap: Poly2D = poly;
  for (const e of cover.edges) {
    overlap = clipConvexHalfPlane(overlap, e.ax, e.ay, e.dx, e.dy, e.invLen, EDGE_TOL_M, 1);
    if (overlap.length < 3) {
      out.push(poly);
      return;
    }
  }
  if (polyArea2D(overlap) <= 1e-10) {
    out.push(poly);
    return;
  }
  let inside: Poly2D = poly;
  for (const e of cover.edges) {
    const outside = clipConvexHalfPlane(inside, e.ax, e.ay, e.dx, e.dy, e.invLen, EDGE_TOL_M, -1);
    if (outside.length >= 3 && polyArea2D(outside) > 1e-10) out.push(outside);
    inside = clipConvexHalfPlane(inside, e.ax, e.ay, e.dx, e.dy, e.invLen, EDGE_TOL_M, 1);
    if (inside.length < 3) break;
  }
}

/**
 * Return `true` only when every triangle in `subjectTris` is completely covered
 * in the `(u, v)` plane by the union of `coverTris` (exact 2D convex polygon
 * subtraction with a 0.1 mm edge tolerance, counting overlapping cover triangles
 * only once). Any cutout/opening, disjoint rotated pane, diagonal triangle, or
 * frame/pane mismatch leaves uncovered area > 1 mm² and returns `false`.
 */
export function isSheetCovered2D(
  subjectTris: readonly Tri3D[],
  coverTris: readonly Tri3D[],
  u: Vec3,
  v: Vec3,
): boolean {
  if (subjectTris.length === 0 || coverTris.length === 0) return false;

  const covers: CoverTri2D[] = [];
  for (const [p0, p1, p2] of coverTris) {
    const a = project2D(p0, u, v);
    let b = project2D(p1, u, v);
    let c = project2D(p2, u, v);
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(cross) <= 1e-10) continue;
    if (cross < 0) {
      const tmp = b;
      b = c;
      c = tmp;
    }
    covers.push({
      edges: [makeEdge(a, b), makeEdge(b, c), makeEdge(c, a)],
      minU: Math.min(a[0], b[0], c[0]) - EDGE_TOL_M,
      maxU: Math.max(a[0], b[0], c[0]) + EDGE_TOL_M,
      minV: Math.min(a[1], b[1], c[1]) - EDGE_TOL_M,
      maxV: Math.max(a[1], b[1], c[1]) + EDGE_TOL_M,
    });
  }
  if (covers.length === 0) return false;

  let uncoveredArea = 0;
  for (const [p0, p1, p2] of subjectTris) {
    const tri: Poly2D = [project2D(p0, u, v), project2D(p1, u, v), project2D(p2, u, v)];
    if (polyArea2D(tri) <= 1e-10) continue;
    let rem: Poly2D[] = [tri];
    for (const ct of covers) {
      const nextRem: Poly2D[] = [];
      for (const poly of rem) subtractCoverTri(poly, ct, nextRem);
      rem = nextRem;
      if (rem.length === 0) break;
      if (rem.length > MAX_CLIP_POLYS) return false;
    }
    for (const poly of rem) uncoveredArea += polyArea2D(poly);
    if (uncoveredArea > UNCOVERED_AREA_TOL_M2) return false;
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
 * Detect whether surviving glazing parts of one element still overlap along
 * sampled surface-normal rays (centroid + 3 inset-corner origins per sampled
 * triangle), either across distinct parts or across non-coplanar faces of a
 * single unclosed glazing part.
 */
export function hasOverlappingGlazingLayers(
  parts: readonly { readonly triangles: readonly Tri3D[]; readonly checkSelfOverlap?: boolean }[],
  minGapM = -1e-4,
): boolean {
  if (parts.length === 0) return false;
  const boxes = parts.map((p) => partBounds(p.triangles));

  for (let i = 0; i < parts.length; i++) {
    const tris = parts[i].triangles;
    if (tris.length === 0) continue;
    const checkSelf = parts[i].checkSelfOverlap === true;
    if (parts.length < 2 && !checkSelf) continue;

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
      const cx = (p0[0] + p1[0] + p2[0]) / 3;
      const cy = (p0[1] + p1[1] + p2[1]) / 3;
      const cz = (p0[2] + p1[2] + p2[2]) / 3;
      const origins: readonly Vec3[] = [
        [cx, cy, cz],
        [0.8 * p0[0] + 0.2 * cx, 0.8 * p0[1] + 0.2 * cy, 0.8 * p0[2] + 0.2 * cz],
        [0.8 * p1[0] + 0.2 * cx, 0.8 * p1[1] + 0.2 * cy, 0.8 * p1[2] + 0.2 * cz],
        [0.8 * p2[0] + 0.2 * cx, 0.8 * p2[1] + 0.2 * cy, 0.8 * p2[2] + 0.2 * cz],
      ];

      for (let j = 0; j < parts.length; j++) {
        if (i === j && !checkSelf) continue;
        const box = boxes[j];
        const minT = i === j ? SELF_OVERLAP_MIN_GAP_M : minGapM;
        for (const orig of origins) {
          for (const dir of [posDir, negDir]) {
            if (!rayCouldHitBox(orig, dir, box, MAX_OVERLAP_RAY_M)) continue;
            for (let m = 0; m < parts[j].triangles.length; m++) {
              if (i === j && m === k) continue;
              if (rayHitsTri3D(orig, dir, parts[j].triangles[m], minT, MAX_OVERLAP_RAY_M)) {
                return true;
              }
            }
          }
        }
      }
    }
  }
  return false;
}
