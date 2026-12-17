/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { BatchedMesh } from './types.js';
import type { RenderPipeline } from './pipeline.js';
import type { EntityColorTable } from './entity-color-table.js';
import type { ResidentGpuBytes, sumResidentGpuBytes as SumResidentGpuBytesFn } from './render-stats.js';
import type { SceneGpuBatches } from './scene-gpu-batches.js';
import { destroyGpuResources } from './scene-geometry.js';
import { inheritedQuantization, type cloneOverrides as CloneOverridesFn } from './scene-derived-batches.js';
import type { Scene } from './scene.js';

export interface ScenePartialAndOverridesDeps {
  readonly cloneOverrides: typeof CloneOverridesFn;
  readonly sumResidentGpuBytes: typeof SumResidentGpuBytesFn;
}

export interface ScenePartialAndOverridesBridge {
  readonly partialBatchCache: Map<string, BatchedMesh>;
  readonly partialBatchCacheKeys: Map<string, string>;
  readonly partialBatchCacheVersions: Map<string, number>;
  colorOverrideGeneration: number;
  readonly entityColorTable: EntityColorTable;
  setInstancedColorOverrides(overrides: ReadonlyMap<number, readonly [number, number, number, number]> | null): void;
  readonly externalGpuBytesProvider: (() => number) | null;
  readonly gpuBatches: SceneGpuBatches;
  readonly deps: ScenePartialAndOverridesDeps;
}

/** Whether `batch`'s entities can currently be split into separate sub-batches (#4129, #677, #9220). */
export function canPartitionBatchInScene(scene: Scene, batch: BatchedMesh): boolean {
  if (batch.indexFormat) { scene.compact?.requestDemotion(batch); return false; }
  if (scene.geometryReleased || scene.snapshots.hydrating || batch.laneIds) return false;
  const bucket = scene.buckets.get(batch.colorKey);
  const live = bucket !== undefined && bucket.batchedMesh === batch;
  if (live && bucket.meshData.length === 0) return false;
  const record = scene.fragmentPieces.forBatch(batch);
  if (record || !live) return record !== undefined && !record.colorMerged;
  for (const md of bucket.meshData) {
    if (md.entityIds && md.entityIds.length > 0) return false;
  }
  return true;
}

/** Get or create a cached partial sub-batch containing only `visibleIds` from `sourceBatchKey`. */
export function getOrCreatePartialBatchInScene(
  scene: Scene,
  bridge: ScenePartialAndOverridesBridge,
  sourceBatchKey: string,
  colorKey: string,
  visibleIds: Set<number>,
  device: GPUDevice,
  pipeline: RenderPipeline,
  visibilityEpoch?: number,
): BatchedMesh | undefined {
  if (scene.geometryReleased) return undefined;

  if (
    visibilityEpoch !== undefined &&
    bridge.partialBatchCacheVersions.get(sourceBatchKey) === visibilityEpoch
  ) {
    const key = bridge.partialBatchCacheKeys.get(sourceBatchKey);
    if (key !== undefined) {
      const cached = bridge.partialBatchCache.get(key);
      if (cached) return cached;
    }
  }

  const sortedIds = Array.from(visibleIds).sort((a, b) => a - b);

  let hash = 2166136261;
  for (const id of sortedIds) {
    hash ^= id;
    hash = Math.imul(hash, 16777619);
    hash = hash >>> 0;
  }
  const idsHash = `${sortedIds.length}:${hash.toString(16)}`;
  const cacheKey = `${sourceBatchKey}:${idsHash}`;
  if (scene.snapshots.hydrating) return scene.buckets.get(colorKey)?.batchedMesh ?? undefined;

  const currentCacheKey = bridge.partialBatchCacheKeys.get(sourceBatchKey);
  if (currentCacheKey === cacheKey) {
    const cached = bridge.partialBatchCache.get(cacheKey);
    if (cached) {
      if (visibilityEpoch !== undefined) {
        bridge.partialBatchCacheVersions.set(sourceBatchKey, visibilityEpoch);
      }
      return cached;
    }
  }

  if (currentCacheKey && currentCacheKey !== cacheKey) {
    const oldBatch = bridge.partialBatchCache.get(currentCacheKey);
    if (oldBatch) {
      destroyGpuResources(oldBatch);
      bridge.partialBatchCache.delete(currentCacheKey);
    }
  }

  const bucket = scene.buckets.get(colorKey);
  const baseKey = scene.baseColorKey(colorKey);
  const own = scene.fragmentPieces.forSlot(sourceBatchKey, colorKey);
  const pieces = new Set<MeshData>();
  for (const expressId of visibleIds) {
    for (const piece of scene.meshDataMap.get(expressId) ?? []) {
      if (own) own.collect(piece, pieces);
      else if (bucket ? scene.meshDataBucket.get(piece) === bucket : scene.bucketBaseKey(piece) === baseKey) pieces.add(piece);
    }
  }
  if (pieces.size === 0) return undefined;
  const visibleMeshData = [...pieces];

  const color = visibleMeshData[0].color;
  const source = own ? own.batch : bucket?.batchedMesh;
  const partialBatch = scene.createBatchedMesh(
    visibleMeshData,
    color,
    device,
    pipeline,
    undefined,
    inheritedQuantization(scene.quantizedBatchesEnabled, source),
    source?.origin,
  );

  bridge.partialBatchCache.set(cacheKey, partialBatch);
  bridge.partialBatchCacheKeys.set(sourceBatchKey, cacheKey);
  if (visibilityEpoch !== undefined) {
    bridge.partialBatchCacheVersions.set(sourceBatchKey, visibilityEpoch);
  }

  return partialBatch;
}

