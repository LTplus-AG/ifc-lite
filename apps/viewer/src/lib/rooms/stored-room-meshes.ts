/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Wall and space meshes for Room derivation on a model reopened from the
 * browser's stored copy (#14770).
 *
 * Uses PR #14831's canonical stored-flat-meshes reader: never writes the
 * read-back meshes into `model.geometryResult.meshes`, refuses displaced or
 * unreadable models with `ModelShapesUnreadableError`, and only caches the
 * wall/space subset for the interactive Room tool while its store lives.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { copyMeshShell } from '@ifc-lite/geometry/compact';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import {
  assertModelShapesComplete,
  keepsFlatMeshesStored,
  mergeStoredFlatMeshes,
  ModelShapesUnreadableError,
  readStoredFlatMeshes,
} from '@/lib/geometry-backing/stored-flat-meshes';
import {
  awaitStoredSceneRead,
  storedSceneRead,
  storedSceneReadRevision,
  subscribeStoredSceneRead,
} from '@/lib/geometry-backing/stored-scene-read';
import { storedShapesDisplaced } from '@/lib/geometry-backing/stored-shapes-frame';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { displayedTranslation } from '@/lib/model-placement/state';
import { toRenderTranslation } from '@/lib/model-placement/translation';
import { instancedModelRangeOf } from '@/utils/instancedExport';
import { effectiveContextType } from '@/components/viewer/EntityContextMenu.effective-selection';
import { localIdInParseRange } from '@/store/globalId';
import { getViewerState } from '@/store/viewerStoreHandle';
import type { ViewerState } from '@/store';

const ROOM_MESH_TYPES = new Set(['IfcWall', 'IfcWallStandardCase', 'IfcSpace']);

export function isRoomMeshType(ifcType: string | undefined): boolean {
  return ifcType !== undefined && ROOM_MESH_TYPES.has(ifcType);
}

/**
 * GPU-instanced wall/space occurrences of `modelId` from the live scene,
 * returned in the model's pre-placement render frame (the frame `wallRectsFromMeshes`
 * and `spaceMeshTriangles` expect) with `ifcType` populated.
 */
export function instancedRoomMeshes(
  state: ViewerState,
  modelId: string,
  skipGlobalIds?: ReadonlySet<number>,
): MeshData[] {
  const model = state.models.get(modelId);
  const store = model?.ifcDataStore;
  const scene = getGlobalRenderer()?.getScene();
  if (!model || !store || !scene?.getInstancedEntityIds || !scene.getInstancedMeshDataPieces) return [];
  const range = instancedModelRangeOf(modelId, state.models);
  if (!range) return [];
  const ownerIndex = range.rendererModelIndex ?? modelIndices(state.models).get(modelId);
  const singleModel = state.models.size <= 1;
  const view = state.mutationViews.get(modelId) ?? null;
  const [sx, sy, sz] = toRenderTranslation(displayedTranslation(state.modelPlacement, modelId));
  const hasShift = sx !== 0 || sy !== 0 || sz !== 0;
  const out: MeshData[] = [];
  for (const globalId of scene.getInstancedEntityIds()) {
    if (skipGlobalIds?.has(globalId)) continue;
    const localId = localIdInParseRange(range, globalId);
    if (localId === null || localId <= 0 || view?.isDeleted(localId)) continue;
    const ifcType = effectiveContextType(store, view, localId);
    if (!isRoomMeshType(ifcType)) continue;
    const pieces = scene.getInstancedMeshDataPieces(globalId);
    if (!pieces) continue;
    for (const piece of pieces) {
      const pieceOwner = piece.modelIndex ?? (singleModel ? 0 : undefined);
      if (ownerIndex !== undefined && pieceOwner !== ownerIndex) continue;
      const copy = copyMeshShell(piece);
      copy.ifcType = ifcType;
      if (hasShift) {
        const o = piece.origin ?? [0, 0, 0];
        copy.origin = [o[0] - sx, o[1] - sy, o[2] - sz];
      }
      out.push(copy);
    }
  }
  return out;
}

