/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Outbound mutation-mirror helpers extracted from `collabSlice.ts`.
 *
 * Every caller in `collabSlice.ts` resolves the room store via
 * `roomStoreFor(get(), modelId)` before invoking these helpers so the
 * room-model gate stays self-enforced at every slice action entry point.
 */

import type { CollabSession, LocalPlacement } from '@ifc-lite/collab';
import type { MeshData } from '@ifc-lite/geometry';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { deletedRoomEntity } from '@/lib/collab/deleted-room-entities';
import { collabNotice } from '@/lib/collab/collab-notices';
import { pathForEntity } from '@/lib/collab/entity-paths';
import { ancestorCarrierYawInDoc, ancestorCarrierYawInFile, composeMoveAtCarrierYaw, convertMoveFrameYup, FRAME_YAW_EPS } from '@/lib/collab/placement-move-frame';
import type { BakedFilePlacement, CollabAttempt, CollabAttemptApis } from '@/lib/collab/session-attempt';
import { hasOwnFile } from '@/lib/collab/placement-into-file';
import { placementPoints, type Vec3 } from '@/lib/collab/placement-point';
import { withoutPlacement } from '@/lib/collab/unplaced-shape';
import { displayedMove } from '@/lib/model-placement/displayed-move';
import { standsAt } from '@/lib/model-placement/move-element';
import type { ViewerState } from '../index.js';
import { toGlobalIdFromModels } from '../globalId.js';
import type { FederatedModel } from '../types.js';
import type { CollabSessionRuntime } from './collabSlice.types.js';
import { currentPlacement, reportUnpublishedRoomEdit } from './collabSlice.createMirror.js';

export { readRoomEntityPlacement, runMirrorEntityCreate } from './collabSlice.createMirror.js';

function runTx(session: CollabSession, fn: () => void): void {
  if (typeof session.transact === 'function') session.transact(fn);
  else fn();
}

/**
 * Compose a placement edit — IFC translation `deltaIfc` + yaw `deltaYaw`
 * (radians about Z) — onto a base placement. Translation accumulates; yaw
 * rotates the refDirection (local +X) in the XY plane.
 */
function composePlacement(
  prev: LocalPlacement,
  deltaIfc: [number, number, number],
  deltaYaw: number,
): LocalPlacement {
  const location: [number, number, number] = [
    prev.location[0] + deltaIfc[0],
    prev.location[1] + deltaIfc[1],
    prev.location[2] + deltaIfc[2],
  ];
  let refDirection = prev.refDirection ?? [1, 0, 0];
  if (deltaYaw !== 0) {
    const yaw = Math.atan2(refDirection[1], refDirection[0]) + deltaYaw;
    refDirection = [Math.cos(yaw), Math.sin(yaw), refDirection[2] ?? 0];
  }
  return { location, axis: prev.axis, refDirection };
}

