/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bottom layer of `Scene`: its state, constructor and change signals.
 *
 * Every instance field is declared here, in initialisation order, so the
 * `scene-*-layer.ts` classes above add methods only and cannot reorder
 * initialisers. The abstract members are what the helpers built by those
 * initialisers call back into.
 */

import type { ReleasedMembershipHooks } from './released-template-membership.js';
import { GeometryChangeSignal } from './geometry-change-signal.js';
import { SceneTriangleCounts } from './triangle-counts.js';
import type { InstancedTemplateGPU, InstancedOccurrence, InstancedTemplateCpu } from './scene-instance-types.js';
import { InstanceSuppression } from './scene-instance-suppression.js';
import { gpuCodec } from './gpu-codec-loader.js';
import { SceneSnapshotLifecycle } from './scene-snapshot-lifecycle.js';
import type { SceneCompact } from './scene-compact.js';
import { KeyedInstancing } from './scene-keyed-instancing.js';
import type { createSceneAppearancePreview, SceneAppearanceAccess } from './scene-appearance-preview.js';
import type { AppearanceBuckets } from './scene-appearance-buckets.js';
import { AuthoredPreparationRegistry } from './scene-authored-owner.js';
import type { TexturedMesh, TexturedSource } from './textured-drawable.js';
import { RgbaTexturePool } from './rgba-texture-pool.js';
import type { Mesh, BatchedMesh } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';
import { SceneBoundsMap } from './scene-instance-bounds.js';
import type { BoundingBox } from './scene-raycaster.js';
import { StreamAssembly } from './scene-stream-assembly.js';
import type { PrecisionBucket } from './scene-bucket-routing.js';
import type { SceneInstancedAppearanceState } from './scene-instanced-appearance.js';
import { SceneInstancePool } from './scene-gpu-instancing.js';
import { SceneGpuBatches } from './scene-gpu-batches.js';
import type { SpatialChunkingConfig } from './chunk-grid.js';
import type { BatchQuantization } from './scene-derived-batches.js';
import { EntityColorTable } from './entity-color-table.js';
import { VisibilityEpochTracker } from './visibility-epoch.js';
import { BatchUseFrames, type ColdGeometryProvider } from './residency.js';
import { SubsetParentResidency } from './scene-subset-residency.js';
import { ModelTranslations } from './model-translation.js';
import { DerivedMeshProvenance } from './scene-derived-mesh-provenance.js';
import { StreamingFragmentPieces } from './scene-fragment-pieces.js';
import type { PartialBatchCaches } from './partial-batch-cache.js';

/** The device each scene's GPU codec was fed from. */
export const sceneCodecDevices = new WeakMap<SceneCore, GPUDevice>(), freeSceneCodec = (s: SceneCore, d = sceneCodecDevices.get(s)): void => { gpuCodec?.free(d); };

