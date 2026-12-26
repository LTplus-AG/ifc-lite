/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Placements of a shared room, taken into the picture and into the edits of the model it was shared from. */

import type { CollabSession, LocalPlacement, PlacementMoveFrame } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths';
import { hasOwnFile, placementIntoFile } from '@/lib/collab/placement-into-file';
import { ancestorCarrierYawInFile, convertMoveFrameYup, FRAME_YAW_EPS, topologicalPlacementOrder } from '@/lib/collab/placement-move-frame';
import { placementPoints, turnedWithModel, type Vec3 } from '@/lib/collab/placement-point';
import { PLACEMENT_EPS, placementChange, rendererDeltaForPlacement, YAW_EPS, yawOf } from '@/lib/collab/placement-sweep';
import { roomEntityTargetForPath, roomMeshesFor } from '@/lib/collab/room-model-target';
import type { CollabAttempt, CollabAttemptApis, FilePlacement } from '@/lib/collab/session-attempt';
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
  isRetry = false,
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
  const beforeEntry = placed?.file.get(entityId);
  const before = beforeEntry?.plainMove ?? beforeEntry?.move ?? ([0, 0, 0] as Vec3);
  if (own && !placementApi.getPlacementPoint(doc, path)) { // shared by an older version
    const state = get(), at = placementPoints(state, modelId)(entityId);
    const here = standsAt(state, modelId, globalId);
    const shownBefore = displayedMove(state, modelId, before, here ? [here[0] - before[0], here[1] - before[1], here[2] - before[2]] : null);
    if (at) placementApi.setPlacementPoint(doc, path, [at[0] - shownBefore[0], at[1] - shownBefore[1], at[2] - shownBefore[2]]);
  }

  if (own) reconcileFile(attempt, get, set, modelId, store, doc, path, placementApi, entityId, globalId, baseline, placement, isRetry);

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
  const at = placementPoints(state, modelId)(entityId);
  const entry = attempt.placementsFor(store).file.get(entityId);
  const move = entry?.plainMove ?? entry?.move ?? ([0, 0, 0] as Vec3);
  if (!at) return null;
  const [x, y, z] = displayedMove(state, modelId, [target[0] - move[0], target[1] - move[1], target[2] - move[2]], standsAt(state, modelId, globalId)); // not in the file
  return [at[0] + x, at[1] + y, at[2] + z];
}

function leftOutNotice(placementLeftOut: ReadonlyMap<number, string>): string {
  const names = [...placementLeftOut.values()];
  return translate('notices.collab.placementNotInFile', {
    name: names.slice(-5).join(', ') + (names.length > 5 ? ', …' : ''),
  });
}

/**
 * Invalidate local undo/redo history for `entityId` without letting the generic
 * "history cleared" notice overwrite an active `placementNotInFile` warning.
 */
export function invalidateHistoryPreservingLeftOutNotice(
  get: () => ViewerState, set: (partial: Partial<ViewerState>) => void,
  modelId: string, entityId: number, placementLeftOut: ReadonlyMap<number, string>,
  priorLeftOutNotice?: string | null,
): void {
  const prev = get().collabGeometryNotice;
  get().invalidateHistoryForEntity(modelId, entityId);
  if (placementLeftOut.size === 0 || !prev) return;
  const currentLeftOut = leftOutNotice(placementLeftOut);
  if ((prev === currentLeftOut || (priorLeftOutNotice && prev === priorLeftOutNotice)) && get().collabGeometryNotice !== currentLeftOut) {
    set({ collabGeometryNotice: currentLeftOut });
  }
}

function sameClock(a?: readonly [number, number], b?: readonly [number, number]): boolean {
  return Boolean(a && b && a[0] === b[0] && a[1] === b[1]);
}

/**
 * True only when the owner's `file` already holds the exact state recorded by
 * an invalidated `'turned'` note (`plainMove` matches `note.location - baseline`
 * and `move` at `note.carrierYaw` matches `note.framedMove`). When false (e.g.
 * owner reconnected after missing the noted move), applying a plain delta over
 * the invalidated note would silently drift the file (#14913).
 */
function ownerHasNoteState(
  has: FilePlacement | undefined,
  baseline: LocalPlacement,
  note: PlacementMoveFrame | null,
): boolean {
  if (!has || !note || note.framedMove === null) return false;
  const notePlainYup = rendererDeltaForPlacement(baseline, { location: [note.location[0], note.location[1], note.location[2]] });
  const prevPlain = has.plainMove ?? has.move;
  const tol = Math.max(PLACEMENT_EPS, 1e-11 * Math.max(
    Math.abs(note.location[0]), Math.abs(note.location[1]), Math.abs(note.location[2]), 1,
  ));
  if (
    Math.abs(prevPlain[0] - notePlainYup[0]) > tol
    || Math.abs(prevPlain[1] - notePlainYup[1]) > tol
    || Math.abs(prevPlain[2] - notePlainYup[2]) > tol
  ) return false;
  const noteFramedYup: Vec3 = [note.framedMove[0], note.framedMove[2], -note.framedMove[1]];
  const hasAtNoteYaw = convertMoveFrameYup(has.move, has.carrierYaw ?? 0, note.carrierYaw);
  return (
    Math.abs(hasAtNoteYaw[0] - noteFramedYup[0]) <= tol
    && Math.abs(hasAtNoteYaw[1] - noteFramedYup[1]) <= tol
    && Math.abs(hasAtNoteYaw[2] - noteFramedYup[2]) <= tol
  );
}

