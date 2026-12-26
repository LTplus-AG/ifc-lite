/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `SceneContents` — the scene surface `Renderer.getScene()` hands across the
 * package boundary.
 *
 * WHY THIS EXISTS: `getScene()` used to return the `Scene` class itself. `Scene`
 * is 4400+ lines, so a consumer of `@ifc-lite/renderer` had to learn `Renderer`
 * PLUS the whole of `Scene` — and every method added to `Scene` silently became
 * published API. This interface freezes that leak at its measured width.
 *
 * HOW THE MEMBER LIST WAS CHOSEN: it is not a design sketch, it is a
 * measurement. Every `renderer.getScene()` call site in `apps/viewer` and
 * `apps/viewer-embed` was resolved with the TypeScript checker and the returned
 * value followed through locals, class fields, object-literal properties,
 * parameters and function returns until it was dereferenced; the members below
 * are exactly the ones something outside `packages/renderer/src` reaches for.
 *
 * ADDING A MEMBER IS A DECISION, NOT A DETAIL. A new entry here is a new
 * published API for `@ifc-lite/renderer` and cannot be taken back without a
 * major bump. Add one when a caller genuinely needs it — not because `Scene`
 * already has it.
 *
 * `Scene` is NOT declared `implements SceneContents`: an `implements` clause
 * would let the class's own surface drift wider without the interface noticing,
 * which is the thing this file exists to stop. The check that the class still
 * satisfies this shape is the `return this.scene` in `Renderer.getScene()`.
 *
 * Be precise about what that catches, because it is less than it looks: a
 * REMOVED member or an incompatible RETURN type. It does not catch a parameter
 * turning required, because assignability checks arity rather than optionality,
 * and method parameters stay bivariant even under `strict`. Five members here
 * declare optional parameters (`getMeshDataPieces`, `appendToBatches`,
 * `finalizeStreamingAsync`, `processResidencyRestores`, `addInstancedShard`)
 * and are unguarded in that direction.
 *
 * `GPUDevice` and `RenderPipeline` stay concrete in these signatures on
 * purpose. Callers never reach into either one; they take the handles from
 * `getGPUDevice()` / `getPipeline()` and hand them straight back to the upload
 * methods here. Replacing them with narrower stand-ins would only be honest if
 * `Scene`'s own signatures were narrowed too, which is a different change.
 */

import type { Mesh, BatchedMesh } from './types.js';
import type { MeshData, DecodedInstancedShard } from '@ifc-lite/geometry';
import type { InstanceExtent, InstanceFrame, InstancePointMap } from './instance-frame.js';
import type { CompactSnapshotSource, SceneCaptureCallback, SceneCaptureDrop, SceneSnapshot } from './scene-snapshot.js';
import type { RenderPipeline } from './pipeline.js';
import type { BoundingBox } from './scene-raycaster.js';
import type { ResidentGpuBytes } from './render-stats.js';
import type { ColdGeometryProvider } from './residency.js';
import type { SpatialChunkingConfig } from './chunk-grid.js';
import type { LoadTrace } from '@ifc-lite/load-trace';
import type { CompactSceneStats } from './scene-compact.js';
import type { GpuInstancingStats } from './scene-gpu-instancing.js';
import type { InstancedClashSnapshot } from './scene-instance-materialization.js';

/** The measured external scene surface. See the module doc before widening. */
/**
 * One instanced occurrence as stored: template-local geometry plus its
 * upper-3×3 linear transform and canonical f64 world origin, without
 * materializing per-occurrence world-space position/normal arrays (#12881).
 */
export interface SceneInstancedPiece {
  readonly expressId: number;
  readonly modelIndex: number;
  readonly templateIndex: number;
  readonly byteOffset: number;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  /** Column-major upper-3×3 linear transform [m0,m1,m2, m4,m5,m6, m8,m9,m10]. */
  readonly linear: readonly [
    number, number, number,
    number, number, number,
    number, number, number,
  ];
  /** Canonical f64 world-space occurrence origin [m12, m13, m14]. */
  readonly origin: readonly [number, number, number];
  readonly color: readonly [number, number, number, number];
  readonly occurrenceKey: string;
  readonly geometryItemId?: number;
  readonly appearanceStyleId?: number;
}