export function applyMirroredPlacementEdit(params: {
  session: CollabSession;
  store: IfcDataStore;
  attempt: CollabAttempt;
  apis: CollabAttemptApis;
  rt: CollabSessionRuntime;
  models: Map<string, FederatedModel>;
  modelPlacement?: ViewerState['modelPlacement'];
  modelId: string;
  entityId: number;
  deltaIfc: [number, number, number];
  deltaYaw: number;
  mutationView?: MutablePropertyView;
  setNotice?: (message: string) => void;
}): boolean {
  const { session, store, attempt, apis, rt, models, modelPlacement, modelId, entityId, deltaIfc, deltaYaw, mutationView, setNotice } = params;
  const { doc: docApi, placement: placementApi } = apis;
  const path = pathForEntity(store, entityId);
  if (!path) {
    if (setNotice) reportUnpublishedRoomEdit(setNotice, modelId, entityId, 'placement');
    return false;
  }
  const hasMove = deltaIfc.some((v) => v !== 0);
  const globalId = toGlobalIdFromModels(models, modelId, entityId);
  const prev = placementToMoveFrom(placementApi, session, path);
  const baseline = placementApi.getPlacementBaseline(session.doc, path);
  const prevFrame = placementApi.getPlacementMoveFrame?.(session.doc, path) ?? null;
  const invalidFrame = placementApi.placementMoveFrameInvalid?.(session.doc, path) ?? false;
  const leftOutUnframed = attempt.placementLeftOut.has(globalId)
    && (prevFrame === null || prevFrame.framedMove === null);
  const currentCarrierYaw = hasMove
    ? ancestorCarrierYawInDoc(store, mutationView, session.doc, placementApi, entityId)
    : 'unavailable';
  const movePlan = hasMove
    ? (leftOutUnframed
      ? {
        nextLocation: [prev.location[0] + deltaIfc[0], prev.location[1] + deltaIfc[1], prev.location[2] + deltaIfc[2]] as Vec3,
        frameAction: 'set' as const,
        carrierYaw: typeof currentCarrierYaw === 'number' ? currentCarrierYaw : 0,
        framedMove: null,
      }
      : composeMoveAtCarrierYaw(prev, baseline, prevFrame, currentCarrierYaw, deltaIfc, invalidFrame))
    : null;
  const baseForTurn: LocalPlacement = movePlan ? { ...prev, location: movePlan.nextLocation } : prev;
  const next = composePlacement(baseForTurn, [0, 0, 0], deltaYaw);
  const own = hasOwnFile(store);
  let missingPoint: Vec3 | null = null;
  if (own && deltaYaw !== 0 && !placementApi.getPlacementPoint(session.doc, path)) {
    const at = placementPoints({ models, mutationViews: mutationView ? new Map([[modelId, mutationView]]) : new Map() }, modelId)(entityId);
    if (at) {
      const prevEntry = attempt.placementsFor(store).file.get(entityId);
      const beforePlain = prevEntry?.plainMove ?? prevEntry?.move ?? ([0, 0, 0] as Vec3);
      const shownBefore = modelPlacement
        ? displayedMove({ models, modelPlacement }, modelId, beforePlain, null)
        : beforePlain;
      missingPoint = [at[0] - shownBefore[0], at[1] - shownBefore[1], at[2] - shownBefore[2]];
    }
  }
  let sent = false;
  runTx(session, () => {
    if (missingPoint) placementApi.setPlacementPoint(session.doc, path, missingPoint);
    sent = rt.mirrorPlacement(docApi, session, store, entityId, next);
    if (!sent) return;
    if (movePlan) {
      if (movePlan.frameAction === 'set' && movePlan.carrierYaw !== undefined) {
        placementApi.setPlacementMoveFrame?.(session.doc, path, movePlan.carrierYaw, movePlan.framedMove);
      }
    } else if (leftOutUnframed) {
      placementApi.setPlacementMoveFrame?.(session.doc, path, 0, null);
    } else if (prevFrame) {
      placementApi.setPlacementMoveFrame?.(session.doc, path, prevFrame.carrierYaw, prevFrame.framedMove);
    }
  });
  if (!sent) {
    if (setNotice) reportUnpublishedRoomEdit(setNotice, modelId, entityId, 'placement');
    return false;
  }
  // The local mesh was already moved/rotated by the edit path; record the
  // resulting baked offset + yaw so we don't double-apply on a later remote
  // edit (and so a remote edit computes the correct incremental).
  noteAppliedPlacement(attempt, store, rt, entityId, globalId, baseline, next);
  if (own) {
    // The own edit alone went into the file, whatever else the room holds.
    const { file } = attempt.placementsFor(store);
    const prevFile = file.get(entityId) ?? { move: [0, 0, 0] as Vec3, plainMove: [0, 0, 0] as Vec3, yaw: 0, carrierYaw: 0 };
    const prevPlain = prevFile.plainMove ?? prevFile.move;
    const fileCarrier = ancestorCarrierYawInFile(
      store, mutationView, file, attempt.placementLeftOut,
      (localId) => toGlobalIdFromModels(models, modelId, localId), session.doc, placementApi, entityId,
    );
    const carrierYawNow = fileCarrier?.yaw ?? (prevFile.carrierYaw ?? 0);
    const rotatedPrev = convertMoveFrameYup(prevFile.move, prevFile.carrierYaw ?? 0, carrierYawNow);
    const by: Vec3 = [deltaIfc[0], deltaIfc[2], -deltaIfc[1]];
    const prevTurnCount = prevFile.turnCount ?? 0;
    const ancestorTurnCount = fileCarrier?.ancestorTurnCount ?? (prevFile.ancestorTurnCount ?? 0);
    const writtenFrame = placementApi.getPlacementMoveFrame?.(session.doc, path) ?? null;
    const seenNoteClock = writtenFrame && writtenFrame.framedMove !== null
      ? writtenFrame.xformClock
      : prevFile.seenNoteClock;
    file.set(entityId, {
      move: [rotatedPrev[0] + by[0], rotatedPrev[1] + by[1], rotatedPrev[2] + by[2]],
      plainMove: [prevPlain[0] + by[0], prevPlain[1] + by[1], prevPlain[2] + by[2]],
      yaw: prevFile.yaw + deltaYaw,
      carrierYaw: carrierYawNow,
      turnCount: Math.abs(deltaYaw) > FRAME_YAW_EPS ? prevTurnCount + 1 : prevTurnCount,
      ancestorTurnCount,
      seenNoteClock,
    });
  }
  return true;
}

