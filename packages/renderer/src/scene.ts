/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Scene graph and mesh management
 */

import { evictHighlightMeshesIn, removeInstancedEntityIn, removeMeshesForEntitiesIn, removeMeshesForEntityIn, type SceneEntityRemovalBridge } from './scene-entity-removal.js';
import { recomputeInstancedBoundsIn, rotateMeshesForEntitiesIn, rotateMeshesForEntityIn, translateInstancedEntityIn, translateMeshesForEntitiesIn, translateMeshesForEntityIn, type SceneEntityTransformBridge } from './scene-entity-transforms.js';
import { setModelRotationIn, setModelTranslationIn } from './scene-model-placement.js';
import { unionEntityWorldBounds } from './released-entity-bounds.js';
import {
  createBatchedMeshInScene, finishEphemeralStreamingInScene, isGeometryDataReleasedInScene,
  releaseGeometryDataInScene, updateMeshColorsInScene, type SceneReleaseAndColorsBridge,
} from './scene-release-and-colors.js';
import type { SceneCompact } from './scene-compact.js';
import { createCompactPages } from './compact-page-deps.js';
import { materializeCompactMeshes } from '@ifc-lite/geometry/compact';
import type { SceneCaptureCallback, SceneCaptureDrop, SceneSnapshot } from './scene-snapshot.js';
import { createSceneAppearancePreview, rebindSceneAppearanceAccess, type SceneAppearanceAccess } from './scene-appearance-preview.js';
import { AppearanceBuckets } from './scene-appearance-buckets.js';
import { prepareSceneAuthoredOwner } from './scene-authored-owner.js';
import type { TexturedMesh } from './textured-drawable.js';
export type { TexturedMesh } from './textured-drawable.js';
import { computeEntityLocalBounds, computeEntityTransform } from './scene-entity-bounds.js';
import { hasRenderableTexture as isRenderableTexturedMesh, releaseTexturedMeshTexture as releaseTexturedGpuTexture, uploadTexturedMesh } from './scene-textured-upload.js';
import { splitMeshForStreaming } from './scene-stream-split.js';
import type { BatchedMesh, Vec3, PickClipState } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';
import type { BoundingBox, RaycastHit } from './scene-raycaster.js';
import type { RectangleRteFrame } from './scene-rect-select.js';
import { raycastScene, selectSceneRect } from './scene-selection.js';
import { destroyGpuResources } from './scene-geometry.js';
import { TopologyMemo } from './scene-precision.js';
import { filterRefusedMeshes } from './renderable-coordinates.js';
import { getMeshDataFromScene, getMeshDataPiecesFromScene, iterateMeshDataInScene, type SceneMeshDataRegistryBridge } from './scene-meshdata-registry.js';
import { markOffLattice } from './scene-bucket-routing.js';
import type { ResidentGpuBytes } from './render-stats.js';
import { clearFlatGeometryForRebuildIn, clearFlatGeometryIn, type SceneClearFlatBridge } from './scene-clear-flat.js';
import type { BatchQuantization } from './scene-derived-batches.js';
import type { EntityColorTable } from './entity-color-table.js';
import type { ModelYaw } from './model-translation.js';
import { forgetEmptyModelFrames, rebuildSceneBatches } from './scene-batch-rebuild.js';
import { claimFinalize, finalizeStreamingAsync as finalizeStreamingAsyncIn, finalizeStreamingInner } from './scene-finalize.js';
import {
  createStreamingFragmentsInScene, flushPendingInScene, getAllMeshDataExpressIdsInScene,
  getEntityBoundingBoxInScene, getSceneBounds, queueMeshesInScene,
  type SceneQueueAndBoundsBridge,
} from './scene-queue-and-bounds.js';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { discardSceneGpuResourcesForRecovery, prepareSceneDeviceRecovery, restoreSceneGpuResourcesAfterRecovery, type SceneDeviceRecoveryPreparation } from './scene-device-recovery.js';
import {
  canPartitionBatchInScene, clearColorOverridesInScene,
  getOrCreatePartialBatchInScene, getResidentGpuBytesInScene, setColorOverridesInScene,
  type ScenePartialAndOverridesBridge,
} from './scene-partial-and-overrides.js';
import { freeSceneCodec, sceneCodecDevices } from './scene-core.js';
import { SceneResidencyLayer } from './scene-residency-layer.js';

/**
 * One GPU-uploaded instanced template: unique geometry (slot-0 vertex + index
 * buffers, 28-byte pos+norm+entityId vertex matching the flat layout) drawn once
 * per occurrence via a per-instance buffer at slot 1 and
 * `drawIndexed(indexCount, instanceCount)`. Buffers are Scene-owned, freed in clear().
 */
export type { InstancedTemplateGPU } from './scene-instance-types.js';
export { computeFlushChunkEnd } from './scene-flush.js';
/** Package-internal `Scene` host fields/methods exposed to sibling modules; omitted from public `ReleasedSceneRebuildContext`. */
export type SceneInternalHostMember =
  | 'activeBucketKey' | 'appearanceAccessState' | 'appearanceBuckets' | 'appearanceController' | 'arenaCopySource'
  | 'authoredGeneration' | 'authoredPreparations' | 'baseColorKey' | 'batchedMeshes' | 'bindAppearanceAccess'
  | 'boundingBoxes' | 'buckets' | 'bumpPickGeometryRevision' | 'cachedMaxBufferSize' | 'clearEpoch' | 'coldBuckets'
  | 'colorKey' | 'colorOverrides' | 'compact' | 'compactPages' | 'createBatchedMesh' | 'createTexturedMesh'
  | 'dirtyBuckets' | 'dropPartialCacheForBatch' | 'ephemeralStreamingMode' | 'finalizeInProgress' | 'fragmentPieces'
  | 'geometryReleased' | 'getMaxBufferSize' | 'gpuBudgetBytes' | 'hostEvictionListeners' | 'instancePool'
  | 'instanceSuppression' | 'instancedDevice' | 'instancedEntityMap' | 'instancedGhosted' | 'instancedHasTransparent'
  | 'instancedHidden' | 'instancedOverridden' | 'instancedOverrideColors' | 'instancedSelected'
  | 'instancedTemplateCpu' | 'instancedTemplates' | 'instancedVisibilityDirty' | 'lastDrawnFrame'
  | 'liveInstancedTemplates' | 'lodBuildsEnabled' | 'meshDataBucket' | 'meshDataMap' | 'meshQueue'
  | 'meshQueueReadIndex' | 'meshes' | 'modelTranslations' | 'nextBatchId' | 'nextSplitId' | 'offLattice'
  | 'partialCaches' | 'pendingBatchKeys' | 'quantizedBatchesEnabled' | 'refreshLiveInstancedTemplates'
  | 'releaseTexturedMeshTexture' | 'releasedMembership' | 'replayEpoch' | 'residencyFrame' | 'residencyRestoreQueue'
  | 'rgbaTexturePool' | 'sharedFrameOrigins' | 'sharedTextures' | 'snapshots' | 'spatialChunking'
  | 'splitMeshForStreaming' | 'streamWork' | 'streamedBucketKeys' | 'streamingFragments' | 'subsetResidency'
  | 'texturedDevice' | 'texturedMeshes' | 'texturedSources' | 'triangleCounts' | 'unionInstancedWorldAabb'
  | 'writeInstanceFlags';
