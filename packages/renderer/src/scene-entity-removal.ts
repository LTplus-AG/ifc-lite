/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { tombstoneInstanceRecords } from './instanced-tombstones.js';
import { hostsOtherEntities } from './mesh-entity-hosting.js';
import type { ModelTranslations } from './model-translation.js';
import type { PrecisionBucket } from './scene-bucket-routing.js';
import type { SceneCompact } from './scene-compact.js';
import type { SceneInstancePool } from './scene-gpu-instancing.js';
import type { InstanceSuppression } from './scene-instance-suppression.js';
import type { InstancedOccurrence, InstancedTemplateCpu } from './scene-instance-types.js';
import type { BoundingBox } from './scene-raycaster.js';
import type { TexturedMesh } from './textured-drawable.js';
import type { SceneTriangleCounts } from './triangle-counts.js';
import type { Mesh } from './types.js';

export interface SceneEntityRemovalHost {
  readonly compact: Pick<SceneCompact, 'drop'> | null;
  readonly triangleCounts: Pick<SceneTriangleCounts, 'remove'>;
  readonly appearanceController?: { forget(expressId: number): void };
  readonly modelTranslations: Pick<ModelTranslations, 'forgetEntityBounds'>;
  readonly meshDataMap: Map<number, MeshData[]>;
  readonly boundingBoxes: Map<number, BoundingBox>;
  readonly meshDataBucket: Map<MeshData, PrecisionBucket>;
  readonly texturedMeshes: TexturedMesh[];
  readonly pendingBatchKeys: Set<string>;
  readonly instancedEntityMap: Map<number, InstancedOccurrence[]>;
  readonly instancedDevice?: GPUDevice;
  readonly instanceSuppression: Pick<InstanceSuppression, 'has' | 'forget'>;
  readonly instancedHidden: Set<number>;
  readonly instancedTemplateCpu: (InstancedTemplateCpu | undefined)[];
  readonly tombstonedTemplates: Set<number>;
  readonly instancedSelected: Set<number>;
  readonly instancePool: Pick<SceneInstancePool, 'removeOccurrences'>;
  readonly instancedOverridden: Set<number>;
  onGeometryChanged(): void;
  markBucketDirty(key: string): void;
  bumpPickGeometryRevision(): void;
  bumpInstancedEntityRevision(): void;
  releaseTexturedMeshTexture(mesh: TexturedMesh): void;
  removeGpuEntity(expressId: number): boolean;
  writeInstanceFlags(device: GPUDevice, expressId: number, selected: boolean, hidden: boolean): void;
  bumpTemplateSelectedCount(expressId: number, delta: number): void;
  evictHighlightMeshes(expressId: number, hydratedOnly?: boolean): void;
  removeMeshesForEntity(expressId: number): boolean;
}

/** Drop the per-entity selection-highlight meshes for `expressId` (frozen
 *  copies in `this.meshes`) + free their GPU buffers, so the highlight is
 *  rebuilt from the entity's current geometry on the next render. Used after a
 *  translate or removal, which mutate the underlying geometry but don't touch
 *  these standalone highlight meshes. A pooled merge holding the entity (#9835)
 *  is a frozen copy of it too, so it goes whole and is rebuilt the same way. */
