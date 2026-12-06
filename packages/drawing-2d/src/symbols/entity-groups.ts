/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { makeEntityKey, type EntityKey } from '../types.js';

/** The meshes `keep` accepts, grouped by element. */
export function groupByEntity(meshes: readonly MeshData[], keep: (mesh: MeshData) => boolean): Map<EntityKey, MeshData[]> {
  const groups = new Map<EntityKey, MeshData[]>();
  for (const mesh of meshes) {
    if (!keep(mesh)) continue;
    const key = makeEntityKey(mesh.modelIndex ?? 0, mesh.expressId);
    const group = groups.get(key);
    if (group) group.push(mesh);
    else groups.set(key, [mesh]);
  }
  return groups;
}