export abstract class SceneCore {
  meshes: Mesh[] = [];
  batchedMeshes: BatchedMesh[] = [];                        // flat render array (rebuilt from buckets)
  protected readonly gpuBatches = new SceneGpuBatches();              // opt-in GPU-tessellated batches
  buckets: Map<string, PrecisionBucket> = new Map();            // bucketKey -> consolidated bucket state
  meshDataBucket: Map<MeshData, PrecisionBucket> = new Map();   // reverse lookup: MeshData -> owning bucket
  protected derivedMeshProvenance = new DerivedMeshProvenance();
  modelTranslations = new ModelTranslations();
  meshDataMap: Map<number, MeshData[]> = new Map();         // Map expressId -> MeshData[] (for lazy buffer creation, accumulates multiple pieces)
  boundingBoxes: Map<number, BoundingBox> = new SceneBoundsMap(this);      // Map expressId -> bounding box (computed lazily)
  /** Ids whose `boundingBoxes` entry does not yet fold resident `meshDataMap` pieces (#15027). */
  flatBoundsUnfolded: Set<number> = new Set();
  texturedMeshes: TexturedMesh[] = [];                      // #961: IFC surface-textured meshes (own buffers/texture/bindGroup)
  /** Uploaded field identities: preview wrappers share them, distinct pieces need not. */
  texturedSources = new WeakMap<TexturedMesh, TexturedSource>();
  /** #1781: GPU textures shared across meshes, keyed by `MeshTextureRef.textureId`
   *  (one `IfcImageTexture` → one upload, sampled by every face set mapping it).
   *  Refcounted: entries die when the last referencing mesh is removed / on clear(). */
  sharedTextures = new Map<number, { texture: GPUTexture; refs: number }>();
  rgbaTexturePool = new RgbaTexturePool();
  appearanceController?: ReturnType<typeof createSceneAppearancePreview>;
  appearanceBuckets?: AppearanceBuckets;
  appearanceAccessState?: SceneAppearanceAccess;
  authoredGeneration = 0;
  // Bumped wherever what a CPU pick can hit changes: see getPickGeometryRevision() (#8998).
  private pickGeometryRevision = 0;
  private pickHitsKept = 0; // those of its bumps that called no earlier hit into question: see getPickIdentityRevision()
  releasedMembership?: ReleasedMembershipHooks; clearEpoch = 0; replayEpoch = 0; // hooks: a released-scene recovery installs them; clear() moves clearEpoch (new content); every flat clear (reshape, recovery reset) moves replayEpoch (#10264)
  triangleCounts = new SceneTriangleCounts();
  protected geometryChanges = new GeometryChangeSignal();
  protected deferredInstancedCpuReleaseEpoch: number | null = null;
  constructor(
    readonly requestRenderAfterInstanceRecovery?: () => void,
    private readonly canPickSnapshot?: (withInstanced: boolean) => boolean,
    readonly reportInstanceRecoveryFailure?: (error: unknown) => void,
  ) {}
  /**
   * `hits` is 'keep' when every element drawn before is still there, with the same id, place and visibility:
   * a rebuild or upload of the same geometry, a release of its CPU copy, or elements added.
   */
  bumpPickGeometryRevision(hits: 'void' | 'keep' = 'void'): void {
    this.pickGeometryRevision++;
    if (hits === 'keep') this.pickHitsKept++;
    this.geometryChanges.changed();
  }
  onGeometryChange(listener: () => void): () => void { return this.geometryChanges.subscribe(listener); }
  private triangleCountHost() { return { instances: this.instancedEntityMap, templates: this.instancedTemplates, direct: this.snapshots.directTriangles }; }
  getTriangleCounts(): ReadonlyMap<number, number> | null { return this.triangleCounts.read(this.triangleCountHost(), this.pickGeometryRevision, this.snapshots.hydrating); }
  isTriangleCountReplayComplete(): boolean { return this.triangleCounts.isReplayComplete(); }
  setTriangleCountReplayComplete(complete: boolean): void { if (this.triangleCounts.setReplayComplete(complete)) this.geometryChanges.changed(); }
  authoredPreparations = new AuthoredPreparationRegistry();