export interface SceneContents {
  /** Current user placement, needed to compare received terrain in one render frame. */
  getModelTranslation?(modelIndex: number): readonly [number, number, number];
  /** Absolute user yaw; terrain clipping conservatively retains rotated alternatives. */
  getModelRotation?(modelIndex: number): { angle: number; px: number; pz: number } | null;
  /** The frame a model's instanced occurrences are drawn in after a federation alignment, and what a point map
   * would do to them, measured from their source records (#14862). A host with a camera sets it on the `Renderer`.
   * These three are optional so other `SceneContents` implementers keep compiling. */
  setModelInstanceFrame?(modelIndex: number, frame: InstanceFrame | null): boolean;
  /** The frame set last; null is the model's own. */
  getModelInstanceFrame?(modelIndex: number): InstanceFrame | null;
  measureModelInstances?(modelIndex: number, map: InstancePointMap, toleranceM: number): InstanceExtent;
  // ─── Streaming queue and GPU upload ──────────────────────────────────
  queueMeshes(meshes: MeshData[]): void;
  hasQueuedMeshes(): boolean;
  flushPending(device: GPUDevice, pipeline: RenderPipeline, budgetMs?: number, trace?: LoadTrace, deterministicUploads?: boolean): boolean;
  appendToBatches(
    meshDataArray: MeshData[],
    device: GPUDevice,
    pipeline: RenderPipeline,
    isStreaming?: boolean,
    /** True when these meshes are not model geometry (an authoring preview) or are
     * already counted: they neither join nor reset `getTriangleCounts` (#14111). */
    sourceCounted?: boolean,
  ): void;
  hasPendingBatches(): boolean;
  rebuildPendingBatches(device: GPUDevice, pipeline: RenderPipeline): void;
  hasStreamingFragments(): boolean;
  finalizeStreaming(device: GPUDevice, pipeline: RenderPipeline): void;
  finalizeStreamingAsync(
    device: GPUDevice,
    pipeline: RenderPipeline,
    budgetMs?: number,
    trace?: LoadTrace,
  ): Promise<void>;
  isFinalizeInProgress(): boolean;
  setEphemeralStreamingMode(enabled: boolean, consolidate?: boolean): void;
  /** Stop the current stream's fragment pass after about `maxIndices` (a cache hit); finalize first draws the rest. */
  limitStreamingFragments(maxIndices: number): void;
  isEphemeralStreaming(): boolean;
  finishEphemeralStreaming(): void;

  // ─── Finished-scene snapshot (scene-snapshot.ts) ─────────────────────
  /** Everything outside the source geometry that decides a snapshot's bytes. */
  sceneSnapshotPolicy(): string;
  isSceneSnapshotHydrating(): boolean;
  /** Live compact pages + slot lookup for off-path snapshot packing (null when none). */
  compactSnapshotSource?(): CompactSnapshotSource | null;
  /** Report the next finalized scene as a snapshot, when it is exactly the pieces queued from now on. */
  /** `sources[ordinal]` is the mesh queued as that piece: a reopen that decodes the meshes in another order maps it with `reorderSnapshotPieces`. */
  captureNextFinalize(onCaptured: SceneCaptureCallback, onDropped?: (reason: SceneCaptureDrop) => void): void;
  /** Replace the flat scene with these batches; pass the handle to `hydrateSceneSnapshot`. Null: refused, scene untouched. */
  adoptSceneSnapshot(snapshot: SceneSnapshot, device: GPUDevice, pipeline: RenderPipeline): object | null;
  /** Attach the source meshes with no upload. False: the adoption is gone or they do not match, so nothing adopted remains. */
  hydrateSceneSnapshot(adoption: object, meshes: readonly MeshData[]): boolean;
  abandonSceneSnapshot(adoption: object): void;
  /** Commit a complete, pickable GPU-only snapshot. On refusal, the caller must abandon or hydrate the adoption. */
  commitDirectSnapshot?(adoption: object, modelIndex?: number): boolean;
  hasDirectSnapshot?(): boolean;
  setDirectSnapshotHidden?(hidden: boolean): boolean;
  clearDirectSnapshot?(keepInstanced?: boolean): void;

