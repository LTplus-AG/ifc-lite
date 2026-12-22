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
import type { CompactSceneStats, SceneCompact } from './scene-compact.js';
import { createCompactPages } from './compact-page-deps.js';
import { materializeCompactMeshes } from '@ifc-lite/geometry/compact';
import type { SceneCaptureCallback, SceneCaptureDrop, SceneSnapshot } from './scene-snapshot.js';
import { createSceneAppearancePreview, rebindSceneAppearanceAccess, type SceneAppearanceAccess } from './scene-appearance-preview.js';
import { AppearanceBuckets } from './scene-appearance-buckets.js';
import { prepareSceneAuthoredOwner } from './scene-authored-owner.js';
import { findTexturedDrawable, type TexturedMesh } from './textured-drawable.js';
export type { TexturedMesh } from './textured-drawable.js';
import { computeEntityLocalBounds, computeEntityTransform } from './scene-entity-bounds.js';
import { hasRenderableTexture as isRenderableTexturedMesh, releaseTexturedMeshTexture as releaseTexturedGpuTexture, uploadTexturedMesh } from './scene-textured-upload.js';
import { splitMeshForStreaming } from './scene-stream-split.js';
import { visitSceneCpuGeometry, type CpuGeometryVisitor } from './cpu-geometry-visit.js';
import type { Mesh, BatchedMesh, Vec3, PickClipState } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';
import type { IndividualMeshFrame } from './individual-mesh-upload.js';
import { BATCH_CONSTANTS } from './constants.js';
import type { BoundingBox, RaycastHit } from './scene-raycaster.js';
import type { RectangleRteFrame } from './scene-rect-select.js';
import { raycastScene, selectSceneRect } from './scene-selection.js';
import { splitMeshDataForBufferLimit, destroyGpuResources, topologySafeBatchOrigin } from './scene-geometry.js';
import { MODEL_FRAME, meshesNearFrame, TopologyMemo } from './scene-precision.js';
import { drawableOrigin, filterRefusedMeshes } from './renderable-coordinates.js';
import {
  addMeshDataToScene, disposeHydratedMeshesExceptInScene, forEachFlatMeshDataInScene, forEachMeshDataInScene,
  getMeshDataFromScene, getMeshDataPiecesFromScene, hasMeshDataInMap, iterateFlatMeshDataInMap,
  iterateMeshDataInScene, removeMeshesWhereInScene, visibleMeshDataEntitiesExceedInMap,
  type SceneMeshDataRegistryBridge,
} from './scene-meshdata-registry.js';
import { LATTICE_KEY_SUFFIX, markOffLattice, resolvePrecisionBucket } from './scene-bucket-routing.js';
import type { ResidentGpuBytes } from './render-stats.js';
import {
  drainColdTierIn,
  enforceGpuBudgetIn,
  enforceHostBudgetIn,
  processResidencyRestoresIn,
  setColdGeometryProviderIn,
  setGpuResidencyBudgetIn,
  setHostResidencyBudgetIn,
  type SceneResidencyBridge,
} from './scene-residency.js';
import { bucketBaseKeyFor, colorKey, type ChunkAnchorSource, type MaterialKeySource, type SpatialChunkingConfig } from './chunk-grid.js';
import { clearFlatGeometryForRebuildIn, clearFlatGeometryIn, type SceneClearFlatBridge } from './scene-clear-flat.js';
import { inheritedQuantization, type BatchQuantization } from './scene-derived-batches.js';
import { EntityColorTable, entityIdPageKey } from './entity-color-table.js';
import { residentCpuBytes, type ColdGeometryProvider } from './residency.js';
import type { ModelYaw } from './model-translation.js';
import { forgetEmptyModelFrames, rebuildSceneBatches } from './scene-batch-rebuild.js';
import { claimFinalize, finalizeStreamingAsync as finalizeStreamingAsyncIn, finalizeStreamingInner } from './scene-finalize.js';
import {
  createStreamingFragmentsInScene, flushPendingInScene, getAllMeshDataExpressIdsInScene,
  getEntityBoundingBoxInScene, getSceneBounds, queueMeshesInScene,
  type SceneQueueAndBoundsBridge,
} from './scene-queue-and-bounds.js';
import type { LoadTrace } from '@ifc-lite/load-trace';
import {
  dropAllPartialCaches as dropAllPartialCachesIn, dropPartialCacheForBatch as dropPartialCacheForBatchIn,
  retireUnusedAlphaSlots as retireUnusedAlphaSlotsIn,
} from './partial-batch-cache.js';
import { discardSceneGpuResourcesForRecovery, prepareSceneDeviceRecovery, restoreSceneGpuResourcesAfterRecovery, type SceneDeviceRecoveryPreparation } from './scene-device-recovery.js';
import {
  canPartitionBatchInScene, clearColorOverridesInScene,
  getOrCreatePartialBatchInScene, getResidentGpuBytesInScene, setColorOverridesInScene,
  type ScenePartialAndOverridesBridge,
} from './scene-partial-and-overrides.js';
import { freeSceneCodec, sceneCodecDevices } from './scene-core.js';
import { SceneInstanceLayer } from './scene-instance-layer.js';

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
export class Scene extends SceneInstanceLayer {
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

