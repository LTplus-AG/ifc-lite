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
// A take removes the entire queue and a discard removes every blob for
// its model. Membership therefore needs no per-blob reference counts.
const pendingModels = new Set<string>();
const retainedByModel = new Map<string, ArrayBuffer[]>();
const entityIdsByModel = new Map<string, Set<number>>();
const failedEntityIdsByModel = new Map<string, Set<number>>();
const cpuReplacedByModel = new Map<string, Set<number>>();
const fullReplayActiveModels = new Set<string>();
const replayAdoptedByModel = new Map<string, Set<number>>();
const replayFailedByModel = new Map<string, Set<number>>();
const inFlightByModel = new Map<string, number>();
const modelGenerations = new Map<string, number>();
const modelRevisions = new Map<string, number>();
const listeners = new Set<Listener>();
let generation = 0;
let globalRevision = 0;
let replayEpoch = 0;

export function gpuParametricReplayEpoch(): number {
  return replayEpoch;
}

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
    pendingModels.add(modelId);
  }
  modelRevisions.set(modelId, (modelRevisions.get(modelId) ?? 0) + 1);
  globalRevision++;
  emit({ kind: 'enqueued', modelId });
}

function reconcileFullReplayIfIdle(modelId: string): boolean {
  if (!fullReplayActiveModels.has(modelId) || hasPendingGpuParametricBlobs(modelId)) return false;
  fullReplayActiveModels.delete(modelId);
  const ra = replayAdoptedByModel.get(modelId);
  const rf = replayFailedByModel.get(modelId);
  const failed = failedEntityIdsByModel.get(modelId);
  if (failed && ra) {
    for (const id of ra) { if (!rf?.has(id)) failed.delete(id); }
    if (failed.size === 0) failedEntityIdsByModel.delete(modelId);
  }
  replayAdoptedByModel.delete(modelId);
  replayFailedByModel.delete(modelId);
  return true;
}

export function markGpuParametricInFlight(
  modelId: string,
  delta: number,
  expectedGeneration?: number,
  expectedModelGeneration?: number,
): void {
  if (expectedGeneration !== undefined && expectedGeneration !== generation) return;
  if (expectedModelGeneration !== undefined && expectedModelGeneration !== gpuParametricModelGeneration(modelId)) return;
  changeInFlightCount(modelId, delta);
  // A superseded drain can release the final in-flight count after recovery restored the model.
  if (delta < 0 && reconcileFullReplayIfIdle(modelId)) {
    pruneRetainedIfFullyReplaced(modelId);
    modelRevisions.set(modelId, (modelRevisions.get(modelId) ?? 0) + 1);
    globalRevision++;
    emit({ kind: 'drained', modelId });
  }
}

function changeInFlightCount(modelId: string, delta: number): void {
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

export function noteGpuParametricDrained(
  modelId: string,
  entityIds?: readonly number[],
  failedEntityIds?: readonly number[],
  options?: { completeInFlight?: boolean },
): void {
  // Settle the count and outcome together so replay cannot prune a newly adopted batch's retained blob.
  if (options?.completeInFlight) changeInFlightCount(modelId, -1);
  if (entityIds && entityIds.length > 0) {
    let set = entityIdsByModel.get(modelId);
    if (!set) {
      set = new Set<number>();
      entityIdsByModel.set(modelId, set);
    }
    for (const id of entityIds) set.add(id);
  }
  if (fullReplayActiveModels.has(modelId)) {
    if (failedEntityIds && failedEntityIds.length > 0) {
      let rf = replayFailedByModel.get(modelId);
      if (!rf) { rf = new Set<number>(); replayFailedByModel.set(modelId, rf); }
      const ra = replayAdoptedByModel.get(modelId);
      for (const id of failedEntityIds) { rf.add(id); ra?.delete(id); }
    }
    if (entityIds && entityIds.length > 0) {
      const rf = replayFailedByModel.get(modelId);
      let ra = replayAdoptedByModel.get(modelId);
      if (!ra) { ra = new Set<number>(); replayAdoptedByModel.set(modelId, ra); }
      for (const id of entityIds) { if (!rf?.has(id)) ra.add(id); }
    }
    // Reconcile prior GPU failures only after the entire replay for this model finishes without failing those IDs.
    reconcileFullReplayIfIdle(modelId);
  }
  pruneRetainedIfFullyReplaced(modelId);
  modelRevisions.set(modelId, (modelRevisions.get(modelId) ?? 0) + 1);
  globalRevision++;
  emit({ kind: 'drained', modelId });
}

export function getGpuParametricEntityIds(modelId: string): ReadonlySet<number> | undefined {
  return entityIdsByModel.get(modelId);
}

/** Record entities that CPU fallback remesh actually replaced so recovery replay skips them without duplicating geometry. */
export function markGpuParametricCpuReplaced(modelId: string, entityIds: readonly number[]): void {
  if (entityIds.length === 0) return;
  let set = cpuReplacedByModel.get(modelId);
  if (!set) { set = new Set<number>(); cpuReplacedByModel.set(modelId, set); }
  const adopted = entityIdsByModel.get(modelId);
  for (const id of entityIds) {
    set.add(id);
    adopted?.delete(id);
  }
  if (adopted && adopted.size === 0) entityIdsByModel.delete(modelId);
  pruneRetainedIfFullyReplaced(modelId);
}

export function getGpuParametricCpuReplacedEntityIds(modelId: string): ReadonlySet<number> | undefined {
  return cpuReplacedByModel.get(modelId);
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
  if (fullReplayActiveModels.has(modelId)) {
    let rf = replayFailedByModel.get(modelId);
    if (!rf) { rf = new Set<number>(); replayFailedByModel.set(modelId, rf); }
    const ra = replayAdoptedByModel.get(modelId);
    for (const id of entityIds) { rf.add(id); ra?.delete(id); }
  }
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
    return pendingModels.has(modelId);
  }
  return pending.length > 0 || inFlightByModel.size > 0;
}

