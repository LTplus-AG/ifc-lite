/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Geometry layer of `Scene`: the mesh registry, GPU-tessellated batches, the
 * bucket keys and shared frames meshes are routed by, and the frame each mesh
 * is drawn in. State lives in scene-core.ts.
 */

import { runEntityMove } from './entity-move.js';
import type { CompactSceneStats } from './scene-compact.js';
import { findTexturedDrawable, type TexturedMesh } from './textured-drawable.js';
import { visitSceneCpuGeometry, type CpuGeometryVisitor } from './cpu-geometry-visit.js';
import type { Mesh, BatchedMesh } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { IndividualMeshFrame } from './individual-mesh-upload.js';
import { BATCH_CONSTANTS } from './constants.js';
import type { BoundingBox } from './scene-raycaster.js';
import { splitMeshDataForBufferLimit, topologySafeBatchOrigin } from './scene-geometry.js';
import { MODEL_FRAME, meshesNearFrame, type TopologyMemo } from './scene-precision.js';
import { drawableOrigin } from './renderable-coordinates.js';
import {
  addMeshDataToScene, disposeHydratedMeshesExceptInScene, forEachFlatMeshDataInScene, forEachMeshDataInScene,
  hasMeshDataInMap, iterateFlatMeshDataInMap, removeMeshesWhereInScene, visibleMeshDataEntitiesExceedInMap,
} from './scene-meshdata-registry.js';
import { LATTICE_KEY_SUFFIX, resolvePrecisionBucket } from './scene-bucket-routing.js';
import { bucketBaseKeyFor, colorKey, type ChunkAnchorSource, type MaterialKeySource, type SpatialChunkingConfig } from './chunk-grid.js';
import { inheritedQuantization } from './scene-derived-batches.js';
import { entityIdPageKey } from './entity-color-table.js';
import { SceneInstanceLayer } from './scene-instance-layer.js';

export abstract class SceneGeometryLayer extends SceneInstanceLayer {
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

  /** Draw compact meshes from buckets again (scene-compact.ts): those `selection` names, or every one. Returns whether any moved. */
  demoteCompact(selection?: { ids: Iterable<number> }): boolean { return this.compact?.demote(selection) ?? false; }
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
  translateGpuTessellatedBatchEntity(batch: BatchedMesh, expressId: number, delta: readonly [number, number, number]): boolean { return runEntityMove(this.modelTranslations, () => this.gpuBatches.translateBatchEntity(batch, expressId, delta, this.modelTranslations)); }
  removeGpuTessellatedModel(modelIndex: number): boolean { if (!this.gpuBatches.removeModel(modelIndex)) return false; this.bumpPickGeometryRevision(); return true; }
  getGpuEntityModelMatches(expressId: number, matchBox: (box: { min: readonly number[]; max: readonly number[] }) => boolean): (number | undefined)[] { return this.gpuBatches.matchingModelIndices(expressId, matchBox); }
  protected removeGpuEntity(expressId: number): boolean { if (!this.gpuBatches.removeEntity(expressId, this.modelTranslations)) return false; this.bumpPickGeometryRevision(); return true; }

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

  /** Diagnostic (#10264): every CPU geometry array the scene references, by holder; views only, nothing when not called. */
  visitCpuGeometry(visit: CpuGeometryVisitor): void { visitSceneCpuGeometry(this, visit); }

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
  *iterateFlatMeshData(): IterableIterator<MeshData> {
    yield* iterateFlatMeshDataInMap(this.meshDataMap);
  }

  /** The pieces listed under `expressId`, across models, as stored (not split or copied). */
  getMeshDataPieceList(expressId: number): readonly MeshData[] | undefined { return this.meshDataMap.get(expressId); }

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
  protected sharedFrame(modelIndex: number, meshes: readonly MeshData[]): [number, number, number] | undefined {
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
   * Check if there are pending batch rebuilds
   */
  hasPendingBatches(): boolean {
    return this.pendingBatchKeys.size > 0;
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
  protected splitMeshDataForBufferLimit(meshDataArray: MeshData[], maxBufferSize: number): MeshData[][] {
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

  /** Textured meshes (#961) for the renderer's dedicated textured sub-pass. */
  getTexturedMeshes(): readonly TexturedMesh[] { return this.texturedMeshes; }
}