  /**
   * Add mesh to scene
   */
  addMesh(mesh: Mesh): void {
    this.modelTranslations.placeAuthoredMesh(mesh);
    this.meshes.push(mesh);
  }

  /**
   * Get all meshes
   */
  getMeshes(): Mesh[] {
    return this.meshes;
  }

  /** Draw every compact mesh from buckets again (scene-compact.ts). Returns whether any moved. */
  demoteCompact(): boolean { return this.compact?.demote() ?? false; }
  /** Compact meshes drawn from pages, those a load decoded to buckets by reason, and the pages' counters (scene-compact.ts); null before the page code loaded. */
  getCompactStats(): CompactSceneStats | null {
    return this.snapshots.mergeCompactStats(this.compact && { paged: this.compact.meshCount, decodes: { ...this.compact.decodes }, pages: { ...this.compact.stats } });
  }

  getBatchedMeshes(): BatchedMesh[] {
    const live = this.compact?.withPages(this.batchedMeshes) ?? this.batchedMeshes;
    return this.instancedVisible ? this.gpuBatches.appendTo(this.snapshots.withAdoptedCompact(live)) : this.snapshots.withAdoptedCompact(live);
  }
  addGpuTessellatedBatch(batch: BatchedMesh, entityBounds?: ReadonlyMap<number, BoundingBox>): void { if (this.gpuBatches.add(batch, () => this.nextBatchId++, entityBounds, this.modelTranslations)) this.bumpPickGeometryRevision(); }
  hasGpuTessellatedBatches(): boolean { return this.gpuBatches.hasBatches(); }
  isGpuTessellatedBatch(batch: BatchedMesh): boolean { return this.gpuBatches.contains(batch); }
  getGpuTessellatedBatches(): readonly BatchedMesh[] { return this.gpuBatches.getBatches(); }
  getGpuTessellatedEntityIds(): number[] { return this.gpuBatches.getEntityIds(); }
  getGpuTessellatedEntityBounds(expressId: number, modelIndex?: number): BoundingBox | null { return this.gpuBatches.getEntityBoundsForModel(expressId, modelIndex); }
  translateGpuTessellatedBatchEntity(batch: BatchedMesh, expressId: number, delta: readonly [number, number, number]): boolean { return this.gpuBatches.translateBatchEntity(batch, expressId, delta, this.modelTranslations); }
  removeGpuTessellatedModel(modelIndex: number): boolean { if (!this.gpuBatches.removeModel(modelIndex)) return false; this.bumpPickGeometryRevision(); return true; }
  getGpuEntityModelMatches(expressId: number, matchBox: (box: { min: readonly number[]; max: readonly number[] }) => boolean): (number | undefined)[] { return this.gpuBatches.matchingModelIndices(expressId, matchBox); }
  private removeGpuEntity(expressId: number): boolean { if (!this.gpuBatches.removeEntity(expressId, this.modelTranslations)) return false; this.bumpPickGeometryRevision(); return true; }