  // ─── Geometry read-back ──────────────────────────────────────────────
  getMeshes(): Mesh[];
  getBatchedMeshes(): BatchedMesh[];
  /** Optional so other SceneContents implementers keep compiling; absent reads as no GPU-tessellated batches. */
  addGpuTessellatedBatch?(batch: BatchedMesh, entityBounds?: ReadonlyMap<number, BoundingBox>): void;
  hasGpuTessellatedBatches?(): boolean;
  getGpuTessellatedBatches?(): readonly BatchedMesh[];
  getGpuTessellatedEntityIds?(): number[];
  getGpuTessellatedEntityBounds?(expressId: number, modelIndex?: number): BoundingBox | null;
  translateGpuTessellatedBatchEntity?(batch: BatchedMesh, expressId: number, delta: readonly [number, number, number]): boolean;
  removeGpuTessellatedModel?(modelIndex: number): boolean;
  /** Zero-materialization live view of GPU-instanced CPU templates & occurrences; re-acquire after `releaseGeometryData()`. */
  getInstancedClashSnapshot?(): InstancedClashSnapshot;
  getMeshDataPieces(expressId: number, modelIndex?: number): MeshData[] | undefined;
  /**
   * The single-mesh accessor: one representative mesh per entity, or
   * `undefined` when the entity has no flat mesh data. When an entity's
   * pieces share a colour their geometry is MERGED into that one mesh; when
   * colours differ, the first piece is returned so per-piece colours stay
   * correct (mirrors `Scene.getMeshData`).
   * `getMeshDataPieces` returns every piece; reach for this one when a
   * caller is written against one representative mesh per entity (#4357).
   */
  getMeshData(expressId: number, modelIndex?: number): MeshData | undefined;
  /**
   * Visits every CPU mesh piece in the scene, including world-space instances. `getAllMeshDataExpressIds`
   * gives only the id set; this is the accessor for consumers that need the
   * mesh data itself while walking it, such as feeding a whole-scene
   * geometry pass (#4357).
   */
  forEachMeshData(visit: (md: MeshData) => void): void;
  /** Lazy CPU mesh traversal including world-space instances. Restart if geometry changes between steps. */
  iterateMeshData?(): IterableIterator<MeshData>;
  /** Lazy CPU traversal of flat (non-instanced) meshes only. */
  iterateFlatMeshData?(): IterableIterator<MeshData>;
  /**
   * Lazy CPU traversal of instanced occurrences in template-local coordinates
   * with their transforms, avoiding per-occurrence world-space array copies (#12881).
   */
  iterateInstancedPieces?(): IterableIterator<SceneInstancedPiece>;
  /** Place a canonical model-local source in the current registered model frame. */
  placeAppearanceSource?(mesh: MeshData): MeshData;
  /** Recover model-local geometry before publishing an appearance edit to model state. */
  appearanceSourceMesh?(mesh: MeshData): MeshData;
  /**
   * O(1) "is this id in the flat mesh map" — the presence question, without
   * `getMeshDataPieces`' per-entity extraction out of a colour-merged batch.
   * Pair it with `isInstancedEntity` to ask the same thing of both geometry
   * paths (`useColorOverlaySync` does, per settled geometry batch).
   */
  hasMeshData(expressId: number, modelIndex?: number): boolean;
  /**
   * The pieces stored under an entity, as stored: a colour-merged batch is
   * listed whole, never extracted. For metadata reads (type, geometry class)
   * that must not copy geometry.
   */
  getMeshDataPieceList?(expressId: number): readonly MeshData[] | undefined;
  getAllMeshDataExpressIds(): number[];
  /** Live triangle occurrences by renderer entity ID, without expanding instances.
   * Null while a cached scene still awaits source-geometry hydration. */
  onGeometryChange?(listener: () => void): () => void;
  getTriangleCounts?(): ReadonlyMap<number, number> | null;
  /** Compact geometry: meshes drawn from compact pages, and those a load decoded to buckets by reason; null before the page code loaded. */
  getCompactStats?(): CompactSceneStats | null;
  /** Instancing diagnostics: live instanced occurrences and templates, and whether the GPU-driven pool was requested and engaged. */
  getInstancingStats?(): GpuInstancingStats & { occurrences: number; templates: number };
  /** The viewport has supplied the complete flat-source snapshot for this Scene. */
  isTriangleCountReplayComplete?(): boolean;
  setTriangleCountReplayComplete?(complete: boolean): void;
  getBounds(): {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
  } | null;
  getEntityBoundingBox(expressId: number): BoundingBox | null;
  /**
   * The resolved local→world placement transform for one entity: row-major
   * 4×4 (16 numbers), `Float64Array` for full georeferenced precision.
   * Pairs with {@link getEntityLocalBounds} to reconstruct an entity's true
   * oriented world box — `getEntityBoundingBox` above is post-transform and
   * world-axis-aligned instead (#4357).
   */
  getEntityTransform(expressId: number): Float64Array | null;
  /**
   * An entity's bounds in its OWN local (pre-transform) frame, unioned across
   * every occurrence sharing the `expressId` — unlike `getEntityBoundingBox`,
   * which is a post-transform, world-axis-aligned box and cannot be unioned
   * meaningfully across differently-placed occurrences (#4357).
   */
  getEntityLocalBounds(
    expressId: number,
  ): { min: [number, number, number]; max: [number, number, number] } | null;

