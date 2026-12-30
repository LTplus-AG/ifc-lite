/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy runtime bundle for active collaboration sessions, dynamically imported
 * inside `collabSlice.startCollab` alongside `@ifc-lite/collab` so seeding,
 * reconstruction, CRDT mutation bridging, and `@ifc-lite/ifcx` stay off the
 * initial viewer boot bundle.
 */

import type { CollabSession, LocalPlacement, ModelSlotRef } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ViewerModelPayload } from '@/hooks/ingest/viewerModelIngest';
import { resolve as translate } from '@/i18n/registry';
import { collabServerUrl } from './config';
import { followEarlierEdits } from './owner-earlier-edits';
import { placementPoints } from './placement-point';
import type { EditCounts } from './room-model-target';
import type { CollabAttempt, CollabAttemptApis } from './session-attempt';
import type { ViewerState } from '@/store/index.js';
import type { CollabSeedInput, CollabSessionRuntime } from '@/store/slices/collabSlice.types.js';
import type { BootstrappedCollabSession, CollabSliceSet } from '@/store/slices/collabSlice.session.js';

type RoomIfcxParser = (buffer: ArrayBuffer, knownIds?: ReadonlyMap<string, number>) => Promise<ViewerModelPayload>;

export { ROOM_STOREY_NOTICE_LIMIT, watchRoomStoreyNotices } from './room-storey-notices';
export { watchRoomStoreyToasts } from './room-storey-toasts';
export { attachRoomTreeReconcile } from './room-tree-reconcile';
export { attachRoomSpatialContextMirror } from './room-spatial-context-mirror';
export {
  attachRemoteApply,
  applyRemoteAttribute,
  isUnchangedRemoteAttribute,
  isUnchangedRemoteClassAttribute,
  mirrorAttribute,
  mirrorEntityDelete,
  mirrorPlacement,
  mirrorProperty,
  mirrorPropertyDelete,
} from './mutation-bridge';
export { applyRemoteQuantity, remoteQuantityHandlers } from './remote-apply-sets';
export { applyRemoteProperty, sendProperty } from './room-property-apply';
export { mirrorPropertySet } from './property-set-send';
export { createRemoteOverlayEntity, deleteRemoteOverlayEntity } from './remote-entity-create';
export { holdHostedCreation, invalidateHeldCreation } from '@/store/slices/mutation-held-hosted';
export { createRemoteSetDeleter } from './remote-set-delete';
export { seedGeometryToRoom } from './geometry-sync';
export { runOwnerSeed } from './owner-seed';
export { takeEarlierEdits } from './owner-earlier-edits';
export { buildOwnerSeedDeps } from './owner-seed-deps';
export { createSharedBlobStore } from './blob-store';
export { createRoomReconstructor } from './room-reconstruct';
export {
  PLACEMENT_EPS,
  YAW_EPS,
  rendererDeltaForPlacement,
  yawOf,
} from './placement-sweep';
export {
  attachAnnotationInbound,
  annotationToCrdtFields,
} from './annotation-sync';
export { attributePlace, noteSent, noteTheirs } from './sent-edits';
export { bindRoomPropertyApi } from './room-property-api';
export { watchUnsentEdits } from '@/store/slices/unsent-edit-watch';
export { hasOwnFile } from './placement-into-file';
export { placementPoints } from './placement-point';
export { movesInFile } from '@/lib/model-placement/move-element';
export {
  applyCollabRotateEntity,
  applyCollabTranslateEntity,
  applyMirroredPlacementEdit,
  runMirrorEntityGeometry,
  runMirrorEntityRestore,
} from '@/store/slices/collabSlice.mirrors';
export {
  moveAlongModel,
  reconcilePlacement,
  takeEarlierPlacements,
  yawAlongModel,
} from '@/store/slices/collabSlice.placement';

