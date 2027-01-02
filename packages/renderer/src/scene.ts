/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Scene graph and mesh management
 */

import type { SceneCompact } from './scene-compact.js';
import { createCompactPages } from './compact-page-deps.js';
import type { SceneCaptureCallback, SceneCaptureDrop, SceneSnapshot } from './scene-snapshot.js';
export type { TexturedMesh } from './textured-drawable.js';
import { splitMeshForStreaming } from './scene-stream-split.js';
import type { Vec3, PickClipState } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';
import type { BoundingBox, RaycastHit } from './scene-raycaster.js';
import type { RectangleRteFrame } from './scene-rect-select.js';
import { raycastScene, selectSceneRect } from './scene-selection.js';
import { getMeshDataFromScene, getMeshDataPiecesFromScene, iterateMeshDataInScene, type SceneMeshDataRegistryBridge } from './scene-meshdata-registry.js';
import { clearFlatGeometryForRebuildIn, clearFlatGeometryIn, type SceneClearFlatBridge } from './scene-clear-flat.js';
import { claimFinalize, finalizeStreamingAsync as finalizeStreamingAsyncIn, finalizeStreamingInner } from './scene-finalize.js';
import {
  createStreamingFragmentsInScene, flushPendingInScene, getAllMeshDataExpressIdsInScene,
  getEntityBoundingBoxInScene, getSceneBounds, queueMeshesInScene,
  type SceneQueueAndBoundsBridge,
} from './scene-queue-and-bounds.js';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { discardSceneGpuResourcesForRecovery, prepareSceneDeviceRecovery, restoreSceneGpuResourcesAfterRecovery, type SceneDeviceRecoveryPreparation } from './scene-device-recovery.js';
import { freeSceneCodec } from './scene-core.js';
import { SceneBatchLayer } from './scene-batch-layer.js';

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
  | 'detachColdStorageForReplace' | 'dirtyBuckets' | 'dropPartialCacheForBatch' | 'ephemeralConsolidate' | 'ephemeralStreamingMode' | 'finalizeInProgress' | 'flatBoundsUnfolded' | 'fragmentPieces'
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
export class Scene extends SceneBatchLayer {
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

  // The clear-flat helpers' view of the non-public state.
  private static readonly bridge: SceneClearFlatBridge = {
    freeCodec: (s) => { freeSceneCodec(s); },
    bumpColorOverrideGeneration: (s) => { s.colorOverrideGeneration++; },
    entityColorTable: (s) => s.entityColorTable,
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

  setEphemeralStreamingMode(enabled: boolean, consolidate: boolean = false): void {
    if (enabled) this.compact?.demote(); // an ephemeral scene keeps no geometry to fall back on
    this.ephemeralStreamingMode = enabled;
    this.ephemeralConsolidate = enabled && consolidate;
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
  protected createStreamingFragments(meshDataArray: MeshData[], device: GPUDevice, pipeline: RenderPipeline): void {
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

  // Finished-scene snapshot (scene-snapshot-lifecycle.ts).
  sceneSnapshotPolicy(): string { return this.snapshots.policy(); }
  isSceneSnapshotHydrating(): boolean { return this.snapshots.hydrating; }
  compactSnapshotSource() { return this.compact?.snapshotSource() ?? null; }
  commitDirectSnapshot(adoption: object, modelIndex?: number): boolean { const ok = this.snapshots.commitDirect(adoption, modelIndex); if (ok) this.bumpPickGeometryRevision(); return ok; }
  hasDirectSnapshot(): boolean { return this.snapshots.hasDirect; }
  setDirectSnapshotHidden(hidden: boolean): boolean { const changed = this.snapshots.setDirectHidden(hidden); if (changed) { this.instancedVisibilityDirty = true; this.bumpPickGeometryRevision(); } return changed; }
  clearDirectSnapshot(keepInstanced = false): void { if (this.snapshots.clearDirect(true, keepInstanced)) { this.instancedVisibilityDirty = true; this.bumpPickGeometryRevision(); } }
  captureNextFinalize(onCaptured: SceneCaptureCallback, onDropped?: (reason: SceneCaptureDrop) => void): void { this.snapshots.captureNextFinalize(onCaptured, onDropped); }
  adoptSceneSnapshot(snapshot: SceneSnapshot, device: GPUDevice, pipeline: RenderPipeline): object | null { return this.snapshots.adopt(snapshot, device, pipeline); }
  hydrateSceneSnapshot(adoption: object, meshes: readonly MeshData[]): boolean { if (!this.snapshots.hydrate(adoption, meshes)) return false; this.triangleCounts.noteSources(meshes); this.geometryChanges.changed(); return true; }
  abandonSceneSnapshot(adoption: object): void { this.snapshots.abandon(adoption); }
  resetReleasedForRebuild(): void { this.destroyAllInstancedTemplates(); this.gpuBatches.clear(); this.clearFlatGeometry(); this.setEphemeralStreamingMode(false); } // released device recovery (#10264): no flat, instanced, or GPU-tessellated piece, placements kept
  clear(): void {
    this.clearEpoch++; this.deferredInstancedCpuReleaseEpoch = null; this.modelTranslations.clear(); this.releasedMembership?.forget(this); // new content; clearFlatGeometry() moves replayEpoch
    let firstError: unknown;
    let hasError = false;
    const guard = (fn: () => void): void => {
      try { fn(); } catch (err) { if (!hasError) { hasError = true; firstError = err; } }
    };
    guard(() => this.destroyAllInstancedTemplates());
    guard(() => this.gpuBatches.clear()); // templates & GPU batches own their buffers
    guard(() => this.clearFlatGeometry());
    guard(() => freeSceneCodec(this));
    if (hasError) throw firstError;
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
