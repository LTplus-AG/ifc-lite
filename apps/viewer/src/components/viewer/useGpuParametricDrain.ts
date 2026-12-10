/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Renderer drain for compact `IFGP` GPU parametric descriptor blobs
 * (`store/gpuParametricQueue`). Mirrors `useInstancedShardDrain.ts`:
 *
 * - Runs outside React state (zero store re-renders per streamed batch).
 * - Dynamically imports `@ifc-lite/renderer/gpu-tessellation` (decoder, packers,
 *   WGSL compute pipelines, and readback) ONLY when blobs arrive.
 * - Replays compact retained blobs on WebGPU device recovery (`gpuRecoveryEpoch`).
 */

import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import {
  clearGpuParametricFailed,
  gpuParametricGeneration,
  gpuParametricModelGeneration,
  hasPendingGpuParametricBlobs,
  markGpuParametricInFlight,
  noteGpuParametricDrained,
  noteGpuParametricFailed,
  replayRetainedGpuParametricBlobs,
  requeueGpuParametricBlobs,
  subscribeGpuParametricBlobs,
  takePendingGpuParametricBlobs,
  type PendingGpuParametricBlob,
} from '@/store/gpuParametricQueue';
import { dispatchColorBucket, extractIfgpLocalEntityIds, resolveDispatchLimits } from './gpu-parametric-dispatch.js';
import { captureCameraFit, unionBounds, userMovedCamera, type Bounds, type CameraFitSnapshot } from './streamingBounds.js';

const MAX_READINESS_RETRIES = 40;
/** Monotonic owner token so a disposed drain's late rejection never drops blobs owned by its replacement. */
let activeDrainOwner = 0;

export interface GpuParametricDrainParams {
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;
  gpuRecoveryEpoch: number;
  currentLevelY?: ReadonlyMap<number, number>;
  modelIdToIndex?: ReadonlyMap<string, number>;
  modelIdToOffset?: ReadonlyMap<string, number>;
  cameraFittedRef: MutableRefObject<boolean>;
  cameraSnapshotRef: MutableRefObject<CameraFitSnapshot | null>;
  geometryBoundsRef: MutableRefObject<Bounds>;
  lastFitPolicyKindRef: MutableRefObject<'compact' | 'linear' | null>;
}

export function useGpuParametricDrain(params: GpuParametricDrainParams): void {
  const latest = useRef(params);
  const schedule = useRef<(() => void) | null>(null);
  useLayoutEffect(() => { latest.current = params; });
  const { isInitialized, gpuRecoveryEpoch, modelIdToIndex, modelIdToOffset } = params;

  useLayoutEffect(() => {
    // Always wake on mapping commit even if blobs waiting on this mapping are held outside the shared queue.
    schedule.current?.();
  }, [modelIdToIndex, modelIdToOffset]);

  useEffect(() => {
    if (!isInitialized) return undefined;
    if (gpuRecoveryEpoch > 0) {
      const liveIds = new Set(useViewerStore.getState().models.keys());
      replayRetainedGpuParametricBlobs(liveIds);
    }
    return subscribeGpuParametricDrain(latest, schedule);
  }, [isInitialized, gpuRecoveryEpoch]);
}

function destroyHandle(h: import('@ifc-lite/renderer/gpu-tessellation').GpuDispatchHandle): void {
  h.result.vertexBuffer.destroy();
  h.result.indexBuffer.destroy();
  if (h.fallbackBuffer) { h.fallbackBuffer.destroy(); h.fallbackBuffer = null; }
}

/** Terminal drop when the GPU pipeline cannot initialize: route dropped IFGP entities to CPU fallback remesh so geometry never disappears silently. */
function dropPendingTerminal(reason: string): void {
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
    noteGpuParametricDrained(modelId);
  }
}

