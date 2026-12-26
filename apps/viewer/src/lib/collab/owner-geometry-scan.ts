/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Initial scan, rejoin reconciliation, and disconnect mark capture for
 * owner-side 3D mesh hydration (#14903). Queries the record-based ledger in
 * `owner-local-edits.ts` and routes every path through `decideOwnerGeometry`.
 */

import type { CollabSession } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { resolve as translate } from '@/i18n/registry';
import type { ViewerState } from '@/store/index.js';
import { toGlobalIdFromModels } from '@/store/globalId.js';
import { entityForPath } from './entity-paths';
import type { CollabGeomApi } from './geometry-sync';
import {
  elementDisplayName,
  formatNames,
  invalidateAndCaptureNotice,
  pickRicherNotice,
  pruneDeletedOwnerMesh,
  resolveEntityBlobHashes,
  screenShapesForStore,
  shapesForStore,
  type StoreShapeState,
} from './owner-geometry-apply';
import {
  decideOwnerGeometry,
  type PeerElementState,
  type SyncedBaseline,
} from './owner-geometry-reconcile';
import {
  captureRoomEditMark,
  deleteRoomEditMark,
  hasOwnEditForRoom,
  hasUnuploadedShapeEdit,
  noteRoomPeerConflict,
} from './owner-local-edits';
import { hasOwnFile } from './placement-into-file';
import { roomEntityTargetForPath, roomMutationViewFor } from './room-model-target';
import type { CollabAttempt } from './session-attempt';

/**
 * Snapshot clean per-room edit marks at disconnect so connected edits made
 * before leaving never look like offline edits on the next rejoin, while
 * unresolved conflicts (`keptOfflinePaths`) stay protected across disconnects.
 */
export function snapshotRoomMarksOnLeave(
  state: ViewerState,
  roomId: string,
  keptOfflinePaths: ReadonlySet<string>,
  isUploadingShape?: (entityPath: string) => boolean,
): void {
  for (const [modelId] of state.collabRoomModels) {
    const store = state.models.get(modelId)?.ifcDataStore;
    if (!store) continue;
    const rec = shapesForStore(store, roomId);
    if (!rec.existed || (rec.synced.size === 0 && rec.unchecked.size === 0)) continue;
    const refresh = (entityPath: string): void => {
      if (keptOfflinePaths.has(entityPath) || isUploadingShape?.(entityPath)) return;
      const entityId = entityForPath(store, entityPath);
      if (entityId === null) return;
      if (hasUnuploadedShapeEdit(state, store, roomId, modelId, entityPath, entityId)) return;
      captureRoomEditMark(state, store, roomId, modelId, entityPath, entityId);
    };
    for (const entityPath of rec.synced.keys()) refresh(entityPath);
    for (const entityPath of rec.unchecked.keys()) refresh(entityPath);
  }
}

/** O(N) start scan routing present, cleared, and deleted room paths through `decideOwnerGeometry`. */
export function scanInitialOwnerGeometry(params: {
  attempt: CollabAttempt;
  doc: CollabSession['doc'];
  geomApi: CollabGeomApi;
  get: () => ViewerState;
  notify: (message: string) => void;
  enqueuePath: (entityPath: string, fromReopenedScan?: boolean) => void;
  replaceTrackedGeomIds: (entityPath: string, geomIds: readonly string[]) => void;
  keptOfflinePaths: Set<string>;
  rejoinedExisting?: boolean;
}): void {
  const { attempt, doc, geomApi, get, notify, enqueuePath, replaceTrackedGeomIds, keptOfflinePaths, rejoinedExisting } = params;
  const initialState = get();
  const docEntities = doc.getMap('entities');
  const meshIdsByModel = new Map<string, Set<number>>();
  const storeRecords = new Map<IfcDataStore, StoreShapeState & { existed: boolean }>();
  const meshIdsFor = (modelId: string): Set<number> => {
    let set = meshIdsByModel.get(modelId);
    if (!set) {
      set = new Set<number>();
      for (const mesh of initialState.models.get(modelId)?.geometryResult?.meshes ?? []) set.add(mesh.expressId);
      meshIdsByModel.set(modelId, set);
    }
    return set;
  };
  const recordFor = (store: IfcDataStore) => {
    let rec = storeRecords.get(store);
    if (!rec) storeRecords.set(store, (rec = shapesForStore(store, attempt.roomId)));
    return rec;
  };

  let reopenedUnchecked = false;
  let awayMissed = false;
  const localConflicts: string[] = [];
  const localUnsynced: string[] = [];
  let clearedHistoryNotice: string | null = null;

  const reconcileOne = (modelId: string, store: IfcDataStore, entityPath: string, peer: PeerElementState): void => {
    const rec = recordFor(store);
    const view = roomMutationViewFor(initialState, modelId);
    const entityId = entityForPath(store, entityPath);
    const hasLocalEntity = entityId !== null && !view?.isDeleted(entityId);
    const globalId = entityId !== null ? toGlobalIdFromModels(initialState.models, modelId, entityId) : -1;
    const hasLocalMesh = hasLocalEntity && meshIdsFor(modelId).has(globalId);
    const screen = screenShapesForStore(store);
    const screenRec = entityId !== null ? screen.get(entityId) : undefined;
    const ownerEdited = hasLocalEntity
      && hasOwnEditForRoom(initialState, store, attempt.roomId, modelId, entityPath, entityId);
    const lastCommon: SyncedBaseline = rec.synced.has(entityPath)
      ? { kind: 'synced', hashesKey: rec.synced.get(entityPath)! }
      : rec.unchecked.has(entityPath)
        ? { kind: 'unchecked', hashesKey: rec.unchecked.get(entityPath)! }
        : { kind: 'none' };

    const decision = decideOwnerGeometry(
      {
        phase: 'rejoin',
        rejoinedExisting: Boolean(rejoinedExisting),
        storeExistedInRoom: rec.existed,
        hasLocalEntity,
        hasOwnFile: hasOwnFile(store),
        hasLocalMesh,
        ownerEdited,
        screenHashesKey: screenRec?.hashesKey ?? null,
      },
      peer,
      lastCommon,
    );

    if (ownerEdited && decision.mesh === 'noop') keptOfflinePaths.add(entityPath);
    if (decision.warning === 'local-conflict' && entityId !== null) {
      localConflicts.push(elementDisplayName(store, view, entityId));
      noteRoomPeerConflict(initialState, store, attempt.roomId, modelId, entityPath, entityId);
    } else if (decision.warning === 'local-unsynced' && entityId !== null) {
      localUnsynced.push(elementDisplayName(store, view, entityId));
    } else if (decision.warning === 'away-missed') {
      awayMissed = true;
    } else if (decision.warning === 'reopened-not-synced') {
      reopenedUnchecked = true;
    }

    if (decision.mesh === 'record-seed' && peer.kind === 'present' && entityId !== null) {
      rec.synced.set(entityPath, peer.hashesKey);
      screen.set(entityId, { hashesKey: peer.hashesKey });
      captureRoomEditMark(initialState, store, attempt.roomId, modelId, entityPath, entityId);
    } else if (decision.mesh === 'record-unchecked' && peer.kind === 'present') {
      rec.unchecked.set(entityPath, peer.hashesKey);
      if (entityId !== null) {
        screen.set(entityId, { hashesKey: null });
        captureRoomEditMark(initialState, store, attempt.roomId, modelId, entityPath, entityId);
      }
    } else if (decision.mesh === 'hydrate') {
      enqueuePath(entityPath, Boolean(rejoinedExisting && !rec.existed));
    } else if (decision.mesh === 'clear') {
      enqueuePath(entityPath, false);
    } else if (decision.mesh === 'prune-deleted') {
      rec.synced.delete(entityPath);
      rec.unchecked.delete(entityPath);
      deleteRoomEditMark(store, attempt.roomId, entityPath);
      if (entityId !== null) {
        pruneDeletedOwnerMesh(get(), modelId, entityId, globalId);
        if (decision.clearUndo) {
          clearedHistoryNotice = pickRicherNotice(clearedHistoryNotice, invalidateAndCaptureNotice(get, modelId, entityId));
        }
      }
    } else if (decision.updateBaseline === 'set-synced' && peer.kind === 'present') {
      rec.unchecked.delete(entityPath);
      rec.synced.set(entityPath, peer.hashesKey);
      if (entityId !== null) captureRoomEditMark(initialState, store, attempt.roomId, modelId, entityPath, entityId);
    }
  };

  for (const [entityPath] of geomApi.iterEntities(doc)) {
    const target = roomEntityTargetForPath(initialState, entityPath);
    if (!target) continue;
    const { ready, geomIds, hashes } = resolveEntityBlobHashes(doc, geomApi, entityPath, replaceTrackedGeomIds);
    const peer: PeerElementState = geomIds.length === 0
      ? { kind: 'cleared' }
      : { kind: 'present', hashesKey: hashes.join(','), ready, repRevisionMatched: false };
    reconcileOne(target.modelId, target.store, entityPath, peer);
  }

  if (rejoinedExisting) {
    for (const [modelId] of initialState.collabRoomModels) {
      const store = initialState.models.get(modelId)?.ifcDataStore;
      if (!store) continue;
      const rec = recordFor(store);
      if (!rec.existed) continue;
      const knownPaths = new Set<string>([...rec.synced.keys(), ...rec.unchecked.keys()]);
      for (const entityPath of knownPaths) {
        if (!docEntities.has(entityPath)) reconcileOne(modelId, store, entityPath, { kind: 'deleted' });
      }
    }
  }

  const notices: string[] = [];
  if (localConflicts.length > 0) {
    notices.push(translate('notices.collab.reconnectLocalConflict', { name: formatNames(localConflicts) }));
  }
  if (localUnsynced.length > 0) {
    notices.push(translate('notices.collab.reconnectLocalUnsynced', { name: formatNames(localUnsynced) }));
  }
  if (awayMissed) notices.push(translate('notices.collab.reconnectAwayChangesMissed'));
  else if (reopenedUnchecked && notices.length === 0) notices.push(translate('notices.collab.reconnectReopenedNotSynced'));
  if (clearedHistoryNotice) notices.push(clearedHistoryNotice);
  if (notices.length > 0) notify(notices.join(' '));
}
