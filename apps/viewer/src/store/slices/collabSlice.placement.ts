/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Placements of a shared room, taken into the picture and into the edits of the model it was shared from. */

import type { CollabSession, LocalPlacement } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths';
import { hasOwnFile, placementIntoFile } from '@/lib/collab/placement-into-file';
import { ancestorCarrierYawInDoc, rotateYupXZ, topologicalPlacementOrder } from '@/lib/collab/placement-move-frame';
import { placementPoints, turnedWithModel, type Vec3 } from '@/lib/collab/placement-point';
import { PLACEMENT_EPS, placementChange, rendererDeltaForPlacement, YAW_EPS, yawOf } from '@/lib/collab/placement-sweep';
import { roomEntityTargetForPath, roomMeshesFor } from '@/lib/collab/room-model-target';
import type { CollabAttempt, CollabAttemptApis } from '@/lib/collab/session-attempt';
import { displayedMove } from '@/lib/model-placement/displayed-move';
import { moveElementMesh, standsAt } from '@/lib/model-placement/move-element';
import { moveInModelAxes } from '@/lib/model-placement/parent-axes';
import { resolve as translate } from '@/i18n/registry';
import { getEntityCenter } from '@/utils/viewportUtils';
import type { ViewerState } from '../index.js';
import { toGlobalIdFromModels } from '../globalId.js';

/** A move along the axes the element is stored in, along those of its model (both IFC, Z-up), as the room holds it. */
export function moveAlongModel(state: ViewerState, modelId: string, entityId: number, move: Vec3): Vec3 {
  if (move.every((value) => value === 0)) return move; // a turn alone
  const [x, y, z] = moveInModelAxes(state, modelId, entityId, move);
  return [x, 0 - z, y];
}

/** A turn about the element's own vertical axis, about the model's vertical axis, as the room holds it. */
export function yawAlongModel(state: ViewerState, modelId: string, entityId: number, yaw: number): number {
  if (yaw === 0) return 0;
  return moveInModelAxes(state, modelId, entityId, [0, 0, 1])[1] < 0 ? -yaw : yaw;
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
  const path = pathForEntity(store, entityId);
  if (!path) return;
  const own = hasOwnFile(store);
  let baseline = placementApi.getPlacementBaseline(doc, path);
  if (!baseline) {
    // Parts without a mesh of their own get none at the share. The file has them in place, so all of it is a move.
    baseline = own ? { location: [0, 0, 0] } : placement;
    placementApi.setPlacementBaseline(doc, path, baseline);
  }
  const globalId = toGlobalIdFromModels(get().models, modelId, entityId);
  const placed = own ? attempt.placementsFor(store) : null;
  const appliedKey = own ? entityId : globalId;
  const appliedLoc = placed ? placed.loc : attempt.placementAppliedLoc;
  const appliedYaw = placed ? placed.yaw : attempt.placementAppliedYaw;
  const { move: before } = placed?.file.get(entityId) ?? { move: [0, 0, 0] };
  if (own && !placementApi.getPlacementPoint(doc, path)) { // shared by an older version
    const state = get(), at = placementPoints(state, modelId)(entityId);
    const here = standsAt(state, modelId, globalId);
    const shownBefore = displayedMove(state, modelId, before, here ? [here[0] - before[0], here[1] - before[1], here[2] - before[2]] : null);
    if (at) placementApi.setPlacementPoint(doc, path, [at[0] - shownBefore[0], at[1] - shownBefore[1], at[2] - shownBefore[2]]);
  }

  if (own) reconcileFile(attempt, get, set, modelId, store, doc, path, placementApi, entityId, globalId, baseline, placement);

  const change = placementChange(baseline, placement, appliedLoc.get(appliedKey), appliedYaw.get(appliedKey));
  if (!change) return;
  const { target, targetYaw, move, yaw } = change;
  if (move.some((value) => value !== 0)) {
    moveElementMesh(get(), modelId, globalId, move);
    appliedLoc.set(appliedKey, target);
  }
  if (yaw !== 0) {
    const c = getEntityCenter(roomMeshesFor(get(), modelId), globalId);
    if (c) {
      const [x, y, z] = get().pendingMeshTranslations?.get(globalId) ?? [0, 0, 0]; // drawn before the turn
      const pivot = turnPoint(attempt, get(), modelId, store, entityId, globalId, placementApi.getPlacementPoint(doc, path), target) ?? [c.x + x, c.y + y, c.z + z];
      get().setPendingMeshRotations(new Map([[globalId, { angle: yaw, pivot }]]));
      appliedYaw.set(appliedKey, targetYaw);
    }
  }
}

