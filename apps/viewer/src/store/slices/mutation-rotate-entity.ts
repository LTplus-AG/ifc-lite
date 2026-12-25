/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer rotate of an entity whose IfcAxis2Placement3D leaves RefDirection
 * implicit (`$`, #8446), plus the mesh / peer tail every STEP rotate shares.
 *
 * The implicit case creates an IfcDirection seeded with the frame the
 * renderer already draws (`firstProjAxis(Axis)`, or +X with no Axis), links
 * it, and turns it. `rotateProductYaw` does those writes; they run in one
 * atomic draft and land in history as one batch, so a single undo restores
 * the `$` record and drops the new IfcDirection.
 */

import type { Refused } from '@/lib/refusal';
import type { Mutation } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { getEntityCenter } from '@/utils/viewportUtils';
import { placementPoints } from '@/lib/collab/placement-point.js';
import { moveInModelAxes } from '@/lib/model-placement/parent-axes.js';
import { toGlobalIdFromModels } from '../globalId.js';
import { meshesForOwningModel } from '../owningModelMeshes.js';
import { rotateProductYaw } from '@/lib/placement-edit.js';
import { newMutationBatchId } from './mutation-batch-tags.js';
import { remeshGridPlacementAfterCommit } from './mutation-grid-remesh';
import { recordModellingCommit, type ModellingStore } from './mutation-modelling-records.js';
import { noteMove } from './mutation-room-history.js';

type Get = () => ViewerState;
type RotateOutcome = { ok: true; newYawZ: number } | Refused;

/** Rotate an entity with an implicit RefDirection as one undo step. */
export function rotateImplicitRefEntity(
  store: ModellingStore, get: Get, modelId: string, expressId: number, deltaYaw: number,
): RotateOutcome {
  const batch = newMutationBatchId();
  const result = recordModellingCommit(store, modelId, (editor, dataStore) =>
    editor.runAtomic((draft) => rotateProductYaw(dataStore, draft.getMutationView(), draft, expressId, deltaYaw)), batch);
  if (!result.ok) return result;
  // The last write is the RefDirection's ratios: the one a grid remesh keys on.
  const mutations = get().mutationViews.get(modelId)?.getMutations() ?? [];
  presentEntityRotation(get, modelId, expressId, deltaYaw, mutations[mutations.length - 1] ?? null, batch);
  return { ok: true, newYawZ: result.newYawZ };
}

/** Re-mesh a grid or live-rotate the mesh, then mirror the turn to peers. */
export function presentEntityRotation(
  get: Get, modelId: string, expressId: number, deltaYaw: number,
  mutation: Mutation | null, continuingBatch?: string,
): void {
  if (!remeshGridPlacementAfterCommit(get, modelId, expressId, mutation, continuingBatch)) {
    // Live-rotate the rendered mesh about its placement point (falling back to bbox centre), in model axes (#14949).
    const state = get(), globalId = toGlobalIdFromModels(state.models, modelId, expressId);
    const c = getEntityCenter(meshesForOwningModel(state, modelId), globalId);
    if (c) {
      const [tx, ty, tz] = state.pendingMeshTranslations?.get(globalId) ?? [0, 0, 0];
      const pivot = placementPoints(state, modelId)(expressId) ?? [c.x + tx, c.y + ty, c.z + tz] as [number, number, number];
      const angle = moveInModelAxes(state, modelId, expressId, [0, 0, 1])[1] < 0 ? -deltaYaw : deltaYaw;
      state.setPendingMeshRotations(new Map([[globalId, { angle, pivot }]]));
    }
  }
  // Mirror to peers as the entity's placement (`usd::xformop` refDirection).
  noteMove(get(), modelId, mutation, get().mirrorPlacementEdit(modelId, expressId, [0, 0, 0], deltaYaw));
}
