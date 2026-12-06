/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import { hasMeshGeometryProvenance } from '@/lib/released-mesh-provenance';

function indexMeshItems(meshes: readonly MeshData[] | undefined) {
  const owners = new Map<number, Set<number>>();
  for (const mesh of meshes ?? []) {
    const item = mesh.geometryItemId;
    if (item === undefined || !hasMeshGeometryProvenance(mesh)) continue;
    let items = owners.get(mesh.expressId);
    if (!items) owners.set(mesh.expressId, items = new Set());
    items.add(item);
  }
  return owners;
}

/** The loader globalizes mesh owner AND item ids. Symbolic ids remain local;
 * the model-bound canonical mapper is required for both sides of that key. */
export function meshedFillItems(meshes: readonly MeshData[] | undefined, toGlobalId: (id: number) => number) {
  // Most visibility passes have no symbolic fill with a geometry item.
  // Keep the index local to this pass so later mesh publications are observed.
  let owners: ReturnType<typeof indexMeshItems> | undefined;
  return (owner: number, item: number) => {
    owners ??= indexMeshItems(meshes);
    return owners.get(toGlobalId(owner))?.has(toGlobalId(item)) ?? false;
  };
}