  texturedDevice?: GPUDevice;                               // #961: cached for textured-mesh re-upload on translate
  /** GPU-instancing: unique templates + per-occurrence buffers (fed by
   *  addInstancedShard). SLOT-STABLE and therefore SPARSE: a per-model removal
   *  (`removeInstancedTemplatesForModel`) leaves `undefined` holes instead of
   *  splicing, because `InstancedOccurrence.templateIndex` holds the slot by
   *  value and a splice would silently repoint every later occurrence at the
   *  wrong template. New templates always append at `length`; freed slots are
   *  never recycled. Iterate `getInstancedTemplates()` (compacted, cached) for
   *  the draw/pick/accounting walks — never this array directly. */
  instancedTemplates: (InstancedTemplateGPU | undefined)[] = [];
  /** GPU-driven instancing: occurrence tables + compute cull (scene-gpu-instancing.ts). No pool = the per-template path. */
  readonly instancePool = new SceneInstancePool();
  /** Compacted live view of `instancedTemplates`, rebuilt on mutation. */
  liveInstancedTemplates: InstancedTemplateGPU[] = [];
  protected instancedVisible = true;                                  // GPU-instancing: hidden in Types view mode (instanced geometry is class-0 occurrences)
  protected instancedEntityRevision = 0;
  instancedEntityMap: Map<number, InstancedOccurrence[]> = new Map(); // express_id -> occurrences, for per-instance selection/overlay patching
  /** Compact CPU geometry per template, slot-aligned with `instancedTemplates`
   *  (so equally sparse) for CPU consumers. Also emptied wholesale on geometry
   *  release — every reader already tolerates a missing entry. */
  instancedTemplateCpu: (InstancedTemplateCpu | undefined)[] = [];
  readonly keyedInstancing = new KeyedInstancing(); // model-wide templates of keyed shards (global instance plan)
  instancedDevice?: GPUDevice;                              // cached for per-instance flag/colour writeBuffer updates
  instancedSelected: Set<number> = new Set();              // currently flag-selected instanced express_ids
  protected instancedSelectedItemExpressId?: number; protected instancedSelectedItemId?: number;  // #4382: RenderOptions.selectedItemId
  readonly instanceSuppression = new InstanceSuppression((id) => {
    if (this.instancedDevice) this.writeInstanceFlags(this.instancedDevice, id);
    this.boundingBoxes.delete(id);
    this.flatBoundsUnfolded.delete(id);
    if (!this.instanceSuppression.has(id)) this.recomputeInstancedBounds(id);
    else if (!this.meshDataMap.has(id)) {
      const flat = this.modelTranslations.releasedEntityBounds(id);
      if (flat) this.boundingBoxes.set(id, flat);
    }
    this.evictHighlightMeshes(id);
    this.instancedEntityRevision++; this.geometryChanges.changed();
  });
  instancedHidden: Set<number> = new Set();               // currently hidden instanced express_ids (hide/isolate)
  protected readonly tombstonedTemplates = new Set<number>();         // template slots holding a deleted entity's records (#10639)
  instancedOverridden: Set<number> = new Set();            // currently colour-overridden instanced express_ids
  instancedGhosted = new Map<number, number>();            // instanced express_ids faded by X-Ray or a per-element alpha (#13179) -> written alpha
  protected readonly instancedAppearance: SceneInstancedAppearanceState = SceneCore.createInstancedAppearanceState(this);
  private static createInstancedAppearanceState(owner: SceneCore): SceneInstancedAppearanceState {
    return {
      get instancedTemplates() { return owner.instancedTemplates; },
      get instancedTemplateCpu() { return owner.instancedTemplateCpu; },
      get instancedEntityMap() { return owner.instancedEntityMap; },
      get instancedEntityRevision() { return owner.instancedEntityRevision; },
      uniformGhost: null,
      get instancedDevice() { return owner.instancedDevice; },
      get instancePool() { return owner.instancePool; },
      get instanceSuppression() { return owner.instanceSuppression; },
      get tombstonedTemplates() { return owner.tombstonedTemplates; },
      get instancedVisibilityEpochs() { return owner.instancedVisibilityEpochs; },
      directHiddenModelIndices: () => owner.snapshots.directHiddenModelIndices(),
      get instancedSelected() { return owner.instancedSelected; },
      set instancedSelected(value) { owner.instancedSelected = value; },
      get instancedSelectedItemExpressId() { return owner.instancedSelectedItemExpressId; },
      set instancedSelectedItemExpressId(value) { owner.instancedSelectedItemExpressId = value; },
      get instancedSelectedItemId() { return owner.instancedSelectedItemId; },
      set instancedSelectedItemId(value) { owner.instancedSelectedItemId = value; },
      get instancedHidden() { return owner.instancedHidden; },
      set instancedHidden(value) { owner.instancedHidden = value; },
      get instancedOverridden() { return owner.instancedOverridden; },
      set instancedOverridden(value) { owner.instancedOverridden = value; },
      get instancedGhosted() { return owner.instancedGhosted; },
      set instancedGhosted(value) { owner.instancedGhosted = value; },
      get instancedOverrideColors() { return owner.instancedOverrideColors; },
      set instancedOverrideColors(value) { owner.instancedOverrideColors = value; },
      get instancedGhostDirty() { return owner.instancedGhostDirty; },
      set instancedGhostDirty(value) { owner.instancedGhostDirty = value; },
      get instancedHasTransparent() { return owner.instancedHasTransparent; },
      set instancedHasTransparent(value) { owner.instancedHasTransparent = value; },
      get instancedGhostTransparent() { return owner.instancedGhostTransparent; },
      set instancedGhostTransparent(value) { owner.instancedGhostTransparent = value; },
      get lastInstancedVisibilityVersion() { return owner.lastInstancedVisibilityVersion; },
      set lastInstancedVisibilityVersion(value) { owner.lastInstancedVisibilityVersion = value; },
      get instancedVisibilityDirty() { return owner.instancedVisibilityDirty; },
      set instancedVisibilityDirty(value) { owner.instancedVisibilityDirty = value; },
    };
  }
  // The colours the instanced channel was last overridden with. Ghosting reads
  // THIS rather than the flat path's `colorOverrides`: the two are set by
  // different calls and can diverge, and a fade must compose with whatever is
  // actually on the instance buffer.
  instancedOverrideColors: ReadonlyMap<number, readonly [number, number, number, number]> | null = null;
  // Set when something OTHER than the ghost set changed the instance colour
  // bytes — a shard streaming in, or an override applied/dropped. The
  // membership diff cannot see those, so without this an occurrence can sit
  // solid while the set says it is ghosted (#2606 review).
  protected instancedGhostDirty = false;
  instancedHasTransparent = false;                         // an override made some instanced occurrence translucent
  protected instancedGhostTransparent = false;                       // X-Ray ghosting made some instanced occurrence translucent
  // Content-based change guard for setInstancedVisibility — same contract as
  // RenderOptions.hiddenIds (in-place mutation and fresh identical Sets both
  // behave), keeping the instanced path in lockstep with the batched path.
  private readonly instancedVisibilityEpochs = new VisibilityEpochTracker();
  protected lastInstancedVisibilityVersion = -1;
  instancedVisibilityDirty = false;                       // set when a new shard adds occurrences → re-apply visibility

