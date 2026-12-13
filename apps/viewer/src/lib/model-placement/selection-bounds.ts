/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import { resolveEntityRef, useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { createEntityBoundsLookup, unionEntityBounds } from '@/utils/viewportUtils';
import { getOpfsAnalysisBacking, getOpfsFlatBounds } from '@/services/opfs-cache/opfs-analysis-backing';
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
    const toPlaced = ([bx, by, bz]: readonly [number, number, number]) =>
      ({ x: bx - offset.x + x, y: by - offset.y + y, z: bz - offset.z + z });
    return { min: toPlaced(fallback.min), max: toPlaced(fallback.max) };
  };
}

export function placedBoundsExcludingTypes(
  meshes: MeshData[] | null,
  excluded: ReadonlySet<string>,
  hiddenIds?: ReadonlySet<number>,
  inHiddenModel?: (id: number) => boolean,
) {
  const included = (meshes ?? []).filter((mesh) =>
    (!mesh.ifcType || !excluded.has(mesh.ifcType))
    && !hiddenIds?.has(mesh.expressId)
    && !inHiddenModel?.(mesh.expressId),
  );
  const ids = new Set(included.map((mesh) => mesh.expressId));
  const { models } = useViewerStore.getState();
  let residentIds: Set<number> | undefined;
  for (const model of models.values()) {
    const store = model.ifcDataStore;
    if (!model.visible || !store) continue;
    const cached = getOpfsAnalysisBacking(store);
    if (!cached) continue;
    residentIds ??= new Set(meshes?.map(mesh => mesh.expressId));
    for (const { expressId, placementAabb, geometryAabb } of cached.flatEvidence) {
      if (!(placementAabb ?? geometryAabb) || excluded.has(store.entities.getTypeName(expressId))) continue;
      const id = toGlobalIdFromModels(models, model.id, expressId);
      if (!residentIds.has(id) && !hiddenIds?.has(id) && !inHiddenModel?.(id)) ids.add(id);
    }
  }
  return unionEntityBounds(null, [...ids], createPlacedEntityBoundsLookup(included));
}
