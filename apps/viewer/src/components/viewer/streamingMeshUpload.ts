/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Background mesh-queue pump and per-batch mesh extraction/upload helpers
 * for `useGeometryStreaming`.
 */

import type { MutableRefObject } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { completeAfterReleasedReplays, splitReleasedForReplay } from '@/lib/geometry-backing/released-scene-replay';
import { flushPlacementGeometry } from '@/lib/model-placement/bounds-revision';
import { placeNewMeshesAtCurrentLevel } from '@/lib/level-arrival';
import { notifyGeometryUploadedToGpu } from '@/hooks/ingest/earlyScoutSlot';
import { takeLandXmlGpuUploaded } from '../../hooks/ingest/landXmlGpuOwnership.js';
import { activeLoadTrace } from '@/lib/perf/activeLoadTrace';
import { isQuantizedEnabled } from '../../utils/quantizedConfig.js';
import { runGpuUpload } from './gpu-upload-guard';
import { geometryMeshKey } from './geometry-mesh-key';
import { markContextGpuOwnership } from '@/lib/site-context/context-budget-session';

export interface QueuePumpArgs {
  queuePumpTimerRef: MutableRefObject<ReturnType<typeof globalThis.setTimeout> | null>;
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;
  delayMs?: number;
}

/**
 * Only activate the timer-based queue pump when the tab is background-throttled
 * (rAF stops firing). In the foreground, the animation loop already drains the
 * queue every frame.
 */
export function ensureBackgroundQueuePump(args: QueuePumpArgs): void {
  const { queuePumpTimerRef, rendererRef, isInitialized, delayMs = 0 } = args;
  if (queuePumpTimerRef.current !== null) return;
  if (!globalThis.document?.hidden) return; // rAF is active — let the animation loop drain
  queuePumpTimerRef.current = globalThis.setTimeout(() => {
    queuePumpTimerRef.current = null;
    const renderer = rendererRef.current;
    if (!renderer || !isInitialized) return;
    const device = renderer.getGPUDevice();
    const pipeline = renderer.getPipeline();
    const scene = renderer.getScene();
    if (!device || !pipeline || !scene.hasQueuedMeshes()) return;
    const flushed = runGpuUpload('flushPending:pump', () => flushPlacementGeometry(scene, device, pipeline, !globalThis.document?.hidden)) ?? false;
    if (flushed) {
      notifyGeometryUploadedToGpu();
      renderer.clearCaches();
      renderer.requestRender();
    } else if (scene.hasQueuedMeshes() && isQuantizedEnabled()) {
      void renderer.enableQuantizedBatches();
    }
    if (scene.hasQueuedMeshes()) {
      ensureBackgroundQueuePump({ queuePumpTimerRef, rendererRef, isInitialized, delayMs: flushed ? 0 : 16 });
    }
  }, delayMs);
}

export interface UploadStreamingMeshesArgs {
  renderer: Renderer;
  scene: ReturnType<Renderer['getScene']>;
  device: NonNullable<ReturnType<Renderer['getGPUDevice']>>;
  geometry: MeshData[];
  currentLength: number;
  unchangedLength: boolean;
  /** Queue the meshes for the frame-by-frame upload; a finalize follows. */
  isStreaming: boolean;
  /** No more meshes of this source will arrive. */
  sourceComplete: boolean;
  isIncremental: boolean;
  isNewFile: boolean;
  currentLevelY: ReadonlyMap<number, number> | undefined;
  modelIdToIndex?: ReadonlyMap<string, number>;
  lastGeometryLengthRef: MutableRefObject<number>;
  processedMeshIdsRef: MutableRefObject<Set<string>>;
  ensureQueuePump: () => void;
}

/**
 * Extract newly arrived or unprocessed meshes, apply level-arrival placement,
 * and either queue for streaming drain or append directly to GPU batches with
 * key-claim rollback on failure.
 */
export function extractAndUploadStreamingMeshes(args: UploadStreamingMeshesArgs): void {
  const {
    renderer,
    scene,
    device,
    geometry,
    currentLength,
    unchangedLength,
    isStreaming,
    sourceComplete,
    isIncremental,
    isNewFile,
    currentLevelY,
    modelIdToIndex,
    lastGeometryLengthRef,
    processedMeshIdsRef,
    ensureQueuePump,
  } = args;

  let newMeshes: MeshData[];
  const claimedMeshKeys: string[] = [];
  let appendFailed = false;
  if (unchangedLength) {
    newMeshes = [];
  } else if (isStreaming || isIncremental) {
    // Fast path: new meshes are always appended at end
    const start = lastGeometryLengthRef.current;
    newMeshes = geometry.slice(start);
  } else {
    // Slow path: scan for unprocessed meshes (full rebuild)
    newMeshes = [];
    for (let i = 0; i < geometry.length; i++) {
      const meshData = geometry[i];
      const compoundKey = geometryMeshKey(meshData, i);
      if (!processedMeshIdsRef.current.has(compoundKey)) {
        newMeshes.push(meshData);
        // Marked processed BEFORE the upload runs, so keys are kept to roll back on failure.
        processedMeshIdsRef.current.add(compoundKey);
        claimedMeshKeys.push(compoundKey);
      }
    }
  }

  // Consume one-shot LandXML provisional markers and split released CPU replays (#10264).
  newMeshes = newMeshes.filter((mesh) => !takeLandXmlGpuUploaded(mesh));
  newMeshes = splitReleasedForReplay(renderer, newMeshes, geometry);
  if (newMeshes.length > 0) {
    const trace = isStreaming ? activeLoadTrace() : NOOP_LOAD_TRACE;
    const arrived = newMeshes;
    newMeshes = trace.span('stream.place', () => placeNewMeshesAtCurrentLevel(arrived, currentLevelY ?? new Map()));
    const pipeline = renderer.getPipeline();
    if (pipeline) {
      markContextGpuOwnership(scene, newMeshes, modelIdToIndex);
      if (isStreaming) {
        const queued = newMeshes;
        trace.span('stream.queue', () => scene.queueMeshes(queued));
        ensureQueuePump();
      } else {
        const uploadTrace = isNewFile ? activeLoadTrace() : NOOP_LOAD_TRACE;
        const uploaded = runGpuUpload('appendToBatches:non-streaming', () => {
          uploadTrace.span('scene.flushPending', () => scene.appendToBatches(newMeshes, device, pipeline, false));
          return true;
        }) ?? false;
        if (uploaded) {
          notifyGeometryUploadedToGpu();
          renderer.clearCaches();
        } else {
          appendFailed = true;
          for (const key of claimedMeshKeys) {
            processedMeshIdsRef.current.delete(key);
          }
        }
      }
    } else {
      appendFailed = true;
      for (const key of claimedMeshKeys) processedMeshIdsRef.current.delete(key);
    }
  }

  if (!appendFailed) {
    lastGeometryLengthRef.current = currentLength;
    if (sourceComplete) completeAfterReleasedReplays(() => scene.setTriangleCountReplayComplete?.(true));
  }
}
