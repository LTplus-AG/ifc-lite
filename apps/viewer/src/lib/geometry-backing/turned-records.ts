/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Released flat shapes of a model that was turned (#14908). A turn is written into the vertices, and a released mesh has
 * none in memory: only its stored record has them, at the heading the model had when it was stored. The turn does reach
 * the mesh's `origin`, so the record's vertices are turned to match it. `dropReleasedVertexBaselines` keeps the origin a
 * turn gave a mesh far from zero, so a mesh has one whenever its record has.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { copyLiftedPositions } from '@/lib/held-lift';
import type { ModelHeading } from '@/lib/model-placement/rotation-geometry';

const NONE: ModelHeading = { angle: 0, px: 0, pz: 0 };

/** `merged` is `record` under the scalars of the released mesh, stored at heading `stored`. Returned at heading `now`. */
export function turnRecord(merged: MeshData, record: MeshData, stored: ModelHeading | null | undefined, now: ModelHeading | null | undefined): MeshData {
  const from = stored ?? NONE, to = now ?? NONE;
  if (from.angle === to.angle && (from.angle === 0 || (from.px === to.px && from.pz === to.pz))) return merged;
  const cosBack = Math.cos(from.angle), sinBack = -Math.sin(from.angle), cos = Math.cos(to.angle), sin = Math.sin(to.angle);
  // With an origin the vertices turn about it, and the origin about the pivot. Without one they turn about the pivot.
  const fromX = record.origin ? 0 : from.px, fromZ = record.origin ? 0 : from.pz;
  const toX = merged.origin ? 0 : to.px, toZ = merged.origin ? 0 : to.pz;
  // Copies: the record's arrays belong to the reader. The copy keeps the Exploded lift, as a turn changes no height.
  const positions = copyLiftedPositions(record.positions), normals = new Float32Array(record.normals);
  for (let i = 0; i < positions.length; i += 3) {
    const dx = positions[i] - fromX, dz = positions[i + 2] - fromZ;
    const x = fromX + dx * cosBack + dz * sinBack - toX, z = fromZ - dx * sinBack + dz * cosBack - toZ;
    positions[i] = toX + x * cos + z * sin;
    positions[i + 2] = toZ - x * sin + z * cos;
  }
  const turn = to.angle - from.angle, cosTurn = Math.cos(turn), sinTurn = Math.sin(turn);
  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i], z = normals[i + 2];
    normals[i] = x * cosTurn + z * sinTurn;
    normals[i + 2] = -x * sinTurn + z * cosTurn;
  }
  return { ...merged, positions, normals };
}