  /** The shared local-frame origin all batches relativize against (null until
   *  the first batch is built, unless `meshData` lies within the model frame's
   *  reach: `sharedFrame`). Per-mesh highlight/picker VBOs replicate the
   *  batch's exact f32 path against this so they render bit-coincident. */
  getSharedFrameOrigin(modelIndex = 0, meshData?: MeshData): [number, number, number] | null {
    const placed = meshData ? this.derivedMeshProvenance.placedSourceFor(meshData, this.modelTranslations) : undefined;
    const bucket = placed ? this.meshDataBucket.get(placed) : undefined;
    return bucket?.batchedMesh?.origin ?? bucket?.frameOrigin ?? this.sharedFrame(modelIndex, placed ?? meshData ? [placed ?? meshData!] : []) ?? null;
  }
  /**
   * Enable/disable spatial chunk bucketing (issue #1682 phase 2). When set,
   * colour buckets are additionally partitioned by world grid cell, making
   * batches spatially compact so per-batch frustum/contribution culling
   * fires at chunk granularity. Pure reorganization: same triangles, same
   * shared frame origin, same draw path — only the batch partition changes.
   *
   * Set BEFORE geometry loads. Existing buckets keep their keys (keys are
   * opaque downstream), so flipping mid-model only affects meshes routed
   * afterwards; the next finalize/recolour re-groups stragglers.
   */
  setSpatialChunking(config: SpatialChunkingConfig | null): void {
    if (config && !(Number.isFinite(config.cellSize) && config.cellSize > 0)) {
      console.warn('[Scene] ignoring invalid spatial chunking cellSize:', config.cellSize);
      return;
    }
    this.spatialChunking = config;
  }

  getSpatialChunking(): SpatialChunkingConfig | null {
    return this.spatialChunking;
  }
  /** Create batch buffers with COPY_SRC so draw-stream arenas can copy them; set before geometry streams in. */
  setDrawStreamArena(enabled: boolean): void { this.arenaCopySource = enabled; }

  // ─── GPU residency (issue #1682 phase 3a) ──────────────────────────────
  // The budget applies to bucket-owned colour/chunk batches (the evictable
  // set). Streaming fragments, partial sub-batches,
  // textured meshes and instanced templates are never evicted: fragments are
  // transient, the rest are small or lack a rebuild source. Enforcement
  // no-ops while geometry is released or in ephemeral streaming mode (no CPU
  // meshData to rebuild from — that is phase 3b's evict-to-disk territory).

  /** Set (or clear) the GPU residency budget in bytes. */
  setGpuResidencyBudget(bytes: number | null): void { setGpuResidencyBudgetIn(this, Scene.residencyBridge, bytes); }

  getGpuResidencyBudget(): number | null {
    return this.gpuBudgetBytes;
  }

  /** Called once at the start of every Renderer.render() — residency ages
   *  are measured in RENDERED frames, so idle scenes never age out. */
  beginResidencyFrame(): void {
    this.residencyFrame++;
  }

  /** Record that the draw loop drew this batch from its own buffers (full or
   *  LOD1) this frame. Culled, hidden or not-resident batches are not recorded. */
  recordBatchDrawn(batch: BatchedMesh): void {
    if (this.gpuBudgetBytes === null) return;
    this.lastDrawnFrame.set(batch.id, this.residencyFrame);
  }

  /** A pass drew this batch only as a partial sub-batch: its pieces stay warm, its own buffers may go (#9034, #9050). */
  recordBatchSubsetDrawn(batch: BatchedMesh, onScreen = true, slot?: string): void { this.subsetResidency.recordSubsetDrawn(batch, onScreen, slot); }
  /** Last frame's sub-batches of an evicted parent the rebuild cap left for the queue, drawn in its place (#9227). */
  subsetStandIns(batch: BatchedMesh): BatchedMesh[] { return this.subsetResidency.standIns(batch); }

  /**
   * The draw loop wants an evicted batch back on the GPU. Queues its bucket
   * for a time-budgeted rebuild in processResidencyRestores (driven by the
   * app's animation loop) — the batch is skipped this frame and pops back in
   * within a frame or two.
   */
  requestBatchResidency(batch: BatchedMesh): void {
    const bucket = this.buckets.get(batch.colorKey);
    if (!bucket || bucket.batchedMesh !== batch) return;
    // Warm (CPU kept) OR cold (disk-restorable) — both are restorable.
    if (bucket.meshData.length > 0 || this.coldBuckets.has(bucket.key)) {
      this.residencyRestoreQueue.add(bucket.key);
      this.subsetResidency.warmOnly.delete(bucket.key);
    }
  }