  // Buffer-size-aware bucket splitting: when a single color group's geometry
  // would exceed the GPU maxBufferSize, overflow is directed to a new
  // sub-bucket with a suffixed key (e.g. "500|500|500|1000#1"). This keeps
  // all downstream maps single-valued and the rendering code unchanged.
  activeBucketKey: Map<string, string> = new Map(); // base colorKey -> current active bucket key
  // Spatial chunking (issue #1682 phase 2): when set, bucket base keys gain a
  // grid-cell prefix so batches are spatially compact and cullable. Null = off
  // (plain colour bucketing, the historical behaviour).
  spatialChunking: SpatialChunkingConfig | null = null;
  // GPU residency budget (issue #1682 phase 3a): when set, bucket-owned
  // batches not drawn recently are evicted (GPU buffers destroyed, CPU
  // meshData + metadata shell kept) once their combined bytes exceed the
  // budget, and rebuilt on demand when the draw loop wants them again.
  gpuBudgetBytes: number | null = null;
  residencyFrame = 0;                                  // bumped once per render()
  lastDrawnFrame = new BatchUseFrames();               // batch.id -> residencyFrame, own buffers vs pieces (#9050)
  residencyRestoreQueue: Set<string> = new Set();      // bucket keys awaiting re-upload
  readonly subsetResidency = new SubsetParentResidency(this); // #9050
  protected residencyOverBudgetWarned = false;
  // Cold tier (issue #1682 phase 3b): warm buckets (GPU-evicted, CPU kept)
  // can additionally drop their CPU meshData when a HOST budget is set and a
  // cold-storage provider (v13 cache chunks) can restore it on demand.
  // hot = GPU+CPU, warm = CPU only, cold = metadata shell only.
  protected coldProvider: ColdGeometryProvider | null = null;
  protected hostBudgetBytes: number | null = null;
  coldBuckets: Set<string> = new Set();                // CPU dropped, provider-restorable
  dirtyBuckets: Set<string> = new Set();               // diverged from disk (recolour/move/remove)
  protected coldRestoresInFlight: Map<string, Promise<void>> = new Map();
  protected readonly hostBudgetWarning = { emitted: false };
  protected hostEnforceCountdown = 0;
  readonly hostEvictionListeners = new Set<() => void>();
  // LOD1 builds (issue #1682 phase 5): off unless the app enables them.
  lodBuildsEnabled = false;
  // 12-byte quantized batch vertices (issue #1682 phase 6): off unless the
  // renderer probed its quantized pipelines and enabled it.
  quantizedBatchesEnabled = false;
  protected quantizedProbes = 0;
  // True while a (possibly time-sliced) finalize rebuild is running. The
  // preamble clears streamingFragments synchronously, so hasStreamingFragments
  // alone under-reports "still settling" — settle-sensitive consumers
  // (post-load telemetry) must also check this.
  finalizeInProgress = false;
  readonly snapshots = new SceneSnapshotLifecycle(this, (withInstanced) => this.canPickSnapshot?.(withInstanced) === true);
  /** Meshes drawn from compact pages instead of buckets, and the way back (scene-compact.ts); null until `loadCompactPages` resolved and a mesh was queued. */
  compact: SceneCompact | null = null;
  nextSplitId: number = 0; // Monotonic counter for sub-bucket keys
  nextBatchId: number = 0; // Monotonic counter for unique batch identifiers
  // Per-model shared origins keep all colours and highlights bit-coincident
  // without narrowing the distance between federated models into f32 vertices.
  sharedFrameOrigins = new Map<number, [number, number, number]>();
  /** Meshes whose bucket key ends in `LATTICE_KEY_SUFFIX`: the lattice would crumple their entity (#11444). */
  readonly offLattice = new WeakSet<MeshData>();
  cachedMaxBufferSize: number = 0; // device.limits.maxBufferSize * safety factor (set on first use)

