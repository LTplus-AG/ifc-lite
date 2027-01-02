/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { materializeCompactMeshes } from '@ifc-lite/geometry/compact';
import type { LoadTrace } from '@ifc-lite/load-trace';
import type { BoundingBox } from './scene-raycaster.js';
import type { RenderPipeline } from './pipeline.js';
import { flushQueuedMeshes } from './scene-flush.js';
import { groupStreamingPieces } from './scene-fragment-pieces.js';
import { cachedWorldAabb, unionOfBoxes, worldAabbOfPieceLists } from './scene-geometry.js';
import { coldFlatBoundsOf, coldFlatSceneBounds, mergeOptionalBoxes } from './released-entity-bounds.js';
import type { SceneGpuBatches } from './scene-gpu-batches.js';
import type { Scene } from './scene.js';

export interface SceneQueueAndBoundsBridge {
  markGeometryChanged(scene: Scene): void;
  splitMeshDataForBufferLimit(scene: Scene, meshDataArray: MeshData[], maxBufferSize: number): MeshData[][];
  sharedFrame(scene: Scene, modelIndex: number, meshes: readonly MeshData[]): [number, number, number] | undefined;
  gpuBatches(scene: Scene): SceneGpuBatches;
  maxIndicesPerAppend(): number;
}

/**
 * Queue meshes for deferred GPU upload.
 * Instant (no GPU work) — safe to call from React effects.
 * The animation loop calls flushPending() each frame to drain the queue.
 */
export function queueMeshesInScene(scene: Scene, bridge: SceneQueueAndBoundsBridge, meshes: MeshData[]): void {
  scene.triangleCounts.noteSources(meshes, true);
  bridge.markGeometryChanged(scene);
  meshes = scene.compactPages()?.take(meshes) ?? materializeCompactMeshes(meshes);
  for (let i = 0; i < meshes.length; i++) {
    const fragments = scene.splitMeshForStreaming(meshes[i]);
    for (let j = 0; j < fragments.length; j++) {
      scene.snapshots.notePiece(fragments[j], meshes[i]);
      scene.meshQueue.push(fragments[j]);
    }
  }
}

/**
 * Drain the mesh queue with a per-frame time budget.
 * Processes queued meshes through appendToBatches in streaming mode
 * (creates lightweight fragment batches for immediate rendering).
 *
 * @param budgetMs Time slice per call. The 12 ms default keeps the main
 *   thread returning to the worker-message pump while geometry streams; a
 *   host with nothing else to serve may drain faster (#6436).
 * @param trace The streaming load's trace (#6979): a call that uploaded
 *   anything records one `scene.flushPending` span.
 * @param deterministicUploads Benchmark-only per-mesh fragments with count
 *   and index-volume bounds. These totals describe a different timing workload.
 * @returns true if any meshes were processed (caller should render)
 */
export function flushPendingInScene(
  scene: Scene,
  bridge: SceneQueueAndBoundsBridge,
  device: GPUDevice,
  pipeline: RenderPipeline,
  budgetMs = 12,
  trace?: LoadTrace,
  deterministicUploads = false,
): boolean {
  const start = performance.now();
  const deadline = deterministicUploads || budgetMs <= 0 ? Infinity : start + budgetMs;
  const compacted = scene.compact?.drain(device, pipeline, budgetMs, deadline) ?? false;
  if (compacted && !scene.snapshots.hydrating && scene.compact && !scene.compact.unsettled) {
    scene.snapshots.clearAdoptedCompactBatches();
  }
  // Page uploads and flat batches share a frame. Even after an overrun,
  // flushQueuedMeshes advances one chunk so a busy page stream cannot starve it.
  const remaining = compacted && !deterministicUploads ? Math.max(0, budgetMs - (performance.now() - start)) : budgetMs;
  const result = flushQueuedMeshes(scene.meshQueue, scene.meshQueueReadIndex, (chunk, nextReadIndex) => {
    scene.meshQueueReadIndex = nextReadIndex;
    scene.appendToBatches(chunk, device, pipeline, true, true);
    scene.triangleCounts.uploaded(chunk);
  }, { budgetMs: remaining, trace, deterministicUploads, maxIndicesPerAppend: bridge.maxIndicesPerAppend() });
  scene.meshQueue = result.queue;
  scene.meshQueueReadIndex = result.readIndex;
  return result.processed > 0 || compacted;
}

/**
 * Create lightweight fragment batches from a single streaming batch.
 * Fragments are grouped by color and added to batchedMeshes for immediate
 * rendering, but tracked separately for cleanup in finalizeStreaming().
 */
