/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Batch layer of `Scene`: routing meshes into buckets, building and
 * publishing the bucket batches, recolouring them and releasing their CPU
 * geometry. State lives in scene-core.ts.
 */

import { freeSceneCodec, sceneCodecDevices } from './scene-core.js';
import { SceneAppearanceLayer } from './scene-appearance-layer.js';
import { unionEntityWorldBounds } from './released-entity-bounds.js';
import {
  createBatchedMeshInScene, finishEphemeralStreamingInScene, isGeometryDataReleasedInScene, releaseGeometryDataInScene,
  updateMeshColorsInScene, type SceneReleaseAndColorsBridge,
} from './scene-release-and-colors.js';
import { materializeCompactMeshes } from '@ifc-lite/geometry/compact';
import type { BatchedMesh } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';
import { TopologyMemo } from './scene-precision.js';
import { filterRefusedMeshes } from './renderable-coordinates.js';
import { markOffLattice } from './scene-bucket-routing.js';
import type { BatchQuantization } from './scene-derived-batches.js';
import { forgetEmptyModelFrames, rebuildSceneBatches } from './scene-batch-rebuild.js';

export abstract class SceneBatchLayer extends SceneAppearanceLayer {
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
    if (meshDataArray.some((m) => SceneBatchLayer.hasRenderableTexture(m))) {
      renderable = [];
      for (const meshData of meshDataArray) {
        if (SceneBatchLayer.hasRenderableTexture(meshData)) {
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
        try {
          this.createStreamingFragments(renderable, device, pipeline);
        } finally {
          if (!retainStreamingGeometry) {
            for (const meshData of renderable) this.meshDataBucket.delete(meshData);
          }
        }
        for (const mesh of renderable) this.streamingFragmentIndexBudget -= mesh.indices.length;
      }
      if (!retainStreamingGeometry) { unionEntityWorldBounds(this.boundingBoxes, meshDataArray, this.meshDataMap, this.coldBuckets, this.flatBoundsUnfolded); this.modelTranslations.unionReleasedEntityBounds(meshDataArray); } // after its fragments: a throw leaves no bounds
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

  /** True if the mesh queue has pending work. */
  hasQueuedMeshes(): boolean {
    return this.compact?.hasQueued === true || this.meshQueueReadIndex < this.meshQueue.length;
  }

  finishEphemeralStreaming(): void {
    finishEphemeralStreamingInScene(this, SceneBatchLayer.batchBridge);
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
    updateMeshColorsInScene(this, SceneBatchLayer.batchBridge, updates, device, pipeline);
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
    return createBatchedMeshInScene(this, SceneBatchLayer.batchBridge, meshes, color, device, pipeline, bucketKey, quantization, frameOrigin, ownerKey);
  }

  /** Implemented by `Scene`, whose mesh-queue helpers build the fragments. */
  protected abstract createStreamingFragments(meshDataArray: MeshData[], device: GPUDevice, pipeline: RenderPipeline): void;

  // The release, recolour and batch-build helpers' view of the non-public state.
  private static readonly batchBridge: SceneReleaseAndColorsBridge = {
    markBucketDirty: (s, key) => { s.markBucketDirty(key); },
    setStreamingFragmentIndexBudget: (s, value) => { s.streamingFragmentIndexBudget = value; },
    freeCodec: (s) => { freeSceneCodec(s); },
    setCodecDevice: (s, device) => { sceneCodecDevices.set(s, device); },
    sharedFrame: (s, modelIndex, meshes) => s.sharedFrame(modelIndex, meshes),
  };
}