/** Lazily re-mesh GPU-rejected/failed entities on the CPU worker so unsupported solids never disappear silently. */
function triggerCpuFallbackRemesh(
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
      clearGpuParametricFailed(modelId, outcome.globalIds);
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

export function subscribeGpuParametricDrain(
  latest: MutableRefObject<GpuParametricDrainParams>,
  schedule: MutableRefObject<(() => void) | null>,
): () => void {
  const ownerToken = ++activeDrainOwner;
  let disposed = false;
  let running = false;
  let wakePending = false;
  let readinessRetries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const requestWake = (delayMs = 0) => {
    if (disposed) return;
    wakePending = true;
    if (!running && timer === undefined) {
      timer = setTimeout(() => { void pump(); }, delayMs);
    }
  };

  const pump = async () => {
    timer = undefined;
    if (disposed || running) return;
    wakePending = false;
    if (!hasPendingGpuParametricBlobs()) return;
    const p = latest.current;
    const renderer = p.rendererRef.current;
    const device = renderer?.getGPUDevice();
    const pipeline = renderer?.getPipeline();
    if (!renderer || !device || !pipeline) {
      // Renderer initialized asynchronously after enqueue; retry briefly so queued blobs never stall,
      // then settle terminally if no WebGPU device ever becomes available.
      if (p.isInitialized && readinessRetries < MAX_READINESS_RETRIES) {
        readinessRetries++;
        requestWake(50);
      } else {
        dropPendingTerminal('WebGPU device/pipeline unavailable');
      }
      return;
    }
    readinessRetries = 0;
    if (!renderer.isGpuTessellationEnabled()) {
      dropPendingTerminal('GPU tessellation disabled on renderer');
      return;
    }
    running = true;
    try {
      const tessellator = await renderer.getGpuTessellator();
      if (disposed) return;
      if (!tessellator) {
        dropPendingTerminal('GpuTessellator unavailable');
        return;
      }
      const mod = await import('@ifc-lite/renderer/gpu-tessellation');
      if (disposed) return;

      const dispatchLimits = resolveDispatchLimits(device);
      while (!disposed && hasPendingGpuParametricBlobs()) {
        const cur = latest.current;
        const activeRenderer = cur.rendererRef.current;
        const activeDevice = activeRenderer?.getGPUDevice();
        const activePipeline = activeRenderer?.getPipeline();
        if (!activeRenderer || !activeDevice || !activePipeline || activeDevice !== device) break;

        const taken = takePendingGpuParametricBlobs();
        if (taken.length === 0) break;
        const genAtStart = gpuParametricGeneration();
        // Pre-mark every taken blob in-flight so earlier zero-entity blobs never prune retention for later taken blobs.
        for (const item of taken) markGpuParametricInFlight(item.modelId, 1, genAtStart, item.modelGeneration);
        const storeState = useViewerStore.getState();
        const liveModels = storeState.models;
        const waiting: PendingGpuParametricBlob[] = [];
        const scene = activeRenderer.getScene();
        let uploaded = 0;

        for (const item of taken) {
          // Validate the blob's own captured model generation so mid-drain removal invalidates already-taken items.
          if (genAtStart !== gpuParametricGeneration() || item.modelGeneration !== gpuParametricModelGeneration(item.modelId)) {
            markGpuParametricInFlight(item.modelId, -1, genAtStart, item.modelGeneration);
            continue;
          }
          const modelIndex = cur.modelIdToIndex ? cur.modelIdToIndex.get(item.modelId) : 0;
          const idOffset = cur.modelIdToOffset ? cur.modelIdToOffset.get(item.modelId) : 0;
          if (modelIndex === undefined || idOffset === undefined) {
            // Primary loads stream IFGP blobs before `finalizeModel` registers `modelId` in `models`;
            // keep waiting while the model is live OR while a load/stream is still active.
            if (liveModels.has(item.modelId) || storeState.loading || storeState.geometryStreamingActive) {
              waiting.push(item);
            } else {
              markGpuParametricInFlight(item.modelId, -1, genAtStart, item.modelGeneration);
            }
            continue;
          }
          const adoptedIds: number[] = [];
          const failedIds: number[] = [];
          try {
            // Apply any active exploded lift post-adoption per batch so far-world f32 bounds match Rust 1:1.
            const buckets = mod.decodeGpuParametricBlob(item.bytes, { entityIdBias: idOffset });
            for (const bucket of buckets) {
              const { handles, handleEntityIds, fallbackEntityIds } = dispatchColorBucket(bucket, mod, tessellator, dispatchLimits);
              if (fallbackEntityIds.length > 0) failedIds.push(...fallbackEntityIds);
              if (handles.length === 0) continue;

              // Await all handles together, capturing per-handle rejections so one failure never aborts later blobs.
              const errors = await Promise.all(
                handles.map((h) =>
                  h.ready
                    ? h.ready.catch((err: unknown) => (err instanceof Error ? err : new Error(String(err))))
                    : Promise.resolve(null),
                ),
              );
              const stale = disposed
                || genAtStart !== gpuParametricGeneration()
                || item.modelGeneration !== gpuParametricModelGeneration(item.modelId)
                || activeRenderer.getGPUDevice() !== device;
              const levelY = latest.current.currentLevelY;
              for (let hi = 0; hi < handles.length; hi++) {
                const handle = handles[hi]!;
                const submitted = handleEntityIds[hi] ?? [];
                const gpuErr = errors[hi] ?? null;
                if (stale || gpuErr || handle.result.spans.length === 0 || handle.result.indexCount === 0) {
                  if (!stale) {
                    if (gpuErr) console.warn('[useGpuParametricDrain] GPU tessellation dispatch error:', gpuErr);
                    failedIds.push(...(submitted.length > 0 ? submitted : handle.result.spans.map((sp) => sp.entityId)));
                  }
                  destroyHandle(handle);
                  continue;
                }
                try {
                  const batch = mod.createGpuTessellatedBatchedMesh(handle.result, {
                    colorKey: bucket.colorKey, color: bucket.color, device, pipeline: activePipeline, modelIndex, dispatchHandle: handle,
                  });
                  scene.addGpuTessellatedBatch?.(batch, mod.collectSpanEntityBounds(handle.result.spans));
                  // Lift ONLY this newly adopted batch so multi-bucket or mixed flat+GPU entities are never double-lifted.
                  const adoptedSet = new Set(batch.expressIds);
                  for (const id of submitted) { if (!adoptedSet.has(id)) failedIds.push(id); }
                  const lifted = levelY && levelY.size > 0 ? new Set<number>() : null;
                  for (const id of batch.expressIds) {
                    adoptedIds.push(id);
                    if (lifted && !lifted.has(id)) {
                      lifted.add(id);
                      const dy = levelY!.get(id);
                      if (dy !== undefined && dy !== 0) scene.translateGpuTessellatedBatchEntity?.(batch, id, [0, dy, 0]);
                    }
                  }
                  uploaded++;
                } catch (err) {
                  console.warn('[useGpuParametricDrain] failed to adopt GPU batch:', err);
                  failedIds.push(...(submitted.length > 0 ? submitted : handle.result.spans.map((sp) => sp.entityId)));
                  destroyHandle(handle);
                }
              }
            }
          } catch (err) {
            console.warn('[useGpuParametricDrain] failed to process GPU parametric blob:', err);
          } finally {
            markGpuParametricInFlight(item.modelId, -1, genAtStart, item.modelGeneration);
            if (!disposed && genAtStart === gpuParametricGeneration() && item.modelGeneration === gpuParametricModelGeneration(item.modelId)) {
              if (failedIds.length > 0) {
                noteGpuParametricFailed(item.modelId, failedIds);
                triggerCpuFallbackRemesh(item.modelId, failedIds, genAtStart, item.modelGeneration);
              }
              noteGpuParametricDrained(item.modelId, adoptedIds);
            }
          }
        }

        if (waiting.length > 0) {
          if (genAtStart === gpuParametricGeneration()) requeueGpuParametricBlobs(waiting);
          for (const item of waiting) markGpuParametricInFlight(item.modelId, -1, genAtStart, item.modelGeneration);
        }
        if (uploaded > 0) {
          const bounds = scene.getBounds();
          if (bounds) {
            const camera = activeRenderer.getCamera();
            camera.setSceneBounds(unionBounds(camera.getSceneBounds(), bounds));
            const canvas = activeRenderer.getCanvas();
            const short = Math.min(canvas?.clientHeight ?? 0, canvas?.clientWidth ?? 0);
            const fitOpts = { viewportShortPx: short > 0 ? short : undefined };
            if (!cur.cameraFittedRef.current && !useViewerStore.getState().session) {
              const policy = camera.fitBoundsAdaptive(bounds, fitOpts);
              cur.lastFitPolicyKindRef.current = policy.kind;
              cur.cameraSnapshotRef.current = captureCameraFit(camera);
              cur.geometryBoundsRef.current = bounds;
              cur.cameraFittedRef.current = true;
            } else if (cur.cameraSnapshotRef.current && !userMovedCamera(activeRenderer, cur.cameraSnapshotRef.current)) {
              const merged = unionBounds(cur.geometryBoundsRef.current, bounds);
              const policy = camera.fitBoundsAdaptive(merged, fitOpts);
              cur.lastFitPolicyKindRef.current = policy.kind;
              cur.cameraSnapshotRef.current = captureCameraFit(camera);
              cur.geometryBoundsRef.current = merged;
            }
          }
          activeRenderer.requestRender();
        }
        if (waiting.length > 0 && uploaded === 0) {
          if (wakePending) {
            wakePending = false;
            continue;
          }
          break;
        }
      }
    } catch (err) {
      console.warn('[useGpuParametricDrain] drain failed:', err);
      if (ownerToken === activeDrainOwner) {
        dropPendingTerminal('drain initialization threw');
      }
    } finally {
      running = false;
      if (!disposed && wakePending && hasPendingGpuParametricBlobs()) {
        requestWake(0);
      }
    }
  };

  schedule.current = () => { readinessRetries = 0; requestWake(0); };
  const unsubscribe = subscribeGpuParametricBlobs((event) => {
    if (event.kind === 'enqueued') { readinessRetries = 0; requestWake(0); }
  });
  const unsubStore = useViewerStore.subscribe((next, prev) => {
    if (hasPendingGpuParametricBlobs() && (next.models !== prev.models || next.loading !== prev.loading || next.geometryStreamingActive !== prev.geometryStreamingActive)) {
      requestWake(0);
    }
  });
  if (hasPendingGpuParametricBlobs()) requestWake(0);

  return () => {
    disposed = true;
    schedule.current = null;
    unsubscribe();
    unsubStore();
    if (timer !== undefined) clearTimeout(timer);
  };
}