  // ─── Instanced geometry ──────────────────────────────────────────────
  /**
   * Upload one decoded shard. `upcoming` is how many opaque occurrences the
   * caller will upload after it: a stored scene knows its total, so a requested
   * GPU instance pool engages before the first upload instead of re-uploading
   * every template once the threshold is crossed.
   */
  addInstancedShard(
    device: GPUDevice,
    shard: DecodedInstancedShard,
    modelIndex?: number,
    upcoming?: number,
  ): void;
  getAllInstancedMeshData(): MeshData[];
  getInstancedMeshDataPieces(expressId: number): MeshData[] | undefined;
  /**
   * O(1) instanced-membership test. `getInstancedMeshDataPieces` MATERIALIZES
   * world-space triangles per occurrence, so it is never the right way to ask
   * whether an id exists.
   */
  isInstancedEntity(expressId: number): boolean;
  getInstancedEntityBounds(expressId: number): BoundingBox | null;
  getInstancedEntityCount(): number;
  getInstancedEntityIds(drawnPassOnly?: boolean): IterableIterator<number>;
  /** Tracks occurrence membership independently of draw-pass visibility. */
  getInstancedEntityRevision?(): number;
  /** Whether a model in the scene received keyed shards: the global instance plan applied to it. Optional so other
   *  `SceneContents` implementers keep compiling; absent reads as no. */
  hasKeyedTemplates?(): boolean;
  /** The keyed-record join (global instance plan); `enabled` is on by default, false opts the scene out. */
  readonly keyedInstancing?: { enabled: boolean };
  getInstancedModelIndices(): number[];
  removeInstancedTemplatesForModel(modelIndex: number): number;
  setInstancedVisible(visible: boolean): void;

