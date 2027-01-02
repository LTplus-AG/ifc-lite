/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { renderFrameWorldOffset, viewerToIfcAxes } from '@ifc-lite/geometry/world-frame';
import type { AABB, EntityRef } from '@ifc-lite/sdk';
import { AABBUtils } from '@ifc-lite/spatial';
import { releasedGeometryMetadata } from '@/lib/geometry-backing/released-geometry-metadata';
import { storedFlatRenderBox } from '@/lib/geometry-backing/stored-flat-evidence';
import { worldBoxToRenderFrame } from '@/lib/render-frame/world-box';
import { displayedTranslation } from '@/lib/model-placement/state';
import { toGlobalIdForRef } from '@/store/globalId';
import { geometryForOwningModel } from '@/store/owningModelMeshes';
import { createEntityBoundsLookup } from '@/utils/viewportUtils';
import { getModelForRef, LEGACY_MUTATION_MODEL_ID } from './model-compat.js';
import { getMutationViewForModel } from './mutation-view.js';
import type { StoreApi } from './types.js';

type MeshBoundsReader = ReturnType<typeof createEntityBoundsLookup>;
const meshReaders = new WeakMap<MeshData[], { revision: number; read: MeshBoundsReader }>();

function meshBounds(meshes: MeshData[], revision: number, id: number): AABB | null {
  let reader = meshReaders.get(meshes);
  if (!reader || reader.revision !== revision) {
    reader = { revision, read: createEntityBoundsLookup(meshes) };
    meshReaders.set(meshes, reader);
  }
  const bounds = reader.read(id);
  return bounds ? {
    min: [bounds.min.x, bounds.min.y, bounds.min.z],
    max: [bounds.max.x, bounds.max.y, bounds.max.z],
  } : null;
}

export function readModelBounds(store: StoreApi, ref: EntityRef): AABB | null {
  const state = store.getState();
  if (!Number.isSafeInteger(ref.expressId) || ref.expressId < 0 || !getModelForRef(state, ref.modelId)) return null;
  if (getMutationViewForModel(store, ref.modelId)?.getTombstones().has(ref.expressId)) return null;
  const legacy = state.models.size === 0;
  const geometry = legacy ? state.geometryResult : geometryForOwningModel(state, ref.modelId);
  if (!geometry) return null;

  const id = toGlobalIdForRef(state.models, ref);
  const backingId = legacy ? LEGACY_MUTATION_MODEL_ID : ref.modelId;
  const flat = releasedGeometryMetadata()?.bounds(backingId, id)
    ?? meshBounds(geometry.meshes, state.geometryContentVersion, id)
    ?? storedFlatRenderBox(state, ref.modelId, id); // reopened from a stored copy (#14770)
  const instancedWorld = geometry.instancedGeometryAabbs?.get(id);
  const instanced = instancedWorld && worldBoxToRenderFrame(instancedWorld, geometry);
  const box = flat && instanced ? AABBUtils.union(flat, instanced) : flat ?? instanced;
  if (!box) return null;

  // Reflect the workspace placement, then restore the model's recorded render origin.
  // The basis change reverses the render Z axis, so swap its extrema.
  const offset = renderFrameWorldOffset(geometry.coordinateInfo);
  const [x, y, z] = displayedTranslation(state.modelPlacement, ref.modelId);
  const min = viewerToIfcAxes({ x: box.min[0], y: box.min[1], z: box.max[2] });
  const max = viewerToIfcAxes({ x: box.max[0], y: box.max[1], z: box.min[2] });
  return {
    min: [min.x + offset.x + x, min.y + offset.y + y, min.z + offset.z + z],
    max: [max.x + offset.x + x, max.y + offset.y + y, max.z + offset.z + z],
  };
}
