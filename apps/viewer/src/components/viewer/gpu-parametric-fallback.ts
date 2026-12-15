/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fallback remesh and recovery-filtering helpers for `useGpuParametricDrain`.
 * Keeps `useGpuParametricDrain.ts` focused on queue scheduling and GPU dispatch.
 */

import type { DecodedGpuParametricBucket, GpuDispatchHandle } from '@ifc-lite/renderer/gpu-tessellation';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { loadRtcFrame } from '@/lib/remesh/render-frame';
import { modelIndices } from '@/lib/model-placement/model-indices';
import {
  clearGpuParametricFailed,
  getGpuParametricCpuReplacedEntityIds,
  getGpuParametricEntityIds,
  getGpuParametricFailedEntityIds,
  gpuParametricGeneration,
  gpuParametricModelGeneration,
  markGpuParametricCpuReplaced,
  markGpuParametricInFlight,
  noteGpuParametricDrained,
  noteGpuParametricFailed,
  subscribeGpuParametricBlobs,
  takePendingGpuParametricBlobs,
} from '@/store/gpuParametricQueue';
import { extractIfgpLocalEntityIds } from './gpu-parametric-dispatch.js';

export function destroyGpuDispatchHandle(h: GpuDispatchHandle): void {
  h.result.vertexBuffer.destroy();
  h.result.indexBuffer.destroy();
  if (h.fallbackBuffer) { h.fallbackBuffer.destroy(); h.fallbackBuffer = null; }
}

/**
 * Identify global entity IDs present in an `IFGP` blob whose record(s) were skipped by the decoder
 * (e.g. unknown kind or short/truncated payload) so they fall back to CPU remesh instead of draining as success (#13182).
 */
export function findUndecodedIfgpEntityIds(
  bytes: ArrayBuffer,
  modelId: string,
  models: ReturnType<typeof useViewerStore.getState>['models'],
  rawBuckets: readonly DecodedGpuParametricBucket[],
  cpuReplaced: ReadonlySet<number> | undefined,
): number[] {
  const localIds = extractIfgpLocalEntityIds(bytes);
  if (localIds.length === 0) return [];
  const expected = new Map<number, number>();
  for (const localId of localIds) {
    const gid = toGlobalIdFromModels(models, modelId, localId);
    expected.set(gid, (expected.get(gid) ?? 0) + 1);
  }
  const decoded = new Map<number, number>();
  const bump = (items: readonly { readonly entityId: number }[]) => {
    for (const it of items) decoded.set(it.entityId, (decoded.get(it.entityId) ?? 0) + 1);
  };
  for (const b of rawBuckets) {
    bump(b.parametric); bump(b.arbitrary); bump(b.sweptDisk); bump(b.revolved); bump(b.surfaceSweep);
  }
  const missing: number[] = [];
  for (const [gid, count] of expected) {
    if (cpuReplaced?.has(gid)) continue;
    if ((decoded.get(gid) ?? 0) < count) missing.push(gid);
  }
  return missing;
}

/** Exclude entities already replaced by CPU fallback meshes so device-recovery replay never duplicates them. */
export function filterCpuReplacedBuckets(
  buckets: readonly DecodedGpuParametricBucket[],
  cpuReplaced: ReadonlySet<number> | undefined,
): readonly DecodedGpuParametricBucket[] {
  if (!cpuReplaced || cpuReplaced.size === 0) return buckets;
  const keep = <T extends { readonly entityId: number }>(items: readonly T[]): T[] =>
    items.filter((it) => !cpuReplaced.has(it.entityId));
  const out: DecodedGpuParametricBucket[] = [];
  for (const b of buckets) {
    const parametric = keep(b.parametric);
    const arbitrary = keep(b.arbitrary);
    const sweptDisk = keep(b.sweptDisk);
    const revolved = keep(b.revolved);
    const surfaceSweep = keep(b.surfaceSweep);
    if (parametric.length + arbitrary.length + sweptDisk.length + revolved.length + surfaceSweep.length > 0) {
      out.push({ colorKey: b.colorKey, color: b.color, parametric, arbitrary, sweptDisk, revolved, surfaceSweep });
    }
  }
  return out;
}

