/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Released flat shapes of a model that was turned (#14908). A turn is written into the vertices, and a released mesh has
 * none in memory: only its stored record has them, at the heading and in the frame it was stored in.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { copyLiftedPositions } from '@/lib/held-lift';
import type { MeshPlace } from '@/lib/model-placement/rotation-bake';

const ZERO: readonly [number, number, number] = [0, 0, 0], STRAIGHT = { angle: 0, px: 0, pz: 0 };

/**
 * `merged` is `record` under the scalars of the released mesh. Returned with its vertices where they stand `now`; they
 * were stored at `stored`. They go by where they stand, never by what an `origin` stands for: a turn moves it with the
 * mesh, a change of anchor gives one to a mesh whose vertices are already turned.
 */
export function turnRecord(merged: MeshData, record: MeshData, stored: MeshPlace, now: MeshPlace): MeshData {
  if (!stored.heading && !now.heading) return merged;
  const from = stored.heading ?? STRAIGHT, to = now.heading ?? STRAIGHT;
  const [ox, oy, oz] = record.origin ?? ZERO, [tx, ty, tz] = merged.origin ?? ZERO;
  if (from.angle === to.angle && from.px === to.px && from.pz === to.pz && ox === tx && oy === ty && oz === tz) return merged;
  // How far the frame moved since: both origins are those of the unturned mesh.
  const before = stored.origin ?? ZERO, after = now.origin ?? ZERO, moved = after.map((value, axis) => value - before[axis]);
  const cosBack = Math.cos(from.angle), sinBack = -Math.sin(from.angle), cos = Math.cos(to.angle), sin = Math.sin(to.angle);
  // Copies: the record's arrays belong to the reader. The copy keeps the Exploded lift, as a turn changes no height.
  const positions = copyLiftedPositions(record.positions), normals = new Float32Array(record.normals);
  const up = oy + moved[1] - ty;
  for (let i = 0; i < positions.length; i += 3) {
    const dx = ox + positions[i] - from.px, dz = oz + positions[i + 2] - from.pz;
    const x = from.px + dx * cosBack + dz * sinBack + moved[0] - to.px, z = from.pz - dx * sinBack + dz * cosBack + moved[2] - to.pz;
    positions[i] = to.px + x * cos + z * sin - tx;
    positions[i + 1] += up;
    positions[i + 2] = to.pz - x * sin + z * cos - tz;
  }
  const turn = to.angle - from.angle, cosTurn = Math.cos(turn), sinTurn = Math.sin(turn);
  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i], z = normals[i + 2];
    normals[i] = x * cosTurn + z * sinTurn;
    normals[i + 2] = -x * sinTurn + z * cosTurn;
  }
  return { ...merged, positions, normals };
}