export function evictHighlightMeshesIn(host: { removeMeshesWhere(remove: (mesh: Mesh) => boolean): number }, expressId: number, hydratedOnly = false): void {
  host.removeMeshesWhere(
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
export function removeInstancedEntityIn(host: SceneEntityRemovalHost, expressId: number): boolean {
  const occurrences = host.instancedEntityMap.get(expressId);
  if (!occurrences) return false;
  const device = host.instancedDevice;
  if (device && !host.instanceSuppression.has(expressId)) {
    // Must set the flag while the occurrence locations are still in the map.
    host.instancedHidden.add(expressId);
    host.writeInstanceFlags(device, expressId, false, true);
  }
  // Also with no device, where no flag write ran: the CPU record must carry the tombstone (#10639).
  tombstoneInstanceRecords(host.instancedTemplateCpu, occurrences);
  for (const o of occurrences) host.tombstonedTemplates.add(o.templateIndex);
  // Release the contribution-cull exemption BEFORE forgetting the occurrence
  // locations — deleting the map entry first would leak selectedCount and
  // leave the templates permanently uncullable.
  if (host.instancedSelected.has(expressId)) {
    host.bumpTemplateSelectedCount(expressId, -1);
  }
  host.instanceSuppression.forget(expressId);
  host.instancePool.removeOccurrences(occurrences.length);
  host.instancedEntityMap.delete(expressId);
  host.bumpInstancedEntityRevision();
  host.bumpPickGeometryRevision();
  host.instancedSelected.delete(expressId);
  host.instancedHidden.delete(expressId);
  host.instancedOverridden.delete(expressId);
  host.boundingBoxes.delete(expressId);
  return true;
}

/** Remove every mesh registered for `expressId` from the scene. */
export function removeMeshesForEntityIn(host: SceneEntityRemovalHost, expressId: number): boolean {
  host.compact?.drop([expressId]); // off its pages; the registrations go below
  host.triangleCounts.remove(expressId);
  host.onGeometryChanged();
  host.appearanceController?.forget(expressId);
  host.modelTranslations.forgetEntityBounds(expressId);
  const meshDataList = host.meshDataMap.get(expressId);
  if (!meshDataList || meshDataList.length === 0) {
    host.boundingBoxes.delete(expressId);
    // Instanced-only entity (lives in the shard, not meshDataMap): without this
    // the GPU occurrence keeps rendering AND picking after delete/split. Tombstone
    // it on the GPU + drop its instanced state. (#1238 review)
    const removedInst = removeInstancedEntityIn(host, expressId);
    return host.removeGpuEntity(expressId) || removedInst;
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
    const bucket = host.meshDataBucket.get(meshData);
    if (bucket) {
      const idx = bucket.meshData.indexOf(meshData);
      if (idx >= 0) {
        bucket.meshData.splice(idx, 1);
        // Match the byte-accounting `splitMeshForStreaming` uses
        // (positions + normals). Without this, the bucket's size
        // estimate stays inflated after removal and
        // `resolveActiveBucket` may force unnecessary splits on
        // subsequent inserts.
        const bytes = meshData.positions.byteLength + meshData.normals.byteLength;
        bucket.vertexBytes = Math.max(0, bucket.vertexBytes - bytes);
      }
      affectedKeys.add(bucket.key);
      // Entity removal diverges the bucket from the cache entry.
      host.markBucketDirty(bucket.key);
    }
    host.meshDataBucket.delete(meshData);
  }

  host.meshDataMap.delete(expressId);
  host.bumpPickGeometryRevision();
  host.boundingBoxes.delete(expressId);

  // #961: textured meshes own GPU buffers outside the colour buckets, so the
  // bucket cleanup above never touches them. Destroy + drop them here or a
  // deleted textured entity keeps rendering (and leaks its GPU texture).
  for (let i = host.texturedMeshes.length - 1; i >= 0; i--) {
    const tm = host.texturedMeshes[i];
    if (tm.expressId !== expressId) continue;
    tm.vertexBuffer.destroy();
    tm.indexBuffer.destroy();
    tm.uniformBuffer.destroy();
    host.releaseTexturedMeshTexture(tm);
    host.texturedMeshes.splice(i, 1);
    removedDedicated = true;
  }

  for (const key of affectedKeys) {
    host.pendingBatchKeys.add(key);
  }
  // Also drop the entity's standalone selection-highlight meshes — they're not
  // in the buckets and would otherwise linger after a delete/split (same ghost
  // class as a move).
  host.evictHighlightMeshes(expressId);
  // An entity can have BOTH flat meshes and instanced occurrences; clean up the
  // instanced side here too so a mixed entity doesn't keep ghost instances.
  if (removeInstancedEntityIn(host, expressId)) removedDedicated = true;
  if (host.removeGpuEntity(expressId)) removedDedicated = true;
  // True when at least one dedicated mesh was removed — covers
  // the case where a mesh was queued but not yet bucketed.
  return removedDedicated;
}

/** Bulk variant of `removeMeshesForEntityIn`. */
export function removeMeshesForEntitiesIn(host: SceneEntityRemovalHost, expressIds: Iterable<number>): number {
  const ids = [...expressIds];
  host.compact?.drop(ids); // off their pages; the registrations go below
  let count = 0;
  for (const id of ids) {
    if (host.removeMeshesForEntity(id)) count++;
  }
  return count;
}