/** Merge pre-read stored flat room meshes with resident meshes and scene instanced walls/spaces. */
export function mergeRoomModelMeshes(
  state: ViewerState,
  modelId: string,
  storedFlat: readonly MeshData[],
): MeshData[] {
  const resident = state.models.get(modelId)?.geometryResult?.meshes ?? [];
  const merged = mergeStoredFlatMeshes(state, modelId, storedFlat, resident);
  const residentIds = new Set(resident.map((mesh) => mesh.expressId));
  const instanced = instancedRoomMeshes(state, modelId, residentIds);
  return instanced.length > 0 ? [...merged, ...instanced] : merged;
}

const EMPTY_NORMALS = new Float32Array(0);

/**
 * Copy wall/space vertices and indices out of the OPFS shared arena so a tiny
 * wall never pins a 1 MiB shared arena block in memory while cached.
 */
function detachRoomMesh(mesh: MeshData, ifcType: string): MeshData {
  return {
    expressId: mesh.expressId,
    ifcType,
    positions: new Float32Array(mesh.positions),
    normals: EMPTY_NORMALS,
    indices: new Uint32Array(mesh.indices),
    color: mesh.color,
    ...(mesh.origin ? { origin: [mesh.origin[0], mesh.origin[1], mesh.origin[2]] } : {}),
  };
}

function filterRoomFlatMeshes(
  store: IfcDataStore,
  view: ReturnType<ViewerState['getMutationView']>,
  stored: readonly MeshData[],
): MeshData[] {
  const out: MeshData[] = [];
  for (const mesh of stored) {
    const ifcType = mesh.ifcType ?? effectiveContextType(store, view ?? null, mesh.expressId);
    if (!isRoomMeshType(ifcType)) continue;
    out.push(detachRoomMesh(mesh, ifcType));
  }
  return out;
}

/**
 * Async canonical OPFS readback for Room commands (assistant / SDK).
 * Verifies full stored-model completeness via `assertModelShapesComplete`,
 * then retains only wall/space meshes for the command's lease.
 */
export async function readRoomModelMeshes(
  modelId: string,
): Promise<{ storedFlat: readonly MeshData[]; meshes: readonly MeshData[] } | null> {
  await awaitStoredSceneRead();
  const initial = getViewerState().models.get(modelId);
  if (!initial || !keepsFlatMeshesStored(initial)) return null;
  const stored = await readStoredFlatMeshes(initial);
  if (!stored) return null;
  const state = getViewerState();
  const model = state.models.get(modelId);
  if (!model || !model.ifcDataStore || model.ifcDataStore !== initial.ifcDataStore) {
    throw new ModelShapesUnreadableError(initial, undefined, 'modelLoad.shapesChanged');
  }
  const resident = model.geometryResult?.meshes ?? [];
  const mergedAll = mergeStoredFlatMeshes(state, modelId, stored, resident);
  assertModelShapesComplete(state, model, mergedAll, mergedAll.length, true);
  const storedFlat = filterRoomFlatMeshes(model.ifcDataStore, state.getMutationView(modelId), stored);
  const meshes = mergeRoomModelMeshes(state, modelId, storedFlat);
  return { storedFlat, meshes };
}

type CacheEntry =
  | { status: 'loading' }
  | { status: 'ready'; storedFlat: readonly MeshData[]; allFlatLocalIds: readonly number[] }
  | { status: 'read-error'; reason: string };

let cache = new WeakMap<IfcDataStore, CacheEntry>();
let cacheRevision = 0;
const listeners = new Set<() => void>();

function notifyCache(): void {
  cacheRevision += 1;
  for (const listener of listeners) listener();
}

export function subscribeStoredRoomMeshes(listener: () => void): () => void {
  listeners.add(listener);
  const unsubRead = subscribeStoredSceneRead(listener);
  return () => {
    listeners.delete(listener);
    unsubRead();
  };
}

