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
import {
  gpuParametricGeneration,
  gpuParametricModelGeneration,
  hasPendingGpuParametricBlobs,
  markGpuParametricInFlight,
  noteGpuParametricDrained,
  replayRetainedGpuParametricBlobs,
  requeueGpuParametricBlobs,
  subscribeGpuParametricBlobs,
  takePendingGpuParametricBlobs,
  type PendingGpuParametricBlob,
} from '@/store/gpuParametricQueue';
import { dispatchColorBucket, resolveDispatchLimits } from './gpu-parametric-dispatch.js';
import { captureCameraFit, unionBounds, userMovedCamera, type Bounds, type CameraFitSnapshot } from './streamingBounds.js';

const MAX_READINESS_RETRIES = 40;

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
    if (hasPendingGpuParametricBlobs()) schedule.current?.();
  }, [modelIdToIndex, modelIdToOffset]);

  useEffect(() => {
    if (!isInitialized) return undefined;
    if (gpuRecoveryEpoch > 0) {
      const liveIds = new Set(useViewerStore.getState().models.keys());
      replayRetainedGpuParametricBlobs(liveIds);
    }
    return subscribeDrain(latest, schedule);
  }, [isInitialized, gpuRecoveryEpoch]);
}

function destroyHandle(h: import('@ifc-lite/renderer/gpu-tessellation').GpuDispatchHandle): void {
  h.result.vertexBuffer.destroy();
  h.result.indexBuffer.destroy();
  if (h.fallbackBuffer) { h.fallbackBuffer.destroy(); h.fallbackBuffer = null; }
}

