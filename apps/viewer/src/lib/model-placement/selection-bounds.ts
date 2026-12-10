/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import { resolveEntityRef, useViewerStore } from '@/store';
import { createEntityBoundsLookup, unionEntityBounds } from '@/utils/viewportUtils';
import { getOpfsEntityTranslation, getOpfsFlatBounds } from '@/services/opfs-cache/opfs-analysis-backing';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import { displayedTranslation } from './state';
import { toRenderTranslation } from './translation';

/** Validate source vertices before applying a deliberate large model offset. */
export function createPlacedEntityBoundsLookup(meshes: MeshData[] | null) {
  const sourceBounds = createEntityBoundsLookup(meshes), state = useViewerStore.getState();
  return (id: number) => {
    const ref = resolveEntityRef(id);
    const [x, y, z] = toRenderTranslation(displayedTranslation(state.modelPlacement, ref.modelId));
    const box = sourceBounds(id);
    if (box) return { min: { x: box.min.x + x, y: box.min.y + y, z: box.min.z + z },
      max: { x: box.max.x + x, y: box.max.y + y, z: box.max.z + z } };
    const model = state.models.get(ref.modelId);
    const store = model?.ifcDataStore;
    if (!store) return null;
    const fallback = getOpfsFlatBounds(store, ref.expressId);
    if (!fallback || state.getMutationView(ref.modelId)?.isDeleted(ref.expressId)) return null;
    const offset = totalYupOffset(model.geometryResult?.coordinateInfo);
    const [dx, dy, dz] = getOpfsEntityTranslation(store, id);
    const toPlaced = ([bx, by, bz]: readonly [number, number, number]) =>
      ({ x: bx - offset.x + dx + x, y: by - offset.y + dy + y, z: bz - offset.z + dz + z });
    return { min: toPlaced(fallback.min), max: toPlaced(fallback.max) };
  };
}

export function placedBoundsExcludingTypes(meshes: MeshData[], excluded: ReadonlySet<string>, hiddenIds?: ReadonlySet<number>) {
  const included = meshes.filter((mesh) => (!mesh.ifcType || !excluded.has(mesh.ifcType)) && !hiddenIds?.has(mesh.expressId));
  return unionEntityBounds(null, [...new Set(included.map((mesh) => mesh.expressId))], createPlacedEntityBoundsLookup(included));
}
