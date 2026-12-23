/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Drawables beside the bucket batches in `Scene`: partial sub-batches, the
 * per-entity colour overrides and textured meshes, plus the GPU byte count
 * over all of them. State lives in scene-core.ts.
 */

import type { TexturedMesh } from './textured-drawable.js';
import {
  hasRenderableTexture as isRenderableTexturedMesh, releaseTexturedMeshTexture as releaseTexturedGpuTexture,
  uploadTexturedMesh,
} from './scene-textured-upload.js';
import type { BatchedMesh } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';
import type { ResidentGpuBytes } from './render-stats.js';
import type { EntityColorTable } from './entity-color-table.js';
import {
  canPartitionBatchInScene, clearColorOverridesInScene, getOrCreatePartialBatchInScene, getResidentGpuBytesInScene,
  setColorOverridesInScene, type ScenePartialAndOverridesBridge,
} from './scene-partial-and-overrides.js';
import { SceneResidencyLayer } from './scene-residency-layer.js';

export abstract class SceneOverrideLayer extends SceneResidencyLayer {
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
    return getOrCreatePartialBatchInScene(this, SceneOverrideLayer.overridesBridge, sourceBatchKey, colorKey, visibleIds, device, pipeline, visibilityEpoch);
  }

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
    setColorOverridesInScene(this, SceneOverrideLayer.overridesBridge, overrides, device);
  }

  /** Clear all color overrides — instant, no batch rebuild needed. */
  clearColorOverrides(): void {
    clearColorOverridesInScene(this, SceneOverrideLayer.overridesBridge);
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
    return getResidentGpuBytesInScene(this, SceneOverrideLayer.overridesBridge);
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
  protected static hasRenderableTexture(meshData: MeshData): boolean {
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

  // The partial-batch and override helpers' view of the non-public state.
  private static readonly overridesBridge: ScenePartialAndOverridesBridge = {
    gpuBatches: (s) => s.gpuBatches,
    partialBatchCache: (s) => s.partialBatchCache,
    partialBatchCacheKeys: (s) => s.partialBatchCacheKeys,
    partialBatchCacheVersions: (s) => s.partialBatchCacheVersions,
    bumpColorOverrideGeneration: (s) => { s.colorOverrideGeneration++; },
    entityColorTable: (s) => s.entityColorTable,
    externalGpuBytesProvider: (s) => s.externalGpuBytesProvider,
  };
}