/** Clear retained override map, entity colour table, and instanced override records. */
export function clearColorOverrideStateInScene(scene: Scene, bridge: ScenePartialAndOverridesBridge): void {
  scene.colorOverrides = null;
  bridge.entityColorTable.clear();
  bridge.setInstancedColorOverrides(null);
}

/** Set per-entity colour overrides via the entity colour table and instanced occurrence records (#6076). */
export function setColorOverridesInScene(
  scene: Scene,
  bridge: ScenePartialAndOverridesBridge,
  overrides: Map<number, [number, number, number, number]>,
  device: GPUDevice,
): void {
  bridge.colorOverrideGeneration++;

  if (overrides.size === 0) {
    clearColorOverrideStateInScene(scene, bridge);
    return;
  }

  scene.colorOverrides = bridge.deps.cloneOverrides(overrides);
  bridge.entityColorTable.write(device, scene.colorOverrides);
  bridge.setInstancedColorOverrides(scene.colorOverrides);
}

/** Clear all colour overrides and bump the override generation counter. */
export function clearColorOverridesInScene(scene: Scene, bridge: ScenePartialAndOverridesBridge): void {
  bridge.colorOverrideGeneration++;
  clearColorOverrideStateInScene(scene, bridge);
}

/** Sum resident GPU buffer bytes across all live Scene mesh collections (#1682). */
export function getResidentGpuBytesInScene(scene: Scene, bridge: ScenePartialAndOverridesBridge): ResidentGpuBytes {
  const pool = scene.instancePool.gpuBytes();
  const ext = bridge.externalGpuBytesProvider?.call(scene) ?? 0;
  const live = scene.compact?.withPages(scene.batchedMeshes) ?? scene.batchedMeshes;
  const batches = bridge.gpuBatches.appendTo(scene.snapshots.withAllSnapshotBatches(live));
  const sum = bridge.deps.sumResidentGpuBytes({
    batches: batches.filter((batch) => batch.gpuResident !== false),
    partialBatches: bridge.partialBatchCache.values(),
    meshes: scene.meshes,
    textured: scene.texturedMeshes,
    instanced: scene.liveInstancedTemplates,
  });
  return (pool > 0 || ext > 0)
    ? { ...sum, instanced: sum.instanced + pool, batches: sum.batches + ext, total: sum.total + pool + ext }
    : sum;
}
