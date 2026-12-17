/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { BatchedMesh } from './types.js';
import type { RenderPipeline } from './pipeline.js';
import type { BatchQuantization } from './scene-derived-batches.js';
import type { createSceneBatch as CreateSceneBatchFn } from './scene-batch-upload.js';
import { BATCH_CONSTANTS } from './constants.js';
import { cachedWorldAabb, topologySafeBatchOrigin } from './scene-geometry.js';
import { LATTICE_KEY_SUFFIX } from './scene-bucket-routing.js';
import type { Scene } from './scene.js';

export interface SceneReleaseAndColorsBridge {
  setStreamingFragmentIndexBudget(value: number): void;
  freeCodec(): void;
  setCodecDevice(device: GPUDevice): void;
  resolveActiveBucket(baseColorKey: string, meshData: MeshData): string;
  markBucketDirty(key: string): void;
  sharedFrame(modelIndex: number, meshes: readonly MeshData[]): [number, number, number] | undefined;
  createSceneBatch: typeof CreateSceneBatchFn;
}

/** Finalize ephemeral streaming mode by caching world AABBs and releasing CPU geometry. */
export function finishEphemeralStreamingInScene(scene: Scene, bridge: SceneReleaseAndColorsBridge): void {
  scene.instancePool.trim();
  scene.compact?.demote();
  scene.snapshots.dropCapture();
  scene.streamWork.clear();
  bridge.freeCodec();
  bridge.setStreamingFragmentIndexBudget(Number.POSITIVE_INFINITY);
  scene.modelTranslations.forgetPlacements();
  if (scene.streamingFragments.length === 0) {
    scene.ephemeralStreamingMode = false;
    return;
  }

  for (const [expressId, pieces] of scene.meshDataMap) {
    cachedWorldAabb(expressId, pieces, scene.boundingBoxes);
  }

  scene.modelTranslations.retainEntityBounds(scene.meshDataMap);
  scene.streamingFragments = [];
  scene.fragmentPieces.retainOnly([]);
  scene.buckets.clear();
  scene.meshDataBucket = new Map();
  scene.meshDataMap.clear();
  scene.bumpPickGeometryRevision();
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
  for (const listener of scene.hostEvictionListeners) listener();
}