export class Scene extends SceneResidencyLayer {
  private appearanceAccess(device: GPUDevice, pipeline: RenderPipeline): SceneAppearanceAccess {
    return {
      meshes: () => this.texturedMeshes, data: this.meshDataMap,
      instances: {
        has: id => this.instancedEntityMap.has(id),
        acquire: owner => this.retainInstancedOccurrence(owner.expressId, owner.modelIndex),
        pieces: id => this.getInstancedMeshDataPieces(id), remove: id => { this.removeInstancedEntity(id); },
        capacity: id => {
          const occurrences = this.instancedEntityMap.get(id) ?? [];
          return { parts: occurrences.length,
            vertices: occurrences.reduce((sum, entry) => sum + (this.instancedTemplateCpu[entry.templateIndex]?.positions.length ?? 0) / 3, 0),
            corners: occurrences.reduce((sum, entry) => sum + (this.instancedTemplateCpu[entry.templateIndex]?.indices.length ?? 0), 0) };
        },
      },
      source: part => this.modelTranslations.sourceFromPlaced(part),
      // Appearance work is on bucket geometry: pages go back to buckets before any edit is judged ready.
      ready: (owner) => { this.compact?.demote(owner && { ids: [owner.expressId] }); return !this.geometryReleased && !this.finalizeInProgress && !this.pendingBatchKeys.size && !this.streamingFragments.length; },
      buckets: {
        buckets: this.buckets, reverse: () => this.meshDataBucket,
        create: (parts, key) => this.createBatchedMesh(parts, parts[0].color, device, pipeline, key),
        release: batch => { this.dropPartialCacheForBatch(batch); this.lastDrawnFrame.delete(batch.id); destroyGpuResources(batch); },
        changed: key => this.markBucketDirty(key),
        refresh: () => { this.batchedMeshes = [...this.buckets.values()].flatMap(b => b.batchedMesh ? [b.batchedMesh] : []); this.bumpPickGeometryRevision(); },
      },
      adopt: part => this.modelTranslations.placeMesh(this.modelTranslations.sourceFromPlaced(part)),
      upload: part => this.createTexturedMesh(part, device, pipeline),
      release: mesh => {
        mesh.vertexBuffer.destroy(); mesh.indexBuffer.destroy(); mesh.uniformBuffer.destroy();
        this.releaseTexturedMeshTexture(mesh);
      },
      invalidate: id => {
        this.boundingBoxes.delete(id); this.evictHighlightMeshes(id);
        if (!this.instanceSuppression.has(id)) this.recomputeInstancedBounds(id);
      },
    };
  }

  bindAppearanceAccess(device: GPUDevice, pipeline: RenderPipeline): SceneAppearanceAccess { return this.appearanceAccessState = rebindSceneAppearanceAccess(this.appearanceAccessState, this.appearanceAccess(device, pipeline)); }
  private sharedAppearanceBuckets(access: SceneAppearanceAccess) {
    return this.appearanceBuckets ??= new AppearanceBuckets(access.buckets, id => this.meshDataMap.get(id));
  }
  appearancePreview(device: GPUDevice, pipeline: RenderPipeline) {
    const access = this.bindAppearanceAccess(device, pipeline);
    return this.appearanceController ??= createSceneAppearancePreview(access, this.sharedAppearanceBuckets(access));
  }
  placeAppearanceSource(mesh: MeshData): MeshData { return this.modelTranslations.placeMesh(mesh); }
  appearanceSourceMesh(mesh: MeshData): MeshData { return this.modelTranslations.sourceFromPlaced(mesh); }

  /** Stage one new IFC owner with all its coloured or textured geometry parts. */
  prepareAuthoredOwner(parts: readonly MeshData[], device: GPUDevice, pipeline: RenderPipeline) {
    const access = this.bindAppearanceAccess(device, pipeline), generation = this.authoredGeneration;
    return this.authoredPreparations.track(prepareSceneAuthoredOwner(access, this.sharedAppearanceBuckets(access), parts, () => {
      if (generation !== this.authoredGeneration) throw new Error('The scene changed while preparing the object.');
    }));
  }
  /** Compatibility entry point for an image-backed single-part owner. */
  prepareTexturedOwner(mesh: MeshData, device: GPUDevice, pipeline: RenderPipeline) {
    if (!Scene.hasRenderableTexture(mesh)) throw new Error('A new textured owner requires an image and UVs.');
    return this.prepareAuthoredOwner([mesh], device, pipeline);
  }
  compactPages(): SceneCompact | null { return (this.compact ??= createCompactPages(this)); } // also scene-snapshot-lifecycle.ts's host
  private static readonly STREAMING_FRAGMENT_MAX_INDICES = 180_000;
  private static readonly STREAMING_FRAGMENT_MAX_VERTEX_BYTES = 8 * 1024 * 1024;

  prepareDeviceRecovery(): SceneDeviceRecoveryPreparation {
    const lostDirect = this.snapshots.hasDirect; this.snapshots.onDeviceLost(); this.compact?.onDeviceLost(); this.keyedInstancing.seal(this);
    // Content awaiting a released rebuild or a GPU-only direct snapshot has no CPU piece.
    if (lostDirect || this.releasedMembership?.awaitsRebuild(this)) return { ok: false, reason: 'cpu-geometry-released' };
    return prepareSceneDeviceRecovery(this);
  }
  discardGpuResourcesForRecovery(): void { this.keyedInstancing.seal(this); this.gpuBatches.clear(); discardSceneGpuResourcesForRecovery(this); this.bumpPickGeometryRevision(); this.fragmentPieces.retainOnly(this.streamingFragments); this.streamWork.clear(); freeSceneCodec(this); /* its fragments are gone */ }
  restoreGpuResourcesAfterRecovery(device: GPUDevice, pipeline: RenderPipeline): void { this.keyedInstancing.seal(this); restoreSceneGpuResourcesAfterRecovery(this, device, pipeline); this.bumpPickGeometryRevision(); }

  private static readonly meshDataRegistryBridge: SceneMeshDataRegistryBridge = {
    derivedMeshProvenance: (s) => s.derivedMeshProvenance,
    iterateInstancedMeshData: (s) => s.iterateInstancedMeshData(),
  };

  /**
   * Get MeshData by expressId (for lazy buffer creation)
   * Returns merged MeshData if element has multiple pieces with same color,
   * or first piece if colors differ (to preserve correct per-piece colors)
   * @param expressId - The expressId to look up
   * @param modelIndex - Optional modelIndex to filter by (for multi-model support)
   */
  getMeshData(expressId: number, modelIndex?: number): MeshData | undefined {
    return getMeshDataFromScene(this, Scene.meshDataRegistryBridge, expressId, modelIndex);
  }

  *iterateMeshData(): IterableIterator<MeshData> {
    yield* iterateMeshDataInScene(this, Scene.meshDataRegistryBridge);
  }

