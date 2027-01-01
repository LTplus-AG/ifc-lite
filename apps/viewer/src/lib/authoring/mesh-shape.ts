/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A body made again from its records need not be drawn if the same triangles
 * are on screen already (#14903).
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

/**
 * Compare actual triangle corners in the common frame. Equal volume and moments
 * can hide a moved opening. A different tessellation conservatively redraws.
 */
export function sameShape(a: readonly MeshData[], b: readonly MeshData[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((left, i) => {
    const right = b[i];
    if (left.indices.length !== right.indices.length) return false;
    for (let j = 0; j < left.indices.length; j++) {
      const l = left.indices[j] * 3, r = right.indices[j] * 3;
      for (let axis = 0; axis < 3; axis++) {
        const x = left.positions[l + axis] + (left.origin?.[axis] ?? 0);
        const y = right.positions[r + axis] + (right.origin?.[axis] ?? 0);
        if (!(Math.abs(x - y) <= 1e-5)) return false;
      }
    }
    return true;
  });
}
