/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { BATCH_CONSTANTS } from './constants.js';
import { tombstoneInstanceRecords } from './instanced-tombstones.js';
import { hostsOtherEntities } from './mesh-entity-hosting.js';
import type { SceneEntityLayer } from './scene-entity-layer.js';

export interface SceneEntityRemovalBridge {
  tombstonedTemplates(scene: SceneEntityLayer): Set<number>;
  onGeometryChanged(scene: SceneEntityLayer): void;
  markBucketDirty(scene: SceneEntityLayer, key: string): void;
  bumpInstancedEntityRevision(scene: SceneEntityLayer): void;
  removeGpuEntity(scene: SceneEntityLayer, expressId: number): boolean;
  bumpTemplateSelectedCount(scene: SceneEntityLayer, expressId: number, delta: number): void;
}

interface BulkQueuePrune {
  pruned: Set<number>;
  queue: MeshData[];
  length: number;
}

const activeBulkQueuePruned = new WeakMap<object, BulkQueuePrune>();

function pruneMeshQueueForEntityIn(
  scene: Pick<SceneEntityLayer, 'meshQueue' | 'meshQueueReadIndex'>,
  expressId: number,
): boolean {
  const queue = scene.meshQueue;
  const start = scene.meshQueueReadIndex;
  if (start >= queue.length) return false;
  let write = start;
  let removed = false;
  for (let i = start; i < queue.length; i++) {
    const mesh = queue[i];
    if (mesh.expressId === expressId && !hostsOtherEntities(mesh)) {
      removed = true;
      continue;
    }
    if (write !== i) queue[write] = mesh;
    write++;
  }
  if (!removed) return false;
  queue.length = write;
  if (scene.meshQueueReadIndex >= queue.length) {
    queue.length = 0;
    scene.meshQueueReadIndex = 0;
  }
  return true;
}

function pruneMeshQueueBatchIn(
  scene: Pick<SceneEntityLayer, 'meshQueue' | 'meshQueueReadIndex'>,
  ids: ReadonlySet<number>,
): Set<number> {
  const removed = new Set<number>();
  const queue = scene.meshQueue;
  const start = scene.meshQueueReadIndex;
  if (ids.size === 0 || start >= queue.length) return removed;
  let write = start;
  for (let i = start; i < queue.length; i++) {
    const mesh = queue[i];
    if (ids.has(mesh.expressId) && !hostsOtherEntities(mesh)) {
      removed.add(mesh.expressId);
      continue;
    }
    if (write !== i) queue[write] = mesh;
    write++;
  }
  if (removed.size > 0) {
    queue.length = write;
    if (scene.meshQueueReadIndex >= queue.length) {
      queue.length = 0;
      scene.meshQueueReadIndex = 0;
    }
  }
  return removed;
}

function removeTexturedMeshesIn(scene: SceneEntityLayer, expressId: number): boolean {
  let removed = false;
  for (let i = scene.texturedMeshes.length - 1; i >= 0; i--) {
    const tm = scene.texturedMeshes[i];
    if (tm.expressId !== expressId) continue;
    tm.vertexBuffer.destroy();
    tm.indexBuffer.destroy();
    tm.uniformBuffer.destroy();
    scene.releaseTexturedMeshTexture(tm);
    scene.texturedSources.delete(tm);
    scene.texturedMeshes.splice(i, 1);
    removed = true;
  }
  return removed;
}

/** Drop the per-entity selection-highlight meshes for `expressId` (frozen
 *  copies in `this.meshes`) + free their GPU buffers, so the highlight is
 *  rebuilt from the entity's current geometry on the next render. Used after a
 *  translate or removal, which mutate the underlying geometry but don't touch
 *  these standalone highlight meshes. A pooled merge holding the entity (#9835)
 *  is a frozen copy of it too, so it goes whole and is rebuilt the same way. */
export function evictHighlightMeshesIn(scene: Pick<SceneEntityLayer, 'removeMeshesWhere'>, expressId: number, hydratedOnly = false): void {
  scene.removeMeshesWhere(
    (mesh) => mesh.mergedSelection?.ids?.has(expressId) === true || (mesh.expressId === expressId && (!hydratedOnly || mesh.hydrated === true)),
  );
}

