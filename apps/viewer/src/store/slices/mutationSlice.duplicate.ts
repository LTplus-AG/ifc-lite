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
import { toGlobalIdFromModels } from '../globalId.js';
import { geometryForOwningModel } from '../owningModelMeshes.js';
import { effectiveStoreyId } from '@/lib/effective-storey';
import { extentAlong, storeyMoveInModel } from '@/lib/model-placement/copy-offset';
import { alignedMove } from '@/lib/model-placement/displayed-move';
import { storedFlatRenderBox } from '@/lib/geometry-backing/stored-flat-evidence';
import { modelRotationBaker } from '../../lib/model-placement/rotation-bake.js';
import { revealAddedGeometryInModelView } from './authoredGeometryCompletion.js';
import { copyElements, copySources, withHostedFillings } from '@/lib/commands/modeling/copy-elements';
import { remeshAfterCommit } from '@/lib/remesh/remesh-registry';
import { drawRoomElement } from './roomElementGeometry.js';
import { applyDuplicatePreAlignmentBaseline } from './mutation-duplicate-prealign.js';
import { newMutationBatchId } from './mutation-batch-tags.js';
import { modelUnavailable, mutationRefusal } from '../mutation-permission.js';
import { writeView, type MutationApi, type MutationGet, type MutationSet } from './mutationSlice.editor.js';
import type { MutationSlice } from './mutationSlice.types.js';
import {
  DUPLICATE_DEFAULT_DIRECTION,
  ifcOffsetForDirection,
  type ViewerBox,
} from './mutationSlice.geometryTypes.js';

/**
 * Clone every mesh tagged with `sourceGlobalId` and translate its
 * vertex positions by the last argument, in the scene's axes. Normals are reused (translation
 * doesn't affect orientation). Returns an empty array when the source
 * isn't currently in the geometry result — caller falls back to
 * relying on the export-only overlay.
 */
function cloneMeshesWithOffset(
  meshes: MeshData[] | undefined,
  sourceGlobalId: number,
  newGlobalId: number,
  [x, y, z]: readonly [number, number, number],
): MeshData[] {
  if (!meshes || meshes.length === 0) return [];
  const out: MeshData[] = [];
  for (const m of meshes) {
    if (m.expressId !== sourceGlobalId) continue;
    // Positions are in the element's local frame (world = origin + position).
    // Keep the buffer verbatim-local (f32-precise) and fold the duplicate's
    // offset into the per-element origin instead, so the copy lands at
    // original-world + offset without re-quantizing vertices at world scale.
    const positions = copyLiftedPositions(m.positions);
    const origin: [number, number, number] = [
      (m.origin?.[0] ?? 0) + x,
      (m.origin?.[1] ?? 0) + y,
      (m.origin?.[2] ?? 0) + z,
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
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (!dataStore) return failedEdit(modelUnavailable(modelId));

    const view = writeView(get, modelId);
    if (!view) return failedEdit(modelUnavailable(modelId));
    // Read after `writeView`: the first edit of a model registers its view, and the storey's axes are read through it.
    const state = get();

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
    const meshed = new Set(owningMeshes?.map((m) => m.expressId));
    const boxes = shownGlobalIds.flatMap((id) => {
      const box = meshed.has(id) || !owningGeometry ? undefined
        : storedFlatRenderBox(state, modelId, id) // its mesh is in the stored copy of a reopened model (#14770)
          ?? modelRotationBaker.instancedBoundsInModelFrame(owningGeometry, id);
      return box && [...box.min, ...box.max].every(Number.isFinite) ? [box] : [];
    });
    // The copy is offset along the axes of its storey, and those may be turned in the model, and
    // the model by its alignment. So the source is measured, and its copy shown, along the same ones (#14913).
    const inModel = storeyMoveInModel(state, modelId, effectiveStoreyId(dataStore, view, sourceExpressId));
    const size = (axis: readonly [number, number, number]) => extentAlong(alignedMove(state, modelId, inModel(axis)), owningMeshes ?? [], boxes);
    const bbox: ViewerBox = { size: { x: size([1, 0, 0]), y: size([0, 0, 1]), z: size([0, 1, 0]) } };

    const ifcDelta = ifcOffsetForDirection(direction, bbox);
    const modelDelta = inModel(ifcDelta), sceneDelta = alignedMove(state, modelId, modelDelta);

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
      // In a joined room, an element drawn from its records also reaches the others; a mesh added here alone would not (#14903).
      if (drawRoomElement(get, modelId, id)) continue;
      const sourceGlobalId = toGlobalIdFromModels(state.models, modelId, source);
      const clonedMeshes = cloneMeshesWithOffset(owningMeshes, sourceGlobalId, toGlobalIdFromModels(state.models, modelId, id), sceneDelta);
      if (clonedMeshes.length === 0) continue;
      get().appendGeometryBatch(modelId, clonedMeshes);
      applyDuplicatePreAlignmentBaseline(set, modelId, sourceGlobalId, clonedMeshes.length, { x: modelDelta[0], y: modelDelta[1], z: modelDelta[2] });
      if (dataStore.sharedFile && !state.models.get(modelId)?.preAlignment) get().mirrorEntityGeometry(modelId, id, clonedMeshes);
    }
    remeshAfterCommit(get, modelId, batchId, copied.meshed, 'created');

    return { expressId: newId, globalId: newGlobalId };
  },
});