/** The mesh on screen is at `placement` already. */
function noteAppliedPlacement(attempt: CollabAttempt, store: IfcDataStore, rt: CollabSessionRuntime, entityId: number, globalId: number,
  baseline: LocalPlacement | null, placement: LocalPlacement | null): void {
  if (!placement) return;
  const own = hasOwnFile(store), key = own ? entityId : globalId;
  const placed = own ? attempt.placementsFor(store) : null;
  (placed ? placed.loc : attempt.placementAppliedLoc).set(key, rt.rendererDeltaForPlacement(baseline, placement));
  (placed ? placed.yaw : attempt.placementAppliedYaw).set(key, rt.yawOf(placement) - rt.yawOf(baseline));
}
/**
 * The same for an edit, which adds to it. An element without a mesh got no
 * baseline at the share: what it has before its first move is where it starts.
 * Left to whoever receives the move, the start would be the place after it.
 */
function placementToMoveFrom(
  placementApi: CollabAttemptApis['placement'],
  session: CollabSession,
  path: NonNullable<ReturnType<typeof pathForEntity>>,
): LocalPlacement {
  const placement = currentPlacement(placementApi, session, path);
  if (!placementApi.getPlacementBaseline(session.doc, path)) placementApi.setPlacementBaseline(session.doc, path, placement);
  return placement;
}

export function applyCollabTranslateEntity(params: {
  session: CollabSession;
  store: IfcDataStore;
  apis: CollabAttemptApis;
  rt: CollabSessionRuntime;
  entityId: number;
  deltaIfc: [number, number, number];
  reconcile: (next: LocalPlacement) => void;
}): boolean {
  const { session, store, apis, rt, entityId, deltaIfc, reconcile } = params;
  const { doc: docApi, placement: placementApi } = apis;
  const path = pathForEntity(store, entityId);
  if (!path) return false;
  const prev = placementToMoveFrom(placementApi, session, path);
  const baseline = placementApi.getPlacementBaseline(session.doc, path);
  const prevFrame = placementApi.getPlacementMoveFrame?.(session.doc, path) ?? null;
  const invalidFrame = placementApi.placementMoveFrameInvalid?.(session.doc, path) ?? false;
  const currentCarrierYaw = ancestorCarrierYawInDoc(store, null, session.doc, placementApi, entityId);
  const movePlan = composeMoveAtCarrierYaw(prev, baseline, prevFrame, currentCarrierYaw, deltaIfc, invalidFrame);
  const next: LocalPlacement = {
    location: movePlan.nextLocation,
    axis: prev.axis,
    refDirection: prev.refDirection,
  };
  runTx(session, () => {
    if (!rt.mirrorPlacement(docApi, session, store, entityId, next)) return;
    if (movePlan.frameAction === 'set' && movePlan.carrierYaw !== undefined) {
      placementApi.setPlacementMoveFrame?.(session.doc, path, movePlan.carrierYaw, movePlan.framedMove);
    }
  });
  reconcile(next);
  return true;
}

export function applyCollabRotateEntity(params: {
  session: CollabSession;
  store: IfcDataStore;
  apis: CollabAttemptApis;
  rt: CollabSessionRuntime;
  entityId: number;
  deltaYaw: number;
  reconcile: (next: LocalPlacement) => void;
}): boolean {
  const { session, store, apis, rt, entityId, deltaYaw, reconcile } = params;
  const { doc: docApi, placement: placementApi } = apis;
  const path = pathForEntity(store, entityId);
  if (!path) return false;
  const prev = placementToMoveFrom(placementApi, session, path);
  const prevFrame = placementApi.getPlacementMoveFrame?.(session.doc, path) ?? null;
  const next = composePlacement(prev, [0, 0, 0], deltaYaw);
  runTx(session, () => {
    if (!rt.mirrorPlacement(docApi, session, store, entityId, next)) return;
    if (prevFrame) placementApi.setPlacementMoveFrame?.(session.doc, path, prevFrame.carrierYaw, prevFrame.framedMove);
  });
  reconcile(next);
  return true;
}

/** Give the room back an element deleted here, as it was. Reports whether the restored record already carries geometry,
 *  or false when nothing is noted of it. */
