/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boxes and volumes of the flat elements a reopened model keeps in its stored copy (#14770).
 *
 * `geometryResult.meshes` is empty for them, but the copy's own table of boxes and volumes is in
 * memory, so a tool that needs no triangles gets its answer here without reading any shape.
 * Callers look at resident meshes first: a re-meshed element's stored values are out of date.
 */

import type { EntityWorldAabb } from '@ifc-lite/geometry';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import { getOpfsAnalysisBacking, getOpfsFlatBounds } from '@/services/opfs-cache/opfs-analysis-backing';
import type { FederatedModel, ViewerState } from '@/store';
import { storedShapesDisplaced } from './stored-shapes-frame';

type State = Pick<ViewerState, 'models' | 'getMutationView' | 'resolveGlobalIdInModel' | 'toGlobalId' | 'modelPlacement'>;

/** An element's stored box in the absolute Y-up frame (`MeshData.geometryAabb`'s); undefined when deleted, not stored or out of place. */
export function storedFlatWorldBox(state: State, modelId: string, globalId: number): EntityWorldAabb | undefined {
  const model = state.models.get(modelId), store = model?.ifcDataStore;
  if (!store || !getOpfsAnalysisBacking(store) || storedShapesDisplaced(state, model)) return undefined;
  const local = state.resolveGlobalIdInModel(modelId, globalId)?.expressId ?? globalId;
  return state.getMutationView(modelId)?.isDeleted(local) ? undefined : getOpfsFlatBounds(store, local);
}

/** Whether the element's only flat shape is in its model's stored copy, and the model was turned or moved since: no camera can aim at it. */
export function storedShapeOutOfPlace(state: State, modelId: string, globalId: number): boolean {
  const model = state.models.get(modelId), store = model?.ifcDataStore;
  if (!store || !storedShapesDisplaced(state, model) || model.geometryResult?.meshes.some((mesh) => mesh.expressId === globalId)) return false;
  return getOpfsFlatBounds(store, state.resolveGlobalIdInModel(modelId, globalId)?.expressId ?? globalId) !== undefined;
}

function toRenderFrame(box: EntityWorldAabb, model: FederatedModel): EntityWorldAabb {
  const { x, y, z } = totalYupOffset(model.geometryResult?.coordinateInfo);
  return { min: [box.min[0] - x, box.min[1] - y, box.min[2] - z], max: [box.max[0] - x, box.max[1] - y, box.max[2] - z] };
}

/** The same box in the frame of the model's mesh positions, before its workspace placement. */
export function storedFlatRenderBox(state: State, modelId: string, globalId: number): EntityWorldAabb | undefined {
  const model = state.models.get(modelId), box = storedFlatWorldBox(state, modelId, globalId);
  return model && box ? toRenderFrame(box, model) : undefined;
}

export interface StoredFlatElement {
  readonly globalId: number;
  readonly worldBox?: EntityWorldAabb;
  readonly renderBox?: EntityWorldAabb;
  readonly volume?: number;
}

/** Every flat element of `model` that is only in its stored copy: not deleted, and not meshed again since. */
export function* storedFlatElements(state: State, model: FederatedModel, mode: 'element' | 'piece' = 'element'): IterableIterator<StoredFlatElement> {
  const backing = model.ifcDataStore ? getOpfsAnalysisBacking(model.ifcDataStore) : undefined;
  if (!backing) return;
  const resident = new Set(model.geometryResult?.meshes.map((mesh) => mesh.expressId));
  const edits = state.getMutationView(model.id), displaced = storedShapesDisplaced(state, model);
  for (const { expressId, placementAabb, geometryAabb, geometryVolume, pieces } of backing.flatEvidence) {
    const globalId = state.toGlobalId(model.id, expressId);
    if (resident.has(globalId) || edits?.isDeleted(expressId)) continue;
    if (mode === 'piece' && !displaced && pieces) {
      for (let i = 0; i < pieces.length; i += 7) {
        yield { globalId, renderBox: {
          min: [pieces[i + 1], pieces[i + 2], pieces[i + 3]],
          max: [pieces[i + 4], pieces[i + 5], pieces[i + 6]],
        } };
      }
      continue;
    }
    const worldBox = displaced ? undefined : placementAabb ?? geometryAabb;
    yield { globalId, worldBox, renderBox: worldBox && toRenderFrame(worldBox, model), volume: geometryVolume };
  }
}