/** Release JS-side CPU mesh geometry arrays after GPU batches have been built. */
export function releaseGeometryDataInScene(scene: Scene): void {
  scene.compact?.demote();
  if (scene.geometryReleased) return;
  if (scene.instanceSuppression.retained) {
    console.warn('[Appearance] Retained occurrence history still needs CPU geometry');
    return;
  }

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

  for (const [expressId, pieces] of scene.meshDataMap) {
    cachedWorldAabb(expressId, pieces, scene.boundingBoxes);
  }

  scene.modelTranslations.retainEntityBounds(scene.meshDataMap);
  scene.modelTranslations.forgetPlacements();
  scene.meshDataMap.clear();
  scene.bumpPickGeometryRevision();
  scene.releaseInstancedCpuGeometry();
  for (const bucket of scene.buckets.values()) {
    bucket.meshData = [];
  }
  scene.meshDataBucket = new Map();
  scene.activeBucketKey.clear();
  scene.lastDrawnFrame.clear();
  scene.residencyRestoreQueue.clear();
  scene.subsetResidency.clear();
  scene.coldBuckets.clear();
  scene.dirtyBuckets.clear();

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
export function holdsNoCpuPieceInScene(scene: Scene): boolean {
  return scene.meshDataMap.size === 0 && !scene.hasQueuedMeshes() && !scene.compact?.meshCount
    && scene.pendingBatchKeys.size === 0 && scene.streamingFragments.length === 0 && !scene.instanceSuppression.retained
    && scene.instancedTemplateCpu.every((template) => !template || template.positions.length === 0);
}

/** Whether JS geometry data has been released (GPU-resident mode, including released-recovery awaiting rebuild). */
export function isGeometryDataReleasedInScene(scene: Scene): boolean {
  return scene.geometryReleased || (scene.releasedMembership?.awaitsRebuild(scene) === true && holdsNoCpuPieceInScene(scene));
}

/** Update colors for existing meshes, move them between buckets, and rebuild affected GPU batches. */
export function updateMeshColorsInScene(
  scene: Scene,
  bridge: SceneReleaseAndColorsBridge,
  updates: Map<number, [number, number, number, number]>,
  device: GPUDevice,
  pipeline: RenderPipeline,
): void {
  if (updates.size === 0) return;
  scene.compact?.demote({ ids: updates.keys() });

  if (scene.geometryReleased) {
    console.warn('[Scene] updateMeshColors called after geometry data was released — skipping.');
    return;
  }

  if (scene.cachedMaxBufferSize === 0) {
    scene.cachedMaxBufferSize = scene.getMaxBufferSize(device);
  }

  const affectedOldKeys = new Set<string>();
  const affectedNewKeys = new Set<string>();

  for (const [expressId, newColor] of updates) {
    scene.appearanceController?.cancelFor(expressId);
    const meshDataList = scene.meshDataMap.get(expressId);
    if (!meshDataList) continue;

    for (const meshData of meshDataList) {
      const newBaseKey = scene.bucketBaseKey(meshData, newColor);
      const oldBucket = scene.meshDataBucket.get(meshData);
      const oldBucketKey = oldBucket?.key ?? scene.bucketBaseKey(meshData);
      const oldBaseKey = scene.baseColorKey(oldBucketKey);

      if (oldBaseKey !== newBaseKey) {
        const newBucketKey = bridge.resolveActiveBucket(newBaseKey, meshData);

        affectedOldKeys.add(oldBucketKey);
        affectedNewKeys.add(newBucketKey);
        bridge.markBucketDirty(oldBucketKey);
        bridge.markBucketDirty(newBucketKey);

        if (oldBucket) {
          const idx = oldBucket.meshData.indexOf(meshData);
          if (idx >= 0) {
            const last = oldBucket.meshData.length - 1;
            if (idx !== last) oldBucket.meshData[idx] = oldBucket.meshData[last];
            oldBucket.meshData.pop();
          }
        }

        const meshBytes = (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
        if (oldBucket) {
          oldBucket.vertexBytes = Math.max(0, oldBucket.vertexBytes - meshBytes);
        }

        meshData.color = newColor;

        let newBucket = scene.buckets.get(newBucketKey);
        if (!newBucket) {
          newBucket = { key: newBucketKey, meshData: [], batchedMesh: null, vertexBytes: 0 };
          scene.buckets.set(newBucketKey, newBucket);
        }
        newBucket.meshData.push(meshData);
        scene.meshDataBucket.set(meshData, newBucket);
      }
    }
  }

  for (const key of affectedOldKeys) scene.pendingBatchKeys.add(key);
  for (const key of affectedNewKeys) scene.pendingBatchKeys.add(key);

  if (scene.pendingBatchKeys.size > 0) {
    scene.rebuildPendingBatches(device, pipeline);
  }
}

/** Upload `meshes` as one GPU batch with model-local frame resolution and quantization policy (#4832). */
export function createBatchedMeshInScene(
  scene: Scene,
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
  const modelIndex = meshes[0]?.modelIndex ?? 0;
  const offset = scene.modelTranslations.get(modelIndex);
  const origin = topologySafeBatchOrigin(
    meshes,
    frameOrigin ?? scene.meshDataBucket.get(meshes[0])?.batchedMesh?.origin,
    bridge.sharedFrame(modelIndex, meshes),
    scene.meshDataBucket.get(meshes[0])?.frameOrigin,
    scene.ephemeralStreamingMode ? undefined : scene.streamWork.topology ?? undefined,
  );
  if (!origin) throw new Error('Unable to resolve a topology-safe GPU frame for mesh geometry.');
  const onMerged = scene.snapshots.mergedSink(bucketKey, scene.nextBatchId);
  const fragmentOf = bucketKey === undefined && !scene.ephemeralStreamingMode ? ownerKey : undefined;
  let kept: ArrayBuffer | Float32Array | undefined;
  bridge.setCodecDevice(device);
  const result = (bucketKey !== undefined && scene.streamWork.assemble(meshes, color, device, pipeline,
    { id: scene.nextBatchId, colorKey: bucketKey, origin, quantized: quantization, lod: scene.lodBuildsEnabled, onMerged, arenaCopySource: scene.arenaCopySource }))
    || bridge.createSceneBatch(meshes, color, device, pipeline, {
      id: scene.nextBatchId,
      colorKey: bucketKey ?? ownerKey ?? scene.colorKey(color, meshes[0]?.material),
      origin,
      quantized: quantization,
      lod: scene.lodBuildsEnabled,
      onMerged: onMerged ?? (fragmentOf !== undefined && scene.snapshots.capturing ? (bytes) => { kept = bytes.vertexData; } : undefined),
      arenaCopySource: scene.arenaCopySource,
      ...(fragmentOf !== undefined ? { lattice: scene.streamWork.latticeFor(fragmentOf), copySource: true } : {}),
    }, bucketKey);
  scene.nextBatchId++;
  if (kept) scene.streamWork.keepBytes(result, kept);
  if (!scene.sharedFrameOrigins.has(modelIndex) && result.origin) {
    scene.sharedFrameOrigins.set(modelIndex, [result.origin[0] - offset[0], result.origin[1] - offset[1], result.origin[2] - offset[2]]);
  }
  return scene.modelTranslations.registerDrawable(result, modelIndex);
}