  /** A partial sub-batch wants an evicted batch's CPU pieces, not its GPU buffers (#9050). */
  requestBatchPieces(batch: BatchedMesh): boolean { return this.subsetResidency.requestPieces(batch); }

  hasResidencyRestoreWork(): boolean {
    return this.residencyRestoreQueue.size > 0;
  }

  /**
   * Rebuild evicted batches from their buckets' CPU meshData, up to
   * `budgetMs` per call (same time-slicing philosophy as flushPending).
   * Returns the number of batches restored.
   */
  processResidencyRestores(device: GPUDevice, pipeline: RenderPipeline, budgetMs: number = 6): number {
    return processResidencyRestoresIn(this, Scene.residencyBridge, device, pipeline, budgetMs);
  }

  // ─── Cold tier (issue #1682 phase 3b) ──────────────────────────────────

  /** Wire the cold-storage source (v13 cache chunks). Null disables the tier. */
  setColdGeometryProvider(provider: ColdGeometryProvider | null): void {
    setColdGeometryProviderIn(this, Scene.residencyBridge, provider);
  }

  /**
   * Enable LOD1 builds (issue #1682 phase 5): bucket batches built from now
   * on (finalize, rebuild, residency restore) get a simplified second index
   * range when it pays. Set BEFORE geometry loads; streaming fragments and
   * partial/overlay sub-batches never build LOD.
   */
  setLodBuildsEnabled(enabled: boolean): void {
    this.lodBuildsEnabled = enabled;
  }

  /**
   * Enable 12-byte lattice-quantized batch vertices (issue #1682 phase 6).
   * ONLY call after the renderer verified its quantized pipeline variants
   * exist (see Renderer.enableQuantizedBatches) — quantized buffers are
   * undrawable without them. Applies to batches built from now on: bucket
   * batches and fragments quantize onto the SAME 2^-10 lattice when their
   * extent fits the u16 range (else f32); partial + override batches INHERIT
   * their source batch's decision (#4832, `scene-derived-batches.ts`), so
   * depth-equal overlay matching and cross-batch coincidence stay bit-exact.
   */
  setQuantizedBatches(enabled: boolean): void {
    this.quantizedBatchesEnabled = enabled;
    if (!enabled) this.compact?.demotePages(); // pages are 12-byte records: only the quantized pipelines draw them; the queue waits for the next drain
    this.snapshots.setQuantizedEnabled(enabled);
  }

  get quantizedBatchesPending(): boolean { return this.quantizedProbes > 0; }

  /** Hold queued compact meshes until this probe settles. Releasing a hold twice is safe. */
  beginQuantizedProbe(): () => void {
    this.quantizedProbes++;
    let settled = false;
    return () => { if (!settled) { settled = true; this.quantizedProbes--; } };
  }

  /** The draw origin of the textured drawable rendering `meshData`, or null
   *  when it renders through a colour batch. A textured mesh never enters a
   *  bucket: it draws its RAW positions against its own per-element origin,
   *  unquantized, so a highlight/hover copy must use that frame — the batch
   *  frame lands a few f32 ulps off and z-fights the texture. */
  getTexturedDrawOrigin(meshData: MeshData): readonly [number, number, number] | null {
    return this.getTexturedDrawable(meshData)?.origin ?? null;
  }

  /** Live owner of the existing textured buffers; cached by pick-geometry revision. */
  getTexturedDrawable(meshData: MeshData): TexturedMesh | undefined {
    const source = this.derivedMeshProvenance.placedSourceFor(meshData, this.modelTranslations);
    return findTexturedDrawable(this, source, this.texturedSources, meshData.expressId);
  }

