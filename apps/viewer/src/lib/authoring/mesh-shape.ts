/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether two sets of meshes have the same shape (#14903), however each is cut
 * into triangles: a body that was made again is only drawn when it changed.
 */

import type { MeshData } from '@ifc-lite/geometry';

/** Lowest and highest x, y and z, in metres. */
export type Bounds = readonly number[];

export function boundsOf(meshes: readonly MeshData[]): Bounds {
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const { positions, origin = [0, 0, 0] } of meshes) for (let i = 0; i < positions.length; i++) {
    const axis = i % 3, value = positions[i] + origin[axis];
    if (value < bounds[axis]) bounds[axis] = value;
    if (value > bounds[axis + 3]) bounds[axis + 3] = value;
  }
  return bounds;
}

const near = (a: readonly number[], b: readonly number[], tolerance: number) => a.every((value, i) => Math.abs(value - b[i]) <= tolerance);
export const sameBounds = (a: Bounds, b: Bounds): boolean => near(a, b, 1e-3);

/** Volume and moments from the lowest corner, integrated over signed tetrahedra. */
function moments(meshes: readonly MeshData[], from: Bounds): number[] {
  const sums = new Array<number>(10).fill(0);
  for (const { positions, indices, origin = [0, 0, 0] } of meshes) for (let i = 0; i + 2 < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((axis) => positions[indices[i + k] * 3 + axis] + origin[axis] - from[axis]));
    const volume = (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    sums[0] += volume;
    for (let axis = 0; axis < 3; axis++) {
      const p = a[axis], q = b[axis], r = c[axis];
      sums[1 + axis] += volume * (p + q + r) / 4;
      sums[4 + axis] += volume * (p * p + q * q + r * r + p * q + p * r + q * r) / 10;
      // A diagonal swap preserves all per-axis moments. Include xy, yz and zx as well.
      const j = (axis + 1) % 3;
      sums[7 + axis] += volume * ((p + q + r) * (a[j] + b[j] + c[j]) + p * a[j] + q * b[j] + r * c[j]) / 20;
    }
  }
  return sums;
}

export function sameShape(a: readonly MeshData[], b: readonly MeshData[]): boolean {
  const bounds = boundsOf(a), others = boundsOf(b);
  return sameBounds(bounds, others) && near(moments(a, bounds), moments(b, bounds), 1e-4);
}