export async function runOwnerSeedPhase(params: {
  bootstrapped: BootstrappedCollabSession;
  seed: CollabSeedInput;
  roomId: string;
  token?: string;
  roomModels: Map<string, ModelSlotRef>;
  /** The owner's edits when the share began. */
  started: EditCounts;
  parseIfcx: RoomIfcxParser;
  isCurrent: () => boolean;
  get: () => ViewerState;
  set: CollabSliceSet;
}): Promise<void> {
  const { bootstrapped, seed, roomId, token, roomModels, started, parseIfcx, isCurrent, get, set } = params;
  const { session, collabMod, apis, rt } = bootstrapped;
  followEarlierEdits({ session, collab: collabMod, seed, roomId, roomModels, started });
  const outcome = await rt.runOwnerSeed(
    rt.buildOwnerSeedDeps({
      session,
      seed,
      collab: collabMod,
      geomApi: apis.geom,
      serverUrl: collabServerUrl(),
      roomId,
      token,
      roomModels,
      parseIfcx,
      placementPoints: (modelId) => placementPoints(get(), modelId),
      isCurrent,
      onPhase: (phase) => {
        if (isCurrent()) set({ collabSeedPhase: phase });
      },
      onProgress: (progress) => {
        if (isCurrent()) set({ collabSeedProgress: progress });
      },
    }),
  );
  if (outcome && isCurrent()) {
    set({ collabSeedPhase: outcome.phase, collabSeedFailure: outcome.failure });
  }
}

export async function runRecipientReconstructPhase(params: {
  bootstrapped: BootstrappedCollabSession;
  attempt: CollabAttempt;
  roomId: string;
  token?: string;
  loadParseIfcx: () => Promise<RoomIfcxParser>;
  isCurrent: () => boolean;
  get: () => ViewerState;
  set: CollabSliceSet;
  reconcile: (modelId: string, store: IfcDataStore, entityId: number, placement: LocalPlacement) => void;
}): Promise<void> {
  const { bootstrapped, attempt, roomId, token, loadParseIfcx, isCurrent, get, set, reconcile } = params;
  const { session, collabMod, apis, rt, sweepApi } = bootstrapped;
  try {
    await session.whenSynced;
    const parseIfcx = await loadParseIfcx();
    const blobStore = await rt.createSharedBlobStore(collabMod, collabServerUrl(), token);
    const reconstructor = rt.createRoomReconstructor({
      roomId,
      session,
      collab: collabMod,
      geomApi: apis.geom,
      sweepApi,
      blobStore,
      parseIfcx,
      get,
      setRoomModels: (models) => {
        if (isCurrent()) set({ collabRoomModels: models });
      },
      notify: (message) => {
        if (isCurrent()) set({ collabGeometryNotice: message });
      },
      applied: () => ({ loc: attempt.placementAppliedLoc, yaw: attempt.placementAppliedYaw }),
      reconcile,
    });
    // First of all, so that a change during the first build is followed, and a later one when that build fails (#14858).
    reconstructor.attachLive();
    attempt.onRetire(reconstructor.teardown);
    if (isCurrent() && !get().ifcDataStore) await reconstructor.refresh();
  } catch (err) {
    if (!isCurrent()) return;
    console.error('[collab] model reconstruction failed:', err);
    set({ collabGeometryNotice: translate('notices.collab.modelNotLoaded', { reason: err instanceof Error ? err.message : String(err) }) });
  }
}

export function attachCollabAnnotations(
  attempt: CollabAttempt,
  session: CollabSession,
  apis: CollabAttemptApis,
  rt: CollabSessionRuntime,
  get: () => ViewerState,
): void {
  try {
    attempt.onRetire(rt.attachAnnotationInbound(session, apis.annotation, {
      myId: () => get().collabIdentity.id,
      getLocal: () => get().annotations,
      upsertRemote: (a) => get().upsertRemoteAnnotation(a),
      removeRemote: (id) => get().removeRemoteAnnotation(id),
    }));
    if (get().canCollabComment()) {
      for (const a of get().annotations.values()) {
        if (!a.remote) get().mirrorAnnotationUpsert(a);
      }
    }
  } catch (err) {
    console.error('[collab] annotation sync setup failed:', err);
  }
}