  // Sub-batch cache for partially visible batches (PERFORMANCE FIX)
  // Key = requesting slot's sourceBatchKey + ":" + sorted visible expressIds hash
  // This allows rendering partially visible batches as single draw calls instead of 10,000+ individual draws
  protected partialBatchCache: Map<string, BatchedMesh> = new Map();
  protected partialBatchCacheKeys: Map<string, string> = new Map(); // sourceBatchKey -> current cache key (for invalidation)
  // sourceBatchKey -> visibility/override epoch its cached partial batch was
  // built for. Lets getOrCreatePartialBatch return the cached clone WITHOUT
  // re-sorting + re-hashing every visible id each frame while the epoch holds
  // (issue: O(elements) per-frame work under hide/isolate). See render loop.
  protected partialBatchCacheVersions: Map<string, number> = new Map();
  /** The three maps above as one record, so the eviction paths in
   *  `partial-batch-cache.ts` can keep them consistent together. Same Map
   *  objects, not copies — they are only ever cleared, never reassigned. */
  readonly partialCaches: PartialBatchCaches = {
    batches: this.partialBatchCache,
    keys: this.partialBatchCacheKeys,
    versions: this.partialBatchCacheVersions,
  };

  // Colour overrides shade in the base pass from this per-entity table (#6076,
  // entity-color-table.ts): no geometry copies, nothing to rebuild on stream.
  protected readonly entityColorTable = new EntityColorTable();
  // Defensively-typed: the renderer is the sole writer (via setColorOverrides),
  // external readers go through getColorOverrides() and get a ReadonlyMap.
  colorOverrides: ReadonlyMap<number, readonly [number, number, number, number]> | null = null;
  // Bumped whenever the colour-override set changes. The partial sub-batch's
  // visible subset depends on override promotion (splitVisibleIdsByPromotion),
  // so the render loop folds this into the partial-batch cache epoch to keep the
  // per-frame fast path correct when overrides change with no visibility change.
  protected colorOverrideGeneration = 0;

