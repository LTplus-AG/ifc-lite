/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { EntityColorTable } from './entity-color-table.js';
import type { ModelTranslations } from './model-translation.js';
import type { ReleasedMembershipHooks } from './released-template-membership.js';
import type { BatchUseFrames } from './residency.js';
import type { RgbaTexturePool } from './rgba-texture-pool.js';
import type { AuthoredPreparationRegistry } from './scene-authored-owner.js';
import type { PrecisionBucket } from './scene-bucket-routing.js';
import type { SceneCompact } from './scene-compact.js';
import type { StreamingFragmentPieces } from './scene-fragment-pieces.js';
import { destroyGpuResources } from './scene-geometry.js';
import type { InstanceSuppression } from './scene-instance-suppression.js';
import type { InstancedOccurrence } from './scene-instance-types.js';
import type { BoundingBox } from './scene-raycaster.js';
import type { SceneSnapshotLifecycle } from './scene-snapshot-lifecycle.js';
import type { StreamAssembly } from './scene-stream-assembly.js';
import type { SubsetParentResidency } from './scene-subset-residency.js';
import type { Scene } from './scene.js';
import type { TexturedMesh } from './textured-drawable.js';
import type { SceneTriangleCounts } from './triangle-counts.js';
import type { BatchedMesh, Mesh } from './types.js';

export interface SceneClearFlatHost {
  readonly scene: Scene;
  replayEpoch: number;
  authoredGeneration: number;
  texturedMeshes: TexturedMesh[];
  colorOverrideGeneration: number;
  streamingFragments: BatchedMesh[];
  colorOverrides: ReadonlyMap<number, readonly [number, number, number, number]> | null;
  meshes: Mesh[];
  batchedMeshes: BatchedMesh[];
  meshDataBucket: Map<MeshData, PrecisionBucket>;
  cachedMaxBufferSize: number;
  streamingFragmentIndexBudget: number;
  meshQueue: MeshData[];
  meshQueueReadIndex: number;
  geometryReleased: boolean;
  ephemeralStreamingMode: boolean;
  readonly snapshots: Pick<SceneSnapshotLifecycle, 'onFlatCleared'>;
  readonly releasedMembership?: ReleasedMembershipHooks;
  readonly authoredPreparations: Pick<AuthoredPreparationRegistry, 'invalidate'>;
  readonly instanceSuppression: Pick<InstanceSuppression, 'restore'>;
  readonly appearanceController?: {
    forget(): void;
    prepareRebuild(sourceGeometry: readonly MeshData[], models: ReadonlySet<number>): Set<number>;
    discardedForRebuild(retained: ReadonlySet<number>): readonly number[];
    finishRebuild(retained: ReadonlySet<number>): void;
  };
  readonly triangleCounts: Pick<SceneTriangleCounts, 'clear'>;
  readonly compact: Pick<SceneCompact, 'clear'> | null;
  readonly streamWork: Pick<StreamAssembly, 'clear'>;
  readonly sharedTextures: Map<number, { texture: GPUTexture; refs: number }>;
  readonly rgbaTexturePool: Pick<RgbaTexturePool, 'clear'>;
  readonly fragmentPieces: Pick<StreamingFragmentPieces, 'retainOnly'>;
  readonly entityColorTable: Pick<EntityColorTable, 'clear' | 'releaseGpu'>;
  readonly sharedFrameOrigins: Map<number, [number, number, number]>;
  readonly buckets: Map<string, PrecisionBucket>;
  readonly meshDataMap: Map<number, MeshData[]>;
  readonly modelTranslations: Pick<ModelTranslations, 'clearFlatBounds'>;
  readonly boundingBoxes: Map<number, BoundingBox>;
  readonly instancedEntityMap: Map<number, InstancedOccurrence[]>;
  readonly activeBucketKey: Map<string, string>;
  readonly lastDrawnFrame: Pick<BatchUseFrames, 'clear'>;
  readonly residencyRestoreQueue: Set<string>;
  readonly subsetResidency: Pick<SubsetParentResidency, 'clear'>;
  readonly coldBuckets: Set<string>;
  readonly dirtyBuckets: Set<string>;
  readonly pendingBatchKeys: Set<string>;
  readonly streamedBucketKeys: Set<string>;
  freeCodec(): void;
  releaseTexturedMeshTexture(mesh: TexturedMesh): void;
  dropAllPartialCaches(): void;
  bumpPickGeometryRevision(): void;
  removeInstancedEntity(id: number): boolean;
  recomputeInstancedBounds(id: number): void;
}

