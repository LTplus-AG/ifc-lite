/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The float32 noise of a cut segment's 2D end points, as the coordinate magnitude it is `2⁻²²` of: the value
 * `SectionCutter` stores in `CutSegment.localMaxCoord` and the polygon builder sizes its weld tolerance from.
 */

import type { SectionPlaneConfig, Vec3 } from './types.js';
import { getAxisNormal, getProjectionAxes } from './math.js';

/** `sum |dir_i * p_i|` over vertex `index`'s stored (LOCAL) coordinates: the magnitude behind `dot(p, dir)`'s noise. */
export function along(positions: Float32Array, index: number, dir: Vec3): number {
  const b = index * 3;
  return Math.abs(dir.x * positions[b]) + Math.abs(dir.y * positions[b + 1]) + Math.abs(dir.z * positions[b + 2]);
}

function dot(positions: Float32Array, a: number, b: number, dir: Vec3): number {
  const pa = a * 3;
  const pb = b * 3;
  return (positions[pb] - positions[pa]) * dir.x + (positions[pb + 1] - positions[pa + 1]) * dir.y
    + (positions[pb + 2] - positions[pa + 2]) * dir.z;
}

/**
 * The coordinate magnitude whose `2⁻²²` bounds the noise of the 2D points where triangle (i0, i1, i2) crosses the
 * plane. A 2D point reads the two in-plane directions of the vertices it
 * lies between, plus the distance along the normal through where on the edge it falls: that part is the normal's noise
 * scaled by how far the edge moves in the plane per unit of distance. A coordinate the drawing does not read adds
 * nothing: sized off the largest coordinate, a 5 cm slab stored at x = 500000 got a 0.12 m weld tolerance on a
 * section along x, whose 2D points read only y and z, and its outline collapsed.
 *
 * Measured on the LOCAL (pre-origin) values as stored (#2622), and never more than `localMaxCoord`, the largest of
 * them, which the tolerance was sized from before.
 */
export function cutPointNoiseCoord(
  positions: Float32Array, i0: number, i1: number, i2: number,
  config: SectionPlaneConfig, localMaxCoord: number,
  intersection: { interpolatedEdges: number },
): number {
  let normal: Vec3;
  let u: Vec3;
  let v: Vec3;
  if (config.customPlane) {
    ({ normal, tangent: u, bitangent: v } = config.customPlane);
  } else {
    const axes = getProjectionAxes(config.axis);
    normal = getAxisNormal(config.axis, false);
    u = getAxisNormal(axes.u, false);
    v = getAxisNormal(axes.v, false);
  }
  const inPlane = (i: number): number => Math.max(along(positions, i, u), along(positions, i, v));
  let m = Math.max(inPlane(i0), inPlane(i1), inPlane(i2));
  // Only interpolated endpoints inherit normal-direction noise. Snapping to a
  // vertex within its plane tolerance reads just that vertex's projection.
  const edge = (a: number, b: number): void => {
    const slope = Math.max(Math.abs(dot(positions, a, b, u)), Math.abs(dot(positions, a, b, v))) / Math.abs(dot(positions, a, b, normal));
    const alongNormal = Math.max(along(positions, a, normal), along(positions, b, normal));
    m = Math.max(m, Math.max(inPlane(a), inPlane(b)) + slope * alongNormal);
  };
  if (intersection.interpolatedEdges & 1) edge(i0, i1);
  if (intersection.interpolatedEdges & 2) edge(i1, i2);
  if (intersection.interpolatedEdges & 4) edge(i2, i0);
  return Math.min(m, localMaxCoord);
}