  /** The frame a highlight/hover copy of `meshData` is built in, so it renders
   *  bit-coincident with its source. A textured piece draws raw positions
   *  against its own origin, never quantized: relativizing against that origin
   *  is a +0 fold, where the batch frame would z-fight the texture (#7503). */
  getIndividualMeshFrame(meshData: MeshData): IndividualMeshFrame {
    const texturedOrigin = this.getTexturedDrawOrigin(meshData);
    if (texturedOrigin) return { sharedOrigin: texturedOrigin, quantized: false };
    const page = this.compact?.frameOf(meshData);
    if (page) return page;
    return { sharedOrigin: this.getSharedFrameOrigin(meshData.modelIndex, meshData), quantized: this.isMeshQuantized(meshData) };
  }

  /** Whether the batch drawing THIS mesh renders quantized — drives the hydrated-mesh lattice snap in createMeshFromData (an f32 batch must NOT
   *  snap): its streaming fragment while one draws it (a fragment past the lattice range or #9068's collapse stays f32), else its bucket's batch.
   *  Same rule as overlay/partial batches; global flag while neither exists. */
  isMeshQuantized(meshData: MeshData): boolean {
    const source = this.derivedMeshProvenance.placedSourceFor(meshData, this.modelTranslations);
    return inheritedQuantization(this.quantizedBatchesEnabled, this.fragmentPieces.fragmentOf(source) ?? this.meshDataBucket.get(source)?.batchedMesh) !== 'off';
  }

  /** Set (or clear) the HOST budget in bytes for bucket CPU geometry. */
  setHostResidencyBudget(bytes: number | null): void { setHostResidencyBudgetIn(this, Scene.residencyBridge, bytes); }

  /** Notify caches when CPU geometry is discarded; return an unsubscribe handle. */
  onHostEviction(listener: () => void): () => void { this.hostEvictionListeners.add(listener); return () => { this.hostEvictionListeners.delete(listener); }; }

  /** CPU bytes held by bucket meshData (positions + normals + indices). */
  getResidentCpuBytes(): number { return residentCpuBytes(this.buckets.values()); }

  /** Diagnostic (#10264): every CPU geometry array the scene references, by holder; views only, nothing when not called. */
  visitCpuGeometry(visit: CpuGeometryVisitor): void { visitSceneCpuGeometry(this, visit); }

  /** A bucket whose content diverged from what the cache entry holds
   *  (recolour / move / removal) must never be cold-evicted: restoring it
   *  from disk would resurrect the pre-edit geometry. */
  private markBucketDirty(key: string): void {
    this.dirtyBuckets.add(key);
  }

  private enforceHostBudget(): void { enforceHostBudgetIn(this, Scene.residencyBridge); }

  /**
   * Restore EVERY cold bucket to warm (used before the cold provider goes
   * away, e.g. a federated add invalidates the entry-backed provider while
   * primary chunks are cold — without this they would be stranded shells).
   * Resolves when all in-flight restores settle; failures are logged by the
   * per-bucket restore path and leave those buckets cold.
   */
  async drainColdTier(): Promise<void> { return drainColdTierIn(this, Scene.residencyBridge); }

  /** Synchronously rebuild the evicted bucket batches a one-shot capture render
   *  (IDS/clash/BCF snapshot) may reveal; see SubsetParentResidency.restoreAll. */
  restoreAllEvicted(device: GPUDevice, pipeline: RenderPipeline): number { return this.subsetResidency.restoreAll(device, pipeline); }

  /**
   * Evict least-recently-drawn bucket batches until the resident set fits
   * the budget. Called after each frame's submit; destroying just-submitted
   * buffers is safe (WebGPU defers destruction past in-flight work). Never
   * evicts a batch drawn this frame — a visible set larger than the budget
   * renders correctly and stays over budget (warned once).
   */
  enforceGpuBudget(): void { enforceGpuBudgetIn(this, Scene.residencyBridge); }