export function storedRoomMeshesRevision(): number {
  return cacheRevision + storedSceneReadRevision();
}

export function clearStoredRoomMeshesCache(): void {
  cache = new WeakMap<IfcDataStore, CacheEntry>();
  notifyCache();
}

/** Release detached stored room meshes for one store (e.g. on Room tool exit). */
export function releaseStoredRoomMeshes(store: IfcDataStore | null | undefined): void {
  if (!store || !cache.has(store)) return;
  cache.delete(store);
  notifyCache();
}

export type StoredRoomMeshesResult =
  | { status: 'resident' }
  | { status: 'loading' }
  | { status: 'unavailable'; reason: string }
  | { status: 'ready'; meshes: readonly MeshData[] };

/**
 * On-demand stored wall/space lookup for synchronous Room tool reads (`storeyRooms`).
 * Starts OPFS readback only when called on a reopened model, never at reopen time.
 * Only immutable OPFS read errors are cached; transient displacement or appearance
 * previews are checked live so turning back to heading 0 or cancelling a preview recovers.
 */
export function resolveStoredRoomMeshes(state: ViewerState, modelId: string): StoredRoomMeshesResult {
  const model = state.models.get(modelId);
  if (storedSceneRead() && (!model || !model.ifcDataStore || !model.geometryResult)) {
    return { status: 'loading' };
  }
  if (!model || !keepsFlatMeshesStored(model)) return { status: 'resident' };
  if (storedShapesDisplaced(state, model)) {
    return { status: 'unavailable', reason: new ModelShapesUnreadableError(model, undefined, 'modelLoad.shapesDisplaced').message };
  }
  const store = model.ifcDataStore;
  if (!store) return { status: 'unavailable', reason: new ModelShapesUnreadableError(model).message };
  const entry = cache.get(store);
  if (!entry) {
    const targetCache = cache;
    targetCache.set(store, { status: 'loading' });
    void readStoredFlatMeshes(model).then(
      (stored) => {
        if (cache !== targetCache) return;
        if (!stored) {
          targetCache.set(store, { status: 'read-error', reason: new ModelShapesUnreadableError(model).message });
        } else {
          const liveView = getViewerState().getMutationView(modelId);
          const storedFlat = filterRoomFlatMeshes(store, liveView, stored);
          const allFlatLocalIds = [...new Set(stored.map((mesh) => mesh.expressId))];
          targetCache.set(store, { status: 'ready', storedFlat, allFlatLocalIds });
        }
        notifyCache();
      },
      (error: unknown) => {
        if (cache !== targetCache) return;
        const reason = error instanceof ModelShapesUnreadableError ? error.message : new ModelShapesUnreadableError(model, error).message;
        targetCache.set(store, { status: 'read-error', reason });
        notifyCache();
      },
    );
    return { status: 'loading' };
  }
  if (entry.status === 'loading') return { status: 'loading' };
  if (entry.status === 'read-error') return { status: 'unavailable', reason: entry.reason };
  try {
    const resident = model.geometryResult?.meshes ?? [];
    const edits = state.getMutationView(modelId);
    const flatStubs: Array<{ expressId: number }> = [];
    for (const localId of entry.allFlatLocalIds) {
      if (!edits?.isDeleted(localId)) flatStubs.push({ expressId: state.toGlobalId(modelId, localId) });
    }
    for (const mesh of resident) flatStubs.push({ expressId: mesh.expressId });
    assertModelShapesComplete(state, model, flatStubs, flatStubs.length, true);
    const meshes = mergeRoomModelMeshes(state, modelId, entry.storedFlat);
    return { status: 'ready', meshes };
  } catch (error) {
    const reason = error instanceof ModelShapesUnreadableError ? error.message : new ModelShapesUnreadableError(model, error).message;
    return { status: 'unavailable', reason };
  }
}
