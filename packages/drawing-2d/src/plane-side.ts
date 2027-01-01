/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which side of the section plane a vertex is on, and where a triangle crosses the plane.
 *
 * A vertex within the plane tolerance of the plane counts on the side the drawing does NOT look at: the cut is
 * taken a hair beyond the plane, on the viewed side. Every vertex then lands on exactly one side, so a face lying
 * on the plane is never cut twice, once from each side. Counting such a vertex as on the plane instead let the
 * triangles on both sides of an opening's jamb each draw their edge along the jamb, and the cut became the union of
 * the solid on one side and the opening on the other.
 *
 * A face on the plane with its solid on the viewed side (the outer face of a building on an elevation drawn at the
 * model's extent) is still cut. One with its solid on the far side is not: it is beyond the cut.
 */

import type { SectionPlaneConfig, Vec3 } from './types.js';
import { vec3Lerp } from './math.js';

/**
 * The least plane tolerance, 10 µm, in the frame `MeshData.positions` are in: metres (the geometry kernel scales
 * file units to metres before it emits a mesh) relative to the mesh's `origin`. A flat face the kernel builds at a
 * given height does not keep every vertex on it: points it adds inside the face can stray a few µm from it. With a
 * tighter tolerance, a plan a hair under a sill put the sill's corners beyond the cut and its inner points on the
 * viewed side, so the one flat face was cut along the diagonals of its triangles and the plan drew a hole through
 * the wall. 10 µm is 0.1 µm on paper at 1:100.
 */
const PLANE_EPSILON = 1e-5;
const TWO_POW_NEG_22 = 2 ** -22;

/** `+1` when the drawing looks along the plane normal (a flipped cut), `-1` when it looks against it. */
export function viewedSide(plane: Pick<SectionPlaneConfig, 'flipped'>): 1 | -1 {
  return plane.flipped ? 1 : -1;
}

/**
 * The plane tolerance of a vertex at stored (LOCAL, pre-origin) coordinates `(px, py, pz)` against a plane of unit
 * normal `(nx, ny, nz)`: `PLANE_EPSILON`, floored to the float32 rounding noise of the vertex's signed distance. That
 * distance reads each coordinate weighted by its normal component, so its noise is
 * `(|nx * px| + |ny * py| + |nz * pz|) * 2^-22`: on an axis plane, the noise of the one coordinate along the normal. A
 * coordinate the plane does not read adds none; sized off the largest coordinate, a box stored at x = 500000 got a
 * 0.12 m tolerance against a plan, every vertex fell within it, and the plan cut nothing. The noise is measured on the
 * LOCAL (pre-origin) values as stored, never the world-lifted ones, so a small element far from the model origin keeps
 * a tight tolerance (#2622). It depends on the vertex and the plane alone, so every triangle that shares the vertex
 * puts it on the same side of the plane.
 */
export function vertexPlaneEpsilon(
  px: number, py: number, pz: number,
  nx: number, ny: number, nz: number,
): number {
  return Math.max(
    PLANE_EPSILON,
    (Math.abs(nx * px) + Math.abs(ny * py) + Math.abs(nz * pz)) * TWO_POW_NEG_22,
  );
}

/**
 * The segment where a triangle crosses the plane, or `null`. `d0..d2` are the vertices' signed distances, `e0..e2`
 * their plane tolerances and `viewed` the sign of the side the drawing looks at. A vertex is on the viewed side when
 * its distance is beyond its tolerance on that side, and on the far side otherwise; the segment joins the two edges
 * that change side. Where the far-side vertex of such an edge lies within its tolerance of the plane, the cut passes
 * through that vertex. `reversed`: whether `p0`-`p1` runs against the triangle's winding (see `CutSegment.reversed`).
 */
export function intersectTrianglePlane(
  v0: Vec3, v1: Vec3, v2: Vec3,
  d0: number, d1: number, d2: number,
  e0: number, e1: number, e2: number,
  viewed: 1 | -1,
): { p0: Vec3; p1: Vec3; interpolatedEdges: number; reversed: boolean } | null {
  const s0 = d0 * viewed > e0;
  const s1 = d1 * viewed > e1;
  const s2 = d2 * viewed > e2;
  if (s0 === s1 && s1 === s2) return null;
  const points: Vec3[] = [];
  let interpolatedEdges = 0;
  const edge = (bit: number, a: Vec3, b: Vec3, da: number, db: number, ea: number, eb: number, sa: boolean, sb: boolean): void => {
    if (sa === sb) return;
    const [far, dFar, eFar] = sa ? [b, db, eb] : [a, da, ea];
    if (Math.abs(dFar) <= eFar) {
      points.push(far);
    } else {
      interpolatedEdges |= bit;
      points.push(vec3Lerp(a, b, da / (da - db)));
    }
  };
  edge(1, v0, v1, d0, d1, e0, e1, s0, s1);
  edge(2, v1, v2, d1, d2, e1, e2, s1, s2);
  edge(4, v2, v0, d2, d0, e2, e0, s2, s0);
  return { p0: points[0], p1: points[1], interpolatedEdges, reversed: s0 };
}
