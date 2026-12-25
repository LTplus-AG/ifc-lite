/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a linear map does to normals and to the order of triangles: the one
 * implementation for every place that turns shared geometry into the copy one
 * occurrence shows (scene copies, the photoreal view, the GLB reader).
 *
 * Positions go through the map itself. Normals do not: a face stretched
 * unevenly turns the other way, so they go through the inverse transpose. A
 * mirroring map also turns every triangle over.
 */

/** Column-major 3x3: the images of x, y and z, one after the other. */
export type LinearMap = readonly [number, number, number, number, number, number, number, number, number];

/** Negative when the map mirrors, zero when it flattens. */
export function linearDeterminant(l: LinearMap): number {
  return l[0] * (l[4] * l[8] - l[7] * l[5]) - l[3] * (l[1] * l[8] - l[7] * l[2]) + l[6] * (l[1] * l[5] - l[4] * l[2]);
}

/**
 * The map for normals: the inverse transpose, scaled by the size of the
 * determinant. That is the matrix of cofactors with the determinant's sign, so
 * nothing is divided and a map that flattens does no harm. Its results need
 * {@link transformNormals}, which makes them unit length.
 */
export function normalMap(l: LinearMap): LinearMap {
  const s = linearDeterminant(l) < 0 ? -1 : 1;
  // `+ 0` turns a negative zero into a plain one.
  return [
    s * (l[4] * l[8] - l[7] * l[5]) + 0, s * (l[6] * l[5] - l[3] * l[8]) + 0, s * (l[3] * l[7] - l[6] * l[4]) + 0,
    s * (l[7] * l[2] - l[1] * l[8]) + 0, s * (l[0] * l[8] - l[6] * l[2]) + 0, s * (l[6] * l[1] - l[0] * l[7]) + 0,
    s * (l[1] * l[5] - l[4] * l[2]) + 0, s * (l[3] * l[2] - l[0] * l[5]) + 0, s * (l[0] * l[4] - l[3] * l[1]) + 0,
  ];
}

/**
 * Write the normals `source[from..to]` through `map` (from {@link normalMap})
 * into `target`, at unit length. Entry `k` of `source` goes to `at + k`.
 * The range read and the range written must not overlap in one array.
 */
export function transformNormals(
  map: LinearMap, source: Float32Array, target: Float32Array, at = 0, from = 0, to = source.length,
): void {
  const [n0, n1, n2, n3, n4, n5, n6, n7, n8] = map;
  for (let k = from; k + 2 < to; k += 3) {
    const nx = source[k], ny = source[k + 1], nz = source[k + 2];
    const x = n0 * nx + n3 * ny + n6 * nz;
    const y = n1 * nx + n4 * ny + n7 * nz;
    const z = n2 * nx + n5 * ny + n8 * nz;
    const length = Math.hypot(x, y, z) || 1;
    target[at + k] = x / length;
    target[at + k + 1] = y / length;
    target[at + k + 2] = z / length;
  }
}

/**
 * Turn every triangle over, in place. The second and third corners swap and
 * the first stays, as in the engine (`rust/geometry/src/math/winding.rs`).
 */
export function reverseTriangles(indices: Uint32Array): Uint32Array {
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const second = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = second;
  }
  return indices;
}
