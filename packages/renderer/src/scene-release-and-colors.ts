/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { BatchedMesh } from './types.js';
import type { RenderPipeline } from './pipeline.js';
import type { BatchQuantization } from './scene-derived-batches.js';
import { createSceneBatch } from './scene-batch-upload.js';
import { BATCH_CONSTANTS } from './constants.js';
import { cachedWorldAabb, topologySafeBatchOrigin } from './scene-geometry.js';
import { retainColdFlatBounds, unionBox } from './released-entity-bounds.js';
import { LATTICE_KEY_SUFFIX } from './scene-bucket-routing.js';
import type { SceneBatchLayer } from './scene-batch-layer.js';

export interface SceneReleaseAndColorsBridge {
  setStreamingFragmentIndexBudget(scene: SceneBatchLayer, value: number): void;
  freeCodec(scene: SceneBatchLayer): void;
  setCodecDevice(scene: SceneBatchLayer, device: GPUDevice): void;
  markBucketDirty(scene: SceneBatchLayer, key: string): void;
  sharedFrame(scene: SceneBatchLayer, modelIndex: number, meshes: readonly MeshData[]): [number, number, number] | undefined;
}

/** Finalize ephemeral streaming mode by caching world AABBs and releasing CPU geometry. */
export function finishEphemeralStreamingInScene(scene: SceneBatchLayer, bridge: SceneReleaseAndColorsBridge): void {
  scene.instancePool.trim();
  scene.compact?.demote(); // pages cannot follow this: draw from buckets first
  scene.snapshots.dropCapture();
  scene.streamWork.clear();
  bridge.freeCodec(scene);
  bridge.setStreamingFragmentIndexBudget(scene, Number.POSITIVE_INFINITY);
  scene.modelTranslations.forgetPlacements(); // before the early return: a rolled-back pass placed meshes too
  if (scene.streamingFragments.length === 0) {
    // Prune empty bucket shells created by a rolled-back ephemeral pass in one linear pass without touching retained buckets.
    const removed = new Set<string>();
    for (const [key, bucket] of scene.buckets) {
      if (bucket.meshData.length === 0 && bucket.batchedMesh === null) {
        scene.buckets.delete(key);
        removed.add(key);
      }
    }
    if (removed.size > 0) {
      for (const [base, active] of scene.activeBucketKey) if (removed.has(active)) scene.activeBucketKey.delete(base);
    }
    scene.ephemeralStreamingMode = false;
    scene.ephemeralConsolidate = false;
    return;
  }

  // Preserve lightweight per-entity bounds so large-model picking and
  // selection can continue to work after we discard CPU mesh arrays. An
  // entity with no usable vertex gets NO entry: after release, the keys of
  // `boundingBoxes` become the authoritative id set (`getAllMeshDataExpressIds`),
  // so caching the inverted-empty sentinel here would publish a geometry-less
  // entity to every CPU consumer with a garbage box (#2480).
  for (const [expressId, pieces] of scene.meshDataMap) {
    cachedWorldAabb(expressId, pieces, scene.boundingBoxes, scene.flatBoundsUnfolded);
    const releasedFlat = scene.modelTranslations.releasedEntityBounds(expressId);
    if (releasedFlat) {
      const existing = scene.boundingBoxes.get(expressId);
      scene.boundingBoxes.set(expressId, existing ? unionBox(existing, releasedFlat) : releasedFlat);
    }
  }

  scene.modelTranslations.retainEntityBounds(scene.meshDataMap);
  if (scene.coldBuckets.size > 0) {
    retainColdFlatBounds(scene.buckets, scene.coldBuckets, scene.boundingBoxes, scene.modelTranslations);
  }
  scene.streamingFragments = [];
  scene.fragmentPieces.retainOnly([]);
  scene.buckets.clear();
  scene.meshDataBucket = new Map();
  scene.meshDataMap.clear();
  scene.flatBoundsUnfolded.clear();
  scene.bumpPickGeometryRevision('keep');
  // Keep occurrence transforms for placement; release heavy template vertices.
  scene.releaseInstancedCpuGeometry();
  scene.activeBucketKey.clear();
  scene.lastDrawnFrame.clear();
  scene.residencyRestoreQueue.clear();
  scene.subsetResidency.clear();
  scene.coldBuckets.clear();
  scene.dirtyBuckets.clear();
  scene.pendingBatchKeys.clear();
  scene.streamedBucketKeys.clear();
  scene.dropAllPartialCaches();
  scene.geometryReleased = true;
  scene.ephemeralStreamingMode = false;
  scene.ephemeralConsolidate = false;
  for (const listener of scene.hostEvictionListeners) listener();
}