  // Streaming optimization: track pending batch rebuilds
  pendingBatchKeys: Set<string> = new Set();
  // Temporary fragment batches created during streaming for immediate rendering.
  // Destroyed and replaced by proper merged batches in finalizeStreaming().
  streamingFragments: BatchedMesh[] = [];
  readonly fragmentPieces = new StreamingFragmentPieces();
  // Buckets that received streamed meshes since the last finalize — the only
  // ones a finalize re-groups and rebuilds (#5358).
  streamedBucketKeys: Set<string> = new Set();
  /** Indices the transient streaming-fragment pass may still draw; see limitStreamingFragments. */
  streamingFragmentIndexBudget = Number.POSITIVE_INFINITY; // read by compact-moves.ts
  /** Topology verdicts and fragment runs of the current stream (finalize assembles from them). */
  readonly streamWork = new StreamAssembly();

  // ─── Mesh command queue ────────────────────────────────────────────
  // Decouples React state updates from GPU work.  Callers push meshes
  // via queueMeshes() (instant, no GPU), and the animation loop drains
  // the queue via flushPending() with a per-frame time budget.
  meshQueue: MeshData[] = [];
  meshQueueReadIndex: number = 0;

  geometryReleased: boolean = false;
  ephemeralStreamingMode: boolean = false;
  ephemeralConsolidate: boolean = false;

  arenaCopySource = false;

  /** Changes whenever what a CPU pick (raycast, snap) can hit may have changed: pieces added or dropped, their positions, the batch and textured lists the pick walks, instances. Selection highlight meshes, recolours and GPU or host residency demotion keep it (#8998). */
  getPickGeometryRevision(): number { return this.pickGeometryRevision; }

  /** @internal Moves when a GPU pick already in flight may name an element that was edited, removed, moved, hidden or relabelled (#15593). A rebuild of the same elements keeps it. */
  getPickIdentityRevision(): number { return this.pickGeometryRevision - this.pickHitsKept; }

  protected externalGpuBytesProvider: (() => number) | null = null;

  // Implemented by the layers above; the field initialisers' helpers call them.
  abstract getBatchedMeshes(): BatchedMesh[];
  abstract getTexturedMeshes(): readonly TexturedMesh[];
  abstract hasPendingBatches(): boolean;
  abstract isFinalizeInProgress(): boolean;
  abstract getInstancedModelIndices(): number[];
  abstract getMaxBufferSize(device: GPUDevice): number;
  abstract clearFlatGeometry(): void;
  abstract removeInstancedTemplatesForModel(modelIndex: number): number;
  abstract addMeshData(meshData: MeshData): void;
  abstract splitMeshForStreaming(meshData: MeshData): MeshData[];
  abstract compactPages(): SceneCompact | null;
  abstract createBatchedMesh(
    meshes: MeshData[], color: [number, number, number, number],
    device: GPUDevice, pipeline: RenderPipeline, bucketKey?: string,
    quantization?: BatchQuantization, frameOrigin?: [number, number, number], ownerKey?: string,
  ): BatchedMesh;
  abstract dropPartialCacheForBatch(batch: BatchedMesh): void;
  abstract evictHighlightMeshes(expressId: number, hydratedOnly?: boolean): void;
  abstract writeInstanceFlags(device: GPUDevice, eid: number, directOnly?: boolean, tombstone?: boolean): void;
  protected abstract recomputeInstancedBounds(expressId: number): void;
}
