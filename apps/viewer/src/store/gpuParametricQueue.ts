/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact `IFGP` GPU parametric descriptor blobs on their way from a load to
 * `useGpuParametricDrain`, outside React store state (zero store re-renders per
 * streamed batch, mirroring `instancedShardQueue.ts`).
 *
 * Also retains each live model's compact `IFGP` blobs until that model is removed
 * or the session resets so WebGPU device-loss recovery can replay GPU-tessellated
 * geometry cleanly without storing expanded CPU triangle buffers.
 */

export interface PendingGpuParametricBlob {
  readonly modelId: string;
  readonly bytes: ArrayBuffer;
  /** Per-model supply generation captured when this blob was queued (fences mid-drain model removal). */
  readonly modelGeneration: number;
}

export type GpuParametricQueueEvent =
  | { readonly kind: 'enqueued'; readonly modelId: string }
  | { readonly kind: 'drained'; readonly modelId: string }
  | { readonly kind: 'discarded'; readonly modelId?: string };

type Listener = (event: GpuParametricQueueEvent) => void;

let pending: PendingGpuParametricBlob[] = [];
const retainedByModel = new Map<string, ArrayBuffer[]>();
const entityIdsByModel = new Map<string, Set<number>>();
const failedEntityIdsByModel = new Map<string, Set<number>>();
const inFlightByModel = new Map<string, number>();
const modelGenerations = new Map<string, number>();
const modelRevisions = new Map<string, number>();
const listeners = new Set<Listener>();
let generation = 0;
let globalRevision = 0;

export function gpuParametricModelGeneration(modelId: string): number {
  return modelGenerations.get(modelId) ?? 0;
}

export function gpuParametricRevision(modelId: string): number {
  return modelRevisions.get(modelId) ?? 0;
}

/** Monotonic global revision bumped whenever GPU parametric batches drain or are discarded. */
export function gpuParametricGlobalRevision(): number {
  return globalRevision;
}

function emit(event: GpuParametricQueueEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (error) {
      console.error('[gpuParametricQueue] listener failed:', error);
    }
  }
}

export function gpuParametricGeneration(): number {
  return generation;
}

export function enqueueGpuParametricBlobs(
  modelId: string,
  blobs: readonly ArrayBuffer[],
  fromGeneration: number,
  fromModelGeneration?: number,
): void {
  if (blobs.length === 0 || fromGeneration !== generation) return;
  const currentModelGen = gpuParametricModelGeneration(modelId);
  if (fromModelGeneration !== undefined && fromModelGeneration !== currentModelGen) return;
  let list = retainedByModel.get(modelId);
  if (!list) {
    list = [];
    retainedByModel.set(modelId, list);
  }
  for (const bytes of blobs) {
    list.push(bytes);
    pending.push({ modelId, bytes, modelGeneration: currentModelGen });
  }
  modelRevisions.set(modelId, (modelRevisions.get(modelId) ?? 0) + 1);
  globalRevision++;
  emit({ kind: 'enqueued', modelId });
}

export function markGpuParametricInFlight(
  modelId: string,
  delta: number,
  expectedGeneration?: number,
  expectedModelGeneration?: number,
): void {
  if (expectedGeneration !== undefined && expectedGeneration !== generation) return;
  if (expectedModelGeneration !== undefined && expectedModelGeneration !== gpuParametricModelGeneration(modelId)) return;
  const next = (inFlightByModel.get(modelId) ?? 0) + delta;
  if (next <= 0) inFlightByModel.delete(modelId);
  else inFlightByModel.set(modelId, next);
}

/** Drop retained IFGP blobs once a model has no pending blobs, no failed entities, and zero adopted GPU entities (e.g. 100% CPU-fallback remeshed). */
function pruneRetainedIfFullyReplaced(modelId: string): void {
  if (hasPendingGpuParametricBlobs(modelId) || hasFailedGpuParametricEntities(modelId)) return;
  if ((entityIdsByModel.get(modelId)?.size ?? 0) === 0) {
    retainedByModel.delete(modelId);
  }
}

export function noteGpuParametricDrained(modelId: string, entityIds?: readonly number[]): void {
  if (entityIds && entityIds.length > 0) {
    let set = entityIdsByModel.get(modelId);
    if (!set) {
      set = new Set<number>();
      entityIdsByModel.set(modelId, set);
    }
    for (const id of entityIds) set.add(id);
  }
  pruneRetainedIfFullyReplaced(modelId);
  modelRevisions.set(modelId, (modelRevisions.get(modelId) ?? 0) + 1);
  globalRevision++;
  emit({ kind: 'drained', modelId });
}

export function getGpuParametricEntityIds(modelId: string): ReadonlySet<number> | undefined {
  return entityIdsByModel.get(modelId);
}