/** Terminal drop when the GPU pipeline cannot initialize: route dropped IFGP entities to CPU fallback remesh so geometry never disappears silently. */
export function dropPendingGpuParametricTerminal(reason: string): void {
  const dropped = takePendingGpuParametricBlobs();
  if (dropped.length === 0) return;
  console.warn(`[useGpuParametricDrain] dropping ${dropped.length} pending blob(s): ${reason}`);
  const gen = gpuParametricGeneration();
  const models = useViewerStore.getState().models;
  const byModel = new Map<string, { modelGen: number; localByGlobal: Map<number, number> }>();
  for (const b of dropped) {
    if (b.modelGeneration !== gpuParametricModelGeneration(b.modelId)) continue;
    let entry = byModel.get(b.modelId);
    if (!entry) {
      entry = { modelGen: b.modelGeneration, localByGlobal: new Map() };
      byModel.set(b.modelId, entry);
    }
    const replaced = getGpuParametricCpuReplacedEntityIds(b.modelId);
    for (const localId of extractIfgpLocalEntityIds(b.bytes)) {
      const globalId = toGlobalIdFromModels(models, b.modelId, localId);
      if (!replaced?.has(globalId)) entry.localByGlobal.set(globalId, localId);
    }
  }
  for (const [modelId, entry] of byModel) {
    const globalIds = [...entry.localByGlobal.keys()];
    if (globalIds.length > 0) {
      noteGpuParametricFailed(modelId, globalIds);
      triggerCpuFallbackRemesh(modelId, globalIds, gen, entry.modelGen, [...entry.localByGlobal.values()]);
    }
    noteGpuParametricDrained(modelId, [], globalIds);
  }
}

interface PendingFallbackQueue {
  readonly gen: number;
  readonly modelGen: number;
  running: boolean;
  /** Map of global entity ID -> optional pre-resolved local express ID. */
  targets: Map<number, number | undefined>;
  active?: ReadonlyMap<number, number | undefined>;
}

const fallbackQueues = new Map<string, PendingFallbackQueue>();
const MAX_STALE_RETRIES = 2;

/** Only an outstanding CPU attempt claims ownership. A failed attempt may be retried on the next GPU device. */
export function pendingGpuParametricCpuIds(modelId: string): ReadonlySet<number> | undefined {
  const queue = fallbackQueues.get(modelId);
  if (!queue?.running || queue.gen !== gpuParametricGeneration() || queue.modelGen !== gpuParametricModelGeneration(modelId)) return undefined;
  return new Set([...queue.targets.keys(), ...(queue.active?.keys() ?? [])]);
}

/** Tessellated positions are in the source frame. Rebuild that model's GPU products after alignment commits. */
export function remeshAlignedGpuParametricModels(renderer: Renderer | null): void {
  if (!renderer) return;
  const scene = renderer.getScene();
  if (!scene.hasGpuTessellatedBatches?.()) return;
  const { models } = useViewerStore.getState();
  const indices = modelIndices(models);
  for (const [modelId, model] of models) {
    if (model.federationAlignmentStatus !== 'same-crs' && model.federationAlignmentStatus !== 'reprojected') continue;
    const ids = getGpuParametricEntityIds(modelId);
    const modelIndex = indices.get(modelId);
    if (!ids?.size || modelIndex === undefined || !scene.removeGpuTessellatedModel?.(modelIndex)) continue;
    const rejected = [...ids];
    noteGpuParametricFailed(modelId, rejected);
    triggerCpuFallbackRemesh(modelId, rejected, gpuParametricGeneration(), gpuParametricModelGeneration(modelId));
    noteGpuParametricDrained(modelId, [], rejected);
    renderer.requestRender();
  }
}