export function runMirrorEntityRestore(params: {
  session: CollabSession;
  store: IfcDataStore;
  attempt: CollabAttempt;
  apis: CollabAttemptApis;
  rt: CollabSessionRuntime;
  models: Map<string, FederatedModel>;
  modelId: string;
  entityId: number;
}): 'with-geometry' | 'without-geometry' | false {
  const { session, store, attempt, apis, rt, models, modelId, entityId } = params;
  const path = pathForEntity(store, entityId), before = path && deletedRoomEntity(session.doc, path);
  if (!path || !before) return false;
  session.transact(() => apis.doc.createEntity(session.doc, path, { ...before, stampCreatedAt: false }));
  noteAppliedPlacement(attempt, store, rt, entityId, toGlobalIdFromModels(models, modelId, entityId),
    apis.placement.getPlacementBaseline(session.doc, path), apis.placement.getEntityPlacement(session.doc, path));
  return before.geometryRef?.geomIds?.length ? 'with-geometry' : 'without-geometry';
}
export function runMirrorEntityGeometry(params: {
  session: CollabSession;
  store: IfcDataStore;
  attempt: CollabAttempt;
  geom: CollabAttemptApis['geom'];
  getRuntime: () => CollabSessionRuntime | null;
  setGeometryNotice: (message: string) => void;
  state: Pick<ViewerState, 'models' | 'modelPlacement' | 'setPendingMeshTranslations' | 'pendingElementMoves' | 'pendingMeshRotations'>;
  modelId: string;
  entityId: number;
  meshes: readonly MeshData[];
  /** Where its own placement stands now, as `meshes` have it. */
  point: Vec3 | null;
  /** File placements captured when a remesh read the IFC store (before any mid-remesh peer moves). */
  bakedPlacement?: BakedFilePlacement;
}): void {
  const {
    session, store, attempt, geom, getRuntime, setGeometryNotice,
    state, modelId, entityId, meshes, point, bakedPlacement,
  } = params;
  const path = pathForEntity(store, entityId);
  if (!path) return;
  const globalId = toGlobalIdFromModels(state.models, modelId, entityId);
  let shape = meshes, start: Vec3 | null = null;
  if (!hasOwnFile(store)) {
    // Moves by others are not in the edits here, so the new shape, made from them, is without those moves.
    attempt.placementAppliedLoc.delete(globalId);
    attempt.placementAppliedYaw.delete(globalId);
  } else {
    // It has the moves that were in the file when it was meshed. Everyone applies the plain room sum on top of the shape (#14949, #14913).
    const placed = attempt.placementsFor(store);
    const live = placed.file.get(entityId) ?? { move: [0, 0, 0], plainMove: [0, 0, 0], yaw: 0 };
    const baked = bakedPlacement ? bakedPlacement(attempt.roomId, entityId) : live;
    const bakedPlain = baked.plainMove ?? baked.move;
    const at = standsAt(state, modelId, globalId);
    const from: Vec3 | null = at && [at[0] - bakedPlain[0], at[1] - bakedPlain[1], at[2] - bakedPlain[2]];
    const shown = displayedMove(state, modelId, bakedPlain, from);
    // Drift is the real file distance written while the remesh ran (framed in the same file yaw).
    const liveYaw = live.carrierYaw ?? 0;
    const bakedAtLive = convertMoveFrameYup(baked.move, baked.carrierYaw ?? 0, liveYaw);
    const driftInModel: Vec3 = [live.move[0] - bakedAtLive[0], live.move[1] - bakedAtLive[1], live.move[2] - bakedAtLive[2]];
    const drift = driftInModel.some((v) => v !== 0) ? displayedMove(state, modelId, driftInModel, at) : [0, 0, 0] as const;
    const meshPoint: Vec3 | null = point && [point[0] - drift[0], point[1] - drift[1], point[2] - drift[2]];
    shape = withoutPlacement(meshes, shown, baked.yaw, meshPoint);
    start = meshPoint && [meshPoint[0] - shown[0], meshPoint[1] - shown[1], meshPoint[2] - shown[2]];
    placed.loc.set(entityId, bakedPlain);
    placed.yaw.set(entityId, baked.yaw);
    attempt.apis?.placement.setPlacementBaseline(session.doc, path, { location: [0, 0, 0] }); // where it has none yet
  }
  const superseded = attempt.sendShape(path);
  void (async () => {
    try {
      const blobStore = await attempt.blobStore();
      const rt = getRuntime();
      if (!attempt.live || !rt) return;
      const report = await rt.seedGeometryToRoom(geom, session, blobStore, shape, () => path, {
        replace: true, superseded,
        onReplace: () => { if (start) attempt.apis?.placement.setPlacementPoint(session.doc, path, start); },
      });
      if (!attempt.live || superseded()) return;
      if (report.seeded === 0) {
        console.error('[collab] mirror resize geometry failed:', report);
        setGeometryNotice(collabNotice.updatedGeometryNotShared());
      }
    } catch (err) {
      if (!attempt.live || superseded()) return;
      console.error('[collab] mirror resize geometry failed:', err);
      setGeometryNotice(collabNotice.updatedGeometryNotShared());
    }
  })();
}