/** Record entities whose GPU packing/dispatch failed so callers never mistake missing geometry for success. */
export function noteGpuParametricFailed(modelId: string, entityIds: readonly number[]): void {
  if (entityIds.length === 0) return;
  let set = failedEntityIdsByModel.get(modelId);
  if (!set) {
    set = new Set<number>();
    failedEntityIdsByModel.set(modelId, set);
  }
  for (const id of entityIds) set.add(id);
  globalRevision++;
}

/** Clear failed GPU entity ids once a CPU fallback remesh has produced their meshes. */
export function clearGpuParametricFailed(modelId: string, entityIds?: readonly number[]): void {
  const set = failedEntityIdsByModel.get(modelId);
  if (!set) return;
  if (!entityIds) {
    failedEntityIdsByModel.delete(modelId);
  } else {
    for (const id of entityIds) set.delete(id);
    if (set.size === 0) failedEntityIdsByModel.delete(modelId);
  }
  pruneRetainedIfFullyReplaced(modelId);
  globalRevision++;
}

export function getGpuParametricFailedEntityIds(modelId: string): ReadonlySet<number> | undefined {
  return failedEntityIdsByModel.get(modelId);
}

export function hasFailedGpuParametricEntities(modelId?: string): boolean {
  if (modelId !== undefined) return (failedEntityIdsByModel.get(modelId)?.size ?? 0) > 0;
  return failedEntityIdsByModel.size > 0;
}

export function hasPendingGpuParametricBlobs(modelId?: string): boolean {
  if (modelId !== undefined) {
    if ((inFlightByModel.get(modelId) ?? 0) > 0) return true;
    return pending.some((b) => b.modelId === modelId);
  }
  return pending.length > 0 || inFlightByModel.size > 0;
}

export function hasRetainedGpuParametricBlobs(modelId?: string): boolean {
  if (modelId !== undefined) return (retainedByModel.get(modelId)?.length ?? 0) > 0;
  return retainedByModel.size > 0;
}

/** Take all queued blobs; any blob not settled as `'done'` is restored in order. */
export function takePendingGpuParametricBlobs(): PendingGpuParametricBlob[] {
  if (pending.length === 0) return [];
  const taken = pending;
  pending = [];
  return taken;
}

export function requeueGpuParametricBlobs(blobs: readonly PendingGpuParametricBlob[]): void {
  if (blobs.length === 0) return;
  pending = [...blobs, ...pending];
}

/** Re-enqueue all retained blobs across live models (used on WebGPU device recovery), skipping any already queued. */
export function replayRetainedGpuParametricBlobs(liveModelIds: ReadonlySet<string>): number {
  const alreadyQueued = new Set<ArrayBuffer>(pending.map((p) => p.bytes));
  let count = 0;
  for (const [modelId, blobs] of retainedByModel) {
    if (!liveModelIds.has(modelId)) continue;
    const modelGeneration = gpuParametricModelGeneration(modelId);
    for (const bytes of blobs) {
      if (alreadyQueued.has(bytes)) continue;
      pending.push({ modelId, bytes, modelGeneration });
      alreadyQueued.add(bytes);
      count++;
    }
  }
  if (count > 0) {
    globalRevision++;
    emit({ kind: 'enqueued', modelId: '*' });
  }
  return count;
}

/** Drop queued & retained blobs for one model (removal) or all models (session reset). */
export function discardGpuParametricBlobs(modelId?: string): void {
  if (modelId === undefined) {
    generation++;
    pending = [];
    retainedByModel.clear();
    entityIdsByModel.clear();
    failedEntityIdsByModel.clear();
    inFlightByModel.clear();
    modelGenerations.clear();
    modelRevisions.clear();
  } else {
    modelGenerations.set(modelId, (modelGenerations.get(modelId) ?? 0) + 1);
    modelRevisions.set(modelId, (modelRevisions.get(modelId) ?? 0) + 1);
    pending = pending.filter((b) => b.modelId !== modelId);
    retainedByModel.delete(modelId);
    entityIdsByModel.delete(modelId);
    failedEntityIdsByModel.delete(modelId);
    inFlightByModel.delete(modelId);
  }
  globalRevision++;
  emit({ kind: 'discarded', modelId });
}

/** Clear all GPU-tessellated model batches from `scene` and discard queued/retained blobs (primary load reset). */
export function resetGpuParametricForPrimaryLoad(
  scene: {
    getGpuTessellatedBatches?: () => readonly { modelIndices?: (number | undefined)[] }[];
    removeGpuTessellatedModel?: (modelIndex: number) => boolean;
  } | null,
): void {
  if (scene?.getGpuTessellatedBatches && scene.removeGpuTessellatedModel) {
    const gpuModels = new Set<number>();
    for (const batch of scene.getGpuTessellatedBatches()) {
      gpuModels.add(batch.modelIndices?.[0] ?? 0);
    }
    for (const idx of gpuModels) scene.removeGpuTessellatedModel(idx);
  }
  discardGpuParametricBlobs();
}

export function subscribeGpuParametricBlobs(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