/** What an element is turned about here once the room's move `target` is drawn: where its own placement stands then, as in the file. */
function turnPoint(
  attempt: CollabAttempt, state: ViewerState, modelId: string, store: IfcDataStore, entityId: number, globalId: number,
  start: Vec3 | null, target: Vec3,
): Vec3 | null {
  if (!hasOwnFile(store)) return start && turnedWithModel(modelId, [start[0] + target[0], start[1] + target[1], start[2] + target[2]]);
  const at = placementPoints(state, modelId)(entityId), { move } = attempt.placementsFor(store).file.get(entityId) ?? { move: [0, 0, 0] };
  if (!at) return null;
  const [x, y, z] = displayedMove(state, modelId, [target[0] - move[0], target[1] - move[1], target[2] - move[2]], standsAt(state, modelId, globalId)); // not in the file
  return [at[0] + x, at[1] + y, at[2] + z];
}

/** The file's half of `reconcilePlacement`: all that is missing in it, or nothing and a message. */
function reconcileFile(
  attempt: CollabAttempt, get: () => ViewerState, set: (partial: Partial<ViewerState>) => void,
  modelId: string, store: IfcDataStore, doc: CollabSession['doc'], path: string, placementApi: CollabAttemptApis['placement'],
  entityId: number, globalId: number, baseline: LocalPlacement, placement: LocalPlacement,
): void {
  const { file } = attempt.placementsFor(store), { placementLeftOut } = attempt;
  const has = file.get(entityId);
  const carrierYawNow = ancestorCarrierYawInDoc(store, get().mutationViews.get(modelId), doc, placementApi, entityId);
  const moveFrame = placementApi.getPlacementMoveFrame?.(doc, path) ?? null;
  const useFrame = moveFrame !== null && carrierYawNow !== null;
  const rawTarget = rendererDeltaForPlacement(baseline, placement);
  const target: Vec3 = useFrame && Math.abs(carrierYawNow - moveFrame.carrierYaw) > YAW_EPS
    ? rotateYupXZ(rawTarget, carrierYawNow - moveFrame.carrierYaw)
    : rawTarget;
  const hasMove: Vec3 = has
    ? (useFrame && Math.abs(carrierYawNow - (has.carrierYaw ?? 0)) > YAW_EPS
      ? rotateYupXZ(has.move, carrierYawNow - (has.carrierYaw ?? 0))
      : has.move)
    : [0, 0, 0];
  const move: Vec3 = [target[0] - hasMove[0], target[1] - hasMove[1], target[2] - hasMove[2]];
  const targetYaw = yawOf(placement) - yawOf(baseline);
  const byYaw = targetYaw - (has?.yaw ?? 0);
  const yaw = byYaw - 2 * Math.PI * Math.round(byYaw / (2 * Math.PI));
  const moved = move.some((value) => Math.abs(value) >= PLACEMENT_EPS), turned = Math.abs(yaw) >= YAW_EPS;
  const change = moved || turned ? { target, targetYaw, move: moved ? move : ([0, 0, 0] as Vec3), yaw: turned ? yaw : 0 } : null;
  const written = change && placementIntoFile(get, modelId, entityId, change.move, change.yaw);
  if (!change || written) placementLeftOut.delete(globalId);
  if (written) {
    // Undoing an older edit of these records would take this move out of the file, or move only the picture.
    for (const id of written) get().invalidateHistoryForEntity(modelId, id);
    file.set(entityId, { move: change.target, yaw: change.targetYaw, carrierYaw: useFrame ? carrierYawNow : (has?.carrierYaw ?? 0) });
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
  const byModel = new Map<string, { store: IfcDataStore; items: Map<number, LocalPlacement> }>();
  for (const [path] of apis.geom.iterEntities(doc)) {
    const placement = apis.placement.getEntityPlacement(doc, path);
    if (!placement) continue; // nobody moved it
    const target = roomEntityTargetForPath(get(), path), entityId = target && entityForPath(target.store, path);
    if (!target || entityId === null || get().getMutationView(target.modelId)?.isDeleted(entityId)) continue;
    const start = apis.placement.getPlacementBaseline(doc, path);
    // An IFCX file gives every element a placement. Only one that differs from the start is a move.
    if (start ? placementChange(start, placement) : hasOwnFile(target.store)) {
      let entry = byModel.get(target.modelId);
      if (!entry) { entry = { store: target.store, items: new Map() }; byModel.set(target.modelId, entry); }
      entry.items.set(entityId, placement);
    }
  }
  for (const [modelId, { store, items }] of byModel) {
    const ordered = hasOwnFile(store)
      ? topologicalPlacementOrder(store, get().mutationViews.get(modelId), items.keys())
      : [...items.keys()];
    for (const entityId of ordered) take(modelId, entityId, items.get(entityId)!);
  }
}
