/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import type { FederatedModel } from '@/store/types';

/** Those of `globalIds` with a live mesh that also hosts other entities' geometry. */
export function colourMergedAmong(model: FederatedModel, globalIds: ReadonlySet<number>): Set<number> {
  const merged = new Set<number>();
  for (const mesh of model.geometryResult?.meshes ?? []) {
    if (!hostsOtherEntities(mesh)) continue;
    if (globalIds.has(mesh.expressId)) merged.add(mesh.expressId);
    const ids = mesh.entityIds;
    if (!ids) continue;
    for (let i = 0; i < ids.length; i++) {
      if (globalIds.has(ids[i])) merged.add(ids[i]);
    }
  }
  return merged;
}

/**
 * `values` grouped by their mesh's entity, for the requested entities only.
 * An entity the mesher produced nothing for is left out, so it keeps the mesh
 * it has: an edit that leaves an element unmeshable (an unset extrusion depth)
 * must not make it vanish.
 */
export function groupByGlobalId<T>(
  globalIds: ReadonlySet<number>,
  meshes: readonly MeshData[],
  values: readonly T[],
): Map<number, T[]> {
  const out = new Map<number, T[]>();
  meshes.forEach((mesh, i) => {
    if (!globalIds.has(mesh.expressId)) return;
    const list = out.get(mesh.expressId);
    if (list) list.push(values[i]);
    else out.set(mesh.expressId, [values[i]]);
  });
  return out;
}