export function createStreamingFragmentsInScene(
  scene: Scene,
  bridge: SceneQueueAndBoundsBridge,
  meshDataArray: MeshData[],
  device: GPUDevice,
  pipeline: RenderPipeline,
): void {
  if (meshDataArray.length === 0) return;
  const { groups, sourceOf } = groupStreamingPieces(
    meshDataArray,
    (meshData) => scene.meshDataBucket.get(meshData)?.key ?? scene.bucketBaseKey(meshData),
    (meshData) => scene.splitMeshForStreaming(meshData),
  );

  // Create one fragment batch per color group (with buffer limit splitting)
  for (const [key, group] of groups) {
    const chunks = bridge.splitMeshDataForBufferLimit(scene, group, scene.cachedMaxBufferSize);
    for (const chunk of chunks) {
      const color = chunk[0].color;
      // The model's shared frame once it exists (the finalize rebuild draws in it,
      // so its batch can be assembled from these bytes), else the bucket's own.
      const modelIndex = chunk[0].modelIndex ?? 0;
      const fragment = scene.createBatchedMesh(
        chunk,
        color,
        device,
        pipeline,
        undefined,
        undefined,
        bridge.sharedFrame(scene, modelIndex, chunk) ?? scene.buckets.get(key)?.frameOrigin,
        key,
      );
      scene.batchedMeshes.push(fragment);
      scene.streamingFragments.push(fragment);
      scene.bumpPickGeometryRevision('keep');
      // Ephemeral mode registers no meshes to filter, and keeps no geometry alive —
      // consolidatable replays record only the fragment's vertex count for GPU merge (#15080).
      if (scene.ephemeralStreamingMode) {
        if (scene.ephemeralConsolidate) {
          let vertexCount = 0;
          for (const piece of chunk) vertexCount += piece.positions.length / 3;
          scene.streamWork.recordEphemeral(fragment, vertexCount);
        }
      } else {
        scene.fragmentPieces.record(fragment, chunk, sourceOf);
        if (!chunk.some((piece) => sourceOf.has(piece))) scene.streamWork.record(fragment, chunk);
      }
    }
  }
}

/** Calculate world-space scene bounding box from actual mesh vertex data (and opt-in GPU batches). */
export function getSceneBounds(
  scene: Scene,
  bridge: SceneQueueAndBoundsBridge,
): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null {
  const base = scene.geometryReleased
    ? unionOfBoxes(scene.boundingBoxes.values())
    : mergeOptionalBoxes(
      worldAabbOfPieceLists(scene.meshDataMap.values()),
      scene.coldBuckets.size > 0
        ? coldFlatSceneBounds(scene.buckets, scene.coldBuckets, (m) => scene.modelTranslations.get(m))
        : null,
    );
  return bridge.gpuBatches(scene).unionSceneBounds(base);
}

/** Collect all expressIds that hold mesh data (cached bounding boxes after geometry release). */
export function getAllMeshDataExpressIdsInScene(scene: Scene, bridge: SceneQueueAndBoundsBridge): number[] {
  const gpuBatches = bridge.gpuBatches(scene);
  if (scene.geometryReleased && !gpuBatches.hasBatches()) return Array.from(scene.boundingBoxes.keys());
  const ids = new Set<number>(scene.geometryReleased ? scene.boundingBoxes.keys() : scene.meshDataMap.keys());
  if (!scene.geometryReleased) for (const eid of scene.getInstancedEntityIds()) ids.add(eid);
  gpuBatches.appendExpressIds(ids);
  return Array.from(ids);
}

/** Get or compute world-space bounding box for an entity (unioned with GPU-tessellated bounds). */
export function getEntityBoundingBoxInScene(
  scene: Scene,
  bridge: SceneQueueAndBoundsBridge,
  expressId: number,
): BoundingBox | null {
  const hasWarm = scene.meshDataMap.has(expressId);
  let cpu: BoundingBox | null;
  if (scene.instanceSuppression.has(expressId) && !hasWarm) {
    cpu = mergeOptionalBoxes(
      scene.modelTranslations.releasedEntityBounds(expressId),
      coldFlatBoundsOf(scene.buckets, scene.coldBuckets, expressId, (m) => scene.modelTranslations.get(m)),
    );
  } else {
    const needsFlatSync = !scene.boundingBoxes.has(expressId) || scene.flatBoundsUnfolded.has(expressId);
    const base = cachedWorldAabb(expressId, scene.meshDataMap.get(expressId), scene.boundingBoxes, scene.flatBoundsUnfolded);
    if (needsFlatSync) {
      const extra = mergeOptionalBoxes(
        scene.modelTranslations.releasedEntityBounds(expressId),
        coldFlatBoundsOf(scene.buckets, scene.coldBuckets, expressId, (m) => scene.modelTranslations.get(m)),
      );
      cpu = mergeOptionalBoxes(base, extra);
      if (cpu && cpu !== base) scene.boundingBoxes.set(expressId, cpu);
    } else {
      cpu = base;
    }
  }
  return bridge.gpuBatches(scene).mergeEntityBounds(expressId, cpu);
}