  /** #4382: `itemId`, when given, narrows the returned pieces to those whose
   *  `geometryItemId` matches (undefined never matches, so no silent fallback). */
  getMeshDataPieces(expressId: number, modelIndex?: number, itemId?: number): MeshData[] | undefined {
    return getMeshDataPiecesFromScene(this, Scene.meshDataRegistryBridge, expressId, modelIndex, itemId);
  }

  /**
   * STREAMING OPTIMIZATION: During streaming, creates lightweight "fragment"
   * batches from ONLY the new meshes instead of re-merging all accumulated
   * data. This reduces streaming from O(N²) to O(N). Call finalizeStreaming()
   * when streaming completes to merge the streamed buckets (only those, #5358).
   */
  appendToBatches(meshDataArray: MeshData[], device: GPUDevice, pipeline: RenderPipeline, isStreaming: boolean = false, sourceCounted: boolean = false): void {
    // Only `queueMeshes` admits a compact mesh to a page: one appended directly is an ordinary f32 mesh here.
    meshDataArray = materializeCompactMeshes(materializeCompactMeshes(meshDataArray).map((mesh) => this.modelTranslations.placeMesh(mesh))); // a placed copy made while the mesh was paged is compact too
    // One verdict per (mesh, frame) for the whole append: bucket routing and
    // the batch build ask the same question about the same placed mesh.
    const topology = isStreaming && !this.ephemeralStreamingMode ? this.streamWork.streamTopology() : new TopologyMemo(); // ephemeral keeps no geometry alive
    // Skip undrawable origins before changing scene state (#12668).
    if (meshDataArray.length > 0) {
      meshDataArray = filterRefusedMeshes(meshDataArray, (mesh) => this.refusesBucketPath(mesh));
      if (meshDataArray.length === 0) return;
    }
    if (this.appearanceController) for (const part of meshDataArray) this.appearanceController.cancelFor(part.expressId);
    // Cache max buffer size on first call
    if (this.cachedMaxBufferSize === 0) {
      this.cachedMaxBufferSize = this.getMaxBufferSize(device);
    }

    const retainStreamingGeometry = !(isStreaming && this.ephemeralStreamingMode);

    // #961: divert meshes carrying an IFC surface texture to the dedicated
    // textured pipeline. They have no single colour, so they must be kept out
    // of BOTH the colour buckets AND the streaming-fragment path below —
    // otherwise a flat-colour copy would be drawn over the texture. Still
    // register them in meshDataMap (addMeshData) so CPU picking/bbox/frame work.
    let renderable = meshDataArray;
    if (meshDataArray.some((m) => Scene.hasRenderableTexture(m))) {
      renderable = [];
      for (const meshData of meshDataArray) {
        if (Scene.hasRenderableTexture(meshData)) {
          this.createTexturedMesh(meshData, device, pipeline);
          this.addMeshData(meshData);
        } else {
          renderable.push(meshData);
        }
      }
    }

    // Also while the pipeline probe is pending: the probe resolves when it resolves, and a mesh routed before it
    // must land in the bucket it would have joined after it (requantizeEarlyBatches rebuilds those buckets).
    if (this.quantizedBatchesEnabled || this.quantizedBatchesPending) markOffLattice(renderable, (mesh) => {
      const base = this.bucketBaseKey(mesh), joining = this.buckets.get(this.activeBucketKey.get(base) ?? base);
      const frame = joining?.frameOrigin ?? joining?.batchedMesh?.origin ?? this.bucketFrame(mesh, topology);
      return frame && { base, frame };
    }, this.offLattice);
    // Route each mesh into a size-aware bucket for its color (and, with
    // spatial chunking on, its grid cell)
    for (const meshData of renderable) {
      const baseKey = this.bucketBaseKey(meshData);
      const bucketKey = this.resolveActiveBucket(baseKey, meshData, topology);
      const resolvedBucket = this.buckets.get(bucketKey);
      if (resolvedBucket) this.meshDataBucket.set(meshData, resolvedBucket);

      if (retainStreamingGeometry || !isStreaming) {
        // Accumulate mesh data in the bucket when we need later rebatching or
        // CPU-side lookups. Huge-file mode intentionally skips this to keep JS
        // memory bounded while fragments render directly from GPU batches.
        let bucket = this.buckets.get(bucketKey);
        if (!bucket) {
          bucket = { key: bucketKey, meshData: [], batchedMesh: null, vertexBytes: 0 };
          this.buckets.set(bucketKey, bucket);
        } else if (isStreaming) this.fragmentPieces.recordBuilt(bucket); // its batch draws on without this mesh (#9270)
        bucket.meshData.push(meshData);

        // Track reverse mapping for O(1) bucket lookup in updateMeshColors
        this.meshDataBucket.set(meshData, bucket);

        // Also store individual mesh data for visibility filtering
        this.addMeshData(meshData);

        // Non-streaming rebuilds now; streamed buckets wait for finalize.
        if (isStreaming) {
          this.compact?.noteBucketWrite(meshData, baseKey);
          this.streamedBucketKeys.add(bucketKey);
        }
        else this.pendingBatchKeys.add(bucketKey);
      }
    }

    if (isStreaming) {
      // STREAMING: Create small fragment batches from ONLY the new meshes.
      // Avoids the O(N²) cost of re-merging all accumulated data every batch.
      // finalizeStreaming() destroys fragments and merges the streamed buckets.
      // `renderable` excludes textured meshes (drawn via the textured pipeline).
      // Past the fragment budget a retained mesh only joins its bucket and is
      // first drawn by finalize; ephemeral mode keeps no bucket, so it always draws.
      if (!retainStreamingGeometry || this.streamingFragmentIndexBudget > 0) {
        this.createStreamingFragments(renderable, device, pipeline);
        for (const mesh of renderable) this.streamingFragmentIndexBudget -= mesh.indices.length;
      }
      if (!retainStreamingGeometry) { unionEntityWorldBounds(this.boundingBoxes, meshDataArray); this.modelTranslations.unionReleasedEntityBounds(meshDataArray); } // after its fragments: a throw leaves no bounds
      if (!sourceCounted) { this.triangleCounts.noteSources(meshDataArray); this.geometryChanges.changed(); }
      return;
    }

    // NON-STREAMING: Rebuild full batches immediately
    this.rebuildPendingBatches(device, pipeline);
    if (!sourceCounted) { this.triangleCounts.noteSources(meshDataArray); this.geometryChanges.changed(); }
  }

  /** Rebuild pending buckets after streaming or a geometry mutation. */
  rebuildPendingBatches(device: GPUDevice, pipeline: RenderPipeline): void {
    if (this.pendingBatchKeys.size > 0) this.rebuildAndPublishBatches(device, pipeline);
  }

  /** Rebuild what is pending (possibly nothing), then publish every bucket's batch (#9154). */
  rebuildAndPublishBatches(device: GPUDevice, pipeline: RenderPipeline): void {
    rebuildSceneBatches({ pendingKeys: this.pendingBatchKeys, buckets: this.buckets, // clears pendingKeys
      create: (meshes, color, target, renderPipeline, key) => this.createBatchedMesh(meshes, color, target, renderPipeline, key),
      dropPartial: batch => this.dropPartialCacheForBatch(batch),
    }, device, pipeline);
    this.batchedMeshes = [...this.buckets.values()].flatMap(bucket => bucket.batchedMesh ? [bucket.batchedMesh] : []);
    forgetEmptyModelFrames(this.buckets, this.sharedFrameOrigins, this.compact?.pagedModels());
  }