/** Lazily re-mesh GPU-rejected/failed entities on the CPU worker, serialized per model generation so overlapping blobs never strand entities (#13182). */
export function triggerCpuFallbackRemesh(
  modelId: string,
  globalIds: readonly number[],
  genAtStart: number,
  modelGenAtStart: number,
  preResolvedLocalIds?: readonly (number | undefined)[],
): void {
  if (globalIds.length === 0) return;
  const isStillCurrent = () => genAtStart === gpuParametricGeneration() && modelGenAtStart === gpuParametricModelGeneration(modelId);
  if (!isStillCurrent()) return;

  let queue = fallbackQueues.get(modelId);
  if (!queue || queue.gen !== genAtStart || queue.modelGen !== modelGenAtStart) {
    queue = { gen: genAtStart, modelGen: modelGenAtStart, running: false, targets: new Map() };
    fallbackQueues.set(modelId, queue);
  }
  for (let i = 0; i < globalIds.length; i++) {
    const gid = globalIds[i]!;
    const local = preResolvedLocalIds?.[i];
    if (!queue.targets.has(gid) || local !== undefined) queue.targets.set(gid, local ?? queue.targets.get(gid));
  }
  if (queue.running) return;
  queue.running = true;

  const isRemeshReady = (s: ReturnType<typeof useViewerStore.getState>) => {
    const m = s.models.get(modelId);
    // The early spatial store and a streamed RTC frame can precede the full entity index.
    return Boolean(m?.ifcDataStore && (!m.loadState || m.loadState === 'complete') && loadRtcFrame(m));
  };
  const isStillLoading = (s: ReturnType<typeof useViewerStore.getState>) => {
    const loadState = s.models.get(modelId)?.loadState;
    return loadState === 'pending' || loadState === 'streaming-geometry' || loadState === 'hydrating-metadata'
      || s.loading || s.geometryStreamingActive;
  };

  markGpuParametricInFlight(modelId, 1, genAtStart, modelGenAtStart);
  const runSerialized = async () => {
    let staleRetries = 0;
    try {
      while (isStillCurrent() && queue.targets.size > 0) {
        const state = useViewerStore.getState();
        if (!isRemeshReady(state) && isStillLoading(state)) {
          await new Promise<void>((resolve) => {
            const check = (next: ReturnType<typeof useViewerStore.getState>) => {
              if (isStillCurrent() && !isRemeshReady(next) && isStillLoading(next)) return;
              unsubscribeStore();
              unsubscribeQueue();
              resolve();
            };
            const unsubscribeStore = useViewerStore.subscribe(check);
            const unsubscribeQueue = subscribeGpuParametricBlobs((event) => {
              if (event.kind === 'discarded') check(useViewerStore.getState());
            });
            check(useViewerStore.getState());
          });
        }
        if (!isStillCurrent()) return;
        const batch = new Map(queue.targets);
        queue.targets.clear();
        queue.active = batch;
        const replaced = getGpuParametricCpuReplacedEntityIds(modelId);
        const curState = useViewerStore.getState();
        const localIds: number[] = [];
        const localSeen = new Set<number>();
        const batchGlobalIds: number[] = [];
        for (const [gid, preLocal] of batch) {
          if (replaced?.has(gid)) continue;
          batchGlobalIds.push(gid);
          let localId = preLocal;
          if (localId === undefined) {
            const ref = curState.resolveGlobalIdFromModels(gid);
            if (ref && ref.modelId === modelId) localId = ref.expressId;
            else if (curState.models.size <= 1) localId = gid;
          }
          if (localId !== undefined && !localSeen.has(localId)) {
            localSeen.add(localId);
            localIds.push(localId);
          }
        }
        if (localIds.length === 0) { queue.active = undefined; continue; }
        const { requestRemesh } = await import('@/lib/remesh/remesh-service');
        if (!isStillCurrent()) return;
        const outcome = await requestRemesh(useViewerStore.getState, modelId, localIds, 'gpu-fallback');
        queue.active = undefined;
        if (!isStillCurrent()) return;
        if (outcome.status === 'applied') {
          staleRetries = 0;
          // Clear failure and mark CPU-replaced ONLY for entities that actually received replacement meshes.
          if (outcome.producedGlobalIds.length > 0) {
            markGpuParametricCpuReplaced(modelId, outcome.producedGlobalIds);
            clearGpuParametricFailed(modelId, outcome.producedGlobalIds);
          }
          if (outcome.producedGlobalIds.length < batchGlobalIds.length) {
            console.warn(`[useGpuParametricDrain] CPU fallback remesh for ${modelId} produced ${outcome.producedGlobalIds.length}/${batchGlobalIds.length} entities`);
          }
        } else if (outcome.status === 'stale' && staleRetries < MAX_STALE_RETRIES) {
          staleRetries++;
          const stillFailed = getGpuParametricFailedEntityIds(modelId);
          for (const [gid, preLocal] of batch) {
            if (stillFailed?.has(gid) && !queue.targets.has(gid)) queue.targets.set(gid, preLocal);
          }
        } else if (outcome.status !== 'stale') {
          console.warn(`[useGpuParametricDrain] CPU fallback remesh for ${modelId} did not apply (${outcome.status})`);
        }
      }
    } catch (err) {
      console.warn('[useGpuParametricDrain] CPU fallback remesh failed:', err);
    } finally {
      queue.running = false;
      queue.active = undefined;
      // A failed runner releases even the targets that arrived while its request was pending.
      if (fallbackQueues.get(modelId) === queue) fallbackQueues.delete(modelId);
      markGpuParametricInFlight(modelId, -1, genAtStart, modelGenAtStart);
      if (isStillCurrent()) noteGpuParametricDrained(modelId);
    }
  };
  void runSerialized();
}
