/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `duplicateEntity`: the directional copy of a product, sized by its own
 * bounds, mirrored at once from the source meshes and then re-meshed.
 */

import { copyLiftedPositions } from '@/lib/held-lift';
import { failedEdit, refusalFrom } from '@/lib/refusal';
import type { MeshData } from '@ifc-lite/geometry';
import { unionEntityBounds } from '@/utils/viewportUtils';
import { toGlobalIdFromModels } from '../globalId.js';
import { geometryForOwningModel } from '../owningModelMeshes.js';
import { modelRotationBaker } from '../../lib/model-placement/rotation-bake.js';
import { revealAddedGeometryInModelView } from './authoredGeometryCompletion.js';
import { copyElements, copySources, withHostedFillings } from '@/lib/commands/modeling/copy-elements';
import { remeshAfterCommit } from '@/lib/remesh/remesh-registry';
import { applyDuplicatePreAlignmentBaseline } from './mutation-duplicate-prealign.js';
import { newMutationBatchId } from './mutation-batch-tags.js';
import { modelUnavailable, mutationRefusal } from '../mutation-permission.js';
import { writeView, type MutationApi, type MutationGet, type MutationSet } from './mutationSlice.editor.js';
import type { MutationSlice } from './mutationSlice.types.js';
import {
  DUPLICATE_DEFAULT_DIRECTION,
  DUPLICATE_FALLBACK_STEP,
  ifcOffsetForDirection,
  viewerDeltaFromIfc,
  type ViewerBox,
} from './mutationSlice.geometryTypes.js';

/**
 * Clone every mesh tagged with `sourceGlobalId` and translate its
 * vertex positions by `viewerOffset`. Normals are reused (translation
 * doesn't affect orientation). Returns an empty array when the source
 * isn't currently in the geometry result — caller falls back to
 * relying on the export-only overlay.
 */
function cloneMeshesWithOffset(
  meshes: MeshData[] | undefined,
  sourceGlobalId: number,
  newGlobalId: number,
  viewerOffset: { x: number; y: number; z: number },
): MeshData[] {
  if (!meshes || meshes.length === 0) return [];
  const out: MeshData[] = [];
  for (const m of meshes) {
    if (m.expressId !== sourceGlobalId) continue;
    // Positions are in the element's local frame (world = origin + position).
    // Keep the buffer verbatim-local (f32-precise) and fold the duplicate's
    // viewerOffset into the per-element origin instead, so the copy lands at
    // original-world + offset without re-quantizing vertices at world scale.
    const positions = copyLiftedPositions(m.positions);
    const origin: [number, number, number] = [
      (m.origin?.[0] ?? 0) + viewerOffset.x,
      (m.origin?.[1] ?? 0) + viewerOffset.y,
      (m.origin?.[2] ?? 0) + viewerOffset.z,
    ];
    out.push({
      expressId: newGlobalId,
      positions,
      normals: m.normals,
      indices: m.indices,
      color: m.color,
      ifcType: m.ifcType,
      modelIndex: m.modelIndex,
      origin,
      // Per-vertex entity ids only matter for color-merged batches;
      // a single-mesh duplicate carries one expressId everywhere.
      entityIds: m.entityIds ? new Uint32Array(m.entityIds.length).fill(newGlobalId) : undefined,
    });
  }
  return out;
}

type DuplicateActions = Pick<MutationSlice, 'duplicateEntity'>;

export const createDuplicateActions = (set: MutationSet, get: MutationGet, api: MutationApi): DuplicateActions => ({
  duplicateEntity: (modelId, sourceExpressId, direction = DUPLICATE_DEFAULT_DIRECTION, options) => {
    // Gate before the local commit, as addElementViaBuilder does for creates.
    const denial = mutationRefusal(get(), modelId);
    if (denial) return failedEdit(denial);
    const state = get();
    const model = state.models.get(modelId);
    const dataStore = model?.ifcDataStore;
    if (!dataStore) return failedEdit(modelUnavailable(modelId));

    const view = writeView(get, modelId);
    if (!view) return failedEdit(modelUnavailable(modelId));

    const sources = copySources(state, modelId, [sourceExpressId]);
    if ('refusal' in sources) return failedEdit(sources.refusal);

    // Source's bounding box drives the offset magnitude; meshes are keyed by globalId, so they must
    // come from the EDITED model, not the active model's top-level mirror (#4929).
    // Read in the MODEL frame, not the live baked bytes: the rotation bake turns the appended copy once (#4873).
    const shown = withHostedFillings(state, modelId, [sourceExpressId]);
    const shownGlobalIds = shown.map((id) => toGlobalIdFromModels(state.models, modelId, id));
    const shownSet = new Set(shownGlobalIds);
    const owningGeometry = geometryForOwningModel(state, modelId);
    const owningMeshes = owningGeometry?.meshes.filter((m) => shownSet.has(m.expressId)).map((m) => modelRotationBaker.inModelFrame(m));
    const sourceBounds = unionEntityBounds(owningMeshes ?? null, shownGlobalIds, (id) => {
      const box = owningGeometry && modelRotationBaker.instancedBoundsInModelFrame(owningGeometry, id);
      if (!box || ![...box.min, ...box.max].every(Number.isFinite)) return null;
      return { min: { x: box.min[0], y: box.min[1], z: box.min[2] }, max: { x: box.max[0], y: box.max[1], z: box.max[2] } };
    });
    const bbox: ViewerBox = sourceBounds
      ? { size: {
          x: Math.max(sourceBounds.max.x - sourceBounds.min.x, 0),
          y: Math.max(sourceBounds.max.y - sourceBounds.min.y, 0),
          z: Math.max(sourceBounds.max.z - sourceBounds.min.z, 0),
        } }
      : { size: { x: DUPLICATE_FALLBACK_STEP, y: DUPLICATE_FALLBACK_STEP, z: DUPLICATE_FALLBACK_STEP } };

    const ifcDelta = ifcOffsetForDirection(direction, bbox);
    const viewerDelta = viewerDeltaFromIfc(ifcDelta);

    const batchId = newMutationBatchId();
    let copied: ReturnType<typeof copyElements>;
    try {
      copied = copyElements(api, modelId, [sourceExpressId], [{ offset: ifcDelta }], { batchId, duplicate: options ?? {} });
    } catch (err) {
      return failedEdit(refusalFrom(err));
    }
    const newId = copied.copies[0];
    const newGlobalId = toGlobalIdFromModels(state.models, modelId, newId);

    revealAddedGeometryInModelView(get);

    // Immediate translated source geometry; the canonical wasm re-mesh below
    // replaces it from the copied IFC, including all parts and hosted fillings.
    for (const id of copied.meshed) {
      const source = copied.copiedFrom.get(id);
      if (source === undefined) continue;
      const sourceGlobalId = toGlobalIdFromModels(state.models, modelId, source);
      const clonedMeshes = cloneMeshesWithOffset(owningMeshes, sourceGlobalId, toGlobalIdFromModels(state.models, modelId, id), viewerDelta);
      if (clonedMeshes.length === 0) continue;
      get().appendGeometryBatch(modelId, clonedMeshes);
      applyDuplicatePreAlignmentBaseline(set, modelId, sourceGlobalId, clonedMeshes.length, viewerDelta);
    }
    remeshAfterCommit(get, modelId, batchId, copied.meshed, 'created');

    return { expressId: newId, globalId: newGlobalId };
  },
});