  /**
   * Remove every mesh registered for `expressId` from the scene.
   * Affected buckets are marked for rebuild on the next call to
   * `rebuildPendingBatches`, so the GPU drops them on the next
   * frame. Returns `true` when at least one mesh was removed.
   *
   * Used by the viewer's authoring actions (split, delete) to
   * make tombstoned IFC entities disappear from the rendered
   * scene — the previous v1 workaround was to hide them via
   * `hiddenIds`, but that left the mesh in GPU memory and inside
   * raycast bounds. This is the proper removal path.
   *
   * Notes:
   *   - For color-merged meshes (`entityIds` naming other entities,
   *     `hostsOtherEntities`) a single MeshData hosts many entities. We do NOT
   *     drop the whole mesh in that case — that would also remove
   *     the other entities — but we DO clear the bbox + meshDataMap
   *     for the requested expressId, so picking and selection stop
   *     finding the removed entity. Re-rendering the merged mesh
   *     unchanged is the right behaviour because color-merged
   *     batches are an optimisation: the geometry is still real;
   *     the IFC tombstone just means we ignore it for queries.
   */
  removeMeshesForEntity(expressId: number): boolean {
    return removeMeshesForEntityIn(this, Scene.bridge, expressId);
  }

  private removeInstancedEntity(expressId: number): boolean {
    return removeInstancedEntityIn(this, Scene.bridge, expressId);
  }

  /**
   * Bulk variant of `removeMeshesForEntity`. Avoids re-marking the
   * same bucket key once per entity in the common "split N walls"
   * batch. Returns the number of entities that had at least one
   * dedicated mesh removed.
   */
  removeMeshesForEntities(expressIds: Iterable<number>): number {
    return removeMeshesForEntitiesIn(this, expressIds);
  }