function subscribeDrain(
  latest: MutableRefObject<GpuParametricDrainParams>,
  schedule: MutableRefObject<(() => void) | null>,
): () => void {
  let disposed = false;
  let running = false;
  let readinessRetries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const later = (delayMs = 0) => {
    if (!disposed && timer === undefined) timer = setTimeout(() => { void pump(); }, delayMs);
  };

  const pump = async () => {
    timer = undefined;
    if (disposed || running || !hasPendingGpuParametricBlobs()) return;
    const p = latest.current;
    const renderer = p.rendererRef.current;
    const device = renderer?.getGPUDevice();
    const pipeline = renderer?.getPipeline();
    if (!renderer || !device || !pipeline) {
      // Renderer initialized asynchronously after enqueue; retry briefly so queued blobs never stall,
      // but stop polling if no WebGPU device ever becomes available.
      if (p.isInitialized && readinessRetries < MAX_READINESS_RETRIES) {
        readinessRetries++;
        later(50);
      }
      return;
    }
    readinessRetries = 0;
    if (!renderer.isGpuTessellationEnabled()) return;
    running = true;
    try {
      const tessellator = await renderer.getGpuTessellator();
      if (disposed || !tessellator) return;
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
        const liveModels = useViewerStore.getState().models;
        const waiting: PendingGpuParametricBlob[] = [];
        const scene = activeRenderer.getScene();
        let uploaded = 0;

        for (const item of taken) {
          const modelIndex = cur.modelIdToIndex ? cur.modelIdToIndex.get(item.modelId) : 0;
          const idOffset = cur.modelIdToOffset ? cur.modelIdToOffset.get(item.modelId) : 0;
          if (modelIndex === undefined || idOffset === undefined) {
            if (liveModels.has(item.modelId)) waiting.push(item);
            continue;
          }
          const modelGenAtStart = gpuParametricModelGeneration(item.modelId);
          markGpuParametricInFlight(item.modelId, 1);
          const adoptedIds: number[] = [];
          try {
            // Do not inject exploded-view levelY prior to packing so far-world f32 bounds match Rust validation 1:1.
            // Any active exploded lift is applied post-adoption via GPU-side `translateMeshesForEntity`.
            const buckets = mod.decodeGpuParametricBlob(item.bytes, { entityIdBias: idOffset });
            for (const bucket of buckets) {
              const handles = dispatchColorBucket(bucket, mod, tessellator, dispatchLimits);
              if (handles.length === 0) continue;

              // Await all dispatched compute passes for this bucket together to avoid GPU pipeline stalls.
              const errors = await Promise.all(handles.map((h) => (h.ready ? h.ready : Promise.resolve(null))));
              const stale = disposed
                || genAtStart !== gpuParametricGeneration()
                || modelGenAtStart !== gpuParametricModelGeneration(item.modelId)
                || activeRenderer.getGPUDevice() !== device;
              const levelY = latest.current.currentLevelY;
              for (let hi = 0; hi < handles.length; hi++) {
                const handle = handles[hi]!;
                const gpuErr = errors[hi] ?? null;
                if (stale || gpuErr || handle.result.spans.length === 0 || handle.result.indexCount === 0) {
                  if (!stale && gpuErr) console.warn('[useGpuParametricDrain] GPU tessellation dispatch error:', gpuErr);
                  destroyHandle(handle);
                  continue;
                }
                try {
                  const batch = mod.createGpuTessellatedBatchedMesh(handle.result, {
                    colorKey: bucket.colorKey,
                    color: bucket.color,
                    device,
                    pipeline: activePipeline,
                    modelIndex,
                    dispatchHandle: handle,
                  });
                  scene.addGpuTessellatedBatch?.(batch, mod.collectSpanEntityBounds(handle.result.spans));
                  const lifts = levelY && levelY.size > 0 ? new Map<number, [number, number, number]>() : null;
                  for (const id of batch.expressIds) {
                    adoptedIds.push(id);
                    if (lifts && !lifts.has(id)) {
                      const dy = levelY!.get(id);
                      if (dy !== undefined && dy !== 0) lifts.set(id, [0, dy, 0]);
                    }
                  }
                  if (lifts && lifts.size > 0) scene.translateMeshesForEntities(lifts);
                  uploaded++;
                } catch (err) {
                  console.warn('[useGpuParametricDrain] failed to adopt GPU batch:', err);
                  destroyHandle(handle);
                }
              }
            }
          } finally {
            markGpuParametricInFlight(item.modelId, -1);
            if (!disposed && genAtStart === gpuParametricGeneration() && modelGenAtStart === gpuParametricModelGeneration(item.modelId)) {
              noteGpuParametricDrained(item.modelId, adoptedIds);
            }
          }
        }

        if (waiting.length > 0 && genAtStart === gpuParametricGeneration()) {
          requeueGpuParametricBlobs(waiting);
        }
        if (uploaded > 0) {
          const bounds = scene.getBounds();
          if (bounds) {
            const camera = activeRenderer.getCamera();
            camera.setSceneBounds(unionBounds(camera.getSceneBounds(), bounds));
            if (!cur.cameraFittedRef.current && !useViewerStore.getState().session) {
              const canvas = activeRenderer.getCanvas();
              const short = Math.min(canvas?.clientHeight ?? 0, canvas?.clientWidth ?? 0);
              const policy = camera.fitBoundsAdaptive(bounds, { viewportShortPx: short > 0 ? short : undefined });
              cur.lastFitPolicyKindRef.current = policy.kind;
              cur.cameraSnapshotRef.current = captureCameraFit(camera);
              cur.geometryBoundsRef.current = bounds;
              cur.cameraFittedRef.current = true;
            } else if (cur.cameraSnapshotRef.current && !userMovedCamera(activeRenderer, cur.cameraSnapshotRef.current)) {
              cur.geometryBoundsRef.current = unionBounds(cur.geometryBoundsRef.current, bounds);
            }
          }
          activeRenderer.requestRender();
        }
        if (waiting.length > 0 && uploaded === 0) break;
      }
    } catch (err) {
      console.warn('[useGpuParametricDrain] drain failed:', err);
    } finally {
      running = false;
    }
  };

  schedule.current = () => { readinessRetries = 0; later(0); };
  const unsubscribe = subscribeGpuParametricBlobs((event) => {
    if (event.kind === 'enqueued') { readinessRetries = 0; later(0); }
  });
  if (hasPendingGpuParametricBlobs()) later(0);

  return () => {
    disposed = true;
    schedule.current = null;
    unsubscribe();
    if (timer !== undefined) clearTimeout(timer);
  };
}
