/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { hostsOtherEntities } from './mesh-entity-hosting.js';
import type { tombstoneInstanceRecords } from './instanced-tombstones.js';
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

export interface SceneEntityRemovalDeps {
  hostsOtherEntities: typeof hostsOtherEntities;
  tombstoneInstanceRecords: typeof tombstoneInstanceRecords;
}

export interface SceneEntityRemovalHost {
  readonly deps: SceneEntityRemovalDeps;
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
  removeMeshesWhere(remove: (mesh: Mesh) => boolean): number;
  evictHighlightMeshes(expressId: number, hydratedOnly?: boolean): void;
  removeMeshesForEntity(expressId: number): boolean;
}

/** Drop standalone selection-highlight meshes (and pooled merged copies) for `expressId`. */
export function evictHighlightMeshesIn(host: Pick<SceneEntityRemovalHost, 'removeMeshesWhere'>, expressId: number, hydratedOnly = false): void {
  host.removeMeshesWhere(
    (mesh) => mesh.mergedSelection?.ids?.has(expressId) === true || (mesh.expressId === expressId && (!hydratedOnly || mesh.hydrated === true)),
  );
}

/** Tombstone a GPU-instanced entity on GPU + CPU records and drop its instanced state (#1238, #10639). */
export function removeInstancedEntityIn(host: SceneEntityRemovalHost, expressId: number): boolean {
  const occurrences = host.instancedEntityMap.get(expressId);
  if (!occurrences) return false;
  const device = host.instancedDevice;
  if (device && !host.instanceSuppression.has(expressId)) {
    host.instancedHidden.add(expressId);
    host.writeInstanceFlags(device, expressId, false, true);
  }
  // Keep the tombstone in CPU records even without a device so recovery/moves stay hidden (#10639).
  host.deps.tombstoneInstanceRecords(host.instancedTemplateCpu, occurrences);
  for (const o of occurrences) host.tombstonedTemplates.add(o.templateIndex);
  // Release contribution-cull exemption before deleting occurrence locations.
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

/** Remove all dedicated flat, textured, instanced, and GPU-tessellated geometry for `expressId`. */
export function removeMeshesForEntityIn(host: SceneEntityRemovalHost, expressId: number): boolean {
  host.compact?.drop([expressId]);
  host.triangleCounts.remove(expressId);
  host.onGeometryChanged();
  host.appearanceController?.forget(expressId);
  host.modelTranslations.forgetEntityBounds(expressId);
  const meshDataList = host.meshDataMap.get(expressId);
  if (!meshDataList || meshDataList.length === 0) {
    host.boundingBoxes.delete(expressId);
    const removedInst = removeInstancedEntityIn(host, expressId);
    return host.removeGpuEntity(expressId) || removedInst;
  }

  const affectedKeys = new Set<string>();
  let removedDedicated = false;

  for (const meshData of meshDataList) {
    // Shared color-merged mesh: keep the shared mesh in its bucket, only drop this entity's registration.
    if (host.deps.hostsOtherEntities(meshData)) continue;
    removedDedicated = true;

    const bucket = host.meshDataBucket.get(meshData);
    if (bucket) {
      const idx = bucket.meshData.indexOf(meshData);
      if (idx >= 0) {
        bucket.meshData.splice(idx, 1);
        const bytes = meshData.positions.byteLength + meshData.normals.byteLength;
        bucket.vertexBytes = Math.max(0, bucket.vertexBytes - bytes);
      }
      affectedKeys.add(bucket.key);
      host.markBucketDirty(bucket.key);
    }
    host.meshDataBucket.delete(meshData);
  }

  host.meshDataMap.delete(expressId);
  host.bumpPickGeometryRevision();
  host.boundingBoxes.delete(expressId);

  // Destroy standalone textured meshes owned by this entity (#961).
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
  host.evictHighlightMeshes(expressId);
  if (removeInstancedEntityIn(host, expressId)) removedDedicated = true;
  if (host.removeGpuEntity(expressId)) removedDedicated = true;
  return removedDedicated;
}

/** Bulk variant of `removeMeshesForEntityIn`. */
export function removeMeshesForEntitiesIn(host: SceneEntityRemovalHost, expressIds: Iterable<number>): number {
  const ids = [...expressIds];
  host.compact?.drop(ids);
  let count = 0;
  for (const id of ids) {
    if (host.removeMeshesForEntity(id)) count++;
  }
  return count;
}
