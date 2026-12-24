/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { BatchedMesh } from './types.js';
import type { RenderPipeline } from './pipeline.js';
import type { EntityColorTable } from './entity-color-table.js';
import { sumResidentGpuBytes, type ResidentGpuBytes } from './render-stats.js';
import type { SceneGpuBatches } from './scene-gpu-batches.js';
import { destroyGpuResources } from './scene-geometry.js';
import { cloneOverrides, inheritedQuantization } from './scene-derived-batches.js';
import type { SceneOverrideLayer } from './scene-override-layer.js';

export interface ScenePartialAndOverridesBridge {
  partialBatchCache(scene: SceneOverrideLayer): Map<string, BatchedMesh>;
  partialBatchCacheKeys(scene: SceneOverrideLayer): Map<string, string>;
  partialBatchCacheVersions(scene: SceneOverrideLayer): Map<string, number>;
  bumpColorOverrideGeneration(scene: SceneOverrideLayer): void;
  entityColorTable(scene: SceneOverrideLayer): EntityColorTable;
  externalGpuBytesProvider(scene: SceneOverrideLayer): (() => number) | null;
  gpuBatches(scene: SceneOverrideLayer): SceneGpuBatches;
}

/** Whether `batch`'s entities can currently be split into separate sub-batches (#4129, #677, #9220). */
export function canPartitionBatchInScene(scene: SceneOverrideLayer, batch: BatchedMesh): boolean {
  if (batch.indexFormat) { scene.compact?.requestDemotion(batch); return false; } // a compact page: whole this frame, its meshes from buckets the next
  if (scene.geometryReleased || scene.snapshots.hydrating || batch.laneIds) return false; // laneIds: colour-merged (#10653)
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
  scene: SceneOverrideLayer,
  bridge: ScenePartialAndOverridesBridge,
  sourceBatchKey: string,
  colorKey: string,
  visibleIds: Set<number>,
  device: GPUDevice,
  pipeline: RenderPipeline,
  visibilityEpoch?: number,
): BatchedMesh | undefined {
  // Cannot create partial batches after geometry data has been released
  if (scene.geometryReleased) return undefined;

  const cache = bridge.partialBatchCache(scene);
  const cacheKeys = bridge.partialBatchCacheKeys(scene);
  const cacheVersions = bridge.partialBatchCacheVersions(scene);

  // Fast path (PERF): while the visibility + colour-override epoch is
  // unchanged, the visible subset for this sourceBatch is provably identical
  // to what we cached (the source batch is immutable per id and both hide/
  // isolate and override promotion are folded into the epoch). Return the
  // cached clone WITHOUT the O(n) sort + FNV hash below. A rebuilt/evicted
  // source batch gets a new id → new sourceBatchKey → cache miss here.
  if (
    visibilityEpoch !== undefined &&
    cacheVersions.get(sourceBatchKey) === visibilityEpoch
  ) {
    const key = cacheKeys.get(sourceBatchKey);
    if (key !== undefined) {
      const cached = cache.get(key);
      if (cached) return cached;
    }
  }

  // Create cache key from colorKey + deterministic hash of all visible IDs
  // Using a proper hash over all IDs to avoid collisions when middle IDs differ
  const sortedIds = Array.from(visibleIds).sort((a, b) => a - b);

  // Compute a stable hash over all IDs using FNV-1a algorithm
  let hash = 2166136261; // FNV offset basis
  for (const id of sortedIds) {
    hash ^= id;
    hash = Math.imul(hash, 16777619); // FNV prime
    hash = hash >>> 0; // Convert to unsigned 32-bit
  }
  const idsHash = `${sortedIds.length}:${hash.toString(16)}`;
  // Scoped to the REQUESTING slot, not just the colour: a parent batch can
  // own several slots at once (`:promoted`/`:remaining`, and one per X-Ray
  // alpha group), and two slots trading id sets between frames would other-
  // wise land on each other's cache entry — the second slot's invalidation
  // then destroys the clone the first one just built and is drawing from.
  const cacheKey = `${sourceBatchKey}:${idsHash}`;
  if (scene.snapshots.hydrating) return scene.buckets.get(colorKey)?.batchedMesh ?? undefined; // no pieces yet: draw whole

  // Check if we already have this exact partial batch cached
  const currentCacheKey = cacheKeys.get(sourceBatchKey);
  if (currentCacheKey === cacheKey) {
    const cached = cache.get(cacheKey);
    if (cached) {
      // Record the epoch so subsequent frames take the sort-free fast path.
      if (visibilityEpoch !== undefined) {
        cacheVersions.set(sourceBatchKey, visibilityEpoch);
      }
      return cached;
    }
  }

  // Invalidate old cache for this colorKey if visibility changed
  if (currentCacheKey && currentCacheKey !== cacheKey) {
    const oldBatch = cache.get(currentCacheKey);
    if (oldBatch) {
      destroyGpuResources(oldBatch);
      cache.delete(currentCacheKey);
    }
  }

  // `colorKey` is the bucket key: match each piece's OWNING bucket exactly.
  // Matching the base key (suffix "#N" stripped) pulled sibling overflow
  // buckets' pieces in — drawn twice, wrong quantization inherited (#4832).
  // A fragment, or a built batch its bucket has outgrown, draws only its own
  // pieces (#9081, #9270): the bucket holds other batches' meshes too.
  const bucket = scene.buckets.get(colorKey);
  const baseKey = scene.baseColorKey(colorKey);
  const own = scene.fragmentPieces.forSlot(sourceBatchKey, colorKey);
  // A colour-merged piece is listed under every id it holds: collect it once (#9220).
  const pieces = new Set<MeshData>();
  // In id order: a see-through subset blends with itself, and the set's order is the load's (#14934).
  for (const expressId of sortedIds) {
    for (const piece of scene.meshDataMap.get(expressId) ?? []) {
      if (own) own.collect(piece, pieces);
      else if (bucket ? scene.meshDataBucket.get(piece) === bucket : scene.bucketBaseKey(piece) === baseKey) pieces.add(piece);
    }
  }
  if (pieces.size === 0) return undefined;
  const visibleMeshData = [...pieces];

  // Drawn INSTEAD of its source batch, so it inherits the source's f32/quantized
  // decision (#4832): the overlay built from the same source must match its depth.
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

  // Cache it
  cache.set(cacheKey, partialBatch);
  cacheKeys.set(sourceBatchKey, cacheKey);
  if (visibilityEpoch !== undefined) {
    cacheVersions.set(sourceBatchKey, visibilityEpoch);
  }

  return partialBatch;
}

