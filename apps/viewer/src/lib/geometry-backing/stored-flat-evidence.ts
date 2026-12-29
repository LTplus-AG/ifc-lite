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

type State = Pick<ViewerState, 'models' | 'getMutationView' | 'resolveGlobalIdInModel' | 'toGlobalId'>;

/** An element's stored box in the absolute Y-up frame (`MeshData.geometryAabb`'s); undefined when deleted or not stored. */
export function storedFlatWorldBox(state: State, modelId: string, globalId: number): EntityWorldAabb | undefined {
  const model = state.models.get(modelId), store = model?.ifcDataStore;
  if (!store || !getOpfsAnalysisBacking(store)) return undefined;
  const local = state.resolveGlobalIdInModel(modelId, globalId)?.expressId ?? globalId;
  return state.getMutationView(modelId)?.isDeleted(local) ? undefined : getOpfsFlatBounds(store, local);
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
  const edits = state.getMutationView(model.id);
  for (const { expressId, placementAabb, geometryAabb, geometryVolume, pieces } of backing.flatEvidence) {
    const globalId = state.toGlobalId(model.id, expressId);
    if (resident.has(globalId) || edits?.isDeleted(expressId)) continue;
    if (mode === 'piece' && pieces) {
      for (let i = 0; i < pieces.length; i += 7) {
        yield { globalId, renderBox: {
          min: [pieces[i + 1], pieces[i + 2], pieces[i + 3]],
          max: [pieces[i + 4], pieces[i + 5], pieces[i + 6]],
        } };
      }
      continue;
    }
    const worldBox = placementAabb ?? geometryAabb;
    yield { globalId, worldBox, renderBox: worldBox && toRenderFrame(worldBox, model), volume: geometryVolume };
  }
}