/**
 * Clear flat/batched geometry, textures, overlays and streaming/residency
 * state while preserving GPU-instanced templates (#2073). Reshapes use this
 * instead of clear(), then removeInstancedTemplatesForModel for departed
 * models: surviving shards are not uploaded again after their initial drain.
 * Drop retained flat bounds and rebuild boxes from surviving instances so
 * picking and sections cannot see a removed flat contribution (#4226).
 */
export function clearFlatGeometryIn(host: SceneClearFlatHost): void {
  host.snapshots.onFlatCleared();
  host.replayEpoch++;
  host.authoredGeneration++;
  host.authoredPreparations.invalidate();
  host.instanceSuppression.restore();
  host.appearanceController?.forget();
  clearFlatBuffersIn(host);
}

/** Reconcile an ordinary source-geometry rebuild; exact surviving appearance
 * owners keep their original-instance history. Full reset remains separate. */
export function clearFlatGeometryForRebuildIn(
  host: SceneClearFlatHost,
  geometry: readonly MeshData[],
  models: ReadonlySet<number>,
  sourceGeometry = geometry,
): void {
  host.snapshots.onFlatCleared(models);
  host.releasedMembership?.keepPresent(host.scene, models);
  host.replayEpoch++;
  host.authoredGeneration++;
  host.authoredPreparations.invalidate();
  const retained = host.appearanceController?.prepareRebuild(sourceGeometry, models) ?? new Set<number>();
  const discarded = host.appearanceController?.discardedForRebuild(retained) ?? [];
  // A discarded converted owner must not resurrect its obsolete type instance.
  // Its GPU slots are already hidden, so tombstoning after this atomic restore
  // performs no GPU writes and cannot leave a partially restored rebuild.
  host.instanceSuppression.restore(new Set([...retained, ...discarded]));
  for (const id of discarded) host.removeInstancedEntity(id);
  host.appearanceController?.finishRebuild(retained);
  clearFlatBuffersIn(host);
}

function clearFlatBuffersIn(host: SceneClearFlatHost): void {
  host.triangleCounts.clear();
  host.compact?.clear();
  host.streamWork.clear();
  host.freeCodec();
  for (const mesh of host.meshes) destroyGpuResources(mesh);
  for (const batch of host.batchedMeshes) destroyGpuResources(batch);
  for (const tm of host.texturedMeshes) {
    tm.vertexBuffer.destroy();
    tm.indexBuffer.destroy();
    tm.uniformBuffer.destroy();
    host.releaseTexturedMeshTexture(tm);
  }
  host.texturedMeshes = [];
  // Belt-and-braces: refcounting above should have emptied the registry;
  // destroy any straggler so clear() can never leak a shared GPU texture.
  for (const entry of host.sharedTextures.values()) entry.texture.destroy();
  host.sharedTextures.clear();
  host.rgbaTexturePool.clear();
  // Clear partial batch cache (destroys buffers + drops all cache maps)
  host.dropAllPartialCaches();
  host.colorOverrideGeneration++;
  // Destroy streaming fragments (already included in batchedMeshes, but tracked separately)
  host.streamingFragments = [];
  host.fragmentPieces.retainOnly([]);
  host.colorOverrides = null;
  host.entityColorTable.clear();
  host.entityColorTable.releaseGpu();
  // Reset the shared frame origin so the next model picks its own. Retained
  // instanced templates are unaffected — their per-occurrence transforms are
  // already baked to absolute world coordinates at upload time, not relative
  // to this origin.
  host.sharedFrameOrigins.clear();
  host.meshes = [];
  host.batchedMeshes = [];
  host.buckets.clear();
  host.meshDataBucket = new Map();
  host.meshDataMap.clear();
  host.bumpPickGeometryRevision();
  host.modelTranslations.clearFlatBounds();
  host.boundingBoxes.clear();
  for (const eid of host.instancedEntityMap.keys()) host.recomputeInstancedBounds(eid);
  host.activeBucketKey.clear();
  host.lastDrawnFrame.clear();
  host.residencyRestoreQueue.clear();
  host.subsetResidency.clear();
  host.coldBuckets.clear();
  host.dirtyBuckets.clear();
  host.cachedMaxBufferSize = 0;
  host.pendingBatchKeys.clear();
  host.streamedBucketKeys.clear();
  host.streamingFragmentIndexBudget = Number.POSITIVE_INFINITY;
  host.meshQueue = [];
  host.meshQueueReadIndex = 0;
  host.geometryReleased = false;
  host.ephemeralStreamingMode = false;
}
