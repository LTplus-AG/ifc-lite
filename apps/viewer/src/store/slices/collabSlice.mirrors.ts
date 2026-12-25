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
import type { IfcDataStore } from '@ifc-lite/parser';
import { deletedRoomEntity } from '@/lib/collab/deleted-room-entities';
import { pathForEntity } from '@/lib/collab/entity-paths';
import type { CollabAttempt, CollabAttemptApis } from '@/lib/collab/session-attempt';
import { toGlobalIdFromModels } from '../globalId.js';
import type { FederatedModel } from '../types.js';
import type { CollabSessionRuntime } from './collabSlice.types.js';
import { currentPlacement, reportUnpublishedRoomEdit } from './collabSlice.createMirror.js';

export { readRoomEntityPlacement, runMirrorEntityCreate } from './collabSlice.createMirror.js';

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
  modelId: string;
  entityId: number;
  deltaIfc: [number, number, number];
  deltaYaw: number;
  setNotice?: (message: string) => void;
}): boolean {
  const { session, store, attempt, apis, rt, models, modelId, entityId, deltaIfc, deltaYaw, setNotice } = params;
  const { doc: docApi, placement: placementApi } = apis;
  const path = pathForEntity(store, entityId);
  if (!path) {
    if (setNotice) reportUnpublishedRoomEdit(setNotice, modelId, entityId, 'placement');
    return false;
  }
  const baseline = placementApi.getPlacementBaseline(session.doc, path);
  const prev =
    placementApi.getEntityPlacement(session.doc, path) ?? baseline ?? { location: [0, 0, 0] };
  const next = composePlacement(prev, deltaIfc, deltaYaw);
  const sent = rt.mirrorPlacement(docApi, session, store, entityId, next);
  if (!sent) {
    if (setNotice) reportUnpublishedRoomEdit(setNotice, modelId, entityId, 'placement');
    return false;
  }
  // The local mesh was already moved/rotated by the edit path; record the
  // resulting baked offset + yaw so we don't double-apply on a later remote
  // edit (and so a remote edit computes the correct incremental).
  const globalId = toGlobalIdFromModels(models, modelId, entityId);
  noteAppliedPlacement(attempt, rt, globalId, baseline, next);
  return true;
}

/** The mesh on screen is at `placement` already. */
function noteAppliedPlacement(attempt: CollabAttempt, rt: CollabSessionRuntime, globalId: number,
  baseline: LocalPlacement | null, placement: LocalPlacement | null): void {
  if (!placement) return;
  attempt.placementAppliedLoc.set(globalId, rt.rendererDeltaForPlacement(baseline, placement));
  attempt.placementAppliedYaw.set(globalId, rt.yawOf(placement) - rt.yawOf(baseline));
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
  const prev = currentPlacement(placementApi, session, path);
  const next: LocalPlacement = {
    location: [
      prev.location[0] + deltaIfc[0],
      prev.location[1] + deltaIfc[1],
      prev.location[2] + deltaIfc[2],
    ],
    axis: prev.axis,
    refDirection: prev.refDirection,
  };
  rt.mirrorPlacement(docApi, session, store, entityId, next);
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
  const prev = currentPlacement(placementApi, session, path);
  const next = composePlacement(prev, [0, 0, 0], deltaYaw);
  rt.mirrorPlacement(docApi, session, store, entityId, next);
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
  noteAppliedPlacement(attempt, rt, toGlobalIdFromModels(models, modelId, entityId),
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
  models: Map<string, FederatedModel>;
  modelId: string;
  entityId: number;
  meshes: readonly MeshData[];
}): void {
  const {
    session, store, attempt, geom, getRuntime, setGeometryNotice,
    models, modelId, entityId, meshes,
  } = params;
  const path = pathForEntity(store, entityId);
  if (!path) return;
  const globalId = toGlobalIdFromModels(models, modelId, entityId);
  attempt.placementAppliedLoc.delete(globalId);
  attempt.placementAppliedYaw.delete(globalId);
  void (async () => {
    try {
      const blobStore = await attempt.blobStore();
      const rt = getRuntime();
      if (!attempt.live || !rt) return;
      const report = await rt.seedGeometryToRoom(geom, session, blobStore, meshes, () => path, {
        replace: true,
      });
      if (!attempt.live) return;
      if (report.seeded === 0) {
        console.error('[collab] mirror resize geometry failed:', report);
        setGeometryNotice('The updated geometry could not be shared with the room.');
      }
    } catch (err) {
      if (!attempt.live) return;
      console.error('[collab] mirror resize geometry failed:', err);
      setGeometryNotice('The updated geometry could not be shared with the room.');
    }
  })();
}