export function hasRetainedGpuParametricBlobs(modelId?: string): boolean {
  if (modelId !== undefined) return (retainedByModel.get(modelId)?.length ?? 0) > 0;
  return retainedByModel.size > 0;
}

/** Every blob a live model may still draw or replay: queued, in flight and adopted. */
export function getRetainedGpuParametricBlobs(modelId: string): readonly ArrayBuffer[] {
  return retainedByModel.get(modelId) ?? [];
}

/** Take all queued blobs; any blob not settled as `'done'` is restored in order. */
export function takePendingGpuParametricBlobs(): PendingGpuParametricBlob[] {
  if (pending.length === 0) return [];
  const taken = pending;
  pending = [];
  pendingModels.clear();
  return taken;
}

function queuedBuffersByModel(): Map<string, Set<ArrayBuffer>> {
  const byModel = new Map<string, Set<ArrayBuffer>>();
  for (const p of pending) {
    let set = byModel.get(p.modelId);
    if (!set) { set = new Set<ArrayBuffer>(); byModel.set(p.modelId, set); }
    set.add(p.bytes);
  }
  return byModel;
}

export function requeueGpuParametricBlobs(
  blobs: readonly PendingGpuParametricBlob[],
  options?: { readonly notify?: boolean },
): void {
  if (blobs.length === 0) return;
  const existing = queuedBuffersByModel();
  const fresh: PendingGpuParametricBlob[] = [];
  for (const b of blobs) {
    let set = existing.get(b.modelId);
    if (set?.has(b.bytes)) continue;
    if (!set) { set = new Set<ArrayBuffer>(); existing.set(b.modelId, set); }
    set.add(b.bytes);
    fresh.push(b);
  }
  if (fresh.length === 0) return;
  pending = [...fresh, ...pending];
  for (const blob of fresh) pendingModels.add(blob.modelId);
  if (options?.notify) emit({ kind: 'enqueued', modelId: '*' });
}

/** Re-enqueue all retained blobs across live models (used on WebGPU device recovery), skipping any already queued for that model. */
export function replayRetainedGpuParametricBlobs(liveModelIds: ReadonlySet<string>): number {
  replayEpoch++;
  const queued = queuedBuffersByModel();
  let count = 0;
  for (const [modelId, blobs] of retainedByModel) {
    if (!liveModelIds.has(modelId) || blobs.length === 0) continue;
    let modelQueued = queued.get(modelId);
    if (!modelQueued) { modelQueued = new Set<ArrayBuffer>(); queued.set(modelId, modelQueued); }
    const modelGeneration = gpuParametricModelGeneration(modelId);
    for (const bytes of blobs) {
      if (modelQueued.has(bytes)) continue;
      pending.push({ modelId, bytes, modelGeneration });
      pendingModels.add(modelId);
      modelQueued.add(bytes);
      count++;
    }
    if (blobs.every((bytes) => modelQueued.has(bytes))) {
      // Scene GPU batches were cleared on device loss; re-populate adopted IDs only as recovery adopts them.
      entityIdsByModel.delete(modelId);
      fullReplayActiveModels.add(modelId);
      replayAdoptedByModel.delete(modelId);
      replayFailedByModel.delete(modelId);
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
    pendingModels.clear();
    retainedByModel.clear();
    entityIdsByModel.clear();
    failedEntityIdsByModel.clear();
    cpuReplacedByModel.clear();
    fullReplayActiveModels.clear();
    replayAdoptedByModel.clear();
    replayFailedByModel.clear();
    inFlightByModel.clear();
    modelGenerations.clear();
    modelRevisions.clear();
  } else {
    modelGenerations.set(modelId, (modelGenerations.get(modelId) ?? 0) + 1);
    modelRevisions.set(modelId, (modelRevisions.get(modelId) ?? 0) + 1);
    pending = pending.filter((b) => b.modelId !== modelId);
    pendingModels.delete(modelId);
    retainedByModel.delete(modelId);
    entityIdsByModel.delete(modelId);
    failedEntityIdsByModel.delete(modelId);
    cpuReplacedByModel.delete(modelId);
    fullReplayActiveModels.delete(modelId);
    replayAdoptedByModel.delete(modelId);
    replayFailedByModel.delete(modelId);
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