/** Release JS-side CPU mesh geometry arrays after GPU batches have been built. */
export function releaseGeometryDataInScene(scene: SceneBatchLayer): void {
  scene.compact?.demote(); // pages cannot follow this: draw from buckets first
  if (scene.geometryReleased) return;
  if (scene.instanceSuppression.retained) {
    console.warn('[Appearance] Retained occurrence history still needs CPU geometry');
    return;
  }

  // Guard: releasing while async batch work is in-flight would corrupt GPU state
  if (scene.pendingBatchKeys.size > 0 || scene.streamingFragments.length > 0) {
    console.warn(
      `[Scene] releaseGeometryData() called with ${scene.pendingBatchKeys.size} pending batches ` +
      `and ${scene.streamingFragments.length} streaming fragments still in-flight. ` +
      `Call finalizeStreaming()/rebuildPendingBatches() first.`,
    );
    return;
  }
  scene.authoredGeneration++;
  scene.authoredPreparations.invalidate();
  scene.streamWork.clear();
  scene.appearanceController?.forget();

  // 1. Precompute and cache ALL entity bounding boxes before releasing data.
  // Same rule as `finishEphemeralStreaming`: an entity with no usable vertex
  // gets no entry rather than the inverted-empty sentinel (#2480).
  for (const [expressId, pieces] of scene.meshDataMap) {
    cachedWorldAabb(expressId, pieces, scene.boundingBoxes, scene.flatBoundsUnfolded);
    const releasedFlat = scene.modelTranslations.releasedEntityBounds(expressId);
    if (releasedFlat) {
      const existing = scene.boundingBoxes.get(expressId);
      scene.boundingBoxes.set(expressId, existing ? unionBox(existing, releasedFlat) : releasedFlat);
    }
  }

  scene.modelTranslations.retainEntityBounds(scene.meshDataMap);
  if (scene.coldBuckets.size > 0) {
    retainColdFlatBounds(scene.buckets, scene.coldBuckets, scene.boundingBoxes, scene.modelTranslations);
  }
  scene.modelTranslations.forgetPlacements(); // placed copies share the source arrays
  // 2. Clear the heavy data structures — typed arrays become GC-eligible
  scene.meshDataMap.clear();
  scene.flatBoundsUnfolded.clear();
  scene.bumpPickGeometryRevision('keep');
  // Keep occurrence transforms for placement; release heavy template vertices.
  scene.releaseInstancedCpuGeometry();
  // Clear meshData arrays in each bucket (typed arrays become GC-eligible)
  // but keep the bucket shells so batchedMesh references remain valid
  for (const bucket of scene.buckets.values()) {
    bucket.meshData = [];
    delete bucket.coldMembers;
  }
  scene.meshDataBucket = new Map();
  scene.activeBucketKey.clear();
  scene.lastDrawnFrame.clear();
  scene.residencyRestoreQueue.clear();
  scene.subsetResidency.clear();
  // Released mode has no restore source at all — drop the cold tier state
  // (the geometryReleased guards stop any further cold activity).
  scene.coldBuckets.clear();
  scene.dirtyBuckets.clear();

  // 3. Clear partial batch cache (would need mesh data to rebuild), and the piece records partials are cut from
  scene.dropAllPartialCaches();
  scene.fragmentPieces.retainOnly([]);

  scene.geometryReleased = true;
  for (const listener of scene.hostEvictionListeners) listener();
  console.log(
    `[Scene] Released JS geometry data. ${scene.boundingBoxes.size} bounding boxes cached. ` +
    `${scene.batchedMeshes.length} GPU batches retained.`,
  );
}

/** True when Scene holds no CPU-side flat, queued, compact, pending, fragment, or instanced template pieces. */
function holdsNoCpuPiece(scene: SceneBatchLayer): boolean {
  return scene.meshDataMap.size === 0 && !scene.hasQueuedMeshes() && !scene.compact?.meshCount
    && scene.pendingBatchKeys.size === 0 && scene.streamingFragments.length === 0 && !scene.instanceSuppression.retained
    && scene.instancedTemplateCpu.every((template) => !template || template.positions.length === 0);
}

