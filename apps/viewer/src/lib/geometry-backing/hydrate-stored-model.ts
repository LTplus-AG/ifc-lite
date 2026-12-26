/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Promote a reopened model's OPFS-stored flat meshes into live store geometry
 * before geometry editing (re-meshing or appearance editing) mutates individual
 * entities (#14770), or the model is turned or moved to a shared frame (#14787).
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
import { clearOpfsAnalysisBacking, getOpfsAnalysisBacking, type StoredReadOptions } from '@/services/opfs-cache/opfs-analysis-backing';
import type { clearDirectSnapshotOwner as ClearDirectSnapshotOwner } from '@/components/viewer/sceneSnapshotOwnership';
import type { FederatedModel } from '@/store/types';
import type { ViewerState } from '@/store';
import { getViewerState, peekViewerStore } from '@/store/viewerStoreHandle';
import {
  assertBoundInPlace,
  assertModelShapesComplete,
  bindStoredModels,
  keepsFlatMeshesStored,
  mergeStoredFlatMeshes,
  ModelShapesChangedError,
  ModelShapesUnreadableError,
  readStoredFlatMeshes,
  remapStoredEntityIds,
} from './stored-flat-meshes';
import { storedSceneReadFor } from './stored-scene-read';

const hydratedStores = new WeakSet<IfcDataStore>();

/** Whether this loaded store was hydrated from its OPFS copy in this session. */
export function wasHydratedFromStored(store: IfcDataStore | null | undefined): boolean {
  return Boolean(store && hydratedStores.has(store));
}

/** A reopened model with its stored flat meshes at hand, and what is needed to make them the model's own without waiting again. */
export interface ReadModel {
  readonly model: FederatedModel;
  readonly stored: readonly MeshData[];
  readonly clearDirectSnapshotOwner: typeof ClearDirectSnapshotOwner;
}

interface SharedStoredRead { readonly controller: AbortController; readonly users: Set<Pick<StoredReadOptions, 'onProgress'>>; readonly result: Promise<ReadModel | null>; share: number }
/** The reads that are under way or whose shapes someone holds: decoded twice, they would need the memory twice (#14787). */
const sharedReads = new Map<IfcDataStore, SharedStoredRead>();
/** Whether the shapes of this store are being read into memory, or held there. */
export const isReadForHydration = (store: IfcDataStore): boolean => sharedReads.has(store);

export interface StoredReadHold {
  /** The shapes; null when the model keeps its meshes in memory. Rejects with the reason of the caller's `signal`. */
  readonly result: Promise<ReadModel | null>;
  /** Lets go of them: once they are the model's own, or are not wanted any more. Without anyone left, a read under way ends. */
  release(): void;
}

/** Read the stored flat meshes of `model`, or share the read or the shapes of whoever holds them now. `signal` ends the wait of this caller alone. */
export function holdStoredRead(model: FederatedModel, { signal, onProgress }: StoredReadOptions = {}): StoredReadHold {
  const store = model.ifcDataStore;
  if (signal?.aborted || !store) return { result: signal?.aborted ? Promise.reject(signal.reason) : Promise.resolve(null), release() {} };
  const read = sharedReads.get(store) ?? startRead(model, store), user = { onProgress };
  read.users.add(user);
  if (read.share > 0) onProgress?.(read.share);
  const release = () => {
    if (!read.users.delete(user) || read.users.size > 0) return;
    if (sharedReads.get(store) === read) sharedReads.delete(store); // whoever comes from now on starts a read of its own
    read.controller.abort(new DOMException('Nobody waits for these shapes any more', 'AbortError'));
  };
  const result = new Promise<ReadModel | null>((resolve, reject) => {
    const withdraw = () => { reject(signal?.reason); release(); };
    signal?.addEventListener('abort', withdraw, { once: true });
    void read.result.then(resolve, reject).finally(() => signal?.removeEventListener('abort', withdraw));
  });
  return { result, release };
}

function startRead(model: FederatedModel, store: IfcDataStore): SharedStoredRead {
  const controller = new AbortController(), users: SharedStoredRead['users'] = new Set();
  const result = readNow(model, { signal: controller.signal, onProgress: (share) => {
    read.share = share;
    for (const user of users) user.onProgress?.(share);
  } });
  const read: SharedStoredRead = { controller, users, result, share: 0 };
  sharedReads.set(store, read);
  result.catch(() => { if (sharedReads.get(store) === read) sharedReads.delete(store); }); // a failed read is not handed on
  return read;
}

async function readNow(model: FederatedModel, options: StoredReadOptions): Promise<ReadModel | null> {
  const stored = await readStoredFlatMeshes(model, options);
  // Lazy-imported so remesh-service -> hydrate-stored-model never creates a
  // static ESM cycle with sceneSnapshotOwnership -> @/store (store/index.ts).
  const { clearDirectSnapshotOwner } = await import('@/components/viewer/sceneSnapshotOwnership');
  return stored && { model, stored, clearDirectSnapshotOwner };
}

/** The stored geometry does not repeat what was measured per element; the copy keeps it beside the meshes. */
function withMeasuredEvidence(store: IfcDataStore, stored: readonly MeshData[]): void {
  const measured = new Map([...getOpfsAnalysisBacking(store)?.flatEvidence ?? []].map((row) => [row.expressId, row]));
  for (const mesh of stored) {
    const row = measured.get(mesh.expressId);
    if (row?.geometryHash !== undefined) mesh.geometryHash ??= row.geometryHash;
    if (row?.geometryAabb) mesh.geometryAabb ??= row.geometryAabb;
    if (row?.geometryVolume !== undefined) mesh.geometryVolume ??= row.geometryVolume;
  }
}

/**
 * Elements deleted while the model was still OPFS-backed had no resident mesh
 * for `stashAndPruneEntityMesh` to save. Stash their stored flat meshes now
 * (global ids, pristine unrotated frame) before clearing the backing so undo
 * can still restore them, without keeping them in `geometryResult.meshes`.
 */
function deletedMeshes(state: ViewerState, modelId: string, stored: readonly MeshData[]): Map<string, MeshData[]> {
  const deletedByKey = new Map<string, MeshData[]>();
  const edits = state.getMutationView(modelId);
  if (!edits) return deletedByKey;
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
  return deletedByKey;
}

/**
 * Get ready to make the read shapes the models' own: the returned function does it, in one store update. Everything that
 * can fail happens before that, with nothing changed; with `complete` also when a shape of a model is missing. Each model
 * has to be the one that is open and still keep its shapes stored, and nothing may wait between the two steps.
 */
export function prepareReadModels(reads: readonly ReadModel[], complete = false): () => void {
  const viewerStore = peekViewerStore();
  if (!viewerStore) throw new Error("viewer store read before '@/store' was imported");
  const state = getViewerState(), models = new Map(state.models), removedMeshes = new Map(state.removedMeshes);
  let active: GeometryResult | undefined;
  for (const { model: { id }, stored } of reads) {
    const model = state.models.get(id), before = model?.geometryResult, store = model?.ifcDataStore;
    if (!model || !before || !store) throw new ModelShapesChangedError(model ?? { id, name: '' });
    withMeasuredEvidence(store, stored);
    const meshes = mergeStoredFlatMeshes(state, id, stored, before.meshes, true);
    if (complete) assertModelShapesComplete(state, model, meshes, meshes.length);
    let totalTriangles = 0;
    let totalVertices = 0;
    for (const mesh of meshes) {
      totalTriangles += meshTriangleCount(mesh);
      totalVertices += meshVertexCount(mesh);
    }
    const geometryResult: GeometryResult = { ...before, meshes, totalTriangles, totalVertices };
    models.set(id, { ...model, geometryResult });
    for (const [key, deleted] of deletedMeshes(state, id, stored)) removedMeshes.set(key, { meshes: deleted });
    if (state.activeModelId === id || (state.models.size === 1 && state.geometryResult === before)) active = geometryResult;
  }
  return () => {
    // Before the update: whoever it wakes sees ordinary models.
    for (const { model: { id }, clearDirectSnapshotOwner } of reads) {
      const store = state.models.get(id)?.ifcDataStore;
      if (!store) continue;
      clearOpfsAnalysisBacking(store);
      hydratedStores.add(store);
      clearDirectSnapshotOwner({ modelId: id, keepInstanced: true, preserveCamera: true });
    }
    viewerStore.setState({
      models,
      ...(active ? { geometryResult: active } : {}),
      ...(removedMeshes.size !== state.removedMeshes.size ? { removedMeshes } : {}),
      geometryUpdateTick: state.geometryUpdateTick + 1,
      geometryContentVersion: state.geometryContentVersion + 1,
    });
  };
}

/**
 * Hydrate a reopened model's stored flat meshes into `geometryResult.meshes`.
 * Returns `true` if hydration ran, `false` if the model was already resident.
 * Throws `ModelShapesUnreadableError` / `ModelShapesChangedError` if the stored
 * shapes cannot be read, or the model changed while reading, and the reason of
 * `signal` as soon as that aborts: this caller then changes nothing. Others that
 * hydrate the model at the same time share the read and go on.
 */
export async function hydrateStoredModelMeshes(modelId: string, signal?: AbortSignal): Promise<boolean> {
  const wait = storedSceneReadFor(modelId, signal);
  if (wait) await wait;
  signal?.throwIfAborted();
  const model = getViewerState().models.get(modelId);
  if (!model?.ifcDataStore || !model.geometryResult || !keepsFlatMeshesStored(model)) return false;

  // Edits may already be in the mutation view before remesh starts, so ignore
  // shapeEdits here while still checking model identity and placement.
  const bound = bindStoredModels([modelId], true);
  assertBoundInPlace(bound);
  const held = holdStoredRead(model, { signal });
  try {
    const read = await held.result;
    signal?.throwIfAborted();
    const now = getViewerState().models.get(modelId);
    // Another edit, or a turn or a move that waited for the same shapes, has brought them in meanwhile (#14787).
    if (now?.ifcDataStore === model.ifcDataStore && !keepsFlatMeshesStored(now)) return true;
    assertBoundInPlace(bound);
    if (!read) return false;
    prepareReadModels([read])();
    return true;
  } finally { held.release(); }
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