/** The file's half of `reconcilePlacement`: all that is missing in it, or nothing and a message. */
function reconcileFile(
  attempt: CollabAttempt, get: () => ViewerState, set: (partial: Partial<ViewerState>) => void,
  modelId: string, store: IfcDataStore, doc: CollabSession['doc'], path: string, placementApi: CollabAttemptApis['placement'],
  entityId: number, globalId: number, baseline: LocalPlacement, placement: LocalPlacement, isRetry: boolean,
): void {
  const { file } = attempt.placementsFor(store), { placementLeftOut } = attempt;
  const has = file.get(entityId);
  const view = get().mutationViews.get(modelId);
  const fileCarrier = ancestorCarrierYawInFile(
    store, view, file, placementLeftOut,
    (localId) => toGlobalIdFromModels(get().models, modelId, localId), doc, placementApi, entityId,
  );
  const moveFrame = placementApi.getPlacementMoveFrame?.(doc, path) ?? null;
  const rawTarget = rendererDeltaForPlacement(baseline, placement);
  const fileYawNow = fileCarrier?.yaw ?? (has?.carrierYaw ?? 0);
  const hasMoveAtNow: Vec3 = has
    ? convertMoveFrameYup(has.move, has.carrierYaw ?? 0, fileYawNow)
    : [0, 0, 0];
  const prevPlain = has?.plainMove ?? has?.move ?? ([0, 0, 0] as Vec3);
  const useFrame = moveFrame !== null && moveFrame.framedMove !== null && fileCarrier !== null;
  let target: Vec3, move: Vec3;
  if (useFrame) {
    const framedYup: Vec3 = [moveFrame.framedMove![0], moveFrame.framedMove![2], -moveFrame.framedMove![1]];
    target = convertMoveFrameYup(framedYup, moveFrame.carrierYaw, fileYawNow);
    move = [target[0] - hasMoveAtNow[0], target[1] - hasMoveAtNow[1], target[2] - hasMoveAtNow[2]];
  } else {
    // Unframed/invalid/unknown fallback: safe only while the ancestor yaw in the file has not
    // changed since the owner last synced this element (`ambiguousOrder` refuses + warns otherwise).
    move = [rawTarget[0] - prevPlain[0], rawTarget[1] - prevPlain[1], rawTarget[2] - prevPlain[2]];
    target = [hasMoveAtNow[0] + move[0], hasMoveAtNow[1] + move[1], hasMoveAtNow[2] + move[2]];
  }
  const targetYaw = yawOf(placement) - yawOf(baseline);
  const byYaw = targetYaw - (has?.yaw ?? 0);
  const yaw = byYaw - 2 * Math.PI * Math.round(byYaw / (2 * Math.PI));
  const moved = move.some((value) => Math.abs(value) >= PLACEMENT_EPS), turned = Math.abs(yaw) >= YAW_EPS;
  const change = moved || turned ? { target, targetYaw, move: moved ? move : ([0, 0, 0] as Vec3), yaw: turned ? yaw : 0 } : null;
  const invalidFrame = !useFrame ? (placementApi.placementMoveFrameInvalid?.(doc, path) ?? false) : false;
  const staleNote = !useFrame && invalidFrame === 'turned'
    ? (placementApi.getPlacementMoveFrame?.(doc, path, { includeInvalid: true }) ?? null)
    : null;
  const sawTurnedNote = staleNote !== null
    && (sameClock(has?.seenNoteClock, staleNote.xformClock) || ownerHasNoteState(has, baseline, staleNote));
  const unseenTurnedNote = invalidFrame === 'turned' && !sawTurnedNote;
  const frameUnknown = moveFrame?.framedMove === null
    || invalidFrame === 'unknown'
    || unseenTurnedNote
    || (placementLeftOut.has(globalId) && invalidFrame === 'turned');
  const ancestorTurnCountNow = fileCarrier?.ancestorTurnCount ?? (has?.ancestorTurnCount ?? 0);
  // Also refuses a never-synced element (`has === undefined`, count 0) receiving an unframed move after an
  // earlier ancestor turn (count > 0), since the owner cannot distinguish it from an offline move made before the turn.
  const ancestorTurnedSinceSync = ancestorTurnCountNow !== (has?.ancestorTurnCount ?? 0)
    || Math.abs(fileYawNow - (has?.carrierYaw ?? 0)) > FRAME_YAW_EPS;
  const ambiguousOrder = !useFrame && (
    frameUnknown
    || (moved && (fileCarrier === null || ancestorTurnedSinceSync))
  );
  const written = change && !fileCarrier?.omittedAncestor && !ambiguousOrder ? placementIntoFile(get, modelId, entityId, change.move, change.yaw) : null;
  const priorLeftOutNotice = placementLeftOut.size > 0 ? leftOutNotice(placementLeftOut) : null;
  const clearedLeftOut = ((!change && !ambiguousOrder) || Boolean(written)) && placementLeftOut.delete(globalId);
  const nextSeenNoteClock = useFrame
    ? moveFrame.xformClock
    : (sawTurnedNote ? staleNote.xformClock : has?.seenNoteClock);
  if (written && change) {
    // Undoing an older edit of these records would take this move out of the file, or move only the picture.
    for (const id of written) invalidateHistoryPreservingLeftOutNotice(get, set, modelId, id, placementLeftOut, priorLeftOutNotice);
    file.set(entityId, {
      move: moved ? change.target : hasMoveAtNow,
      plainMove: (moved || useFrame) ? rawTarget : prevPlain,
      yaw: turned ? change.targetYaw : (has?.yaw ?? 0),
      carrierYaw: fileYawNow,
      turnCount: turned ? (has?.turnCount ?? 0) + 1 : (has?.turnCount ?? 0),
      ancestorTurnCount: ancestorTurnCountNow,
      seenNoteClock: nextSeenNoteClock,
    });
  } else if (!change && !ambiguousOrder) {
    if (has || rawTarget.some((v) => Math.abs(v) >= PLACEMENT_EPS) || target.some((v) => Math.abs(v) >= PLACEMENT_EPS) || Math.abs(targetYaw) >= YAW_EPS) {
      file.set(entityId, {
        move: hasMoveAtNow,
        plainMove: useFrame ? rawTarget : prevPlain,
        yaw: has?.yaw ?? 0,
        carrierYaw: fileYawNow,
        turnCount: has?.turnCount ?? 0,
        ancestorTurnCount: ancestorTurnCountNow,
        seenNoteClock: nextSeenNoteClock,
      });
    }
  } else if (!placementLeftOut.has(globalId)) {
    const name = get().getMutationView(modelId)?.getAttributeMutationsForEntity(entityId).find((edit) => edit.name === 'Name')?.value || store.entities.getName(entityId);
    placementLeftOut.set(globalId, name || `${store.entities.getTypeName(entityId)} #${entityId}`);
    // One message can replace another before it is read, so each names them all.
    set({ collabGeometryNotice: leftOutNotice(placementLeftOut) });
  }
  if (!isRetry && clearedLeftOut && placementLeftOut.size > 0) {
    const idOffset = get().models.get(modelId)?.idOffset ?? 0;
    const retries = new Map<number, LocalPlacement>();
    for (const otherGlobalId of placementLeftOut.keys()) {
      const otherLocal = otherGlobalId - idOffset;
      if (otherLocal === entityId) continue;
      const otherPath = pathForEntity(store, otherLocal);
      const otherPlacement = otherPath ? placementApi.getEntityPlacement(doc, otherPath) : null;
      if (otherPlacement) retries.set(otherLocal, otherPlacement);
    }
    for (const otherId of topologicalPlacementOrder(store, view, retries.keys())) {
      reconcilePlacement(attempt, get, set, modelId, store, doc, otherId, retries.get(otherId)!, true);
    }
  }
}