/** Whether JS geometry data has been released (GPU-resident mode, including released-recovery awaiting rebuild). */
export function isGeometryDataReleasedInScene(scene: SceneBatchLayer): boolean {
  // A released recovery's reset, and any reshape since, clears the flag: content awaiting its rebuild
  // still reads released while it holds no CPU piece and a release would not refuse (#12259).
  return scene.geometryReleased || (scene.releasedMembership?.awaitsRebuild(scene) === true && holdsNoCpuPiece(scene));
}

/** Update colors for existing meshes, move them between buckets, and rebuild affected GPU batches. */
export function updateMeshColorsInScene(
  scene: SceneBatchLayer,
  bridge: SceneReleaseAndColorsBridge,
  updates: Map<number, [number, number, number, number]>,
  device: GPUDevice,
  pipeline: RenderPipeline,
): void {
  if (updates.size === 0) return;
  scene.compact?.demote({ ids: updates.keys() }); // a recolour moves meshes between buckets

  if (scene.geometryReleased) {
    console.warn('[Scene] updateMeshColors called after geometry data was released — skipping.');
    return;
  }

  // Cache max buffer size if not yet set
  if (scene.cachedMaxBufferSize === 0) {
    scene.cachedMaxBufferSize = scene.getMaxBufferSize(device);
  }

  const affectedOldKeys = new Set<string>();
  const affectedNewKeys = new Set<string>();

  // Update colors in meshDataMap and track affected batches
  for (const [expressId, newColor] of updates) {
    scene.appearanceController?.cancelFor(expressId);
    const meshDataList = scene.meshDataMap.get(expressId);
    if (!meshDataList) continue;

    for (const meshData of meshDataList) {
      // Per-mesh, not per-entity: with spatial chunking the base key
      // carries the mesh's grid cell, which differs between an entity's
      // pieces. A recolour changes the colour part only — the mesh stays
      // in its cell.
      const newBaseKey = scene.bucketBaseKey(meshData, newColor);
      // Use reverse-map for O(1) old bucket lookup
      const oldBucket = scene.meshDataBucket.get(meshData);
      const oldBucketKey = oldBucket?.key ?? scene.bucketBaseKey(meshData);
      // Derive old color from bucket key, NOT meshData.color.
      // meshData.color may have been mutated in-place by external code
      // (applyColorUpdatesToMeshes), making it unreliable for change detection.
      const oldBaseKey = scene.baseColorKey(oldBucketKey);

      if (oldBaseKey !== newBaseKey) {
        // Route into the correct (possibly new) bucket for the target color
        const newBucketKey = scene.resolveActiveBucket(newBaseKey, meshData);

        affectedOldKeys.add(oldBucketKey);
        affectedNewKeys.add(newBucketKey);
        // Both buckets now diverge from the cache entry: never cold-evict
        // them (a disk restore would resurrect the pre-recolour geometry).
        bridge.markBucketDirty(scene, oldBucketKey);
        bridge.markBucketDirty(scene, newBucketKey);

        // Remove from old bucket data using indexOf (O(N) within one color bucket, typically <100 items)
        if (oldBucket) {
          const idx = oldBucket.meshData.indexOf(meshData);
          if (idx >= 0) {
            // Swap-remove for O(1)
            const last = oldBucket.meshData.length - 1;
            if (idx !== last) oldBucket.meshData[idx] = oldBucket.meshData[last];
            oldBucket.meshData.pop();
          }
          // Do NOT delete an emptied bucket here: it is queued in
          // affectedOldKeys, and rebuildPendingBatches both destroys its
          // batchedMesh GPU buffers and removes the shell. Deleting the
          // map entry early orphaned those buffers (rebuild skips keys it
          // can't resolve) — a GPU memory leak on every recolour that
          // emptied a colour group.
        }

        // Decrease old bucket size tracking
        const meshBytes = (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
        if (oldBucket) {
          oldBucket.vertexBytes = Math.max(0, oldBucket.vertexBytes - meshBytes);
        }

        // Update mesh color
        meshData.color = newColor;

        // Add to new bucket data (resolveActiveBucket already updated size tracking)
        let newBucket = scene.buckets.get(newBucketKey);
        if (!newBucket) {
          newBucket = { key: newBucketKey, meshData: [], batchedMesh: null, vertexBytes: 0 };
          scene.buckets.set(newBucketKey, newBucket);
        }
        newBucket.meshData.push(meshData);

        // Update reverse mapping
        scene.meshDataBucket.set(meshData, newBucket);
      }
    }
  }

  // Mark affected batches for rebuild
  for (const key of affectedOldKeys) scene.pendingBatchKeys.add(key);
  for (const key of affectedNewKeys) scene.pendingBatchKeys.add(key);

  // Rebuild affected batches (rebuildPendingBatches handles empty-bucket
  // cleanup and O(1) flat-array updates internally)
  if (scene.pendingBatchKeys.size > 0) {
    scene.rebuildPendingBatches(device, pipeline);
  }
}

/** Upload `meshes` as one GPU batch with model-local frame resolution and quantization policy (#4832). */
export function createBatchedMeshInScene(
  scene: SceneBatchLayer,
  bridge: SceneReleaseAndColorsBridge,
  meshes: MeshData[],
  color: [number, number, number, number],
  device: GPUDevice,
  pipeline: RenderPipeline,
  bucketKey?: string,
  quantization?: BatchQuantization,
  frameOrigin?: [number, number, number],
  ownerKey?: string,
): BatchedMesh {
  const key = bucketKey ?? ownerKey;
  if (quantization === undefined) {
    quantization = key && scene.baseColorKey(key).endsWith(LATTICE_KEY_SUFFIX)
      ? 'exact'
      : scene.quantizedBatchesEnabled ? 'auto' : 'off';
  }
  // Keep main's model-local frame and translation registration while staging
  // every GPU allocation before publishing Scene state.
  const modelIndex = meshes[0]?.modelIndex ?? 0;
  const offset = scene.modelTranslations.get(modelIndex);
  const origin = topologySafeBatchOrigin(
    meshes,
    frameOrigin ?? scene.meshDataBucket.get(meshes[0])?.batchedMesh?.origin,
    bridge.sharedFrame(scene, modelIndex, meshes),
    scene.meshDataBucket.get(meshes[0])?.frameOrigin,
    scene.ephemeralStreamingMode ? undefined : scene.streamWork.topology ?? undefined,
  );
  if (!origin) throw new Error('Unable to resolve a topology-safe GPU frame for mesh geometry.');
  const onMerged = scene.snapshots.mergedSink(bucketKey, scene.nextBatchId);
  const consolidateEphemeral = scene.ephemeralStreamingMode && scene.ephemeralConsolidate;
  const fragmentOf = bucketKey === undefined && (!scene.ephemeralStreamingMode || consolidateEphemeral) ? ownerKey : undefined;
  let kept: ArrayBuffer | Float32Array | undefined; // a fragment's bytes, for a capture's assembled batch
  bridge.setCodecDevice(scene, device);
  const result = (bucketKey !== undefined && scene.streamWork.assemble(meshes, color, device, pipeline,
    { id: scene.nextBatchId, colorKey: bucketKey, origin, quantized: quantization, lod: scene.lodBuildsEnabled, onMerged, arenaCopySource: scene.arenaCopySource }))
    || createSceneBatch(meshes, color, device, pipeline, {
      // A derived batch (no bucketKey) is a subset of ONE material-uniform
      // bucket, so its first piece's finish labels it like bucketBaseKey does (#5582).
      id: scene.nextBatchId,
      colorKey: bucketKey ?? ownerKey ?? scene.colorKey(color, meshes[0]?.material),
      origin,
      quantized: quantization,
      lod: scene.lodBuildsEnabled,
      onMerged: onMerged ?? (!scene.ephemeralStreamingMode && fragmentOf !== undefined && scene.snapshots.capturing ? (bytes) => { kept = bytes.vertexData; } : undefined),
      arenaCopySource: scene.arenaCopySource,
      ...(fragmentOf !== undefined ? { lattice: scene.streamWork.latticeFor(fragmentOf), copySource: true } : {}),
      ...(consolidateEphemeral ? { indexCopySource: true } : {}),
    }, bucketKey);
  scene.nextBatchId++;
  if (kept) scene.streamWork.keepBytes(result, kept);
  if (!scene.sharedFrameOrigins.has(modelIndex) && result.origin) {
    scene.sharedFrameOrigins.set(modelIndex, [result.origin[0] - offset[0], result.origin[1] - offset[1], result.origin[2] - offset[2]]);
  }
  return scene.modelTranslations.registerDrawable(result, modelIndex);
}