/** Clear retained override map, entity colour table, and instanced override records. */
function clearColorOverrideState(scene: SceneOverrideLayer, bridge: ScenePartialAndOverridesBridge): void {
  scene.colorOverrides = null;
  bridge.entityColorTable(scene).clear();
  scene.setInstancedColorOverrides(null);
}

/** Set per-entity colour overrides via the entity colour table and instanced occurrence records (#6076). */
export function setColorOverridesInScene(
  scene: SceneOverrideLayer,
  bridge: ScenePartialAndOverridesBridge,
  overrides: Map<number, [number, number, number, number]>,
  device: GPUDevice,
): void {
  // The override set is changing — invalidate the partial-batch cache epoch so
  // the render loop rebuilds any promotion-split sub-batches (see render loop).
  bridge.bumpColorOverrideGeneration(scene);

  if (overrides.size === 0) {
    clearColorOverrideState(scene, bridge);
    return;
  }

  // A caller can mutate a clash-tint tuple after this call (#5490). Keep the
  // retained map and the uploaded table in sync by copying its values.
  scene.colorOverrides = cloneOverrides(overrides);
  bridge.entityColorTable(scene).write(device, scene.colorOverrides);

  // Instanced occurrences carry the override colour in their records; no-op without instanced data.
  // The copy too: X-Ray reads it every frame and must reach the flat verdict (#13209).
  scene.setInstancedColorOverrides(scene.colorOverrides);
}

/** Clear all colour overrides and bump the override generation counter. */
export function clearColorOverridesInScene(scene: SceneOverrideLayer, bridge: ScenePartialAndOverridesBridge): void {
  bridge.bumpColorOverrideGeneration(scene);
  clearColorOverrideState(scene, bridge);
}

/** Sum resident GPU buffer bytes across all live Scene mesh collections (#1682). */
export function getResidentGpuBytesInScene(scene: SceneOverrideLayer, bridge: ScenePartialAndOverridesBridge): ResidentGpuBytes {
  // GPU-driven instancing: the pool's source, state and compacted tables are instanced bytes too.
  const pool = scene.instancePool.gpuBytes();
  const ext = bridge.externalGpuBytesProvider(scene)?.call(scene) ?? 0;
  const live = scene.compact?.withPages(scene.batchedMeshes) ?? scene.batchedMeshes;
  const batches = bridge.gpuBatches(scene).appendTo(scene.snapshots.withAllSnapshotBatches(live));
  const sum = sumResidentGpuBytes({
    // Evicted batches are metadata shells — their destroyed buffers still
    // report .size, so they must be excluded from the resident sum.
    batches: batches.filter((batch) => batch.gpuResident !== false),
    partialBatches: bridge.partialBatchCache(scene).values(),
    meshes: scene.meshes,
    textured: scene.texturedMeshes,
    // Live templates only — freed slots are holes with destroyed buffers.
    instanced: scene.liveInstancedTemplates,
  });
  return (pool > 0 || ext > 0)
    ? { ...sum, instanced: sum.instanced + pool, batches: sum.batches + ext, total: sum.total + pool + ext }
    : sum;
}
