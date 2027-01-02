/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { EntityColorTable } from './entity-color-table.js';
import { destroyGpuResources } from './scene-geometry.js';
import type { Scene } from './scene.js';

export interface SceneClearFlatBridge {
  bumpColorOverrideGeneration(scene: Scene): void;
  resetStreamingFragmentIndexBudget(scene: Scene): void;
  entityColorTable(scene: Scene): Pick<EntityColorTable, 'clear' | 'releaseGpu'>;
  freeCodec(scene: Scene): void;
  removeInstancedEntity(scene: Scene, id: number): boolean;
  recomputeInstancedBounds(scene: Scene, id: number): void;
}

/**
 * Clear flat/batched geometry, textures, overlays and streaming/residency
 * state while preserving GPU-instanced templates (#2073). Reshapes use this
 * instead of clear(), then removeInstancedTemplatesForModel for departed
 * models: surviving shards are not uploaded again after their initial drain.
 * Drop retained flat bounds and rebuild boxes from surviving instances so
 * picking and sections cannot see a removed flat contribution (#4226).
 */
export function clearFlatGeometryIn(scene: Scene, bridge: SceneClearFlatBridge): void {
  scene.snapshots.onFlatCleared();
  scene.replayEpoch++;
  scene.authoredGeneration++;
  scene.authoredPreparations.invalidate();
  scene.instanceSuppression.restore();
  scene.appearanceController?.forget();
  clearFlatBuffersIn(scene, bridge);
}

/** Reconcile an ordinary source-geometry rebuild; exact surviving appearance
 * owners keep their original-instance history. Full reset remains separate. */
export function clearFlatGeometryForRebuildIn(
  scene: Scene,
  bridge: SceneClearFlatBridge,
  geometry: readonly MeshData[],
  models: ReadonlySet<number>,
  sourceGeometry = geometry,
): void {
  scene.snapshots.onFlatCleared(models);
  scene.releasedMembership?.keepPresent(scene, models);
  scene.replayEpoch++;
  scene.authoredGeneration++;
  scene.authoredPreparations.invalidate();
  const retained = scene.appearanceController?.prepareRebuild(sourceGeometry, models) ?? new Set<number>();
  const discarded = scene.appearanceController?.discardedForRebuild(retained) ?? [];
  // A discarded converted owner must not resurrect its obsolete type instance.
  // Its GPU slots are already hidden, so tombstoning after this atomic restore
  // performs no GPU writes and cannot leave a partially restored rebuild.
  scene.instanceSuppression.restore(new Set([...retained, ...discarded]));
  for (const id of discarded) bridge.removeInstancedEntity(scene, id);
  scene.appearanceController?.finishRebuild(retained);
  clearFlatBuffersIn(scene, bridge);
}

function clearFlatBuffersIn(scene: Scene, bridge: SceneClearFlatBridge): void {
  const oldMeshes = scene.meshes;
  const oldBatches = scene.batchedMeshes;
  const oldTextured = scene.texturedMeshes;
  const colorTable = bridge.entityColorTable(scene);

  // Clear all logical state synchronously before touching GPU handles so a
  // throwing destroy() cannot leave stale geometry or metadata behind.
  scene.triangleCounts.clear();
  scene.streamWork.clear();
  scene.texturedMeshes = [];
  bridge.bumpColorOverrideGeneration(scene);
  scene.streamingFragments = [];
  scene.fragmentPieces.retainOnly([]);
  scene.colorOverrides = null;
  colorTable.clear();
  // Reset the shared frame origin so the next model picks its own. Retained
  // instanced templates are unaffected — their per-occurrence transforms are
  // already baked to absolute world coordinates at upload time, not relative
  // to this origin.
  scene.sharedFrameOrigins.clear();
  scene.meshes = [];
  scene.batchedMeshes = [];
  scene.buckets.clear();
  scene.meshDataBucket = new Map();
  scene.meshDataMap.clear();
  scene.bumpPickGeometryRevision();
  scene.modelTranslations.clearFlatBounds();
  scene.boundingBoxes.clear();
  scene.flatBoundsUnfolded.clear();
  for (const eid of scene.instancedEntityMap.keys()) bridge.recomputeInstancedBounds(scene, eid);
  scene.activeBucketKey.clear();
  scene.lastDrawnFrame.clear();
  scene.residencyRestoreQueue.clear();
  scene.subsetResidency.clear();
  scene.coldBuckets.clear();
  scene.dirtyBuckets.clear();
  scene.cachedMaxBufferSize = 0;
  scene.pendingBatchKeys.clear();
  scene.streamedBucketKeys.clear();
  bridge.resetStreamingFragmentIndexBudget(scene);
  scene.meshQueue = [];
  scene.meshQueueReadIndex = 0;
  scene.geometryReleased = false;
  scene.ephemeralStreamingMode = false;
  scene.ephemeralConsolidate = false;

  let firstError: unknown;
  let hasError = false;
  const guard = (fn: () => void): void => {
    try { fn(); } catch (err) { if (!hasError) { hasError = true; firstError = err; } }
  };
  guard(() => scene.compact?.clear());
  guard(() => bridge.freeCodec(scene));
  for (const mesh of oldMeshes) guard(() => destroyGpuResources(mesh));
  for (const batch of oldBatches) guard(() => destroyGpuResources(batch));
  for (const tm of oldTextured) {
    guard(() => tm.vertexBuffer.destroy());
    guard(() => tm.indexBuffer.destroy());
    guard(() => tm.uniformBuffer.destroy());
    guard(() => scene.releaseTexturedMeshTexture(tm));
  }
  const oldShared = Array.from(scene.sharedTextures.values());
  scene.sharedTextures.clear();
  // Belt-and-braces: refcounting above should have emptied the registry;
  // destroy any straggler so clear() can never leak a shared GPU texture.
  for (const entry of oldShared) guard(() => entry.texture.destroy());
  guard(() => scene.rgbaTexturePool.clear());
  // Clear partial batch cache (destroys buffers + drops all cache maps)
  guard(() => scene.dropAllPartialCaches());
  guard(() => colorTable.releaseGpu());
  if (hasError) throw firstError;
}