/** The person who shares follows the room only once it is filled. Take what others moved until then. */
export function takeEarlierPlacements(
  get: () => ViewerState, apis: CollabAttemptApis, doc: CollabSession['doc'],
  take: (modelId: string, entityId: number, placement: LocalPlacement) => void,
  attempt?: CollabAttempt | null,
): void {
  const byModel = new Map<string, { store: IfcDataStore; items: Map<number, LocalPlacement> }>();
  for (const [path] of apis.geom.iterEntities(doc)) {
    const placement = apis.placement.getEntityPlacement(doc, path);
    if (!placement) continue; // nobody moved it
    const target = roomEntityTargetForPath(get(), path), entityId = target && entityForPath(target.store, path);
    if (!target || entityId === null || get().getMutationView(target.modelId)?.isDeleted(entityId)) continue;
    const start = apis.placement.getPlacementBaseline(doc, path);
    const own = hasOwnFile(target.store);
    const hasFileMove = Boolean(own && attempt?.placementsFor(target.store).file.has(entityId));
    const hasMoveFrame = Boolean(apis.placement.getPlacementMoveFrame?.(doc, path, { includeInvalid: true }));
    // An IFCX file gives every element a placement. Also take elements whose plain sum returned to start when the file or moveFrame still holds a move.
    if (start ? (Boolean(placementChange(start, placement)) || hasFileMove || hasMoveFrame) : own) {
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
