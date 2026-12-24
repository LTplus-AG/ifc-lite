/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export type InstanceLinear = readonly [number, number, number, number, number, number, number, number, number];

/**
 * The matrix that turns the normals of a repeated part, from the linear part of its transform (both column-major).
 *
 * Points and normals share a matrix only while it turns, moves or scales evenly. An alignment between coordinate
 * systems can scale plan and height differently; a sloped face then keeps its true direction only under the inverse
 * transpose (#14909). This is that matrix without its division: the cross products of the columns, with the sign of
 * the determinant, so that a mirrored part keeps its outside. Normalize the result. `vs_instanced` does the same.
 */
export function instanceNormalMatrix(linear: InstanceLinear): InstanceLinear {
  const [ax, ay, az, bx, by, bz, cx, cy, cz] = linear;
  const ux = by * cz - bz * cy, uy = bz * cx - bx * cz, uz = bx * cy - by * cx;
  const s = ax * ux + ay * uy + az * uz < 0 ? -1 : 1;
  return [
    s * ux, s * uy, s * uz,
    s * (cy * az - cz * ay), s * (cz * ax - cx * az), s * (cx * ay - cy * ax),
    s * (ay * bz - az * by), s * (az * bx - ax * bz), s * (ax * by - ay * bx),
  ];
}