  private static readonly residencyBridge: SceneResidencyBridge = {
    getResidencyOverBudgetWarned: (s) => s.residencyOverBudgetWarned,
    setResidencyOverBudgetWarned: (s, v) => { s.residencyOverBudgetWarned = v; },
    getColdProvider: (s) => s.coldProvider,
    setColdProvider: (s, p) => { s.coldProvider = p; },
    getHostBudgetBytes: (s) => s.hostBudgetBytes,
    setHostBudgetBytes: (s, b) => { s.hostBudgetBytes = b; },
    decrementHostEnforceCountdown: (s) => --s.hostEnforceCountdown,
    resetHostEnforceCountdown: (s, frames) => { s.hostEnforceCountdown = frames; },
    coldRestoresInFlight: (s) => s.coldRestoresInFlight,
    hostBudgetWarning: (s) => s.hostBudgetWarning,
    enforceHostBudget: (s) => { s.enforceHostBudget(); },
  };

  /** Rebuild now, within a per-frame cap, an evicted parent whose subset was on screen last frame (#9050). */
  restoreSubsetParentNow(batch: BatchedMesh, device: GPUDevice, pipeline: RenderPipeline): BatchedMesh | null { return this.subsetResidency.restoreParentNow(batch, device, pipeline); }

  /** Destroy + drop cached partial sub-batches derived from `batch` (their
   *  sourceBatchKeys embed the batch id, so they are stale once it is
   *  evicted/replaced). */
  dropPartialCacheForBatch(batch: BatchedMesh): void {
    dropPartialCacheForBatchIn(this.partialCaches, batch);
  }

  /** Destroy + drop EVERY cached partial sub-batch — called on the transition
   *  back to "no filtering, no X-Ray" so their VRAM is not pinned until the
   *  next model reload, keeping evicted parents' stand-ins when asked (#9227). */
  dropAllPartialCaches(keepStandIns = false): void {
    dropAllPartialCachesIn(this.partialCaches, keepStandIns ? this.subsetResidency.standInCandidates() : undefined);
  }

  /** Free the X-Ray alpha-split slots this frame did not request, so an X-Ray
   *  edit that un-splits a batch cannot pin its clones for the session (#4129
   *  review). See `partial-batch-cache.ts` for why the sweep is scoped. */
  retireUnusedAlphaSlots(inUse: ReadonlySet<string>): void {
    retireUnusedAlphaSlotsIn(this.partialCaches, this.subsetResidency.withStandIns(inUse));
  }

  private static readonly meshDataRegistryBridge: SceneMeshDataRegistryBridge = {
    derivedMeshProvenance: (s) => s.derivedMeshProvenance,
    iterateInstancedMeshData: (s) => s.iterateInstancedMeshData(),
  };

  /** Free the hydrated (pick / selection-highlight) individual meshes that are
   *  no longer selected, destroying their GPU buffers and dropping them from
   *  `this.meshes`. A mesh is kept iff its expressId is in `keep` AND it
   *  matches `keepModelIndex` (undefined = any model) — the same predicate the
   *  render loop uses to draw selection highlights, so disposal is its exact
   *  complement. The model scoping matters for federation: models can share
   *  express ids, and an id-only check would strand the OTHER model's hydrated
   *  mesh resident and drawing when selection moves across models. Only meshes
   *  flagged `hydrated` are touched — authored geometry added via addMesh()
   *  and batch geometry are left untouched. Returns how many were freed.
   *  #4382: a hydrated mesh of `itemFilterExpressId` must ALSO match
   *  `itemFilterItemId`'s `geometryItemId` to survive (frees a stale item on
   *  an in-product item switch); other kept expressIds are unaffected. */
  disposeHydratedMeshesExcept(keep: ReadonlySet<number>, keepModelIndex?: number, itemFilterExpressId?: number, itemFilterItemId?: number): number {
    return disposeHydratedMeshesExceptInScene(this, keep, keepModelIndex, itemFilterExpressId, itemFilterItemId);
  }

  /** Destroy and drop every individual mesh `remove` names, leaving the list object alone when none is. Returns how many went. */
  removeMeshesWhere(remove: (mesh: Mesh) => boolean): number {
    return removeMeshesWhereInScene(this, remove);
  }

