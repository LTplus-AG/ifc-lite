/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Promote a reopened model's OPFS-stored flat meshes into live store geometry
 * before geometry editing (re-meshing or appearance editing) mutates individual
 * entities (#14770).
 *
 * A direct-snapshot reopen draws flat shapes from immutable GPU snapshot
 * buffers and keeps `geometryResult.meshes` empty. Editing or replacing a
 * single entity cannot drop it out of those snapshot buffers without either
 * leaving its old geometry drawn behind the replacement or wiping every sibling
 * element on rebuild. Reading the stored flat meshes once through the canonical
 * PR #14831 reader (`readStoredFlatMeshes` + `mergeStoredFlatMeshes`) and
 * clearing the direct snapshot's flat batches (while keeping GPU-instanced
 * templates and the camera intact) puts the model back on the ordinary resident
 * edit path.
 */

import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { copyMeshShell, meshTriangleCount, meshVertexCount } from '@ifc-lite/geometry/compact';
import type { IfcDataStore } from '@ifc-lite/parser';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import { toast } from '@/components/ui/toast';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { clearOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import type { FederatedModel } from '@/store/types';
import type { ViewerState } from '@/store';
import { getViewerState, peekViewerStore } from '@/store/viewerStoreHandle';
import type { RemovedMeshStash } from '@/store/slices/mutation-mesh-stash';
import {
  assertBoundInPlace,
  bindStoredModels,
  keepsFlatMeshesStored,
  mergeStoredFlatMeshes,
  ModelShapesChangedError,
  ModelShapesUnreadableError,
  readStoredFlatMeshes,
  remapStoredEntityIds,
} from './stored-flat-meshes';
import { storedSceneReadFor } from './stored-scene-read';

const inFlight = new WeakMap<IfcDataStore, Promise<boolean>>();
const hydratedStores = new WeakSet<IfcDataStore>();

/** Whether this loaded store was hydrated from its OPFS copy in this session. */
export function wasHydratedFromStored(store: IfcDataStore | null | undefined): boolean {
  return Boolean(store && hydratedStores.has(store));
}

async function hydrateNow(modelId: string): Promise<boolean> {
  const initial = getViewerState();
  const model = initial.models.get(modelId);
  const store = model?.ifcDataStore;
  if (!model || !store || !model.geometryResult || !keepsFlatMeshesStored(model)) return false;

  // Edits may already be in the mutation view before remesh starts, so ignore
  // shapeEdits here while still checking model identity, placement, and displacement.
  const bound = bindStoredModels([modelId], true);
  assertBoundInPlace(bound);
  const stored = await readStoredFlatMeshes(model);
  // Lazy-imported so remesh-service -> hydrate-stored-model never creates a
  // static ESM cycle with sceneSnapshotOwnership -> @/store (store/index.ts).
  const { clearDirectSnapshotOwner } = await import('@/components/viewer/sceneSnapshotOwnership');
  assertBoundInPlace(bound);
  if (!stored) return false;

  const state = getViewerState();
  const current = state.models.get(modelId);
  if (!current || current.ifcDataStore !== store || !current.geometryResult) {
    throw new ModelShapesChangedError(model);
  }
  const merged = mergeStoredFlatMeshes(state, modelId, stored, current.geometryResult.meshes, true);
  let totalTriangles = 0;
  let totalVertices = 0;
  for (let i = 0; i < merged.length; i++) {
    totalTriangles += meshTriangleCount(merged[i]);
    totalVertices += meshVertexCount(merged[i]);
  }
  const nextGeometry: GeometryResult = {
    ...current.geometryResult,
    meshes: merged,
    totalTriangles,
    totalVertices,
  };

  // Elements deleted while the model was still OPFS-backed had no resident mesh
  // for `stashAndPruneEntityMesh` to save. Stash their stored flat meshes now
  // (global ids, pristine unrotated frame) before clearing the backing so undo
  // can still restore them, without keeping them in `geometryResult.meshes`.
  const edits = state.getMutationView(modelId);
  let nextRemovedMeshes: Map<string, RemovedMeshStash> | undefined;
  if (edits) {
    const deletedByKey = new Map<string, MeshData[]>();
    const modelIndex = modelIndices(state.models).get(modelId);
    for (const mesh of stored) {
      const localId = mesh.expressId;
      if (!edits.isDeleted(localId) || hostsOtherEntities(mesh)) continue;
      const key = `${modelId}:${localId}`;
      if (state.removedMeshes.get(key)?.meshes.length) continue;
      const globalId = state.toGlobalId(modelId, localId);
      const indexStale = modelIndex !== undefined && mesh.modelIndex !== modelIndex;
      const mappedEntityIds = remapStoredEntityIds(state, modelId, mesh.entityIds);
      const idsChanged = mappedEntityIds !== mesh.entityIds;
      let globalMesh = mesh;
      if (globalId !== localId || indexStale || idsChanged) {
        globalMesh = copyMeshShell(mesh);
        globalMesh.expressId = globalId;
        if (idsChanged) globalMesh.entityIds = mappedEntityIds;
        if (modelIndex !== undefined) globalMesh.modelIndex = modelIndex;
      }
      const pristine = modelRotationBaker.inModelFrame(globalMesh);
      const list = deletedByKey.get(key);
      if (list) list.push(pristine);
      else deletedByKey.set(key, [pristine]);
    }
    if (deletedByKey.size > 0) {
      nextRemovedMeshes = new Map(state.removedMeshes);
      for (const [key, meshes] of deletedByKey) nextRemovedMeshes.set(key, { meshes });
    }
  }

  clearOpfsAnalysisBacking(store);
  hydratedStores.add(store);
  clearDirectSnapshotOwner({ modelId, keepInstanced: true, preserveCamera: true });

  const nextModels = new Map(state.models);
  nextModels.set(modelId, { ...current, geometryResult: nextGeometry });
  const mirrorsActive = state.activeModelId === modelId
    || (state.models.size === 1 && state.geometryResult === current.geometryResult);
  const viewerStore = peekViewerStore();
  if (!viewerStore) throw new Error("viewer store read before '@/store' was imported");
  viewerStore.setState({
    models: nextModels,
    ...(mirrorsActive ? { geometryResult: nextGeometry } : {}),
    ...(nextRemovedMeshes ? { removedMeshes: nextRemovedMeshes } : {}),
    geometryUpdateTick: state.geometryUpdateTick + 1,
    geometryContentVersion: state.geometryContentVersion + 1,
  });
  return true;
}

/**
 * Hydrate a reopened model's stored flat meshes into `geometryResult.meshes`.
 * Returns `true` if hydration ran, `false` if the model was already resident.
 * Throws `ModelShapesUnreadableError` / `ModelShapesChangedError` if the stored
 * shapes cannot be read, are displaced, or the model changed while reading.
 */
export async function hydrateStoredModelMeshes(modelId: string, signal?: AbortSignal): Promise<boolean> {
  const wait = storedSceneReadFor(modelId, signal);
  if (wait) await wait;
  const model = getViewerState().models.get(modelId);
  const store = model?.ifcDataStore;
  if (!model || !store || !keepsFlatMeshesStored(model)) return false;
  const existing = inFlight.get(store);
  if (existing) return existing;
  const run = hydrateNow(modelId);
  inFlight.set(store, run);
  const forget = () => { if (inFlight.get(store) === run) inFlight.delete(store); };
  void run.then(forget, forget);
  return run;
}

export type StoredRemeshStep =
  | { ok: true; state: ViewerState; model: FederatedModel }
  | { ok: false; outcome: { status: 'stale' } | { status: 'failed'; message: string } };

/**
 * Return `null` synchronously when `modelId` is not waiting on an early-draw
 * stored-scene read (`#14752`), keeping remesh's synchronous fast path intact;
 * otherwise await `modelId`'s read and return `'stale'` if `modelId` withdraws.
 */
export function awaitStoredSceneForRemesh(modelId: string): Promise<'ok' | 'stale'> | null {
  const wait = storedSceneReadFor(modelId);
  if (!wait) return null;
  return wait.then(
    () => 'ok' as const,
    (error) => {
      if (error instanceof ModelShapesChangedError) return 'stale' as const;
      throw error;
    },
  );
}

/**
 * Return `null` synchronously when `modelId` is already resident (keeping
 * remesh's synchronous fast path intact), or hydrate its OPFS stored flat
 * shapes, reporting unreadable/failed notices once per `(modelId, reason)`,
 * and return the live post-hydration `(state, model)` or terminal failure.
 */
export function hydrateStoredForRemesh(
  get: () => ViewerState,
  modelId: string,
  store: IfcDataStore,
  noticed: Set<string>,
  onFailed: (message: string) => void,
): Promise<StoredRemeshStep> | null {
  const initialModel = get().models.get(modelId);
  if (!initialModel || !keepsFlatMeshesStored(initialModel)) return null;
  return (async (): Promise<StoredRemeshStep> => {
    try {
      await hydrateStoredModelMeshes(modelId);
    } catch (error) {
      if (error instanceof ModelShapesChangedError || get().models.get(modelId)?.ifcDataStore !== store) {
        return { ok: false, outcome: { status: 'stale' } };
      }
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof ModelShapesUnreadableError) {
        const key = `${modelId}:stored:${message}`;
        if (!noticed.has(key)) {
          noticed.add(key);
          toast.error(message);
        }
      } else {
        onFailed(message);
      }
      return { ok: false, outcome: { status: 'failed', message } };
    }
    const state = get();
    const model = state.models.get(modelId);
    if (!model || model.ifcDataStore !== store) {
      return { ok: false, outcome: { status: 'stale' } };
    }
    return { ok: true, state, model };
  })();
}