  // ─── Authoring mutations ─────────────────────────────────────────────
  removeMeshesForEntities(expressIds: Iterable<number>): number;
  /**
   * Draw the named entities' compact meshes from buckets, as an edit of them needs. An edit does this itself; call it
   * first where nothing may have changed yet if memory runs out in it. Optional so other implementers keep compiling.
   */
  demoteCompact?(selection?: { ids: Iterable<number> }): boolean;
  /** Run synchronous element moves together. Call save before writing any additional flat arrays outside the scene. */
  withEntityMoves?(apply: (save: (mesh: MeshData, rotates: boolean) => void) => number): number;
  /** `beforeWrite` observes a flat piece immediately before its vertex buffers change. */
  translateMeshesForEntities(updates: Map<number, [number, number, number]>, beforeWrite?: (mesh: MeshData) => void): number;
  /** Move only the entity's GPU-instanced occurrences. Optional so other `SceneContents` implementers keep compiling. */
  translateInstancedEntity?(expressId: number, delta: [number, number, number]): boolean;
  /** Where the entity's first GPU-instanced occurrence stands before frame, heading and model offset, moves included. Optional likewise. */
  getInstancedEntitySource?(expressId: number): [number, number, number] | null;
  /** What `delta`, as drawn, moves the entity's first GPU-instanced occurrence by before frame and heading; null when it has none. Optional likewise. */
  instancedSourceMove?(expressId: number, delta: readonly [number, number, number]): [number, number, number] | null;
  rotateMeshesForEntities(
    updates: Map<number, { angle: number; pivot: [number, number, number] }>,
    beforeWrite?: (mesh: MeshData) => void,
  ): number;
  /**
   * Turn `modelIndex`'s GPU-instanced occurrences about the render-frame
   * pivot `(pivot[0], *, pivot[2])`; `angle === 0` clears the rotation
   * (#4890). The GPU-instanced counterpart to `Renderer.setModelTranslation`
   * — flat/authored/batched geometry rotates through the viewer's bake, not
   * this method.
   */
  setModelRotation(
    modelIndex: number,
    angle: number,
    pivot: readonly [number, number, number],
  ): boolean;

  // ─── Colour overrides ────────────────────────────────────────────────
  setColorOverrides(
    overrides: Map<number, [number, number, number, number]>,
    device: GPUDevice,
    pipeline: RenderPipeline,
  ): void;
  /**
   * The overrides currently installed, or null when nothing is painted. The
   * store's `pendingColorUpdates` is a one-shot signal that is nulled after it
   * flushes, so this retained map is the only readable record of what is
   * painted — `useColorOverlaySync` re-hands it back to `setColorOverrides` so
   * meshes that streamed in after the flush get their colour (#3890).
   */
  getColorOverrides(): ReadonlyMap<number, readonly [number, number, number, number]> | null;
  clearColorOverrides(): void;
  updateMeshColors(
    updates: Map<number, [number, number, number, number]>,
    device: GPUDevice,
    pipeline: RenderPipeline,
  ): void;

  // ─── Residency and chunking ──────────────────────────────────────────
  setSpatialChunking(config: SpatialChunkingConfig | null): void;
  setLodBuildsEnabled(enabled: boolean): void;
  setHostResidencyBudget(bytes: number | null): void;
  setGpuResidencyBudget(bytes: number | null): void;
  setColdGeometryProvider(provider: ColdGeometryProvider | null): void;
  hasResidencyRestoreWork(): boolean;
  processResidencyRestores(
    device: GPUDevice,
    pipeline: RenderPipeline,
    budgetMs?: number,
  ): number;
  drainColdTier(): Promise<void>;
  getResidentCpuBytes(): number;
  getResidentGpuBytes(): ResidentGpuBytes;

  // ─── Teardown ────────────────────────────────────────────────────────
  clearFlatGeometry(): void;
  /** Preserve only exactly matching committed appearance owners during source rebuild. */
  clearFlatGeometryForRebuild?(geometry: readonly MeshData[], models: ReadonlySet<number>, sourceGeometry?: readonly MeshData[]): void;
  clear(): void;
}
