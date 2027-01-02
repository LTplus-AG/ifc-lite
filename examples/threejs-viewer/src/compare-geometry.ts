/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { ifcToViewerAxes, renderFrameWorldOffset } from '@ifc-lite/geometry/world-frame';

/**
 * Move the meshes of one model into the frame of another, in place.
 *
 * A model far from zero arrives moved close to it, and every model has a shift
 * of its own. Without this step, two models can't be compared or drawn together:
 * a whole building that moved by 10 m would look unchanged.
 */
export function moveToFrame(meshes: MeshData[], from: CoordinateInfo, to: CoordinateInfo): void {
  const a = renderFrameWorldOffset(from);
  const b = renderFrameWorldOffset(to);
  const by = ifcToViewerAxes({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
  for (const mesh of meshes) {
    const [x, y, z] = mesh.origin ?? [0, 0, 0];
    mesh.origin = [x + by.x, y + by.y, z + by.z];
  }
}

/** Half a millimetre. Coordinates from two different frames are never equal to the last digit. */
const TOLERANCE = 0.0005;

/** Do the parts of an element have the same triangles in the same place? Both in one frame. */
export function sameGeometry(before: MeshData[], after: MeshData[]): boolean {
  return before.length === after.length && before.every((a, part) => {
    const b = after[part];
    if (a.positions.length !== b.positions.length || a.indices.length !== b.indices.length) return false;
    // Position in the scene = origin + position.
    const apart = [0, 1, 2].map((axis) => (a.origin?.[axis] ?? 0) - (b.origin?.[axis] ?? 0));
    return a.indices.every((corner, i) => corner === b.indices[i])
      && a.positions.every((value, i) => Math.abs(value + apart[i % 3] - b.positions[i]) < TOLERANCE);
  });
}