  /**
   * Bucket BASE key for a mesh: colour key, prefixed with the mesh's grid
   * cell when spatial chunking is on. EVERY bucket-key derivation
   * (streaming append, fragment grouping, finalize re-group, recolour move,
   * partial-batch piece filter) must go through this so a mesh always
   * resolves to the same bucket. `color` overrides the mesh's own colour for
   * recolour routing.
   *
   * Ids past 2^24 also key by their 2^24 page (#6076): a batch then never
   * spans 2^24 ids, which the entity colour table needs to rebuild a full id
   * from the 24-bit vertex lane (`entityIdAnchor`, entity-color-table.ts).
   */
  bucketBaseKey(meshData: MeshData, color?: [number, number, number, number], anchor?: ChunkAnchorSource): string {
    const source = this.modelTranslations.sourceMesh(meshData);
    // #5582: material is the mesh's OWN authored finish regardless of a
    // colour override — a recolour changes what a piece looks like, not
    // what it is physically made of.
    const key = entityIdPageKey(source.expressId, bucketBaseKeyFor(anchor ?? source, this.colorKey(color ?? meshData.color, meshData.material), this.spatialChunking))
      + (this.offLattice.has(meshData) ? LATTICE_KEY_SUFFIX : '');
    return source.modelIndex ? `model${source.modelIndex}~${key}` : key;
  }

  /**
   * Store MeshData for lazy GPU buffer creation (used for selection highlighting)
   * This avoids creating 2x GPU buffers during streaming
   * Accumulates multiple mesh pieces per expressId (elements can have multiple geometry pieces)
   */
  addMeshData(meshData: MeshData): void {
    addMeshDataToScene(this, meshData);
  }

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

  /**
   * Check if MeshData exists for an expressId
   * @param expressId - The expressId to look up
   * @param modelIndex - Optional modelIndex to filter by (for multi-model support)
   */
  hasMeshData(expressId: number, modelIndex?: number): boolean {
    return hasMeshDataInMap(this.meshDataMap, expressId, modelIndex);
  }

  /**
   * Whether more than `limit` entities with mesh data pass the hide/isolate
   * filter. Stops at `limit + 1` and allocates nothing, so a per-pick budget
   * check stays cheap on a large model (#6392).
   */
  visibleMeshDataEntitiesExceed(
    limit: number,
    hiddenIds?: ReadonlySet<number> | null,
    isolatedIds?: ReadonlySet<number> | null,
  ): boolean {
    return visibleMeshDataEntitiesExceedInMap(this.meshDataMap, limit, hiddenIds, isolatedIds);
  }

  /** Batch-owned pieces only (not textured, not instanced), each once: the draw stream's HLOD proxy source. */
  forEachFlatMeshData(visit: (md: MeshData) => void): void {
    forEachFlatMeshDataInScene(this, visit);
  }

  /**
   * Iterate every CPU-side `MeshData` the scene holds — every piece
   * for every expressId across every model. Used by the BIM ↔ scan
   * deviation BVH builder which needs world-space triangle positions
   * regardless of which IFC ingest path they came from.
   *
   * Deduplicates by `MeshData` identity: a colour-merged batch is
   * stored under every contributor's expressId, and visiting it
   * multiple times would double-count its triangles in the BVH.
   */
  forEachMeshData(visit: (md: MeshData) => void): void {
    forEachMeshDataInScene(this, visit);
  }

  *iterateMeshData(): IterableIterator<MeshData> {
    yield* iterateMeshDataInScene(this, Scene.meshDataRegistryBridge);
  }
  *iterateFlatMeshData(): IterableIterator<MeshData> {
    yield* iterateFlatMeshDataInMap(this.meshDataMap);
  }

  /** The pieces listed under `expressId`, across models, as stored (not split or copied). */
  getMeshDataPieceList(expressId: number): readonly MeshData[] | undefined { return this.meshDataMap.get(expressId); }

  /** #4382: `itemId`, when given, narrows the returned pieces to those whose
   *  `geometryItemId` matches (undefined never matches, so no silent fallback). */
  getMeshDataPieces(expressId: number, modelIndex?: number, itemId?: number): MeshData[] | undefined {
    return getMeshDataPiecesFromScene(this, Scene.meshDataRegistryBridge, expressId, modelIndex, itemId);
  }

  /**
   * Colour key for grouping meshes: `chunk-grid.ts`'s `colorKey` (RGBA
   * quantized to 1/1000), with the authored finish folded in (#5582) so one
   * batch never mixes finishes.
   */
  colorKey(color: readonly [number, number, number, number], material?: MaterialKeySource): string {
    return colorKey(color, material);
  }

