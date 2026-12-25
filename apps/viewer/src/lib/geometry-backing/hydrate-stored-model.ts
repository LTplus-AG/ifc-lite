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
import { clearDirectSnapshotOwner } from '@/components/viewer/sceneSnapshotOwnership';
import { toast } from '@/components/ui/toast';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { clearOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import type { FederatedModel } from '@/store/types';
import { useViewerStore, type ViewerState } from '@/store';
import type { RemovedMeshStash } from '@/store/slices/mutation-mesh-stash';
import {
  assertBoundInPlace,
  bindStoredModels,
  keepsFlatMeshesStored,
  mergeStoredFlatMeshes,
  ModelShapesChangedError,
  ModelShapesUnreadableError,
  readStoredFlatMeshes,
} from './stored-flat-meshes';
import { storedSceneRead } from './stored-scene-read';

const inFlight = new WeakMap<IfcDataStore, Promise<boolean>>();
const hydratedStores = new WeakSet<IfcDataStore>();

/** Whether this loaded store was hydrated from its OPFS copy in this session. */
export function wasHydratedFromStored(store: IfcDataStore | null | undefined): boolean {
  return Boolean(store && hydratedStores.has(store));
}

async function hydrateNow(modelId: string): Promise<boolean> {
  const initial = useViewerStore.getState();
  const model = initial.models.get(modelId);
  const store = model?.ifcDataStore;
  if (!model || !store || !model.geometryResult || !keepsFlatMeshesStored(model)) return false;

  // Edits may already be in the mutation view before remesh starts, so ignore
  // shapeEdits here while still checking model identity, placement, and displacement.
  const bound = bindStoredModels([modelId], true);
  assertBoundInPlace(bound);
  const stored = await readStoredFlatMeshes(model);
  assertBoundInPlace(bound);
  if (!stored) return false;

  const state = useViewerStore.getState();
  const current = state.models.get(modelId);
  if (!current || current.ifcDataStore !== store || !current.geometryResult) {
    throw new ModelShapesChangedError(model);
  }
  const merged = mergeStoredFlatMeshes(state, modelId, stored, current.geometryResult.meshes);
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
    for (const mesh of stored) {
      const localId = mesh.expressId;
      if (!edits.isDeleted(localId) || hostsOtherEntities(mesh)) continue;
      const key = `${modelId}:${localId}`;
      if (state.removedMeshes.get(key)?.meshes.length) continue;
      const globalId = state.toGlobalId(modelId, localId);
      let globalMesh = mesh;
      if (globalId !== localId) {
        globalMesh = copyMeshShell(mesh);
        globalMesh.expressId = globalId;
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
  useViewerStore.setState({
    models: nextModels,
    ...(mirrorsActive ? { geometryResult: nextGeometry } : {}),
    ...(nextRemovedMeshes ? { removedMeshes: nextRemovedMeshes } : {}),
    geometryUpdateTick: state.geometryUpdateTick + 1,
    geometryContentVersion: state.geometryContentVersion + 1,
  });
  return true;
}

/**
 * Whether `modelId` is waiting on an early-draw stored-scene read (`#14752`):
 * present in `models` without data/geometry yet while a read is active.
 */
function targetNeedsSceneRead(get: () => ViewerState, modelId: string): boolean {
  const target = get().models.get(modelId);
  return Boolean(target && (!target.ifcDataStore || !target.geometryResult) && storedSceneRead());
}

function waitUntilTargetPublished(modelId: string, unread: Promise<unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      unsub();
      fn();
    };
    const unsub = useViewerStore.subscribe((state) => {
      const target = state.models.get(modelId);
      if (target?.ifcDataStore && target.geometryResult) finish(() => resolve(undefined));
    });
    void unread.then(
      (value) => finish(() => resolve(value)),
      (err) => finish(() => reject(err)),
    );
  });
}

/**
 * Wait for an early-draw stored-scene read (`#14752`) scoped to `modelId`.
 * Returns `null` synchronously when `modelId` is already resident or absent
 * (keeping synchronous worker dispatch on resident models even while another
 * model is in early-draw), ignores withdrawals of unrelated models, and
 * unblocks as soon as `modelId` itself publishes.
 */
export function awaitTargetStoredSceneRead(
  get: () => ViewerState,
  modelId: string,
  signal?: AbortSignal,
): Promise<void> | null {
  if (!targetNeedsSceneRead(get, modelId)) return null;
  return (async () => {
    while (targetNeedsSceneRead(get, modelId)) {
      const unread = storedSceneRead(signal);
      if (!unread) return;
      try {
        await waitUntilTargetPublished(modelId, unread);
        return;
      } catch (error) {
        if (error instanceof ModelShapesChangedError && error.modelId && error.modelId !== modelId) {
          continue;
        }
        throw error;
      }
    }
  })();
}

/**
 * Hydrate a reopened model's stored flat meshes into `geometryResult.meshes`.
 * Returns `true` if hydration ran, `false` if the model was already resident.
 * Throws `ModelShapesUnreadableError` / `ModelShapesChangedError` if the stored
 * shapes cannot be read, are displaced, or the model changed while reading.
 */
export async function hydrateStoredModelMeshes(modelId: string, signal?: AbortSignal): Promise<boolean> {
  const wait = awaitTargetStoredSceneRead(useViewerStore.getState, modelId, signal);
  if (wait) await wait;
  const model = useViewerStore.getState().models.get(modelId);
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
export function awaitStoredSceneForRemesh(get: () => ViewerState, modelId: string): Promise<'ok' | 'stale'> | null {
  const wait = awaitTargetStoredSceneRead(get, modelId);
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
