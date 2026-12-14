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
  getGpuParametricCpuReplacedEntityIds,
  gpuParametricGeneration,
  gpuParametricModelGeneration,
  gpuParametricReplayEpoch,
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
import { dispatchColorBucket, resolveDispatchLimits } from './gpu-parametric-dispatch.js';
import {
  destroyGpuDispatchHandle,
  dropPendingGpuParametricTerminal,
  filterCpuReplacedBuckets,
  findUndecodedIfgpEntityIds,
  triggerCpuFallbackRemesh,
} from './gpu-parametric-fallback.js';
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

export function subscribeGpuParametricDrain(
  latest: MutableRefObject<GpuParametricDrainParams>, schedule: MutableRefObject<(() => void) | null>,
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
        dropPendingGpuParametricTerminal('WebGPU device/pipeline unavailable');
      }
      return;
    }
    readinessRetries = 0;
    if (!renderer.isGpuTessellationEnabled()) {
      dropPendingGpuParametricTerminal('GPU tessellation disabled on renderer');
      return;
    }
    running = true;
    try {
      const tessellator = await renderer.getGpuTessellator();
      if (disposed) return;
      if (!tessellator) {
        dropPendingGpuParametricTerminal('GpuTessellator unavailable');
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
        if (!activeRenderer || !activeDevice || !activePipeline || activeDevice !== device) {
          if (activeDevice !== device) wakePending = true;
          break;
        }

        const taken = takePendingGpuParametricBlobs();
        if (taken.length === 0) break;
        const genAtStart = gpuParametricGeneration();
        const replayEpochAtStart = gpuParametricReplayEpoch();
        // Pre-mark every taken blob in-flight so earlier zero-entity blobs never prune retention for later taken blobs.
        for (const item of taken) markGpuParametricInFlight(item.modelId, 1, genAtStart, item.modelGeneration);
        const storeState = useViewerStore.getState();
        const liveModels = storeState.models;
        const waiting: PendingGpuParametricBlob[] = [];
        const scene = activeRenderer.getScene();
        let uploaded = 0;

        for (const item of taken) {
          if (genAtStart !== gpuParametricGeneration() || item.modelGeneration !== gpuParametricModelGeneration(item.modelId)) {
            markGpuParametricInFlight(item.modelId, -1, genAtStart, item.modelGeneration);
            continue;
          }
          if (disposed || activeRenderer.getGPUDevice() !== device) {
            waiting.push(item);
            if (!disposed) wakePending = true;
            continue;
          }
          const modelIndex = cur.modelIdToIndex ? cur.modelIdToIndex.get(item.modelId) : 0;
          const idOffset = cur.modelIdToOffset ? cur.modelIdToOffset.get(item.modelId) : 0;
          if (modelIndex === undefined || idOffset === undefined) {
            if (liveModels.has(item.modelId) || storeState.loading || storeState.geometryStreamingActive) {
              waiting.push(item);
            } else {
              markGpuParametricInFlight(item.modelId, -1, genAtStart, item.modelGeneration);
            }
            continue;
          }
          const adoptedIds: number[] = [];
          const failedIds: number[] = [];
          const cpuReplaced = getGpuParametricCpuReplacedEntityIds(item.modelId);
          const model = liveModels.get(item.modelId);
          const needsFederationAlign = model?.federationAlignmentStatus === 'same-crs'
            || model?.federationAlignmentStatus === 'reprojected';
          let deviceChanged = false;
          try {
            // Federated models aligned into a different anchor frame ('same-crs' / 'reprojected') route to the
            // aligned CPU remesh path (`toRenderFrame`) rather than adopting unaligned source-frame GPU geometry (#13182).
            if (needsFederationAlign) {
              failedIds.push(...findUndecodedIfgpEntityIds(item.bytes, item.modelId, liveModels, [], cpuReplaced));
            } else {
              // Apply any active exploded lift post-adoption per batch so far-world f32 bounds match Rust 1:1.
              // Detect unknown-kind/skipped records so they fall back to CPU remesh instead of draining as success,
              // and skip entities already replaced by CPU fallback meshes so recovery replay never duplicates them.
              const rawBuckets = mod.decodeGpuParametricBlob(item.bytes, { entityIdBias: idOffset });
              const undecoded = findUndecodedIfgpEntityIds(item.bytes, item.modelId, liveModels, rawBuckets, cpuReplaced);
              if (undecoded.length > 0) failedIds.push(...undecoded);
              const buckets = filterCpuReplacedBuckets(rawBuckets, cpuReplaced);
              for (const bucket of buckets) {
                const { handles, handleEntityIds, fallbackEntityIds } = dispatchColorBucket(bucket, mod, tessellator, dispatchLimits);
                if (fallbackEntityIds.length > 0) failedIds.push(...fallbackEntityIds);
                if (handles.length === 0) continue;

                // Await all handles together, capturing per-handle rejections so one failure never aborts later blobs.
                const errors = await Promise.all(handles.map((h) => (
                  h.ready ? h.ready.catch((err: unknown) => (err instanceof Error ? err : new Error(String(err)))) : Promise.resolve(null)
                )));
                deviceChanged = activeRenderer.getGPUDevice() !== device;
                const stale = disposed || deviceChanged
                  || genAtStart !== gpuParametricGeneration() || item.modelGeneration !== gpuParametricModelGeneration(item.modelId);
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
                    destroyGpuDispatchHandle(handle);
                    continue;
                  }
                  try {
                    const batch = mod.createGpuTessellatedBatchedMesh(handle.result, {
                      colorKey: bucket.colorKey, color: bucket.color, device, pipeline: activePipeline, modelIndex, dispatchHandle: handle,
                      ...(bucket.finish ? { finish: bucket.finish } : {}),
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
                    destroyGpuDispatchHandle(handle);
                  }
                }
                if (deviceChanged) break;
              }
            }
          } catch (err) {
            console.warn('[useGpuParametricDrain] failed to process GPU parametric blob:', err);
            const adoptedSet = new Set(adoptedIds);
            for (const gid of findUndecodedIfgpEntityIds(item.bytes, item.modelId, liveModels, [], cpuReplaced)) {
              if (!adoptedSet.has(gid)) failedIds.push(gid);
            }
          } finally {
            const genLive = genAtStart === gpuParametricGeneration() && item.modelGeneration === gpuParametricModelGeneration(item.modelId);
            const current = !disposed && ownerToken === activeDrainOwner && genLive;
            if (genLive && (disposed || deviceChanged || activeRenderer.getGPUDevice() !== device)) {
              // Keep retained blobs intact and hold for requeue unless a recovery replay took ownership.
              waiting.push(item);
              if (!disposed) wakePending = true;
            } else {
              markGpuParametricInFlight(item.modelId, -1, genAtStart, item.modelGeneration);
              if (current) {
                if (failedIds.length > 0) {
                  noteGpuParametricFailed(item.modelId, failedIds);
                  triggerCpuFallbackRemesh(item.modelId, failedIds, genAtStart, item.modelGeneration);
                }
                noteGpuParametricDrained(item.modelId, adoptedIds, failedIds);
              }
            }
          }
        }

        if (waiting.length > 0) {
          // Preserve held blobs on unmount/remount at epoch 0 without duplicating blobs already replayed by a recovery drain.
          if (replayEpochAtStart === gpuParametricReplayEpoch() && genAtStart === gpuParametricGeneration()) {
            const liveWaiting = waiting.filter((item) => item.modelGeneration === gpuParametricModelGeneration(item.modelId));
            requeueGpuParametricBlobs(liveWaiting, { notify: disposed });
          }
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
        dropPendingGpuParametricTerminal('drain initialization threw');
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