  /**
   * Translate every mesh for `expressId` by `delta` in renderer
   * world frame (Y-up). Modifies `positions` in place and marks
   * the affected bucket(s) for re-batch on the next call to
   * `rebuildPendingBatches`.
   *
   * Bounding boxes are cleared for the entity so the next bounds
   * query recomputes from the new positions; raycast bounds will
   * therefore lag by exactly one query, which is acceptable for
   * the drag-end → fresh-pick interaction the gizmo drives.
   *
   * Returns `true` when at least one mesh was modified. Used by
   * the viewer's `translateEntity` action to keep the rendered
   * mesh in sync with the IFC coords mutation.
   *
   * Color-merged meshes (shared by many entities via per-vertex
   * `entityIds`) cannot be translated for a single entity without
   * walking the entityIds array vertex by vertex; this helper
   * skips them and returns `false` so the caller can fall back
   * to a full reload if needed.
   */
  translateMeshesForEntity(expressId: number, delta: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean {
    return translateMeshesForEntityIn(this, Scene.bridge, expressId, delta, beforeWrite);
  }

  /**
   * Translate every GPU-instanced occurrence of `expressId` by `delta` in the
   * renderer world frame. Instanced occurrences live in the per-template instance
   * buffers (NOT meshDataMap), so the flat translate path can't reach them — this
   * is what keeps repeated geometry (e.g. windows / mullions emitted via
   * IfcMappedItem) lifting with its storey in Exploded mode (#1289).
   *
   * Mutates BOTH halves so every consumer stays consistent:
   *   - the CPU instance record (so getInstancedMeshDataPieces / bounds / raycast
   *     / measure / section / export see the new position), and
   *   - the GPU instance buffer (so the occurrence renders at the new position).
   * The cached world AABB is shifted by the same delta — every occurrence of the
   * entity moves identically, so a recompute is unnecessary.
   *
   * Returns `true` when at least one occurrence moved. No-op (returns false) for
   * a non-instanced id or a zero delta.
   */
  translateInstancedEntity(expressId: number, delta: [number, number, number]): boolean {
    return translateInstancedEntityIn(this, expressId, delta);
  }

  protected recomputeInstancedBounds(expressId: number): void {
    recomputeInstancedBoundsIn(this, expressId);
  }

  /** Drop the per-entity selection-highlight meshes for `expressId` (frozen
   *  copies in `this.meshes`) + free their GPU buffers, so the highlight is
   *  rebuilt from the entity's current geometry on the next render. Used after a
   *  translate or removal, which mutate the underlying geometry but don't touch
   *  these standalone highlight meshes. A pooled merge holding the entity (#9835)
   *  is a frozen copy of it too, so it goes whole and is rebuilt the same way. */
  evictHighlightMeshes(expressId: number, hydratedOnly = false): void {
    evictHighlightMeshesIn(this, expressId, hydratedOnly);
  }

  /** Absolute workspace translation, renderer Y-up metres (#4226). */
  getModelTranslation(modelIndex: number) { return this.modelTranslations.get(modelIndex); }
  setModelTranslation(modelIndex: number, translation: readonly [number, number, number]): boolean {
    return setModelTranslationIn(this, Scene.bridge, modelIndex, translation);
  }

  /** Absolute workspace yaw, renderer Y-up radians about the render-frame
   *  pivot `(pivot[0], *, pivot[2])` — the GPU-instanced half of a whole-model
   *  rotation (#4890); `angle === 0` clears it. Flat/authored/batched geometry
   *  is rotated by the viewer's bake, not here. */
  getModelRotation(modelIndex: number): ModelYaw | null { return this.modelTranslations.getYaw(modelIndex); }
  setModelRotation(modelIndex: number, angle: number, pivot: readonly [number, number, number]): boolean {
    return setModelRotationIn(this, Scene.bridge, modelIndex, angle, pivot);
  }

  /** Bulk variant of `translateMeshesForEntity`. */
  translateMeshesForEntities(updates: Map<number, [number, number, number]>, beforeWrite?: (mesh: MeshData) => void): number {
    return translateMeshesForEntitiesIn(this, updates, beforeWrite);
  }

  /**
   * Rotate every flat mesh for `expressId` by `angleRad` about the renderer
   * vertical (+Y) axis through `pivot` (renderer world, Y-up). This is the Y-up
   * image of an IFC yaw about the storey-up Z axis. Modifies `positions` and
   * `normals` in place and marks the affected bucket(s) for re-batch.
   *
   * Positions may live in a per-element local frame (`MeshData.origin`, world =
   * origin + position), so the pivot is folded into each mesh's local frame
   * before rotating; normals are direction vectors and rotate as-is.
   *
   * Same colour-merge caveat as `translateFlatMeshesForEntity` (skips meshes
   * whose vertices belong to more than this entity). GPU-instanced occurrences
   * are not rotated (the collab edit path only rotates flat/authored meshes).
   * Returns true when a mesh was modified.
   */
  rotateMeshesForEntity(expressId: number, angleRad: number, pivot: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean {
    return rotateMeshesForEntityIn(this, Scene.bridge, expressId, angleRad, pivot, beforeWrite);
  }

  /** Bulk variant of `rotateMeshesForEntity`. */
  rotateMeshesForEntities(updates: Map<number, { angle: number; pivot: [number, number, number] }>, beforeWrite?: (mesh: MeshData) => void): number {
    return rotateMeshesForEntitiesIn(this, updates, beforeWrite);
  }

  // Each helper accepts only its own narrow view of these private Scene operations.
  private static readonly bridge:
    SceneEntityRemovalBridge & SceneEntityTransformBridge & SceneReleaseAndColorsBridge
    & ScenePartialAndOverridesBridge & SceneClearFlatBridge = {
    tombstonedTemplates: (s) => s.tombstonedTemplates,
    onGeometryChanged: (s) => { s.geometryChanges.changed(); },
    markBucketDirty: (s, key) => { s.markBucketDirty(key); },
    bumpInstancedEntityRevision: (s) => { s.instancedEntityRevision++; },
    removeGpuEntity: (s, expressId) => s.removeGpuEntity(expressId),
    bumpTemplateSelectedCount: (s, expressId, delta) => { s.bumpTemplateSelectedCount(expressId, delta); },
    gpuBatches: (s) => s.gpuBatches,
    setStreamingFragmentIndexBudget: (s, value) => { s.streamingFragmentIndexBudget = value; },
    freeCodec: (s) => { freeSceneCodec(s); },
    setCodecDevice: (s, device) => { sceneCodecDevices.set(s, device); },
    sharedFrame: (s, modelIndex, meshes) => s.sharedFrame(modelIndex, meshes),
    partialBatchCache: (s) => s.partialBatchCache,
    partialBatchCacheKeys: (s) => s.partialBatchCacheKeys,
    partialBatchCacheVersions: (s) => s.partialBatchCacheVersions,
    bumpColorOverrideGeneration: (s) => { s.colorOverrideGeneration++; },
    entityColorTable: (s) => s.entityColorTable,
    externalGpuBytesProvider: (s) => s.externalGpuBytesProvider,
    resetStreamingFragmentIndexBudget: (s) => { s.streamingFragmentIndexBudget = Number.POSITIVE_INFINITY; },
    removeInstancedEntity: (s, id) => s.removeInstancedEntity(id),
    recomputeInstancedBounds: (s, id) => { s.recomputeInstancedBounds(id); },
  };

  // ─── Mesh command queue ──────────────────────────────────────────────

  /**
   * Queue meshes for deferred GPU upload.
   * Instant (no GPU work) — safe to call from React effects.
   * The animation loop calls flushPending() each frame to drain the queue.
   */
  queueMeshes(meshes: MeshData[]): void {
    queueMeshesInScene(this, Scene.queueAndBoundsBridge, meshes);
  }

  private static readonly queueAndBoundsBridge: SceneQueueAndBoundsBridge = {
    markGeometryChanged: (s) => { s.geometryChanges.changed(); },
    splitMeshDataForBufferLimit: (s, meshDataArray, maxBufferSize) => s.splitMeshDataForBufferLimit(meshDataArray, maxBufferSize),
    sharedFrame: (s, modelIndex, meshes) => s.sharedFrame(modelIndex, meshes),
    gpuBatches: (s) => s.gpuBatches,
    maxIndicesPerAppend: () => Scene.STREAMING_FRAGMENT_MAX_INDICES,
  };

  /** True if the mesh queue has pending work. */
  hasQueuedMeshes(): boolean {
    return this.compact?.hasQueued === true || this.meshQueueReadIndex < this.meshQueue.length;
  }

  /** True while GPU fragments or retained streamed buckets await finalization.
   * Recovery retires old-device fragments without retiring their CPU owner. */
  hasStreamingFragments(): boolean {
    return this.streamingFragments.length > 0 || this.streamedBucketKeys.size > 0 || this.compact?.unsettled === true; // pages are trimmed at finalize
  }

  /** True while a finalize rebuild (sync or time-sliced) is mid-flight —
   *  the fragment list is already cleared then, so settle-sensitive callers
   *  must check BOTH this and hasStreamingFragments(). */
  isFinalizeInProgress(): boolean {
    return this.finalizeInProgress;
  }

  /** True when streaming runs in ephemeral mode (huge files) — fragments render
   *  directly from GPU and geometry is NOT retained for re-batch, so callers
   *  must NOT finalize (there's nothing to rebuild the batches from). */
  isEphemeralStreaming(): boolean {
    return this.ephemeralStreamingMode;
  }

  setEphemeralStreamingMode(enabled: boolean): void {
    if (enabled) this.compact?.demote(); // an ephemeral scene keeps no geometry to fall back on
    this.ephemeralStreamingMode = enabled;
  }

  /**
   * Stop the current stream's transient fragment pass once `maxIndices` have
   * been drawn. A first-paint target, not a hard limit: the append that crosses
   * it still draws whole, so the overshoot is at most one append.
   * Every streamed mesh is merged and uploaded twice: once as a throwaway
   * fragment so it shows while streaming, then again by finalize. A load that
   * holds its whole geometry up front (a cache hit) needs fragments only for
   * first paint; the rest appears at the finalize swap, uploaded once.
   * Finalize, ending an ephemeral stream and clear() restore the default (no limit).
   */
  limitStreamingFragments(maxIndices: number): void {
    this.streamingFragmentIndexBudget = maxIndices;
  }

  /**
   * Drain the mesh queue with a per-frame time budget.
   * Processes queued meshes through appendToBatches in streaming mode
   * (creates lightweight fragment batches for immediate rendering).
   *
   * @param budgetMs Time slice per call. The 12 ms default keeps the main
   *   thread returning to the worker-message pump while geometry streams; a
   *   host with nothing else to serve may drain faster (#6436).
   * @param trace The streaming load's trace (#6979): a call that uploaded
   *   anything records one `scene.flushPending` span.
   * @param deterministicUploads Benchmark-only per-mesh fragments with count
   *   and index-volume bounds. These totals describe a different timing workload.
   * @returns true if any meshes were processed (caller should render)
   */
  flushPending(device: GPUDevice, pipeline: RenderPipeline, budgetMs = 12, trace?: LoadTrace, deterministicUploads = false): boolean {
    return flushPendingInScene(this, Scene.queueAndBoundsBridge, device, pipeline, budgetMs, trace, deterministicUploads);
  }

  /**
   * Create lightweight fragment batches from a single streaming batch.
   * Fragments are grouped by color and added to batchedMeshes for immediate
   * rendering, but tracked separately for cleanup in finalizeStreaming().
   */
  private createStreamingFragments(meshDataArray: MeshData[], device: GPUDevice, pipeline: RenderPipeline): void {
    createStreamingFragmentsInScene(this, Scene.queueAndBoundsBridge, meshDataArray, device, pipeline);
  }

  splitMeshForStreaming(meshData: MeshData): MeshData[] {
    return splitMeshForStreaming(meshData, Scene.STREAMING_FRAGMENT_MAX_INDICES,
      Scene.STREAMING_FRAGMENT_MAX_VERTEX_BYTES);
  }

  /**
   * Finalize streaming: destroy the temporary fragment batches and merge the
   * meshes streamed since the last finalize into proper batches.
   * Call this when streaming completes instead of rebuildPendingBatches().
   *
   * Only the buckets that received streamed meshes are re-grouped and rebuilt
   * (plus any key already pending); every other model's batches stay as they
   * are (#5358). See `regroupStreamedBuckets` for why the streamed meshes are
   * re-grouped by their CURRENT colour.
   */
  finalizeStreaming(device: GPUDevice, pipeline: RenderPipeline): void {
    this.compact?.settle(device, pipeline); if (!this.snapshots.hydrating && this.compact && !this.compact.unsettled && (this.compact.took || this.compact.size > 0)) this.snapshots.clearAdoptedCompactBatches();
    this.instancePool.trim();
    if (!this.hasStreamingFragments()) { freeSceneCodec(this, device); return; }
    const release = claimFinalize(this);
    try {
      finalizeStreamingInner(this, device, pipeline);
    } finally {
      release();
      this.streamingFragmentIndexBudget = Number.POSITIVE_INFINITY;
      this.streamWork.endFinalize(); freeSceneCodec(this, device);
    }
  }

  /**
   * Time-sliced version of finalizeStreaming.
   * Rebuilds the streamed buckets' batches in small chunks, yielding to the
   * event loop between chunks so orbit/pan stays responsive. The fragments
   * keep rendering until the rebuilt batches are swapped in.
   *
   * @param device  GPU device
   * @param pipeline  Render pipeline
   * @param budgetMs  Max milliseconds per chunk (default 8 — half a 60fps frame)
   * @param trace  The load's trace (#6979): `scene.finalize` from this call
   *   until the promise settles, with `scene.finalize.regroup` under it
   * @returns Promise that resolves when all batches are rebuilt
   */
  finalizeStreamingAsync(
    device: GPUDevice,
    pipeline: RenderPipeline,
    budgetMs: number = 8,
    trace?: LoadTrace,
  ): Promise<void> {
    return finalizeStreamingAsyncIn(this, device, pipeline, () => freeSceneCodec(this, device), budgetMs, trace);
  }

  finishEphemeralStreaming(): void {
    finishEphemeralStreamingInScene(this, Scene.bridge);
  }

  /**
   * Release JS-side mesh geometry data (positions, normals, indices) after
   * GPU batches have been built. This frees the ~1.9GB of typed arrays that
   * duplicate data already resident in GPU vertex/index buffers.
   *
   * After calling this method:
   *  - Bounding boxes are precomputed and cached for all entities
   *  - meshDataMap and bucket meshData arrays are cleared (typed arrays become GC-eligible)
   *  - Color updates (updateMeshColors) are no longer available
   *  - Partial batch creation is no longer available; color overrides still
   *    work through the GPU-resident per-entity table
   *  - CPU raycasting falls back to bounding-box-only (no triangle intersection)
   *  - Selection highlighting must use GPU picking instead of CPU mesh reconstruction
   *
   * Call this after finalizeStreaming() when all color updates have been applied.
   */
  releaseGeometryData(): void {
    releaseGeometryDataInScene(this);
  }

  /**
   * Whether JS geometry data has been released (GPU-resident mode).
   */
  isGeometryDataReleased(): boolean {
    return isGeometryDataReleasedInScene(this);
  }

  /**
   * Update colors for existing meshes and rebuild affected batches
   * Call this when deferred color parsing completes
   *
   * OPTIMIZATION: Uses meshDataBucket reverse-map for O(1) batch lookup
   * instead of O(N) indexOf scan per mesh. Critical for bulk IDS validation updates.
   */
  updateMeshColors(
    updates: Map<number, [number, number, number, number]>,
    device: GPUDevice,
    pipeline: RenderPipeline
  ): void {
    updateMeshColorsInScene(this, Scene.bridge, updates, device, pipeline);
  }

  /**
   * Upload `meshes` as one GPU batch. `bucketKey` marks it as that bucket's live batch.
   * Without it the batch is derived, and its `colorKey` is `ownerKey` (the bucket a
   * streaming fragment's pieces live in, with model/cell/id-page/`#N`) or else the bare
   * colour key (overlay / partial batches).
   * @param quantization - Overrides the bucket policy for derived batches that inherit their source (#4832).
   */
  createBatchedMesh(
    meshes: MeshData[], color: [number, number, number, number],
    device: GPUDevice, pipeline: RenderPipeline, bucketKey?: string,
    quantization?: BatchQuantization, frameOrigin?: [number, number, number], ownerKey?: string,
  ): BatchedMesh {
    return createBatchedMeshInScene(this, Scene.bridge, meshes, color, device, pipeline, bucketKey, quantization, frameOrigin, ownerKey);
  }

  /**
   * Whether this batch's entities can be drawn as separate sub-batches right
   * now — the precondition for splitting a batch by per-entity X-Ray alpha
   * (#4129) or by override promotion (#677, #9220).
   *
   * A batch is indivisible when:
   * - its CPU geometry was released (GPU-resident mode) — nothing to re-merge;
   * - a snapshot is hydrating: the partial builder has no pieces yet and hands
   *   back the bucket's whole batch for every slot, so each subset would draw it;
   * - it is neither the live batch of a warm bucket nor a batch with a piece
   *   record (a fragment, or a replaced batch drawing until the finalize swap).
   *   A cold bucket has had its `meshData` dropped, and a sub-batch or ephemeral
   *   fragment has no piece list, so a subset would silently come back empty;
   * - it holds a colour-merged piece (a recorded batch: among its own, #9270),
   *   where many entities share ONE MeshData tagged per vertex. Such a piece is
   *   registered under every contained id, so it would land whole in more than
   *   one subset — the same geometry drawn twice, at two different alphas.
   *
   * A recorded batch cuts its subsets from its own pieces only (#9081, #9270), so
   * each piece of a mesh split across batches is drawn once, by the batch holding it (#9254).
   *
   * The caller must fall back to drawing the batch whole when this is false.
   */
  canPartitionBatch(batch: BatchedMesh): boolean {
    return canPartitionBatchInScene(this, batch);
  }

  /**
   * Get or create a partial batch for a subset of visible elements from a batch
   *
   * PERFORMANCE FIX: Instead of creating 10,000+ individual meshes for partially visible batches,
   * this creates a single sub-batch containing only the visible elements.
   * The sub-batch is cached and reused until visibility changes.
   *
   * @param colorKey - The color key of the original batch (unique per bucket, used as cache key)
   * @param visibleIds - Set of visible expressIds from this batch
   * @param device - GPU device for buffer creation
   * @param pipeline - Rendering pipeline
   * @returns BatchedMesh containing only visible elements, or undefined if no visible elements
   */
  getOrCreatePartialBatch(
    sourceBatchKey: string,
    colorKey: string,
    visibleIds: Set<number>,
    device: GPUDevice,
    pipeline: RenderPipeline,
    visibilityEpoch?: number
  ): BatchedMesh | undefined {
    return getOrCreatePartialBatchInScene(this, Scene.bridge, sourceBatchKey, colorKey, visibleIds, device, pipeline, visibilityEpoch);
  }

  // Finished-scene snapshot (scene-snapshot-lifecycle.ts).
  sceneSnapshotPolicy(): string { return this.snapshots.policy(); }
  isSceneSnapshotHydrating(): boolean { return this.snapshots.hydrating; }
  compactSnapshotSource() { return this.compact?.snapshotSource() ?? null; }
  commitDirectSnapshot(adoption: object, modelIndex?: number): boolean { const ok = this.snapshots.commitDirect(adoption, modelIndex); if (ok) this.bumpPickGeometryRevision(); return ok; }
  hasDirectSnapshot(): boolean { return this.snapshots.hasDirect; }
  setDirectSnapshotHidden(hidden: boolean): boolean { const changed = this.snapshots.setDirectHidden(hidden); if (changed) { this.instancedVisibilityDirty = true; this.bumpPickGeometryRevision(); } return changed; }
  clearDirectSnapshot(): void { if (this.snapshots.clearDirect(true)) { this.instancedVisibilityDirty = true; this.bumpPickGeometryRevision(); } }
  captureNextFinalize(onCaptured: SceneCaptureCallback, onDropped?: (reason: SceneCaptureDrop) => void): void { this.snapshots.captureNextFinalize(onCaptured, onDropped); }
  adoptSceneSnapshot(snapshot: SceneSnapshot, device: GPUDevice, pipeline: RenderPipeline): object | null { return this.snapshots.adopt(snapshot, device, pipeline); }
  hydrateSceneSnapshot(adoption: object, meshes: readonly MeshData[]): boolean { if (!this.snapshots.hydrate(adoption, meshes)) return false; this.triangleCounts.noteSources(meshes); this.geometryChanges.changed(); return true; }
  abandonSceneSnapshot(adoption: object): void { this.snapshots.abandon(adoption); }

  // ─── Colour overrides (#6076) ────────────────────────────────────────
  // Overrides live in a per-entity colour table the base pass reads
  // (entity-color-table.ts). Batches are never modified or copied, and a mesh
  // streamed in later is painted by the ids it already carries.

  /**
   * Set colour overrides for lens / chart / IDS / compare / 4D colouring:
   * rewrites the entity colour table (one `writeBuffer`) and the instanced
   * occurrence records. No batch is built, rebuilt or destroyed. `pipeline`
   * stays in the signature because `SceneContents` publishes it.
   */
  setColorOverrides(
    overrides: Map<number, [number, number, number, number]>,
    device: GPUDevice,
    _pipeline: RenderPipeline
  ): void {
    setColorOverridesInScene(this, Scene.bridge, overrides, device);
  }

  /** Clear all color overrides — instant, no batch rebuild needed. */
  clearColorOverrides(): void {
    clearColorOverridesInScene(this, Scene.bridge);
  }

  /** Monotonic counter that changes whenever the colour-override set changes.
   *  The render loop folds it into the partial sub-batch cache epoch so the
   *  per-frame fast path stays correct across override changes. */
  getColorOverrideGeneration(): number {
    return this.colorOverrideGeneration;
  }

  /** The per-entity colour table the renderer binds at group(1) (#6076). */
  getEntityColorTable(): EntityColorTable {
    return this.entityColorTable;
  }

  /**
   * Get the active expressId → RGBA override map, or null if none.
   *
   * Used by the renderer to promote overridden meshes/batches to the opaque
   * pipeline (overlay-routing.ts): the table paints only depth-writing opaque
   * draws, so an override on an entity that defaults to the transparent
   * pipeline (IfcSpace, IfcOpeningElement, glass, …) is promoted to be seen.
   *
   * Returns a `ReadonlyMap` view: the renderer holds the only writeable
   * reference (via `setColorOverrides`) so routing decisions stay in sync
   * with the colour table written from the same data.
   */
  getColorOverrides(): ReadonlyMap<number, readonly [number, number, number, number]> | null {
    return this.colorOverrides;
  }

  /** Drop the colour table's GPU buffer (device-loss recovery host); `setColorOverrides` re-uploads it. */
  releaseColorOverrideGpu(): void { this.entityColorTable.releaseGpu(); }
  setExternalGpuBytesProvider(fn: (() => number) | null): void { this.externalGpuBytesProvider = fn; }
  /**
   * GPU bytes currently held by the scene's mesh collections (issue #1682
   * observability). Sums actual `GPUBuffer.size` values across colour batches
   * (streaming fragments are members of `batchedMeshes`, so they are counted
   * exactly once), cached partial sub-batches, hydrated individual meshes,
   * textured meshes (plus a 4 B/texel texture estimate) and instanced
   * templates. Instanced templates are counted even while hidden in the Types
   * view: hiding does not free their buffers. O(collections) walk with no GPU
   * calls, intended for on-demand telemetry, not per-frame use.
   */
  getResidentGpuBytes(): ResidentGpuBytes {
    return getResidentGpuBytesInScene(this, Scene.bridge);
  }

  /**
   * Build a textured mesh (#961): interleave position+normal+entityId+uv into one
   * vertex buffer, upload the decoded RGBA8 texture, create a sampler honouring
   * the IFC RepeatS/RepeatT wrap, and wire a bindGroup (uniform+texture+sampler).
   * The per-frame uniform (viewProj/section/flags + colour tint) is written by
   * the renderer each frame, mirroring how colour batches are driven.
   */
  /** True when the mesh can render through the textured pipeline: UVs plus
   *  either a Rust-decoded image (#961) or a viewer-resolved ImageBitmap for
   *  an external `IfcImageTexture` reference (#1781). A `textureRef` whose
   *  image was NOT resolved (missing zip sibling) renders as ordinary
   *  flat-colour geometry instead. */
  private static hasRenderableTexture(meshData: MeshData): boolean {
    return isRenderableTexturedMesh(meshData);
  }

  createTexturedMesh(meshData: MeshData, device: GPUDevice, pipeline: RenderPipeline): void {
    uploadTexturedMesh(
      {
        rgbaTexturePool: this.rgbaTexturePool,
        sharedTextures: this.sharedTextures,
        modelTranslations: this.modelTranslations,
        texturedMeshes: this.texturedMeshes,
        texturedSources: this.texturedSources,
        onUploadStarted: (uploadDevice) => { this.texturedDevice = uploadDevice; }, // reused when translating meshes
        onGeometryChanged: () => this.bumpPickGeometryRevision(),
      },
      meshData,
      device,
      pipeline,
    );
  }

  releaseTexturedMeshTexture(tm: Pick<TexturedMesh, 'texture' | 'sharedTextureKey'>): void {
    releaseTexturedGpuTexture(
      { rgbaTexturePool: this.rgbaTexturePool, sharedTextures: this.sharedTextures },
      tm,
    );
  }
  resetReleasedForRebuild(): void { this.destroyAllInstancedTemplates(); this.gpuBatches.clear(); this.clearFlatGeometry(); this.setEphemeralStreamingMode(false); } // released device recovery (#10264): no flat, instanced, or GPU-tessellated piece, placements kept
  clear(): void {
    this.clearEpoch++; this.deferredInstancedCpuReleaseEpoch = null; this.modelTranslations.clear(); this.releasedMembership?.forget(this); // new content; clearFlatGeometry() moves replayEpoch
    this.destroyAllInstancedTemplates(); this.gpuBatches.clear(); // templates & GPU batches own their buffers
    this.clearFlatGeometry(); freeSceneCodec(this);
  }

  /**
   * Clear flat/batched geometry, textures, overlays and streaming/residency
   * state while preserving GPU-instanced templates (#2073). Reshapes use this
   * instead of clear(), then removeInstancedTemplatesForModel for departed
   * models: surviving shards are not uploaded again after their initial drain.
   * Drop retained flat bounds and rebuild boxes from surviving instances so
   * picking and sections cannot see a removed flat contribution (#4226).
   */
  clearFlatGeometry(): void {
    clearFlatGeometryIn(this, Scene.bridge);
  }

  /** Reconcile an ordinary source-geometry rebuild; exact surviving appearance
   * owners keep their original-instance history. Full reset remains separate. */
  clearFlatGeometryForRebuild(geometry: readonly MeshData[], models: ReadonlySet<number>, sourceGeometry = geometry): void {
    clearFlatGeometryForRebuildIn(this, Scene.bridge, geometry, models, sourceGeometry);
  }

  /** Calculate bounding box from actual mesh vertex data (and opt-in GPU batches). */
  getBounds(): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null {
    return getSceneBounds(this, Scene.queueAndBoundsBridge);
  }

  /** Get all expressIds that have mesh data (cached bounding boxes after geometry release). */
  getAllMeshDataExpressIds(): number[] {
    return getAllMeshDataExpressIdsInScene(this, Scene.queueAndBoundsBridge);
  }

  /** Get or compute world-space bounding box for an entity (unioned with GPU-tessellated bounds). */
  getEntityBoundingBox(expressId: number): BoundingBox | null {
    return getEntityBoundingBoxInScene(this, Scene.queueAndBoundsBridge, expressId);
  }

  /**
   * Local (pre-placement, object-space) AABB for an entity (issue #1474) — the
   * element's true, un-rotated extent, unlike {@link getEntityBoundingBox}'s
   * world-space (axis-aligned-to-world) box. Y-up metres, same frame as
   * `positions`. O(1): no vertex scan, reads `MeshData.localBounds` captured
   * by the geometry pipeline.
   *
   * Unions `localBounds` across all of the entity's mesh pieces — safe with
   * no reconciliation, since every piece of one element is already expressed
   * in the same local frame (see `MeshData.localBounds` docs). For a
   * GPU-instanced entity, unions the local box of every occurrence's
   * template — one `expressId` can hold multiple occurrence records backed
   * by DIFFERENT templates (e.g. a mapped-item assembly whose sub-items
   * split across materials), not just repeats of one template, mirroring the
   * flat-path union above.
   *
   * Returns `null` for a container/assembly with no mesh (e.g.
   * `IfcElementAssembly`), or when not captured (older cached geometry).
   */
  getEntityLocalBounds(expressId: number): { min: [number, number, number]; max: [number, number, number] } | null {
    return computeEntityLocalBounds(
      this.meshDataMap.get(expressId),
      this.instancedEntityMap.get(expressId),
      this.instancedTemplateCpu,
    );
  }

  /**
   * The resolved local→world placement transform for an entity (issue
   * #1474): row-major 4×4 (16 numbers), Y-up metres — pairs with
   * {@link getEntityLocalBounds} to reconstruct the element's true oriented
   * world box (an OBB), unlike {@link getEntityBoundingBox}'s pre-unioned
   * world-axis-aligned box.
   *
   * A flat entity's mesh pieces all share one placement (one
   * `IfcLocalPlacement` per element) — returns the first piece that carries
   * one. For a GPU-instanced entity, reads the FIRST occurrence record's
   * transform (from the packed instance buffer, column-major, transposed
   * here so the public contract is row-major regardless of path).
   *
   * KNOWN LIMITATION: unlike {@link getEntityLocalBounds} (safe to union),
   * a transform can't be meaningfully aggregated across multiple occurrence
   * records — an entity whose shape is internally composed of several
   * independently-placed mapped sub-items (e.g. a railing with repeated
   * baluster geometry) has genuinely DIFFERENT per-occurrence transforms
   * under one `expressId`. This returns one representative transform, not
   * necessarily the "whole entity's" placement, for such cases.
   *
   * Returns `null` for a container/assembly with no mesh, or when not
   * captured (older cached geometry, or the instancing template was released).
   *
   * Returns `Float64Array`, NOT `Float32Array`: `localToWorld` carries the
   * placement's translation in the *original* (pre-RTC) coordinate frame,
   * which for a building-scale/georeferenced model can be tens of thousands
   * of metres from the origin — f32 there loses sub-millimetre precision
   * (the exact fan-collapse failure mode `MeshData.origin` exists to avoid
   * for `positions`). The flat path's source data is already f64
   * (`piece.localToWorld` round-trips from Rust's `[f64; 16]`); the
   * instanced path's source (the GPU instance buffer) is genuinely f32, so
   * widening it here is lossless but doesn't recover precision already lost
   * upstream in that path.
   */
  getEntityTransform(expressId: number): Float64Array | null {
    return computeEntityTransform(
      this.meshDataMap.get(expressId),
      this.instancedEntityMap.get(expressId),
      this.instancedTemplateCpu,
    );
  }

  /**
   * CPU raycast against all mesh data.
   * Returns expressId and modelIndex of closest hit, or null.
   * Delegates to extracted raycaster utilities.
   */
  raycast(
    rayOrigin: Vec3,
    rayDir: Vec3,
    hiddenIds?: Set<number>,
    isolatedIds?: Set<number> | null,
    clip?: PickClipState | null
  ): RaycastHit | null {
    return raycastScene(this, this.instancedVisible ? this.gpuBatches : null,
      rayOrigin, rayDir, hiddenIds, isolatedIds, clip);
  }

  /**
   * CPU rectangle selection — the rect counterpart of {@link Scene.raycast}.
   *
   * Used by the pick path when the GPU rect pass cannot see the geometry:
   * either JS geometry data was released, or hydrating an individual mesh per
   * visible piece would blow the pick-mesh budget. Without it, rectangle
   * select silently returned nothing on batched models (#1904).
   *
   * Bounding-box granularity, the same fidelity the released-geometry raycast
   * path has. Unlike that path it runs no depth test at all, so an entity fully
   * hidden behind another is still selected. Instanced-only occurrences are
   * covered: their world AABBs are registered in `boundingBoxes` when the
   * instanced shard is built.
   */
  selectRect(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    viewportWidth: number,
    viewportHeight: number,
    viewProj: Float32Array,
    hiddenIds?: Set<number>,
    isolatedIds?: Set<number> | null,
    clip?: PickClipState | null,
    rte?: RectangleRteFrame | null,
  ): Set<number> {
    return selectSceneRect(this, this.instancedVisible ? this.gpuBatches : null,
      x0, y0, x1, y1, viewportWidth, viewportHeight, viewProj, hiddenIds, isolatedIds, clip, rte);
  }
}