  /**
   * Whether `appendToBatches` skips `meshData` (placed): its placed origin cannot be drawn (#12668).
   * The origin alone decides: for one mesh with a drawable origin the authored frame shifts by exactly
   * 0, so `topologySafeBatchOrigin` always finds a frame. Model bounds apply the same rule.
   */
  refusesBucketPath(meshData: MeshData, _topology?: TopologyMemo): boolean {
    const o = meshData.origin;
    return !drawableOrigin(o?.[0] ?? 0, o?.[1] ?? 0, o?.[2] ?? 0);
  }

  /**
   * The shared frame `meshes` of `modelIndex` are framed in: the one its batches use, else, while it has none,
   * the model's own (`MODEL_FRAME`, arrival-independent) when they lie within its reach, else none (the first
   * batch's own frame becomes it, as before). Its translation added.
   */
  private sharedFrame(modelIndex: number, meshes: readonly MeshData[]): [number, number, number] | undefined {
    const shared = this.sharedFrameOrigins.get(modelIndex);
    if (shared) return this.modelTranslations.frameOrigin(shared, modelIndex);
    const own = this.modelTranslations.frameOrigin(MODEL_FRAME, modelIndex)!;
    return meshesNearFrame(meshes, own) ? own : undefined;
  }

  /** The f32 frame a new bucket would give `meshData`, or undefined when none holds it. */
  bucketFrame(meshData: MeshData, topology?: TopologyMemo): [number, number, number] | undefined {
    const modelIndex = meshData.modelIndex ?? 0;
    return topologySafeBatchOrigin([meshData], undefined, this.sharedFrame(modelIndex, [meshData]), undefined, topology);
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
   * Check if there are pending batch rebuilds
   */
  hasPendingBatches(): boolean {
    return this.pendingBatchKeys.size > 0;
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
   * Get the effective max buffer size for this GPU device, with a safety margin.
   */
  getMaxBufferSize(device: GPUDevice): number {
    const deviceMax = device.limits?.maxBufferSize ?? BATCH_CONSTANTS.FALLBACK_MAX_BUFFER_SIZE;
    return Math.floor(deviceMax * BATCH_CONSTANTS.BUFFER_SIZE_SAFETY_FACTOR);
  }

  /**
   * Split a meshDataArray into chunks that fit within GPU buffer limits.
   * Delegates to the extracted splitMeshDataForBufferLimit() utility.
   */
  private splitMeshDataForBufferLimit(meshDataArray: MeshData[], maxBufferSize: number): MeshData[][] {
    return splitMeshDataForBufferLimit(meshDataArray, maxBufferSize);
  }

  /**
   * Resolve which bucket a mesh should be added to.
   * If the active bucket for this color would overflow the GPU buffer limit,
   * a new sub-bucket is created with a suffixed key (e.g. "500|500|500|1000#1").
   * Returns the bucket key to use (may be the base key or a suffixed key).
   */
  resolveActiveBucket(baseColorKey: string, meshData: MeshData, topology?: TopologyMemo): string {
    const modelIndex = meshData.modelIndex ?? 0;
    return resolvePrecisionBucket({
      buckets: this.buckets,
      activeKeys: this.activeBucketKey,
      coldKeys: this.coldBuckets,
      maxBufferSize: this.cachedMaxBufferSize,
      sharedOrigin: this.sharedFrame(modelIndex, [meshData]),
      nextSplitKey: () => `${baseColorKey}#${this.nextSplitId++}`,
    }, baseColorKey, meshData, topology);
  }

  /**
   * Extract the base color key from a bucket key (strips "#N" suffix if present).
   */
  baseColorKey(bucketKey: string): string {
    const hashIdx = bucketKey.lastIndexOf('#');
    return hashIdx >= 0 ? bucketKey.substring(0, hashIdx) : bucketKey;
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

  /** Textured meshes (#961) for the renderer's dedicated textured sub-pass. */
  getTexturedMeshes(): readonly TexturedMesh[] { return this.texturedMeshes; }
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
