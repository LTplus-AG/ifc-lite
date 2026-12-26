/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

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
  scene.triangleCounts.remove(expressId); scene.snapshots.directTriangles?.remove(expressId);
  bridge.onGeometryChanged(scene);
  scene.appearanceController?.forget(expressId);
  scene.modelTranslations.forgetEntityBounds(expressId);
  const meshDataList = scene.meshDataMap.get(expressId);
  if (!meshDataList || meshDataList.length === 0) {
    scene.boundingBoxes.delete(expressId);
    scene.flatBoundsUnfolded.delete(expressId);
    // Instanced-only entity (lives in the shard, not meshDataMap): without this
    // the GPU occurrence keeps rendering AND picking after delete/split. Tombstone
    // it on the GPU + drop its instanced state. (#1238 review)
    const removedInst = removeInstancedEntityIn(scene, bridge, expressId);
    return bridge.removeGpuEntity(scene, expressId) || removedInst;
  }

  // Track which buckets need re-batching so we don't repeatedly
  // mark the same key.
  const affectedKeys = new Set<string>();
  // Separate "did we remove anything dedicated?" from "did any
  // bucket need rebatching?" — a dedicated mesh that's mid-stream
  // and not yet bucketed still counts as a removal for the
  // caller's bulk-count contract.
  let removedDedicated = false;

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
  scene.bumpPickGeometryRevision();
  scene.boundingBoxes.delete(expressId);
  scene.flatBoundsUnfolded.delete(expressId);

  // #961: textured meshes own GPU buffers outside the colour buckets, so the
  // bucket cleanup above never touches them. Destroy + drop them here or a
  // deleted textured entity keeps rendering (and leaks its GPU texture).
  for (let i = scene.texturedMeshes.length - 1; i >= 0; i--) {
    const tm = scene.texturedMeshes[i];
    if (tm.expressId !== expressId) continue;
    tm.vertexBuffer.destroy();
    tm.indexBuffer.destroy();
    tm.uniformBuffer.destroy();
    scene.releaseTexturedMeshTexture(tm);
    scene.texturedMeshes.splice(i, 1);
    removedDedicated = true;
  }

  for (const key of affectedKeys) {
    scene.pendingBatchKeys.add(key);
  }
  // Also drop the entity's standalone selection-highlight meshes — they're not
  // in the buckets and would otherwise linger after a delete/split (same ghost
  // class as a move).
  scene.evictHighlightMeshes(expressId);
  // An entity can have BOTH flat meshes and instanced occurrences; clean up the
  // instanced side here too so a mixed entity doesn't keep ghost instances.
  if (removeInstancedEntityIn(scene, bridge, expressId)) removedDedicated = true;
  if (bridge.removeGpuEntity(scene, expressId)) removedDedicated = true;
  // True when at least one dedicated mesh was removed — covers
  // the case where a mesh was queued but not yet bucketed.
  return removedDedicated;
}

/** Bulk variant of `removeMeshesForEntityIn`. */
export function removeMeshesForEntitiesIn(scene: Pick<SceneEntityLayer, 'compact' | 'removeMeshesForEntity'>, expressIds: Iterable<number>): number {
  const ids = [...expressIds];
  scene.compact?.drop(ids); // off their pages; the registrations go below
  let count = 0;
  for (const id of ids) {
    if (scene.removeMeshesForEntity(id)) count++;
  }
  return count;
}
