/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Placements of a shared room, taken into the picture and into the edits of the model it was shared from. */

import type { CollabSession, LocalPlacement } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths';
import { hasOwnFile, placementIntoFile } from '@/lib/collab/placement-into-file';
import { roomEntityTargetForPath, roomMeshesFor } from '@/lib/collab/room-model-target';
import type { CollabAttempt, CollabAttemptApis } from '@/lib/collab/session-attempt';
import { moveInModelAxes } from '@/lib/model-placement/parent-axes';
import { resolve as translate } from '@/i18n/registry';
import { getEntityCenter } from '@/utils/viewportUtils';
import type { ViewerState } from '../index.js';
import { toGlobalIdFromModels } from '../globalId.js';
import type { CollabSessionRuntime } from './collabSlice.types.js';

type Vec3 = [number, number, number];

/** A move along the axes the element is stored in, along those of its model (both IFC, Z-up), as the room holds it. */
export function moveAlongModel(state: ViewerState, modelId: string, entityId: number, move: Vec3): Vec3 {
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
  rt: CollabSessionRuntime,
  modelId: string,
  store: IfcDataStore,
  doc: CollabSession['doc'],
  entityId: number,
  placement: LocalPlacement,
): void {
  const placementApi = attempt.apis?.placement;
  if (!placementApi) return;
  const { placementAppliedLoc, placementAppliedYaw, placementLeftOut } = attempt;
  const path = pathForEntity(store, entityId);
  if (!path) return;
  let baseline = placementApi.getPlacementBaseline(doc, path);
  if (!baseline) {
    // Parts without a mesh of their own get none at the share. The file has them in place, so all of it is a move.
    baseline = hasOwnFile(store) ? { location: [0, 0, 0] } : placement;
    placementApi.setPlacementBaseline(doc, path, baseline);
  }
  const globalId = toGlobalIdFromModels(get().models, modelId, entityId);

  const target = rt.rendererDeltaForPlacement(baseline, placement);
  const applied = placementAppliedLoc.get(globalId) ?? [0, 0, 0];
  const inc: Vec3 = [target[0] - applied[0], target[1] - applied[1], target[2] - applied[2]];
  const moved = inc.some((value) => Math.abs(value) >= rt.PLACEMENT_EPS);
  const targetYaw = rt.yawOf(placement) - rt.yawOf(baseline);
  const turnedBy = targetYaw - (placementAppliedYaw.get(globalId) ?? 0), turned = Math.abs(turnedBy) >= rt.YAW_EPS;
  if (!moved && !turned) return;

  // Once a part of its moves is missing in the file, the next one alone would put it at a third place.
  const inFile = hasOwnFile(store) && !placementLeftOut.has(globalId);
  if (inFile) {
    const replaced = placementIntoFile(get, modelId, entityId, moved ? inc : [0, 0, 0], turned ? turnedBy : 0);
    // An older edit of a record that no longer places the element would only move the picture back.
    if (replaced) for (const id of replaced) get().invalidateHistoryForEntity(modelId, id);
    else {
      placementLeftOut.add(globalId);
      const name = get().getMutationView(modelId)?.getAttributeMutationsForEntity(entityId).find((edit) => edit.name === 'Name')?.value || store.entities.getName(entityId);
      set({ collabGeometryNotice: translate('notices.collab.placementNotInFile', { name: name || `${store.entities.getTypeName(entityId)} #${entityId}` }) });
    }
  }

  if (moved) {
    get().setPendingMeshTranslations(new Map([[globalId, inc]]));
    placementAppliedLoc.set(globalId, target);
  }
  if (turned) {
    const c = getEntityCenter(roomMeshesFor(get(), modelId), globalId);
    const [x, y, z] = get().pendingMeshTranslations?.get(globalId) ?? [0, 0, 0]; // drawn before the turn
    if (c) get().setPendingMeshRotations(new Map([[globalId, { angle: turnedBy, pivot: [c.x + x, c.y + y, c.z + z] as Vec3 }]]));
    if (c || inFile) placementAppliedYaw.set(globalId, targetYaw); // never into the file twice
  }
}

/** The person who shares follows the room only once it is filled. Take what others moved until then. */
export function takeEarlierPlacements(
  get: () => ViewerState, apis: CollabAttemptApis, doc: CollabSession['doc'],
  take: (modelId: string, entityId: number, placement: LocalPlacement) => void,
): void {
  for (const [path] of apis.geom.iterEntities(doc)) {
    const placement = apis.placement.getEntityPlacement(doc, path), target = placement && roomEntityTargetForPath(get(), path);
    const entityId = target && entityForPath(target.store, path);
    if (placement && target && entityId !== null) take(target.modelId, entityId!, placement);
  }
}
