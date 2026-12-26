/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Owner-side 3D mesh hydration for remote peer geometry (#14903).
 *
 * Unlike recipients (which run `room-reconstruct.ts`), the person who shared a
 * model keeps their own local `IfcDataStore` and `geometryResult`. When a peer
 * creates an element or replaces an element's geometry blob in the room,
 * `attachRemoteApply` updates the owner's mutation overlay, and this observer
 * hydrates the referenced mesh blobs into the owner's live `geometryResult` via
 * `replaceEntityMeshes` so the owner sees the 3D geometry without reloading.
 */

import type { CollabSession, LocalPlacement } from '@ifc-lite/collab';
import type { MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ViewerState } from '@/store/index.js';
import { toGlobalIdFromModels } from '@/store/globalId.js';
import { collabNotice } from './collab-notices';
import { entityForPath } from './entity-paths';
import type { CollabGeomApi } from './geometry-sync';
import {
  applyOwnerMeshBatches,
  fetchDecodedOwnerBlobs,
  hasRoomStepRepresentation,
  keepLocalEditOnPeerDelete,
  pruneOwnerGeomCache,
  resolveEntityBlobHashes,
  screenShapesForStore,
  shapesForStore,
  type ReadyBatchEntry,
} from './owner-geometry-apply';
import {
  GeomPathIndex,
  RepFreshnessTracker,
} from './owner-geometry-reconcile';
import { scanInitialOwnerGeometry, snapshotRoomMarksOnLeave } from './owner-geometry-scan';
import { captureRoomEditMark, deleteRoomEditMark } from './owner-local-edits';
import { roomEntityTargetForPath, roomMutationViewFor } from './room-model-target';
import type { CollabAttempt, PlacementApi } from './session-attempt';

const MAX_CONCURRENCY = 12;
const DEFAULT_RETRY_COOLDOWN_MS = 10_000;
const REP_KEY = 'bsi::ifc::prop::Representation';

export interface OwnerGeometrySyncDeps {
  attempt: CollabAttempt;
  session: CollabSession;
  geomApi: CollabGeomApi;
  placementApi: PlacementApi;
  get: () => ViewerState;
  notify: (message: string) => void;
  reconcile: (modelId: string, store: IfcDataStore, entityId: number, placement: LocalPlacement) => void;
  peerDeletedPaths?: Set<string>;
  ownerHiddenPaths?: Set<string>;
  rejoinedExisting?: boolean;
  retryCooldownMs?: number;
}

export interface OwnerGeometrySyncHandle {
  detach: () => void;
  /** Call only after a remote `Representation` write actually succeeded on the owner's mutation view. */
  noteRemoteRepresentation: (entityPath: string) => void;
}

/**
 * Watch remote `geometryRef` and deep `geometry` changes on `session.doc` and
 * hydrate their blobs onto the owner's shared viewer models.
 */
export function attachOwnerGeometrySync(deps: OwnerGeometrySyncDeps): OwnerGeometrySyncHandle {
  const {
    attempt, session, geomApi, placementApi, get, notify, reconcile,
    peerDeletedPaths, ownerHiddenPaths, rejoinedExisting, retryCooldownMs = DEFAULT_RETRY_COOLDOWN_MS,
  } = deps;
  const doc = session.doc;
  const entities = doc.getMap('entities');
  const geometry = doc.getMap('geometry');
  const geomCache = new Map<string, MeshData>();
  const appliedSignature = new Map<string, string>();
  const latestSeq = new Map<string, number>();
  const geomIndex = new GeomPathIndex();
  const repFreshness = new RepFreshnessTracker();
  const deferredAfterUpload = new Set<string>();
  const failedRetryAt = new Map<string, number>();
  const notifiedFailed = new Set<string>();
  const shapeLeftOut = new Map<string, string>();
  const reopenedScanPaths = new Set<string>();
  const keptOfflinePaths = new Set<string>();
  const notifiedLiveConflicts = new Set<string>();
  const downloadQueue: string[] = [];
  const queuedPaths = new Set<string>();
  const pendingFlush = new Map<string, Map<number, ReadyBatchEntry>>();
  let activeWorkers = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let detached = false;

  const isLive = (): boolean => !detached && attempt.live;
  const replaceTrackedGeomIds = (entityPath: string, geomIds: readonly string[]): void => geomIndex.replacePath(entityPath, geomIds);
  const resolveBlobHashes = (entityPath: string) => resolveEntityBlobHashes(doc, geomApi, entityPath, replaceTrackedGeomIds);

  const dropPending = (entityPath: string): void => {
    for (const [modelId, modelMap] of pendingFlush) {
      for (const [globalId, entry] of modelMap) if (entry.entityPath === entityPath) modelMap.delete(globalId);
      if (modelMap.size === 0) pendingFlush.delete(modelId);
    }
  };
  const clearFailureState = (entityPath: string): void => {
    failedRetryAt.delete(entityPath);
    const prefix = `${entityPath}\0`;
    for (const key of notifiedFailed) if (key.startsWith(prefix)) notifiedFailed.delete(key);
  };
  const isStillCurrent = (entityPath: string, seq: number, localShapeBefore: number): boolean =>
    isLive() && latestSeq.get(entityPath) === seq && attempt.shapeVersion(entityPath) === localShapeBefore && !attempt.isUploadingShape(entityPath);

  const isEntryFresh = (modelId: string, entry: ReadyBatchEntry): boolean => {
    if (latestSeq.get(entry.entityPath) !== entry.seq || attempt.shapeVersion(entry.entityPath) !== entry.localShapeBefore) return false;
    if (attempt.isUploadingShape(entry.entityPath)) { deferredAfterUpload.add(entry.entityPath); return false; }
    const state = get(), target = roomEntityTargetForPath(state, entry.entityPath);
    if (!target || target.modelId !== modelId || target.store !== entry.store) return false;
    const currentId = entityForPath(target.store, entry.entityPath);
    if (currentId !== entry.entityId || roomMutationViewFor(state, modelId)?.isDeleted(currentId)) return false;
    const current = resolveBlobHashes(entry.entityPath);
    return current.ready && current.hashes.join(',') === entry.expectedHashesKey;
  };

  const flushBatches = (): void => {
    if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
    if (!isLive() || pendingFlush.size === 0) { pendingFlush.clear(); return; }
    const byModel = new Map<string, Map<number, ReadyBatchEntry>>();
    for (const [modelId, entries] of pendingFlush) {
      const fresh = new Map<number, ReadyBatchEntry>();
      for (const [globalId, entry] of entries) if (isEntryFresh(modelId, entry)) fresh.set(globalId, entry);
      if (fresh.size > 0) byModel.set(modelId, fresh);
    }
    pendingFlush.clear();
    if (byModel.size === 0) return;
    applyOwnerMeshBatches(
      { attempt, doc, geomApi, placementApi, get, notify, reconcile, peerDeletedPaths, ownerHiddenPaths, appliedSignature, shapeLeftOut, repFreshness, keptOfflinePaths, notifiedLiveConflicts },
      byModel,
    );
    pruneOwnerGeomCache(geomCache, appliedSignature);
  };

  const scheduleFlush = (modelId: string, entry: ReadyBatchEntry): void => {
    let modelMap = pendingFlush.get(modelId);
    if (!modelMap) pendingFlush.set(modelId, (modelMap = new Map()));
    modelMap.set(entry.globalId, entry);
    if (activeWorkers <= 1 && downloadQueue.length === 0) flushBatches();
    else if (flushTimer === null) flushTimer = setTimeout(flushBatches, 16);
  };

  const processPath = async (entityPath: string): Promise<void> => {
    const fromReopenedScan = reopenedScanPaths.delete(entityPath);
    if (!isLive() || attempt.isUploadingShape(entityPath)) {
      if (isLive()) deferredAfterUpload.add(entityPath);
      return;
    }
    const target = roomEntityTargetForPath(get(), entityPath);
    if (!target) return;
    const entityId = entityForPath(target.store, entityPath);
    if (entityId === null || roomMutationViewFor(get(), target.modelId)?.isDeleted(entityId)) return;

    const { ready, hashes } = resolveBlobHashes(entityPath);
    if (!ready) return;

    const seq = (latestSeq.get(entityPath) ?? 0) + 1;
    latestSeq.set(entityPath, seq);
    const localShapeBefore = attempt.shapeVersion(entityPath);

    if (hashes.length === 0) {
      const globalId = toGlobalIdFromModels(get().models, target.modelId, entityId);
      clearFailureState(entityPath);
      scheduleFlush(target.modelId, {
        entityPath, store: target.store, entityId, globalId, meshes: [],
        expectedHashesKey: '', complete: true, seq, localShapeBefore, fromReopenedScan,
      });
      return;
    }

    const hashesKey = hashes.join(',');
    if (appliedSignature.get(entityPath) === `${entityId}:${hashesKey}`) return;

    try {
      const { aborted, decoded, failures, newFailures } = await fetchDecodedOwnerBlobs({
        attempt, entityPath, hashes, geomCache, notifiedFailed,
        isStillCurrent: () => isStillCurrent(entityPath, seq, localShapeBefore),
      });
      if (aborted) return;
      if (failures > 0) {
        failedRetryAt.set(entityPath, Date.now() + retryCooldownMs);
        if (newFailures > 0) notify(collabNotice.surfacesNotLoaded(newFailures));
      } else {
        clearFailureState(entityPath);
      }
      if (decoded.length === 0) return;

    const nowState = get(), nowTarget = roomEntityTargetForPath(nowState, entityPath);
      if (!nowTarget) return;
      const nowId = entityForPath(nowTarget.store, entityPath);
      if (nowId === null || roomMutationViewFor(nowState, nowTarget.modelId)?.isDeleted(nowId)) return;
      const current = resolveBlobHashes(entityPath);
      if (!current.ready || current.hashes.join(',') !== hashesKey) return;
      const globalId = toGlobalIdFromModels(nowState.models, nowTarget.modelId, nowId);
      const meshes = decoded.map((base) => ({
        ...base, expressId: globalId, positions: base.positions.slice(), normals: base.normals?.slice(),
      }));
      scheduleFlush(nowTarget.modelId, {
        entityPath, store: nowTarget.store, entityId: nowId, globalId, meshes,
        expectedHashesKey: hashesKey, complete: failures === 0, seq, localShapeBefore, fromReopenedScan,
      });
    } catch (err) {
      if (isLive()) {
        failedRetryAt.set(entityPath, Date.now() + retryCooldownMs);
        console.warn('[collab] owner geometry hydration failed:', err);
      }
    }
  };

  const pumpQueue = (): void => {
    while (activeWorkers < MAX_CONCURRENCY && downloadQueue.length > 0 && isLive()) {
      const next = downloadQueue.shift()!;
      queuedPaths.delete(next);
      activeWorkers++;
      void processPath(next).finally(() => {
        activeWorkers--;
        if (!isLive()) return;
        if (downloadQueue.length > 0) pumpQueue();
        else if (activeWorkers === 0 && pendingFlush.size > 0) flushBatches();
      });
    }
  };

  const enqueuePath = (entityPath: string, fromReopenedScan = false): void => {
    if (!isLive()) return;
    if (fromReopenedScan) reopenedScanPaths.add(entityPath);
    else reopenedScanPaths.delete(entityPath);
    if (attempt.isUploadingShape(entityPath)) { deferredAfterUpload.add(entityPath); return; }
    if (queuedPaths.has(entityPath)) return;
    queuedPaths.add(entityPath);
    downloadQueue.push(entityPath);
    pumpQueue();
  };

  const noteLocalGeometryWrite = (entityPath: string): void => {
    latestSeq.set(entityPath, (latestSeq.get(entityPath) ?? 0) + 1);
    dropPending(entityPath);
    shapeLeftOut.delete(entityPath);
    repFreshness.delete(entityPath);
    clearFailureState(entityPath);
    const state = get();
    const target = roomEntityTargetForPath(state, entityPath);
    const entityId = target ? entityForPath(target.store, entityPath) : null;
    const { ready, hashes } = resolveBlobHashes(entityPath);
    if (target && entityId !== null && ready) {
      const hashesKey = hashes.join(',');
      appliedSignature.set(entityPath, `${entityId}:${hashesKey}`);
      keptOfflinePaths.delete(entityPath);
      notifiedLiveConflicts.delete(entityPath);
      const rec = shapesForStore(target.store, attempt.roomId);
      rec.unchecked.delete(entityPath);
      rec.synced.set(entityPath, hashesKey);
      screenShapesForStore(target.store).set(entityId, { hashesKey });
      captureRoomEditMark(state, target.store, attempt.roomId, target.modelId, entityPath, entityId);
    } else {
      appliedSignature.delete(entityPath);
    }
  };

  const resetEntity = (entityPath: string, isLocal: boolean): void => {
    appliedSignature.delete(entityPath);
    geomIndex.deletePath(entityPath);
    dropPending(entityPath);
    deferredAfterUpload.delete(entityPath);
    shapeLeftOut.delete(entityPath);
    repFreshness.delete(entityPath);
    clearFailureState(entityPath);
    latestSeq.set(entityPath, (latestSeq.get(entityPath) ?? 0) + 1);
    const state = get(), target = roomEntityTargetForPath(state, entityPath);
    if (!target) return;
    const entityId = entityForPath(target.store, entityPath);
    if (!isLocal && entityId !== null) {
      const kept = keepLocalEditOnPeerDelete(state, target.store, attempt.roomId, target.modelId, entityPath, entityId, notifiedLiveConflicts);
      if (kept) { keptOfflinePaths.add(entityPath); if (kept.notice) notify(kept.notice); return; }
    }
    const rec = shapesForStore(target.store, attempt.roomId);
    rec.synced.delete(entityPath);
    rec.unchecked.delete(entityPath);
    deleteRoomEditMark(target.store, attempt.roomId, entityPath);
    keptOfflinePaths.delete(entityPath);
    notifiedLiveConflicts.delete(entityPath);
    if (entityId !== null) screenShapesForStore(target.store).delete(entityId);
  };

  const noteRemoteRepresentation = (entityPath: string): void => {
    if (!isLive()) return;
    const state = get();
    const target = roomEntityTargetForPath(state, entityPath);
    if (!target) return;
    const entityId = entityForPath(target.store, entityPath);
    if (entityId === null || !hasRoomStepRepresentation(roomMutationViewFor(state, target.modelId), entityId)) return;
    const { ready, geomIds, hashes } = resolveBlobHashes(entityPath);
    repFreshness.markRemoteRep(entityPath, geomIds, ready && hashes.length > 0 ? hashes.join(',') : null);
  };

  const retryFailed = (): void => {
    if (failedRetryAt.size === 0) return;
    const now = Date.now(), due: string[] = [];
    for (const [path, retryAt] of failedRetryAt) if (now >= retryAt) due.push(path);
    for (const path of due) { failedRetryAt.delete(path); enqueuePath(path); }
  };

  type EntitiesObserver = Parameters<typeof entities.observeDeep>[0];
  const onEntities: EntitiesObserver = (events, txn) => {
    if (!isLive()) return;
    const touched = new Set<string>();
    let sawDelete = false;
    for (const ev of events) {
      const path = ev.path;
      if (path.length === 0) {
        for (const [entityPath, change] of ev.changes.keys) {
          if (change.action === 'delete') { resetEntity(entityPath, txn.local); sawDelete = true; continue; }
          if (txn.local) { noteLocalGeometryWrite(entityPath); continue; }
          if (geomApi.getGeometryRef(doc, entityPath)?.geomIds.length) touched.add(entityPath);
        }
      } else if ((path.length === 1 && ev.changes.keys.has('geometryRef')) || (path.length === 2 && path[1] === 'geometryRef')) {
        if (typeof path[0] !== 'string') continue;
        if (txn.local) noteLocalGeometryWrite(path[0]);
        else touched.add(path[0]);
      } else if (txn.local && path.length === 2 && path[1] === 'attributes' && ev.changes.keys.has(REP_KEY) && typeof path[0] === 'string') {
        repFreshness.delete(path[0]);
      }
    }
    if (sawDelete) pruneOwnerGeomCache(geomCache, appliedSignature, true);
    for (const entityPath of touched) {
      const { ready, geomIds, hashes } = resolveBlobHashes(entityPath);
      repFreshness.invalidateIfGeometryDiffers(entityPath, geomIds, ready && hashes.length > 0 ? hashes.join(',') : null);
    }
    if (!txn.local) retryFailed();
    for (const entityPath of touched) enqueuePath(entityPath);
  };

  type GeometryDeepObserver = Parameters<typeof geometry.observeDeep>[0];
  const onGeometryDeep: GeometryDeepObserver = (events, txn) => {
    if (!isLive() || txn.local) return;
    const wake = new Set<string>();
    for (const ev of events) {
      if (ev.path.length === 0) {
        for (const [geomId, change] of ev.changes.keys) {
          if (change.action === 'delete') continue;
          for (const path of geomIndex.pathsFor(geomId) ?? []) wake.add(path);
        }
      } else if (typeof ev.path[0] === 'string') {
        for (const path of geomIndex.pathsFor(ev.path[0]) ?? []) wake.add(path);
      }
    }
    retryFailed();
    for (const path of wake) {
      const { ready, geomIds, hashes } = resolveBlobHashes(path);
      if (ready && hashes.length > 0) {
        const hashesKey = hashes.join(',');
        repFreshness.lockPendingHashes(path, geomIds, hashesKey);
        repFreshness.invalidateIfGeometryDiffers(path, geomIds, hashesKey);
      }
      enqueuePath(path);
    }
  };

  const detachUploadListener = attempt.onShapeUploadFinished((entityPath) => {
    if (isLive() && deferredAfterUpload.delete(entityPath)) enqueuePath(entityPath);
  });

  entities.observeDeep(onEntities);
  geometry.observeDeep(onGeometryDeep);
  scanInitialOwnerGeometry({ attempt, doc, geomApi, get, notify, enqueuePath, replaceTrackedGeomIds, keptOfflinePaths, rejoinedExisting });

  return {
    noteRemoteRepresentation,
    detach: () => {
      snapshotRoomMarksOnLeave(get(), attempt.roomId, keptOfflinePaths, (path) => attempt.isUploadingShape(path));
      detached = true;
      if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
      detachUploadListener();
      entities.unobserveDeep(onEntities);
      geometry.unobserveDeep(onGeometryDeep);
      downloadQueue.length = 0;
      geomIndex.clear();
      repFreshness.clear();
      for (const s of [queuedPaths, deferredAfterUpload, notifiedFailed, reopenedScanPaths, keptOfflinePaths, notifiedLiveConflicts]) s.clear();
      for (const m of [failedRetryAt, shapeLeftOut, pendingFlush, geomCache]) m.clear();
    },
  };
}
