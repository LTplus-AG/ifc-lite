/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { cross, norm, sub, type Point3 } from './angle-vec';

/** Perpendicular distance from `p` to the infinite line through `a` and `b`. */
function distanceToLine(p: Point3, a: Point3, b: Point3): number {
  const dir = sub(b, a);
  const len = norm(dir);
  if (!(len > 0)) return norm(sub(p, a));
  return norm(cross(sub(p, a), dir)) / len;
}

/**
 * Sagitta of a point sequence: the largest perpendicular deviation of any
 * point from the chord line through the two points FARTHEST apart in the
 * set. Farthest-apart rather than first/last, so the reading does not depend
 * on the order the user happened to click in.
 */
export function sagitta(points: readonly Point3[]): { value: number; a: Point3; b: Point3 } {
  let a = points[0];
  let b = points[0];
  let maxSpan = 0;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const d = norm(sub(points[j], points[i]));
      if (d > maxSpan) {
        maxSpan = d;
        a = points[i];
        b = points[j];
      }
    }
  }
  let maxSagitta = 0;
  for (const p of points) {
    const d = distanceToLine(p, a, b);
    if (d > maxSagitta) maxSagitta = d;
  }
  return { value: maxSagitta, a, b };
}

/**
 * Canonical (lexicographic x, then y, then z) ordering of a pick set.
 *
 * Every number this module reports is a property of the SET of picked points,
 * never of the sequence the user clicked them in - see the module doc's
 * "Why the pick order must not reach the arithmetic". Sorting once, here, is
 * what makes that literally true rather than true-up-to-rounding: floating
 * point addition is not associative, so a centroid, a covariance sum or a
 * Kasa moment accumulated in click order differs in its last bits from the
 * same sum accumulated in another order. Feeding every downstream loop one
 * order derived from the point set alone makes the whole fit bit-identical
 * under permutation, which is a property a test can assert exactly.
 *
 * The order itself carries no meaning - it is not "along the arc" and is not
 * used as one. Two exactly coincident picks compare equal and sum
 * identically either way, so ties need no further tie-break.
 */
export function canonicalOrder(points: readonly Point3[]): Point3[] {
  return [...points].sort((p, q) => p.x - q.x || p.y - q.y || p.z - q.z);
}

/**
 * In-place Jacobi rotation zeroing the `(p, q)` off-diagonal of the symmetric
 * 3x3 `a`, accumulating the same rotation into the eigenvector matrix `v`.
 */
function jacobiRotate(a: number[][], v: number[][], p: number, q: number): void {
  const apq = a[p][q];
  if (apq === 0) return;
  const theta = (a[q][q] - a[p][p]) / (2 * apq);
  const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
  const c = 1 / Math.sqrt(t * t + 1);
  const s = t * c;
  for (let k = 0; k < 3; k++) {
    const akp = a[k][p];
    const akq = a[k][q];
    a[k][p] = c * akp - s * akq;
    a[k][q] = s * akp + c * akq;
  }
  for (let k = 0; k < 3; k++) {
    const apk = a[p][k];
    const aqk = a[q][k];
    a[p][k] = c * apk - s * aqk;
    a[q][k] = s * apk + c * aqk;
  }
  for (let k = 0; k < 3; k++) {
    const vkp = v[k][p];
    const vkq = v[k][q];
    v[k][p] = c * vkp - s * vkq;
    v[k][q] = s * vkp + c * vkq;
  }
}

/**
 * Best-fit plane normal for a near-planar point set: the eigenvector of the
 * smallest eigenvalue of the picks' covariance matrix about their centroid,
 * i.e. the direction of least spread. That IS the total-least-squares plane -
 * the one minimising the sum of squared perpendicular distances from the
 * picks - and it is a function of the point SET: covariance is a sum of
 * per-point outer products, so no term of it refers to a point's neighbour,
 * its index, or the sequence it arrived in.
 *
 * This replaces a Newell sum over consecutive picks, which read the pick
 * order and could not do otherwise. Newell computes the area vector of the
 * POLYGON through the points in the order given; on a pick sequence that
 * traces a self-intersecting path the lobes have opposing winding and their
 * area vectors cancel, collapsing the sum toward zero and leaving
 * out-of-plane noise as the surviving direction. Four picks clicked
 * A, B, D, C - three along an arc, then back to fill the gap - is enough to
 * do it, and neither half of the gate above can see it happen: the sagitta
 * is measured on the raw 3D picks and never consults the plane, while the
 * residual is near zero precisely BECAUSE the points really do sit on the
 * huge circle a collapsed basis fits them with. Exactly coplanar picks make
 * the same sum cancel to exactly zero, which refused a perfect circle as
 * "not circular (straight)".
 *
 * The eigenvector's SIGN is arbitrary (a plane has two unit normals, and the
 * fit is invariant under the handedness flip that swapping them causes), so
 * it is pinned to a canonical choice here rather than left to the solver.
 *
 * `null` when the picks have no spread at all to fit a plane to; a collinear
 * run is already refused by the sagitta check before this is reached.
 */
export function planeNormal(points: readonly Point3[], centroid: Point3): Point3 | null {
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const p of points) {
    const d = sub(p, centroid);
    xx += d.x * d.x;
    xy += d.x * d.y;
    xz += d.x * d.z;
    yy += d.y * d.y;
    yz += d.y * d.z;
    zz += d.z * d.z;
  }
  const trace = xx + yy + zz;
  if (!Number.isFinite(trace) || !(trace > 0)) return null;

  const a = [
    [xx, xy, xz],
    [xy, yy, yz],
    [xz, yz, zz],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  // Cyclic Jacobi. A symmetric 3x3 has only three off-diagonals, so a handful
  // of sweeps drives them to rounding noise; the bound is a guard against a
  // pathological input spinning forever, not an expected iteration count.
  for (let sweep = 0; sweep < 24; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (!(off > trace * Number.EPSILON)) break;
    jacobiRotate(a, v, 0, 1);
    jacobiRotate(a, v, 0, 2);
    jacobiRotate(a, v, 1, 2);
  }

  let min = 0;
  if (a[1][1] < a[min][min]) min = 1;
  if (a[2][2] < a[min][min]) min = 2;
  const n = Math.hypot(v[0][min], v[1][min], v[2][min]);
  if (!(n > 0) || !Number.isFinite(n)) return null;
  let normal = { x: v[0][min] / n, y: v[1][min] / n, z: v[2][min] / n };

  // Canonical sign: the largest-magnitude component is made positive, with
  // x before y before z when magnitudes tie. Which component wins a tie does
  // not matter - the fit is invariant under the flip either way - only that
  // the same point set always gets the same answer.
  const ax = Math.abs(normal.x), ay = Math.abs(normal.y), az = Math.abs(normal.z);
  const lead = ax >= ay && ax >= az ? normal.x : ay >= az ? normal.y : normal.z;
  if (lead < 0) normal = { x: -normal.x, y: -normal.y, z: -normal.z };
  return normal;
}
