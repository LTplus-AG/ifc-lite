/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { materializeCompactMeshes } from '@ifc-lite/geometry/compact';
import type { LoadTrace } from '@ifc-lite/load-trace';
import type { BoundingBox } from './scene-raycaster.js';
import type { RenderPipeline } from './pipeline.js';
import type { flushQueuedMeshes as FlushQueuedMeshesFn } from './scene-flush.js';
import type { groupStreamingPieces as GroupStreamingPiecesFn } from './scene-fragment-pieces.js';
import { cachedWorldAabb, type unionOfBoxes as UnionOfBoxesFn, type worldAabbOfPieceLists as WorldAabbOfPieceListsFn } from './scene-geometry.js';
import type { SceneGpuBatches } from './scene-gpu-batches.js';
import type { Scene } from './scene.js';

export interface SceneQueueAndBoundsDeps {
  readonly flushQueuedMeshes: typeof FlushQueuedMeshesFn;
  readonly groupStreamingPieces: typeof GroupStreamingPiecesFn;
  readonly unionOfBoxes: typeof UnionOfBoxesFn;
  readonly worldAabbOfPieceLists: typeof WorldAabbOfPieceListsFn;
  readonly maxIndicesPerAppend: number;
}

export interface SceneQueueAndBoundsBridge {
  markGeometryChanged(): void;
  splitMeshDataForBufferLimit(meshDataArray: MeshData[], maxBufferSize: number): MeshData[][];
  sharedFrame(modelIndex: number, meshes: readonly MeshData[]): [number, number, number] | undefined;
  readonly gpuBatches: SceneGpuBatches;
  readonly deps: SceneQueueAndBoundsDeps;
}

/** Queue meshes for deferred GPU upload (instant, no GPU work — safe from React effects). */
export function queueMeshesInScene(scene: Scene, bridge: SceneQueueAndBoundsBridge, meshes: MeshData[]): void {
  scene.triangleCounts.noteSources(meshes, true);
  bridge.markGeometryChanged();
  meshes = scene.compactPages()?.take(meshes) ?? materializeCompactMeshes(meshes);
  for (let i = 0; i < meshes.length; i++) {
    const fragments = scene.splitMeshForStreaming(meshes[i]);
    for (let j = 0; j < fragments.length; j++) {
      scene.snapshots.notePiece(fragments[j], meshes[i]);
      scene.meshQueue.push(fragments[j]);
    }
  }
}

/** Drain the mesh queue with a per-frame time budget through streaming `appendToBatches`. */
export function flushPendingInScene(
  scene: Scene,
  bridge: SceneQueueAndBoundsBridge,
  device: GPUDevice,
  pipeline: RenderPipeline,
  budgetMs = 12,
  trace?: LoadTrace,
  deterministicUploads = false,
): boolean {
  const compacted = scene.compact?.drain(device, pipeline, budgetMs) ?? false;
  if (compacted && !scene.snapshots.hydrating && scene.compact && !scene.compact.unsettled) {
    scene.snapshots.clearAdoptedCompactBatches();
  }
  const result = bridge.deps.flushQueuedMeshes(scene.meshQueue, scene.meshQueueReadIndex, (chunk, nextReadIndex) => {
    scene.meshQueueReadIndex = nextReadIndex;
    scene.appendToBatches(chunk, device, pipeline, true, true);
    scene.triangleCounts.uploaded(chunk);
  }, { budgetMs, trace, deterministicUploads, maxIndicesPerAppend: bridge.deps.maxIndicesPerAppend });
  scene.meshQueue = result.queue;
  scene.meshQueueReadIndex = result.readIndex;
  return result.processed > 0 || compacted;
}

/** Create lightweight fragment batches from a single streaming batch for immediate rendering. */
export function createStreamingFragmentsInScene(
  scene: Scene,
  bridge: SceneQueueAndBoundsBridge,
  meshDataArray: MeshData[],
  device: GPUDevice,
  pipeline: RenderPipeline,
): void {
  if (meshDataArray.length === 0) return;
  const { groups, sourceOf } = bridge.deps.groupStreamingPieces(
    meshDataArray,
    (meshData) => scene.meshDataBucket.get(meshData)?.key ?? scene.bucketBaseKey(meshData),
    (meshData) => scene.splitMeshForStreaming(meshData),
  );

  for (const [key, group] of groups) {
    const chunks = bridge.splitMeshDataForBufferLimit(group, scene.cachedMaxBufferSize);
    for (const chunk of chunks) {
      const color = chunk[0].color;
      const modelIndex = chunk[0].modelIndex ?? 0;
      const fragment = scene.createBatchedMesh(
        chunk,
        color,
        device,
        pipeline,
        undefined,
        undefined,
        bridge.sharedFrame(modelIndex, chunk) ?? scene.buckets.get(key)?.frameOrigin,
        key,
      );
      scene.batchedMeshes.push(fragment);
      scene.streamingFragments.push(fragment);
      scene.bumpPickGeometryRevision();
      if (!scene.ephemeralStreamingMode) scene.fragmentPieces.record(fragment, chunk, sourceOf);
      if (!scene.ephemeralStreamingMode && !chunk.some((piece) => sourceOf.has(piece))) scene.streamWork.record(fragment, chunk);
    }
  }
}

/** Calculate world-space scene bounding box from actual mesh vertex data (and opt-in GPU batches). */
export function getSceneBounds(
  scene: Scene,
  bridge: SceneQueueAndBoundsBridge,
): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null {
  const base = scene.geometryReleased
    ? bridge.deps.unionOfBoxes(scene.boundingBoxes.values())
    : bridge.deps.worldAabbOfPieceLists(scene.meshDataMap.values());
  return bridge.gpuBatches.unionSceneBounds(base);
}

/** Collect all expressIds that hold mesh data (cached bounding boxes after geometry release). */
export function getAllMeshDataExpressIdsInScene(scene: Scene, bridge: SceneQueueAndBoundsBridge): number[] {
  if (scene.geometryReleased && !bridge.gpuBatches.hasBatches()) return Array.from(scene.boundingBoxes.keys());
  const ids = new Set<number>(scene.geometryReleased ? scene.boundingBoxes.keys() : scene.meshDataMap.keys());
  if (!scene.geometryReleased) for (const eid of scene.getInstancedEntityIds()) ids.add(eid);
  bridge.gpuBatches.appendExpressIds(ids);
  return Array.from(ids);
}

/** Get or compute world-space bounding box for an entity (unioned with GPU-tessellated bounds). */
export function getEntityBoundingBoxInScene(
  scene: Scene,
  bridge: SceneQueueAndBoundsBridge,
  expressId: number,
): BoundingBox | null {
  const cpu = scene.instanceSuppression.has(expressId) && !scene.meshDataMap.has(expressId)
    ? null : cachedWorldAabb(expressId, scene.meshDataMap.get(expressId), scene.boundingBoxes);
  return bridge.gpuBatches.mergeEntityBounds(expressId, cpu);
}