/**
 * Tombstone a GPU-instanced entity on delete/split: set its HIDDEN flag on the
 * GPU (both render + pick shaders discard it) and in the CPU instance records
 * that recovery and model moves re-upload, then drop all instanced state for
 * it. The slots are not reclaimed (delete/split is rare) and never touch other
 * entities' slots; `tombstonedTemplates` keeps the discarding shader on while
 * they exist (#10639). Returns true if the id was instanced. (#1238)
 */
export function removeInstancedEntityIn(scene: SceneEntityLayer, bridge: SceneEntityRemovalBridge, expressId: number): boolean {
  const occurrences = scene.instancedEntityMap.get(expressId);
  if (!occurrences) return false;
  const device = scene.instancedDevice;
  if (device && !scene.instanceSuppression.has(expressId)) {
    // Must set the flag while the occurrence locations are still in the map.
    scene.instancedHidden.add(expressId);
    scene.writeInstanceFlags(device, expressId, false, true);
  }
  // Also with no device, where no flag write ran: the CPU record must carry the tombstone (#10639).
  tombstoneInstanceRecords(scene.instancedTemplateCpu, occurrences);
  const tombstoned = bridge.tombstonedTemplates(scene);
  for (const o of occurrences) tombstoned.add(o.templateIndex);
  // Release the contribution-cull exemption BEFORE forgetting the occurrence
  // locations — deleting the map entry first would leak selectedCount and
  // leave the templates permanently uncullable.
  if (scene.instancedSelected.has(expressId)) {
    bridge.bumpTemplateSelectedCount(scene, expressId, -1);
  }
  scene.instanceSuppression.forget(expressId);
  scene.instancePool.removeOccurrences(occurrences.length);
  scene.instancedEntityMap.delete(expressId);
  bridge.bumpInstancedEntityRevision(scene);
  scene.bumpPickGeometryRevision();
  scene.instancedSelected.delete(expressId);
  scene.instancedHidden.delete(expressId);
  scene.instancedOverridden.delete(expressId);
  scene.boundingBoxes.delete(expressId);
  scene.flatBoundsUnfolded.delete(expressId);
  return true;
}

