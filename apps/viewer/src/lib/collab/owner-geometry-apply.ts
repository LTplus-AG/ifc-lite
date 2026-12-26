/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Store-side batch apply, blob decoding, and screen-state bookkeeping for
 * owner remote 3D mesh hydration (#14903). Delegates every reconciliation
 * decision (replace, clear, delete, restore, unchanged) to `decideOwnerGeometry`.
 */

import type { CollabSession, LocalPlacement } from '@ifc-lite/collab';
import type { MeshData } from '@ifc-lite/geometry';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { resolve as translate } from '@/i18n/registry';
import { colourMergedAmong } from '@/lib/remesh/remesh-mesh-groups';
import type { ViewerState } from '@/store/index.js';
import { collabNotice } from './collab-notices';
import type { CollabGeomApi } from './geometry-sync';
import { preAlignmentBaselinesForHydrated } from './owner-geometry-prealign';
import {
  decideOwnerGeometry,
  INCOMPLETE_SYNC_KEY,
  type RepFreshnessTracker,
  type ScreenShapeSnapshot,
} from './owner-geometry-reconcile';
import { captureRoomEditMark, hasOwnEditForRoom, noteRoomPeerConflict } from './owner-local-edits';
import { hasOwnFile } from './placement-into-file';
import { clearPendingPlacementQueues } from './placement-sweep';
import { roomMutationViewFor } from './room-model-target';
import { texturedMeshDecoder } from './room-texture';
import type { CollabAttempt, PlacementApi } from './session-attempt';

/** Last-known resolved blob hashes per open `(store, roomId)` keeping synced and reopened-unchecked states apart. */
export interface StoreShapeState {
  synced: Map<string, string>;
  unchecked: Map<string, string>;
}

const rememberedShapesByStore = new WeakMap<IfcDataStore, Map<string, StoreShapeState>>();
const screenShapesByStore = new WeakMap<IfcDataStore, Map<number, ScreenShapeSnapshot>>();

export function shapesForStore(store: IfcDataStore, roomId: string): StoreShapeState & { existed: boolean } {
  let byRoom = rememberedShapesByStore.get(store);
  if (!byRoom) rememberedShapesByStore.set(store, (byRoom = new Map()));
  const existing = byRoom.get(roomId);
  if (existing) return { ...existing, existed: true };
  const created: StoreShapeState = { synced: new Map(), unchecked: new Map() };
  byRoom.set(roomId, created);
  return { ...created, existed: false };
}

export function screenShapesForStore(store: IfcDataStore): Map<number, ScreenShapeSnapshot> {
  let byEntity = screenShapesByStore.get(store);
  if (!byEntity) screenShapesByStore.set(store, (byEntity = new Map()));
  return byEntity;
}

/** Evict deleted mesh buffers from screen state and prune any standalone mesh so Show All never revives it. */
export function pruneDeletedOwnerMesh(state: ViewerState, modelId: string, entityId: number, globalId: number): void {
  const model = state.models.get(modelId);
  if (model?.ifcDataStore) screenShapesForStore(model.ifcDataStore).delete(entityId);
  if (!model?.geometryResult?.meshes.length) return;
  if (colourMergedAmong(model, new Set([globalId])).size > 0) return;
  if (!model.geometryResult.meshes.some((mesh) => mesh.expressId === globalId)) return;
  state.replaceEntityMeshes(modelId, new Map([[globalId, []]]), undefined, 'peer');
}

/** If the owner holds un-shared local work on `entityPath`, record the peer-delete conflict and return the warning. */
export function keepLocalEditOnPeerDelete(
  state: ViewerState, store: IfcDataStore, roomId: string, modelId: string, entityPath: string, entityId: number,
  notifiedLiveConflicts?: Set<string>,
): { kept: true; notice: string | null } | null {
  if (!hasOwnEditForRoom(state, store, roomId, modelId, entityPath, entityId)) return null;
  noteRoomPeerConflict(state, store, roomId, modelId, entityPath, entityId);
  if (notifiedLiveConflicts?.has(entityPath)) return { kept: true, notice: null };
  notifiedLiveConflicts?.add(entityPath);
  const name = elementDisplayName(store, roomMutationViewFor(state, modelId), entityId);
  return { kept: true, notice: translate('notices.collab.liveLocalConflict', { name }) };
}

export interface ReadyBatchEntry {
  entityPath: string;
  store: IfcDataStore;
  entityId: number;
  globalId: number;
  meshes: MeshData[];
  /** Joined resolved blob hashes expected in the room doc at flush time (`''` when cleared). */
  expectedHashesKey: string;
  /** True when every referenced blob decoded cleanly, OR on a confirmed clear (`expectedHashesKey === ''`). */
  complete: boolean;
  /** Monotonic sequence per `entityPath` to drop stale entries at flush time. */
  seq: number;
  /** Owner `attempt.shapeVersion(entityPath)` captured before async fetch. */
  localShapeBefore: number;
  /** True when enqueued from a freshly reopened store's initial scan (preserves reconnect notice). */
  fromReopenedScan?: boolean;
}

export interface OwnerBatchApplyDeps {
  attempt: CollabAttempt;
  doc: CollabSession['doc'];
  geomApi: CollabGeomApi;
  placementApi: PlacementApi;
  get: () => ViewerState;
  notify: (message: string) => void;
  reconcile: (modelId: string, store: IfcDataStore, entityId: number, placement: LocalPlacement) => void;
  peerDeletedPaths?: Set<string>;
  ownerHiddenPaths?: Set<string>;
  appliedSignature: Map<string, string>;
  shapeLeftOut: Map<string, string>;
  repFreshness: RepFreshnessTracker;
  keptOfflinePaths?: Set<string>;
  notifiedLiveConflicts?: Set<string>;
}

const isStepRef = (value: unknown): boolean =>
  (typeof value === 'string' && /^#[1-9]\d*$/.test(value)) || (typeof value === 'number' && value > 0);

export function hasRoomStepRepresentation(view: MutablePropertyView | undefined, entityId: number): boolean {
  if (!view) return false;
  if (isStepRef(view.getPositionalMutationsForEntity(entityId)?.get(6))) return true;
  const created = view.getNewEntity(entityId);
  return Boolean(created && isStepRef(created.attributes[6]));
}

export function elementDisplayName(store: IfcDataStore, view: MutablePropertyView | undefined, entityId: number): string {
  const created = view?.getNewEntity(entityId);
  const posName = view?.getPositionalMutationsForEntity(entityId)?.get(2);
  const mutatedName = view?.getAttributeMutationsForEntity(entityId).find((edit) => edit.name === 'Name')?.value;
  const createdName = typeof created?.attributes[2] === 'string' ? created.attributes[2] : undefined;
  const name = (typeof posName === 'string' && posName)
    || (typeof mutatedName === 'string' && mutatedName)
    || createdName
    || store.entities.getName(entityId);
  if (name) return name;
  const typeName = created?.type || store.entities.getTypeName(entityId);
  return `${typeName} #${entityId}`;
}

export function formatNames(names: readonly string[]): string {
  return names.slice(-5).join(', ') + (names.length > 5 ? ', …' : '');
}

export function invalidateAndCaptureNotice(get: () => ViewerState, modelId: string, entityId: number): string | null {
  const u0 = get().undoStacks?.get(modelId)?.length ?? 0;
  const r0 = get().redoStacks?.get(modelId)?.length ?? 0;
  get().invalidateHistoryForEntity(modelId, entityId);
  const u1 = get().undoStacks?.get(modelId)?.length ?? 0;
  const r1 = get().redoStacks?.get(modelId)?.length ?? 0;
  return u1 < u0 || r1 < r0 ? (get().collabGeometryNotice ?? null) : null;
}

export function pickRicherNotice(prev: string | null, next: string | null): string | null {
  if (!next) return prev;
  return !prev || next.length > prev.length ? next : prev;
}

/** Extract any unconsumed Undo-cleared notice already pending in `collabGeometryNotice` (e.g. from an attribute edit in the same tx). */
function extractPendingUndoNotice(notice: string | null | undefined): string | null {
  if (!notice) return null;
  const batch = collabNotice.elementBatchHistoryCleared();
  if (notice.includes(batch)) return batch;
  const single = collabNotice.elementHistoryCleared();
  return notice.includes(single) ? single : null;
}

/** Fetch and decode `hashes` for `entityPath`, checking liveness/sequence after every await so leaving aborts cleanly. */
export async function fetchDecodedOwnerBlobs(params: {
  attempt: CollabAttempt;
  entityPath: string;
  hashes: readonly string[];
  geomCache: Map<string, MeshData>;
  notifiedFailed: Set<string>;
  isStillCurrent: () => boolean;
}): Promise<{ aborted: boolean; decoded: MeshData[]; failures: number; newFailures: number }> {
  const { attempt, entityPath, hashes, geomCache, notifiedFailed, isStillCurrent } = params;
  const blobStore = await attempt.blobStore();
  if (!isStillCurrent()) return { aborted: true, decoded: [], failures: 0, newFailures: 0 };
  const decode = texturedMeshDecoder(blobStore);
  const decoded: MeshData[] = [];
  let failures = 0;
  let newFailures = 0;
  for (const blobHash of hashes) {
    if (!isStillCurrent()) return { aborted: true, decoded: [], failures: 0, newFailures: 0 };
    let base = geomCache.get(blobHash);
    if (!base) {
      try {
        const bytes = await blobStore.get(blobHash);
        if (!isStillCurrent()) return { aborted: true, decoded: [], failures: 0, newFailures: 0 };
        if (!bytes) throw new Error('geometry blob is unavailable');
        base = await decode(bytes);
        if (!isStillCurrent()) return { aborted: true, decoded: [], failures: 0, newFailures: 0 };
        geomCache.set(blobHash, base);
      } catch (err) {
        if (!isStillCurrent()) return { aborted: true, decoded: [], failures: 0, newFailures: 0 };
        failures++;
        const failKey = `${entityPath}\0${blobHash}`;
        if (!notifiedFailed.has(failKey)) {
          notifiedFailed.add(failKey);
          newFailures++;
        }
        console.warn(`[collab] owner skipping geometry blob ${blobHash} (fetch/decode failed):`, err);
        continue;
      }
    }
    decoded.push(base);
  }
  return { aborted: !isStillCurrent(), decoded, failures, newFailures };
}

/** Apply coalesced remote mesh batches per model with colour-merge, preAlignment, visibility, Undo, and placement guards. */
export function applyOwnerMeshBatches(
  deps: OwnerBatchApplyDeps,
  byModel: ReadonlyMap<string, Map<number, ReadyBatchEntry>>,
): void {
  const {
    attempt, doc, placementApi, get, notify, reconcile,
    peerDeletedPaths, ownerHiddenPaths, appliedSignature, shapeLeftOut, repFreshness, keptOfflinePaths, notifiedLiveConflicts,
  } = deps;
  let warnedMerged = false;
  let addedShapeLeftOut = false;
  const localConflicts: string[] = [];
  let clearedHistoryNotice: string | null = extractPendingUndoNotice(get().collabGeometryNotice);

  for (const [modelId, entries] of byModel) {
    const state = get();
    const model = state.models.get(modelId);
    if (!model) continue;

    const merged = colourMergedAmong(model, new Set(entries.keys()));
    if (merged.size > 0) {
      for (const id of merged) entries.delete(id);
      warnedMerged = true;
    }
    if (entries.size === 0) continue;

    const view = roomMutationViewFor(state, modelId);
    const byGlobalId = new Map<number, MeshData[]>();
    const unhide: number[] = [];
    const rehide: number[] = [];
    const toReconcile: ReadyBatchEntry[] = [];
    const toClearUndo: ReadyBatchEntry[] = [];

    for (const [globalId, entry] of entries) {
      if (view?.isDeleted(entry.entityId)) continue;
      // Undo can clear an offline edit after the initial scan. Check again at apply time.
      const ownerEdited = hasOwnEditForRoom(state, entry.store, attempt.roomId, modelId, entry.entityPath, entry.entityId);
      const repRevisionMatched = !ownerEdited && entry.meshes.length > 0
        && repFreshness.consumeForHashes(entry.entityPath, entry.expectedHashesKey)
        && hasRoomStepRepresentation(view, entry.entityId);
      const decision = decideOwnerGeometry(
        {
          phase: 'live',
          rejoinedExisting: false,
          storeExistedInRoom: true,
          hasLocalEntity: true,
          hasOwnFile: hasOwnFile(entry.store),
          hasLocalMesh: true,
          ownerEdited,
          screenHashesKey: null,
        },
        entry.meshes.length > 0
          ? { kind: 'present', hashesKey: entry.expectedHashesKey, ready: true, repRevisionMatched }
          : { kind: 'cleared' },
        { kind: 'none' },
      );

      if (decision.mesh === 'noop') {
        if (decision.warning === 'local-conflict') {
          keptOfflinePaths?.add(entry.entityPath);
          noteRoomPeerConflict(state, entry.store, attempt.roomId, modelId, entry.entityPath, entry.entityId);
          if (!notifiedLiveConflicts?.has(entry.entityPath)) {
            notifiedLiveConflicts?.add(entry.entityPath);
            localConflicts.push(elementDisplayName(entry.store, view, entry.entityId));
          }
        }
        continue;
      }

      byGlobalId.set(globalId, entry.meshes);
      if (decision.clearUndo) toClearUndo.push(entry);
      if (entry.meshes.length > 0) {
        if (ownerHiddenPaths?.delete(entry.entityPath)) {
          rehide.push(globalId);
        } else if (peerDeletedPaths?.delete(entry.entityPath) && state.hiddenEntities?.has(globalId)) {
          unhide.push(globalId);
        }
        toReconcile.push(entry);
      }

      if (decision.warning === 'shape-not-in-file' && !entry.fromReopenedScan) {
        shapeLeftOut.set(entry.entityPath, elementDisplayName(entry.store, view, entry.entityId));
        addedShapeLeftOut = true;
      } else if (entry.meshes.length > 0 && decision.warning === 'none') {
        shapeLeftOut.delete(entry.entityPath);
      }

      const rec = shapesForStore(entry.store, attempt.roomId);
      const screen = screenShapesForStore(entry.store);
      keptOfflinePaths?.delete(entry.entityPath);
      if (entry.complete) {
        appliedSignature.set(entry.entityPath, `${entry.entityId}:${entry.expectedHashesKey}`);
        rec.unchecked.delete(entry.entityPath);
        rec.synced.set(entry.entityPath, entry.expectedHashesKey);
        screen.set(entry.entityId, { hashesKey: entry.expectedHashesKey });
      } else {
        appliedSignature.delete(entry.entityPath);
        rec.unchecked.delete(entry.entityPath);
        rec.synced.set(entry.entityPath, INCOMPLETE_SYNC_KEY);
        screen.set(entry.entityId, { hashesKey: INCOMPLETE_SYNC_KEY });
      }
    }
    if (byGlobalId.size === 0) continue;

    const preAligned = preAlignmentBaselinesForHydrated(model, byGlobalId);
    state.replaceEntityMeshes(modelId, byGlobalId, preAligned, 'peer');
    for (const entry of toClearUndo) {
      clearedHistoryNotice = pickRicherNotice(clearedHistoryNotice, invalidateAndCaptureNotice(get, modelId, entry.entityId));
    }
    const postState = get();
    for (const entry of entries.values()) {
      if (byGlobalId.has(entry.globalId)) {
        captureRoomEditMark(postState, entry.store, attempt.roomId, modelId, entry.entityPath, entry.entityId, true);
      }
    }
    if (unhide.length > 0) get().showEntities(unhide);
    if (rehide.length > 0) get().hideEntities(rehide);
    if (toReconcile.length > 0) {
      clearPendingPlacementQueues(get(), toReconcile.map((entry) => entry.globalId));
      for (const entry of toReconcile) {
        if (hasOwnFile(entry.store)) {
          const placed = attempt.placementsFor(entry.store);
          placed.loc.delete(entry.entityId);
          placed.yaw.delete(entry.entityId);
        } else {
          attempt.placementAppliedLoc.delete(entry.globalId);
          attempt.placementAppliedYaw.delete(entry.globalId);
        }
        const placement = placementApi.getEntityPlacement(doc, entry.entityPath);
        if (placement) reconcile(modelId, entry.store, entry.entityId, placement);
      }
    }
  }

  const notices: string[] = [];
  if (localConflicts.length > 0) notices.push(translate('notices.collab.liveLocalConflict', { name: formatNames(localConflicts) }));
  if (warnedMerged) notices.push(translate('remesh.refused.colourMerged'));
  if (addedShapeLeftOut && shapeLeftOut.size > 0) notices.push(translate('notices.collab.shapeNotInFile', { name: formatNames([...shapeLeftOut.values()]) }));
  if (clearedHistoryNotice) {
    if (notices.length > 0) notices.push(clearedHistoryNotice);
    else {
      const liveNotice = get().collabGeometryNotice;
      if (liveNotice && !liveNotice.includes(clearedHistoryNotice)) notices.push(liveNotice, clearedHistoryNotice);
    }
  }
  if (notices.length > 0) notify(notices.join(' '));
}

/** Resolve all referenced blob hashes for `entityPath` and update its O(1) tracked `geomId` edges. */
export function resolveEntityBlobHashes(
  doc: CollabSession['doc'],
  geomApi: CollabGeomApi,
  entityPath: string,
  replaceTrackedGeomIds: (entityPath: string, geomIds: readonly string[]) => void,
): { ready: boolean; geomIds: string[]; hashes: string[] } {
  const ref = geomApi.getGeometryRef(doc, entityPath);
  const geomIds = ref?.geomIds ?? [];
  replaceTrackedGeomIds(entityPath, geomIds);
  if (geomIds.length === 0) return { ready: true, geomIds: [], hashes: [] };
  const hashes: string[] = [];
  let missing = false;
  for (const geomId of geomIds) {
    const blobHash = geomApi.getGeometry(doc, geomId)?.get('blobHash');
    if (typeof blobHash === 'string' && blobHash.length > 0) hashes.push(blobHash);
    else missing = true;
  }
  return { ready: !missing, geomIds, hashes };
}

/** Evict decoded meshes no longer referenced by any applied signature (always on delete batches, or past 64 entries). */
export function pruneOwnerGeomCache(
  geomCache: Map<string, MeshData>,
  appliedSignature: ReadonlyMap<string, string>,
  force = false,
): void {
  if (!force && geomCache.size <= 64) return;
  const liveHashes = new Set<string>();
  for (const sig of appliedSignature.values()) {
    for (const hash of sig.slice(sig.indexOf(':') + 1).split(',')) if (hash) liveHashes.add(hash);
  }
  for (const hash of geomCache.keys()) if (!liveHashes.has(hash)) geomCache.delete(hash);
}
