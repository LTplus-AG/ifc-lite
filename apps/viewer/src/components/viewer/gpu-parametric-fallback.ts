/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fallback remesh and recovery-filtering helpers for `useGpuParametricDrain`.
 * Keeps `useGpuParametricDrain.ts` focused on queue scheduling and GPU dispatch.
 */

import type { DecodedGpuParametricBucket, GpuDispatchHandle } from '@ifc-lite/renderer/gpu-tessellation';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import {
  clearGpuParametricFailed,
  gpuParametricGeneration,
  gpuParametricModelGeneration,
  markGpuParametricCpuReplaced,
  markGpuParametricInFlight,
  noteGpuParametricDrained,
  noteGpuParametricFailed,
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
  const byModel = new Map<string, { modelGen: number; localIds: number[]; globalIds: number[] }>();
  for (const b of dropped) {
    if (b.modelGeneration !== gpuParametricModelGeneration(b.modelId)) continue;
    let entry = byModel.get(b.modelId);
    if (!entry) { entry = { modelGen: b.modelGeneration, localIds: [], globalIds: [] }; byModel.set(b.modelId, entry); }
    for (const localId of extractIfgpLocalEntityIds(b.bytes)) {
      entry.localIds.push(localId);
      entry.globalIds.push(toGlobalIdFromModels(models, b.modelId, localId));
    }
  }
  for (const [modelId, entry] of byModel) {
    if (entry.globalIds.length > 0) {
      noteGpuParametricFailed(modelId, entry.globalIds);
      triggerCpuFallbackRemesh(modelId, entry.globalIds, gen, entry.modelGen, entry.localIds);
    }
    noteGpuParametricDrained(modelId, [], entry.globalIds);
  }
}

/** Lazily re-mesh GPU-rejected/failed entities on the CPU worker so unsupported solids never disappear silently. */
export function triggerCpuFallbackRemesh(
  modelId: string,
  globalIds: readonly number[],
  genAtStart: number,
  modelGenAtStart: number,
  preResolvedLocalIds?: readonly number[],
): void {
  const uniqueGlobal = [...new Set(globalIds)];
  if (uniqueGlobal.length === 0) return;
  const isStillCurrent = () => genAtStart === gpuParametricGeneration() && modelGenAtStart === gpuParametricModelGeneration(modelId);
  const runRemesh = async () => {
    if (!isStillCurrent()) return;
    const state = useViewerStore.getState();
    const localIds: number[] = preResolvedLocalIds && preResolvedLocalIds.length > 0 ? [...new Set(preResolvedLocalIds)] : [];
    if (localIds.length === 0) {
      for (const gid of uniqueGlobal) {
        const ref = state.resolveGlobalIdFromModels(gid);
        if (ref && ref.modelId === modelId) localIds.push(ref.expressId);
        else if (state.models.size <= 1) localIds.push(gid);
      }
    }
    if (localIds.length === 0) return;
    const { requestRemesh } = await import('@/lib/remesh/remesh-service');
    if (!isStillCurrent()) return;
    const outcome = await requestRemesh(useViewerStore.getState, modelId, localIds, 'shape');
    if (isStillCurrent() && outcome.status === 'applied') {
      // Clear failure and mark CPU-replaced ONLY for entities that actually received replacement meshes.
      if (outcome.producedGlobalIds.length > 0) {
        markGpuParametricCpuReplaced(modelId, outcome.producedGlobalIds);
        clearGpuParametricFailed(modelId, outcome.producedGlobalIds);
      }
      if (outcome.producedGlobalIds.length < uniqueGlobal.length) {
        console.warn(`[useGpuParametricDrain] CPU fallback remesh for ${modelId} produced ${outcome.producedGlobalIds.length}/${uniqueGlobal.length} entities`);
      }
    } else if (isStillCurrent() && outcome.status !== 'stale') {
      console.warn(`[useGpuParametricDrain] CPU fallback remesh for ${modelId} did not apply (${outcome.status})`);
    }
  };
  markGpuParametricInFlight(modelId, 1, genAtStart, modelGenAtStart);
  const startOrWait = async () => {
    try {
      const state = useViewerStore.getState();
      if (!state.models.get(modelId)?.ifcDataStore && (state.loading || state.geometryStreamingActive)) {
        await new Promise<void>((resolve) => {
          const finish = () => { unsub(); resolve(); };
          const unsub = useViewerStore.subscribe((next) => {
            if (!isStillCurrent() || next.models.get(modelId)?.ifcDataStore || (!next.loading && !next.geometryStreamingActive)) finish();
          });
          const cur = useViewerStore.getState();
          if (!isStillCurrent() || cur.models.get(modelId)?.ifcDataStore || (!cur.loading && !cur.geometryStreamingActive)) finish();
        });
      }
      await runRemesh();
    } catch (err) {
      console.warn('[useGpuParametricDrain] CPU fallback remesh failed:', err);
    } finally {
      markGpuParametricInFlight(modelId, -1, genAtStart, modelGenAtStart);
      if (isStillCurrent()) noteGpuParametricDrained(modelId);
    }
  };
  void startOrWait();
}