/** Remove every mesh registered for `expressId` from the scene. */
export function removeMeshesForEntityIn(scene: SceneEntityLayer, bridge: SceneEntityRemovalBridge, expressId: number): boolean {
  scene.compact?.drop([expressId]); // off its pages; the registrations go below
  const bulk = activeBulkQueuePruned.get(scene);
  let removedQueued: boolean;
  if (bulk && bulk.queue === scene.meshQueue && bulk.length === scene.meshQueue.length) {
    removedQueued = bulk.pruned.delete(expressId);
  } else {
    const wasBulkPruned = bulk?.pruned.delete(expressId) ?? false;
    removedQueued = pruneMeshQueueForEntityIn(scene, expressId) || wasBulkPruned;
  }
  scene.triangleCounts.remove(expressId); scene.snapshots.directTriangles?.remove(expressId);
  bridge.onGeometryChanged(scene);
  scene.appearanceController?.forget(expressId);
  scene.modelTranslations.forgetEntityBounds(expressId);

  const meshDataList = scene.meshDataMap.get(expressId);
  let removedDedicated = removedQueued;
  let bumpPick = false;

  if (meshDataList && meshDataList.length > 0) {
    // Track which buckets need re-batching so we don't repeatedly
    // mark the same key.
    const affectedKeys = new Set<string>();

    for (const meshData of meshDataList) {
      // Color-merged path (entityIds naming OTHER entities): keep the shared mesh, drop our entry.
      if (hostsOtherEntities(meshData)) continue;
      removedDedicated = true;

      // Dedicated mesh — drop from its bucket and decrement the
      // bucket's vertexBytes counter so subsequent
      // resolveActiveBucket calls see the updated size and don't
      // unnecessarily split it.
      const bucket = scene.meshDataBucket.get(meshData);
      if (bucket) {
        const idx = bucket.meshData.indexOf(meshData);
        if (idx >= 0) {
          bucket.meshData.splice(idx, 1);
          // Refund the same packed stride as bucket routing, including the entity ID.
          const bytes = (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
          bucket.vertexBytes = Math.max(0, bucket.vertexBytes - bytes);
        }
        affectedKeys.add(bucket.key);
        // Entity removal diverges the bucket from the cache entry.
        bridge.markBucketDirty(scene, bucket.key);
      }
      scene.meshDataBucket.delete(meshData);
    }

    scene.meshDataMap.delete(expressId);
    bumpPick = true;

    for (const key of affectedKeys) {
      scene.pendingBatchKeys.add(key);
    }
  }

  if (scene.coldBuckets.size > 0) {
    for (const key of Array.from(scene.coldBuckets)) {
      const bucket = scene.buckets.get(key);
      if (!bucket?.coldMembers?.drop(expressId)) continue;
      removedDedicated = true;
      bumpPick = true;
      bridge.markBucketDirty(scene, key);
      if (bucket.coldMembers.ids.size === 0) {
        delete bucket.coldMembers;
        scene.coldBuckets.delete(key);
        scene.residencyRestoreQueue.delete(key);
        scene.subsetResidency.warmOnly.delete(key);
        const shell = bucket.batchedMesh;
        if (shell) {
          scene.dropPartialCacheForBatch(shell);
          scene.subsetResidency.parents.delete(shell);
          scene.lastDrawnFrame.delete(shell.id);
          const idx = scene.batchedMeshes.indexOf(shell);
          if (idx >= 0) scene.batchedMeshes.splice(idx, 1);
          bucket.batchedMesh = null;
        }
        const base = scene.baseColorKey(key);
        if (scene.activeBucketKey.get(base) === key) scene.activeBucketKey.delete(base);
        scene.buckets.delete(key);
      } else if (bucket.batchedMesh) {
        const shell = bucket.batchedMesh;
        if (shell.expressIds.includes(expressId)) {
          const prevLen = shell.expressIds.length;
          const keepIdx: number[] = [];
          for (let i = 0; i < prevLen; i++) {
            if (shell.expressIds[i] !== expressId) keepIdx.push(i);
          }
          shell.expressIds = keepIdx.map((i) => shell.expressIds[i]);
          if (shell.modelIndices && shell.modelIndices.length === prevLen) {
            shell.modelIndices = keepIdx.map((i) => shell.modelIndices![i]);
          }
          if (shell.entryRevision !== undefined) shell.entryRevision++;
        }
      }
    }
  }

  scene.boundingBoxes.delete(expressId);
  scene.flatBoundsUnfolded.delete(expressId);

  // #961 / #15589: textured meshes own GPU buffers outside the colour buckets
  // and survive CPU releaseGeometryData() after meshDataMap is cleared. Destroy
  // and unlink them unconditionally so deleted textured entities never keep
  // rendering, picking, or holding GPU buffers and texture references.
  if (removeTexturedMeshesIn(scene, expressId)) {
    removedDedicated = true;
    bumpPick = true;
  }

  if (bumpPick) scene.bumpPickGeometryRevision();

  // Also drop the entity's standalone selection-highlight meshes — they're not
  // in the buckets and would otherwise linger after a delete/split (same ghost
  // class as a move), including after CPU geometry release.
  scene.evictHighlightMeshes(expressId);
  // An entity can have BOTH flat meshes and instanced occurrences; clean up the
  // instanced side here too so a mixed entity doesn't keep ghost instances.
  if (removeInstancedEntityIn(scene, bridge, expressId)) removedDedicated = true;
  if (bridge.removeGpuEntity(scene, expressId)) removedDedicated = true;
  // True when at least one dedicated mesh was removed — covers queued,
  // bucketed, textured, instanced, and GPU-tessellated entities.
  return removedDedicated;
}

/** Bulk variant of `removeMeshesForEntityIn`. */
export function removeMeshesForEntitiesIn(
  scene: Pick<SceneEntityLayer, 'compact' | 'meshQueue' | 'meshQueueReadIndex' | 'removeMeshesForEntity'>,
  expressIds: Iterable<number>,
): number {
  const ids = [...expressIds];
  if (ids.length === 0) return 0;
  scene.compact?.drop(ids); // off their pages; the registrations go below
  const useBulkPrune = ids.length > 1
    && scene.meshQueueReadIndex < scene.meshQueue.length
    && !activeBulkQueuePruned.has(scene);
  if (useBulkPrune) {
    const pruned = pruneMeshQueueBatchIn(scene, new Set(ids));
    activeBulkQueuePruned.set(scene, { pruned, queue: scene.meshQueue, length: scene.meshQueue.length });
  }
  try {
    let count = 0;
    for (const id of ids) {
      if (scene.removeMeshesForEntity(id)) count++;
    }
    return count;
  } finally {
    if (useBulkPrune) activeBulkQueuePruned.delete(scene);
  }
}
