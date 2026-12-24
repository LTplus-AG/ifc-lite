/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { calculateGeometryBounds } from '@/utils/viewportUtils';

type Vec3 = readonly [number, number, number];

/**
 * An element's new shape without the move and turn the room already holds for
 * it (#14949). Everyone draws the room's shape and applies the room's move and
 * turn on top; a shape meshed from the edited file has them in it already.
 *
 * `move` and `yaw` are what was applied here, in the renderer's axes. A viewer
 * moves first and turns about `point`, where the element's own placement
 * stands. Without one it turns about the middle of the element's box, so the
 * middle of what is returned is where that turn needs it: a box turned back
 * does not keep its middle.
 */
export function withoutPlacement(meshes: readonly MeshData[], move: Vec3, yaw: number, point: Vec3 | null): MeshData[] {
  if (yaw === 0 && move.every((value) => value === 0)) return [...meshes];
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const middle = (of: MeshData[]): readonly [number, number] => {
    if (point) return [point[0], point[2]];
    const { min, max } = calculateGeometryBounds(of);
    return [(min.x + max.x) / 2, (min.z + max.z) / 2] as const;
  };
  const about = middle([...meshes]);
  /** Turned back about the middle, the origin with the vertices so that these stay small. */
  const back = (values: Float32Array): Float32Array => values.map((value, i) =>
    i % 3 === 1 ? value : i % 3 === 0 ? value * cos - values[i + 2] * sin : values[i - 2] * sin + value * cos);
  const turned = meshes.map((mesh): MeshData => {
    const { geometryAabb: _, ...rest } = mesh, [ox, oy, oz] = mesh.origin ?? [0, 0, 0];
    const x = ox - about[0], z = oz - about[1];
    return { ...rest, positions: yaw === 0 ? mesh.positions : back(mesh.positions), normals: yaw === 0 ? mesh.normals : back(mesh.normals),
      origin: [about[0] + x * cos - z * sin, oy, about[1] + x * sin + z * cos] };
  });
  const now = middle(turned), dx = about[0] - now[0], dz = about[1] - now[1];
  const by: Vec3 = [dx - (dx * cos + dz * sin) - move[0], -move[1], dz - (dz * cos - dx * sin) - move[2]];
  for (const mesh of turned) mesh.origin = mesh.origin!.map((value, axis) => value + by[axis]) as [number, number, number];
  return turned;
}
