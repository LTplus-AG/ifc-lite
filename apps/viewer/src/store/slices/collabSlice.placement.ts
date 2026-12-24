/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Placements of a shared room, taken into the picture and into the edits of the model it was shared from. */

import type { CollabSession, LocalPlacement } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths';
import { hasOwnFile, placementIntoFile } from '@/lib/collab/placement-into-file';
import { placementChange } from '@/lib/collab/placement-sweep';
import { roomEntityTargetForPath, roomMeshesFor } from '@/lib/collab/room-model-target';
import type { CollabAttempt, CollabAttemptApis } from '@/lib/collab/session-attempt';
import { moveElementMesh } from '@/lib/model-placement/move-element';
import { moveInModelAxes } from '@/lib/model-placement/parent-axes';
import { resolve as translate } from '@/i18n/registry';
import { getEntityCenter } from '@/utils/viewportUtils';
import type { ViewerState } from '../index.js';
import { toGlobalIdFromModels } from '../globalId.js';

type Vec3 = [number, number, number];

/** A move along the axes the element is stored in, along those of its model (both IFC, Z-up), as the room holds it. */
export function moveAlongModel(state: ViewerState, modelId: string, entityId: number, move: Vec3): Vec3 {
  if (move.every((value) => value === 0)) return move; // a turn alone
  const [x, y, z] = moveInModelAxes(state, modelId, entityId, move);
  return [x, 0 - z, y];
}

/**
 * Make the picture, and the edits where the model has a file of its own, hold
 * `placement`. Only what was added since the last time is applied to both.
 * `entityId` is in `modelId`'s id space and `modelId` is a room model.
 */
export function reconcilePlacement(
  attempt: CollabAttempt,
  get: () => ViewerState,
  set: (partial: Partial<ViewerState>) => void,
  modelId: string,
  store: IfcDataStore,
  doc: CollabSession['doc'],
  entityId: number,
  placement: LocalPlacement,
): void {
  const placementApi = attempt.apis?.placement;
  if (!placementApi) return;
  const { placementAppliedLoc, placementAppliedYaw } = attempt;
  const path = pathForEntity(store, entityId);
  if (!path) return;
  let baseline = placementApi.getPlacementBaseline(doc, path);
  if (!baseline) {
    // Parts without a mesh of their own get none at the share. The file has them in place, so all of it is a move.
    baseline = hasOwnFile(store) ? { location: [0, 0, 0] } : placement;
    placementApi.setPlacementBaseline(doc, path, baseline);
  }
  const globalId = toGlobalIdFromModels(get().models, modelId, entityId);

  if (hasOwnFile(store)) reconcileFile(attempt, get, set, modelId, store, entityId, globalId, baseline, placement);

  const change = placementChange(baseline, placement, placementAppliedLoc.get(globalId), placementAppliedYaw.get(globalId));
  if (!change) return;
  const { target, targetYaw, move, yaw } = change;
  if (move.some((value) => value !== 0)) {
    moveElementMesh(get(), modelId, globalId, move);
    placementAppliedLoc.set(globalId, target);
  }
  if (yaw !== 0) {
    const c = getEntityCenter(roomMeshesFor(get(), modelId), globalId);
    const [x, y, z] = get().pendingMeshTranslations?.get(globalId) ?? [0, 0, 0]; // drawn before the turn
    if (c) {
      get().setPendingMeshRotations(new Map([[globalId, { angle: yaw, pivot: [c.x + x, c.y + y, c.z + z] as Vec3 }]]));
      placementAppliedYaw.set(globalId, targetYaw);
    }
  }
}

/** The file's half of `reconcilePlacement`: all that is missing in it, or nothing and a message. */
function reconcileFile(
  { placementInFile, placementLeftOut }: CollabAttempt, get: () => ViewerState, set: (partial: Partial<ViewerState>) => void,
  modelId: string, store: IfcDataStore, entityId: number, globalId: number, baseline: LocalPlacement, placement: LocalPlacement,
): void {
  const has = placementInFile.get(globalId), change = placementChange(baseline, placement, has?.move, has?.yaw);
  const written = change && placementIntoFile(get, modelId, entityId, change.move, change.yaw);
  if (!change || written) placementLeftOut.delete(globalId);
  if (written) {
    // Undoing an older edit of these records would take this move out of the file, or move only the picture.
    for (const id of written) get().invalidateHistoryForEntity(modelId, id);
    placementInFile.set(globalId, { move: change.target, yaw: change.targetYaw });
  } else if (change && !placementLeftOut.has(globalId)) {
    const name = get().getMutationView(modelId)?.getAttributeMutationsForEntity(entityId).find((edit) => edit.name === 'Name')?.value || store.entities.getName(entityId);
    placementLeftOut.set(globalId, name || `${store.entities.getTypeName(entityId)} #${entityId}`);
    // One message can replace another before it is read, so each names them all.
    const names = [...placementLeftOut.values()];
    set({ collabGeometryNotice: translate('notices.collab.placementNotInFile', { name: names.slice(-5).join(', ') + (names.length > 5 ? ', …' : '') }) });
  }
}

/** The person who shares follows the room only once it is filled. Take what others moved until then. */
export function takeEarlierPlacements(
  get: () => ViewerState, apis: CollabAttemptApis, doc: CollabSession['doc'],
  take: (modelId: string, entityId: number, placement: LocalPlacement) => void,
): void {
  for (const [path] of apis.geom.iterEntities(doc)) {
    const placement = apis.placement.getEntityPlacement(doc, path);
    if (!placement) continue; // nobody moved it
    const target = roomEntityTargetForPath(get(), path), entityId = target && entityForPath(target.store, path);
    if (!target || entityId === null || get().getMutationView(target.modelId)?.isDeleted(entityId)) continue;
    const start = apis.placement.getPlacementBaseline(doc, path);
    // An IFCX file gives every element a placement. Only one that differs from the start is a move.
    if (start ? placementChange(start, placement) : hasOwnFile(target.store)) take(target.modelId, entityId, placement);
  }
}
