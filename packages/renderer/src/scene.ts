/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Scene graph and mesh management
 */

import { unionEntityWorldBounds } from './released-entity-bounds.js';
import type { ReleasedMembershipHooks } from './released-template-membership.js';
import { GeometryChangeSignal } from './geometry-change-signal.js';
import { SceneTriangleCounts } from './triangle-counts.js';
import { destroyInstancedTemplateGpu, type InstancedTemplateGPU, type InstancedOccurrence, type InstancedTemplateCpu } from './scene-instance-types.js';
import { createStaticGpuBuffer } from './gpu-static-upload.js';
import { createInstancedRteDeltaStream, invalidateInstancedRteDeltas } from './instanced-rte.js';
import { EMPTY_INSTANCED_CLASH_SNAPSHOT, iterateInstancedPieces, materializeInstances, type InstancedClashSnapshot } from './scene-instance-materialization.js';
import type { SceneInstancedPiece } from './scene-contents.js';
import { InstanceSuppression } from './scene-instance-suppression.js';
import { createSceneBatch } from './scene-batch-upload.js'; import { getGpuCodecFor, gpuCodec } from './gpu-codec-loader.js';
import { SceneSnapshotLifecycle, type SceneSnapshotHost } from './scene-snapshot-lifecycle.js';
import type { CompactSceneStats, SceneCompact, SceneCompactHost } from './scene-compact.js';
import { createCompactPages } from './compact-page-deps.js';
import { copyMeshShell, materializeCompactMeshes } from '@ifc-lite/geometry/compact';
import type { SceneCaptureCallback, SceneCaptureDrop, SceneSnapshot } from './scene-snapshot.js';
import { flushQueuedMeshes } from './scene-flush.js';
import { uploadInstancedTemplate, type InstanceUploadHost } from './scene-instance-upload.js';
import { KeyedInstancing } from './scene-keyed-instancing.js';
import { createSceneAppearancePreview, rebindSceneAppearanceAccess, type SceneAppearanceAccess } from './scene-appearance-preview.js';
import { AppearanceBuckets } from './scene-appearance-buckets.js';
import { AuthoredPreparationRegistry, prepareSceneAuthoredOwner } from './scene-authored-owner.js';
import { captureTexturedSource, findTexturedDrawable, type TexturedMesh, type TexturedSource } from './textured-drawable.js';
export type { TexturedMesh } from './textured-drawable.js';
import { interleaveTexturedVertices } from './textured-vertices.js';
import { RgbaTexturePool } from './rgba-texture-pool.js';
import { splitMeshForStreaming } from './scene-stream-split.js';
import { visitSceneCpuGeometry, type CpuGeometryVisitor, type SceneCpuGeometryHost } from './cpu-geometry-visit.js';
import type { Mesh, BatchedMesh, Vec3, PickClipState } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import { hostsOtherEntities } from './mesh-entity-hosting.js';
import type { RenderPipeline } from './pipeline.js';
import type { IndividualMeshFrame } from './individual-mesh-upload.js';
import { BATCH_CONSTANTS } from './constants.js';
import {
  type BoundingBox,
  type RaycastHit,
  prepareRayDirInv,
  raycastBoundingBoxes,
  raycastTriangles,
  rayIntersectsBox,
} from './scene-raycaster.js';
import { selectBoundingBoxesInRect, type RectangleRteFrame } from './scene-rect-select.js';
import { splitMeshDataForBufferLimit, cachedWorldAabb, worldAabbFromPieces, worldAabbOfPieceLists, unionOfBoxes, destroyGpuResources, topologySafeBatchOrigin } from './scene-geometry.js';
import { MODEL_FRAME, meshesNearFrame, originPreservesTriangleTopology, TopologyMemo } from './scene-precision.js';
import { drawableOrigin, filterRefusedMeshes } from './renderable-coordinates.js';
import { StreamAssembly } from './scene-stream-assembly.js';
import { mergeSameColorPieces } from './scene-mesh-pieces.js';
import type { ColdResidencyHost } from './scene-cold-residency.js';
import { hashGeometry } from './mesh-geometry-hash.js';
import { LATTICE_KEY_SUFFIX, markOffLattice, resolvePrecisionBucket, type PrecisionBucket } from './scene-bucket-routing.js';
import { residentBatchBytes, sumResidentGpuBytes, type ResidentGpuBytes } from './render-stats.js';
import { originalColorWithAlpha, writeOccurrenceColor, type OccurrenceColorWriter } from './instanced-override-color.js';
import { writeInstanceLane } from './instance-lane-write.js';
import type { GpuInstancePool } from './gpu-instance-pool.js';
import { engageGpuInstancePool, SceneInstancePool, type GpuInstancingStats, type PoolEngageHost } from './scene-gpu-instancing.js';
import { SceneGpuBatches } from './scene-gpu-batches.js';
import { bucketBaseKeyFor, colorKey, type ChunkAnchorSource, type MaterialKeySource, type SpatialChunkingConfig } from './chunk-grid.js';
import { cloneOverrides, inheritedQuantization, type BatchQuantization } from './scene-derived-batches.js';
import { EntityColorTable, entityIdPageKey } from './entity-color-table.js';
import { VisibilityEpochTracker } from './visibility-epoch.js';
import { entityIdSetsEqual } from './visibility-epoch.js';
import { isEntityVisible } from './entity-visibility.js';
import { planInstancedGhosting } from './instanced-ghost-plan.js';
import { BatchUseFrames, residentCpuBytes, selectEvictions, type ResidencyShell, type ColdGeometryProvider } from './residency.js';
import { SubsetParentResidency, type SceneSubsetResidencyHost } from './scene-subset-residency.js';
import { OPAQUE_ALPHA_CUTOFF } from './overlay-routing.js';
import { translateSceneModel, rotateSceneModelInstances, releaseInstanceVertices, refreshTexturedBounds } from './scene-model-translation.js';
import { ModelTranslations, assertModelTranslation, assertModelYaw, yawEqual, type ModelYaw } from './model-translation.js';
import { unionInstancedWorldAabb as unionInstanceBounds } from './scene-instance-bounds.js';
import { DerivedMeshProvenance } from './scene-derived-mesh-provenance.js';
import { bucketModelIndex, forgetEmptyModelFrames, rebuildSceneBatches } from './scene-batch-rebuild.js';
import { regroupStreamedBuckets, type FinalizeRegroup } from './scene-finalize-regroup.js';
import { StreamingFragmentPieces, groupStreamingPieces } from './scene-fragment-pieces.js';
import { perfCount, perfCounters, perfTally, type LoadTrace } from '@ifc-lite/load-trace';
import {
  dropAllPartialCaches as dropAllPartialCachesIn,
  dropPartialCacheForBatch as dropPartialCacheForBatchIn,
  retireUnusedAlphaSlots as retireUnusedAlphaSlotsIn,
  type PartialBatchCaches,
} from './partial-batch-cache.js';
import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import {
  prepareInstancedRender,
  foldOccurrenceWorldBox,
  INSTANCE_COLOR_OFFSET,
  INSTANCE_FLAGS_OFFSET,
  INSTANCE_FLAG_SELECTED,
  INSTANCE_FLAG_HIDDEN,
} from './instanced-render.js';
import { translateInstanceRecord } from './scene-instance-translation.js';
import { yieldToTask } from '@ifc-lite/data/yield';
import { tombstoneInstanceRecords } from './instanced-tombstones.js';
import { discardSceneGpuResourcesForRecovery, prepareSceneDeviceRecovery, repartitionHydratedRecoveryBucket, restoreSceneGpuResourcesAfterRecovery, type SceneDeviceRecoveryPreparation, type SceneRecoveryHost } from './scene-device-recovery.js';

// The cold tier is prepared only for scenes with a persisted geometry provider.
let coldResidency: typeof import('./scene-cold-residency.js') | undefined;
let loadingColdResidency: Promise<void> | undefined;
function prepareColdResidency(): Promise<void> {
  return loadingColdResidency ??= import('./scene-cold-residency.js').then(module => { coldResidency = module; })
    .catch(error => {
      loadingColdResidency = undefined;
      console.warn('[Scene] cold residency could not be loaded:', error);
    });
}
const coldResidencyDeps = {
  selectEvictions, hashGeometry, copyMeshShell: (mesh: MeshData) => materializeCompactMeshes([copyMeshShell(mesh)])[0], repartitionHydratedRecoveryBucket, // a cache v29 compact member is f32 again
  latticeSuffix: LATTICE_KEY_SUFFIX, vertexBytes: BATCH_CONSTANTS.BYTES_PER_VERTEX,
};

/**
 * One GPU-uploaded instanced template: unique geometry (slot-0 vertex + index
 * buffers, 28-byte pos+norm+entityId vertex matching the flat layout) drawn once
 * per occurrence via a per-instance buffer at slot 1 and
 * `drawIndexed(indexCount, instanceCount)`. Buffers are Scene-owned, freed in clear().
 */
export type { InstancedTemplateGPU } from './scene-instance-types.js';
const EMPTY_INSTANCED_TEMPLATES: readonly InstancedTemplateGPU[] = [];
export { computeFlushChunkEnd } from './scene-flush.js';
const sceneCodecDevices = new WeakMap<Scene, GPUDevice>(), freeSceneCodec = (s: Scene, d = sceneCodecDevices.get(s)): void => { gpuCodec?.free(d); };
export class Scene {
  private meshes: Mesh[] = [];
  private batchedMeshes: BatchedMesh[] = [];                        // flat render array (rebuilt from buckets)
  private readonly gpuBatches = new SceneGpuBatches();              // opt-in GPU-tessellated batches
  private buckets: Map<string, PrecisionBucket> = new Map();            // bucketKey -> consolidated bucket state
  private meshDataBucket: Map<MeshData, PrecisionBucket> = new Map();   // reverse lookup: MeshData -> owning bucket
  private derivedMeshProvenance = new DerivedMeshProvenance();
  private modelTranslations = new ModelTranslations();
  private meshDataMap: Map<number, MeshData[]> = new Map();         // Map expressId -> MeshData[] (for lazy buffer creation, accumulates multiple pieces)
  private boundingBoxes: Map<number, BoundingBox> = new Map();      // Map expressId -> bounding box (computed lazily)
  private texturedMeshes: TexturedMesh[] = [];                      // #961: IFC surface-textured meshes (own buffers/texture/bindGroup)
  /** Uploaded field identities: preview wrappers share them, distinct pieces need not. */
  private texturedSources = new WeakMap<TexturedMesh, TexturedSource>();
  /** #1781: GPU textures shared across meshes, keyed by `MeshTextureRef.textureId`
   *  (one `IfcImageTexture` → one upload, sampled by every face set mapping it).
   *  Refcounted: entries die when the last referencing mesh is removed / on clear(). */
  private sharedTextures = new Map<number, { texture: GPUTexture; refs: number }>();
  private rgbaTexturePool = new RgbaTexturePool();
  private appearanceController?: ReturnType<typeof createSceneAppearancePreview>;
  private appearanceBuckets?: AppearanceBuckets;
  private appearanceAccessState?: SceneAppearanceAccess;
  private authoredGeneration = 0;
  // Bumped wherever what a CPU pick can hit changes: see getPickGeometryRevision() (#8998).
  private pickGeometryRevision = 0;
  private releasedMembership?: ReleasedMembershipHooks; private clearEpoch = 0; private replayEpoch = 0; // hooks: a released-scene recovery installs them; clear() moves clearEpoch (new content); every flat clear (reshape, recovery reset) moves replayEpoch (#10264)
  private triangleCounts = new SceneTriangleCounts();
  private geometryChanges = new GeometryChangeSignal();
  constructor(
    readonly requestRenderAfterInstanceRecovery?: () => void,
    private readonly canPickSnapshot?: (withInstanced: boolean) => boolean,
  ) {}
  private bumpPickGeometryRevision(): void { this.pickGeometryRevision++; this.geometryChanges.changed(); }
  onGeometryChange(listener: () => void): () => void { return this.geometryChanges.subscribe(listener); }
  private triangleCountHost() { return { instances: this.instancedEntityMap, templates: this.instancedTemplates }; }
  getTriangleCounts(): ReadonlyMap<number, number> | null { return this.triangleCounts.read(this.triangleCountHost(), this.pickGeometryRevision, this.snapshots.hydrating); }
  isTriangleCountReplayComplete(): boolean { return this.triangleCounts.isReplayComplete(); }
  setTriangleCountReplayComplete(complete: boolean): void { if (this.triangleCounts.setReplayComplete(complete)) this.geometryChanges.changed(); }
  private authoredPreparations = new AuthoredPreparationRegistry();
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

  private bindAppearanceAccess(device: GPUDevice, pipeline: RenderPipeline): SceneAppearanceAccess { return this.appearanceAccessState = rebindSceneAppearanceAccess(this.appearanceAccessState, this.appearanceAccess(device, pipeline)); }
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

  private texturedDevice?: GPUDevice;                               // #961: cached for textured-mesh re-upload on translate
  /** GPU-instancing: unique templates + per-occurrence buffers (fed by
   *  addInstancedShard). SLOT-STABLE and therefore SPARSE: a per-model removal
   *  (`removeInstancedTemplatesForModel`) leaves `undefined` holes instead of
   *  splicing, because `InstancedOccurrence.templateIndex` holds the slot by
   *  value and a splice would silently repoint every later occurrence at the
   *  wrong template. New templates always append at `length`; freed slots are
   *  never recycled. Iterate `getInstancedTemplates()` (compacted, cached) for
   *  the draw/pick/accounting walks — never this array directly. */
  private instancedTemplates: (InstancedTemplateGPU | undefined)[] = [];
  /** GPU-driven instancing: occurrence tables + compute cull (scene-gpu-instancing.ts). No pool = the per-template path. */
  private readonly instancePool = new SceneInstancePool();
  /** Compacted live view of `instancedTemplates`, rebuilt on mutation. */
  private liveInstancedTemplates: InstancedTemplateGPU[] = [];
  private instancedVisible = true;                                  // GPU-instancing: hidden in Types view mode (instanced geometry is class-0 occurrences)
  private instancedEntityRevision = 0;
  private instancedEntityMap: Map<number, InstancedOccurrence[]> = new Map(); // express_id -> occurrences, for per-instance selection/overlay patching
  /** Compact CPU geometry per template, slot-aligned with `instancedTemplates`
   *  (so equally sparse) for CPU consumers. Also emptied wholesale on geometry
   *  release — every reader already tolerates a missing entry. */
  private instancedTemplateCpu: (InstancedTemplateCpu | undefined)[] = [];
  readonly keyedInstancing = new KeyedInstancing(); // model-wide templates of keyed shards (global instance plan)
  hasKeyedTemplates(): boolean { return this.keyedInstancing.receivedKeyedShards; } // the global instance plan applied to a model here
  private instancedDevice?: GPUDevice;                              // cached for per-instance flag/colour writeBuffer updates
  private instancedSelected: Set<number> = new Set();              // currently flag-selected instanced express_ids
  private instancedSelectedItemExpressId?: number; private instancedSelectedItemId?: number;  // #4382: RenderOptions.selectedItemId
  private readonly instanceSuppression = new InstanceSuppression((id) => {
    if (this.instancedDevice) this.writeInstanceFlags(this.instancedDevice, id);
    this.boundingBoxes.delete(id);
    if (!this.instanceSuppression.has(id)) this.recomputeInstancedBounds(id);
    this.evictHighlightMeshes(id);
    this.instancedEntityRevision++; this.geometryChanges.changed();
  });
  private instancedHidden: Set<number> = new Set();               // currently hidden instanced express_ids (hide/isolate)
  private readonly tombstonedTemplates = new Set<number>();         // template slots holding a deleted entity's records (#10639)
  private instancedOverridden: Set<number> = new Set();            // currently colour-overridden instanced express_ids
  private instancedGhosted = new Map<number, number>();            // instanced express_ids faded by X-Ray or a per-element alpha (#13179) -> written alpha
  private readonly occurrenceWriter: OccurrenceColorWriter = { // the private writers, for writeOccurrenceColor
    writeInstanceColor: (d, eid, c) => this.writeInstanceColor(d, eid, c), writeOriginalInstanceColors: (d, eid, a) => this.writeOriginalInstanceColors(d, eid, a) };
  // The colours the instanced channel was last overridden with. Ghosting reads
  // THIS rather than the flat path's `colorOverrides`: the two are set by
  // different calls and can diverge, and a fade must compose with whatever is
  // actually on the instance buffer.
  private instancedOverrideColors: ReadonlyMap<number, readonly [number, number, number, number]> | null = null;
  // Set when something OTHER than the ghost set changed the instance colour
  // bytes — a shard streaming in, or an override applied/dropped. The
  // membership diff cannot see those, so without this an occurrence can sit
  // solid while the set says it is ghosted (#2606 review).
  private instancedGhostDirty = false;
  private instancedHasTransparent = false;                         // an override made some instanced occurrence translucent
  private instancedGhostTransparent = false;                       // X-Ray ghosting made some instanced occurrence translucent
  // Content-based change guard for setInstancedVisibility — same contract as
  // RenderOptions.hiddenIds (in-place mutation and fresh identical Sets both
  // behave), keeping the instanced path in lockstep with the batched path.
  private readonly instancedVisibilityEpochs = new VisibilityEpochTracker();
  private lastInstancedVisibilityVersion = -1;
  private instancedVisibilityDirty = false;                       // set when a new shard adds occurrences → re-apply visibility

  // Buffer-size-aware bucket splitting: when a single color group's geometry
  // would exceed the GPU maxBufferSize, overflow is directed to a new
  // sub-bucket with a suffixed key (e.g. "500|500|500|1000#1"). This keeps
  // all downstream maps single-valued and the rendering code unchanged.
  private activeBucketKey: Map<string, string> = new Map(); // base colorKey -> current active bucket key
  // Spatial chunking (issue #1682 phase 2): when set, bucket base keys gain a
  // grid-cell prefix so batches are spatially compact and cullable. Null = off
  // (plain colour bucketing, the historical behaviour).
  private spatialChunking: SpatialChunkingConfig | null = null;
  // GPU residency budget (issue #1682 phase 3a): when set, bucket-owned
  // batches not drawn recently are evicted (GPU buffers destroyed, CPU
  // meshData + metadata shell kept) once their combined bytes exceed the
  // budget, and rebuilt on demand when the draw loop wants them again.
  private gpuBudgetBytes: number | null = null;
  private residencyFrame = 0;                                  // bumped once per render()
  private lastDrawnFrame = new BatchUseFrames();               // batch.id -> residencyFrame, own buffers vs pieces (#9050)
  private residencyRestoreQueue: Set<string> = new Set();      // bucket keys awaiting re-upload
  private readonly subsetResidency = new SubsetParentResidency(this as unknown as SceneSubsetResidencyHost); // #9050
  private residencyOverBudgetWarned = false;
  // Cold tier (issue #1682 phase 3b): warm buckets (GPU-evicted, CPU kept)
  // can additionally drop their CPU meshData when a HOST budget is set and a
  // cold-storage provider (v13 cache chunks) can restore it on demand.
  // hot = GPU+CPU, warm = CPU only, cold = metadata shell only.
  private coldProvider: ColdGeometryProvider | null = null;
  private hostBudgetBytes: number | null = null;
  private coldBuckets: Set<string> = new Set();                // CPU dropped, provider-restorable
  private dirtyBuckets: Set<string> = new Set();               // diverged from disk (recolour/move/remove)
  private coldRestoresInFlight: Map<string, Promise<void>> = new Map();
  private readonly hostBudgetWarning = { emitted: false };
  private hostEnforceCountdown = 0;
  private readonly hostEvictionListeners = new Set<() => void>();
  // LOD1 builds (issue #1682 phase 5): off unless the app enables them.
  private lodBuildsEnabled = false;
  // 12-byte quantized batch vertices (issue #1682 phase 6): off unless the
  // renderer probed its quantized pipelines and enabled it.
  private quantizedBatchesEnabled = false;
  private quantizedProbes = 0;
  // True while a (possibly time-sliced) finalize rebuild is running. The
  // preamble clears streamingFragments synchronously, so hasStreamingFragments
  // alone under-reports "still settling" — settle-sensitive consumers
  // (post-load telemetry) must also check this.
  private finalizeInProgress = false;
  private readonly snapshots = new SceneSnapshotLifecycle(this as unknown as SceneSnapshotHost, (withInstanced) => this.canPickSnapshot?.(withInstanced) === true);
  /** Meshes drawn from compact pages instead of buckets, and the way back (scene-compact.ts); null until `loadCompactPages` resolved and a mesh was queued. */
  private compact: SceneCompact | null = null;
  private compactPages(): SceneCompact | null { return (this.compact ??= createCompactPages(this as unknown as SceneCompactHost)); } // also scene-snapshot-lifecycle.ts's host
  private nextSplitId: number = 0; // Monotonic counter for sub-bucket keys
  private nextBatchId: number = 0; // Monotonic counter for unique batch identifiers
  // Per-model shared origins keep all colours and highlights bit-coincident
  // without narrowing the distance between federated models into f32 vertices.
  private sharedFrameOrigins = new Map<number, [number, number, number]>();
  /** Meshes whose bucket key ends in `LATTICE_KEY_SUFFIX`: the lattice would crumple their entity (#11444). */
  private readonly offLattice = new WeakSet<MeshData>();
  private cachedMaxBufferSize: number = 0; // device.limits.maxBufferSize * safety factor (set on first use)
  private static readonly STREAMING_FRAGMENT_MAX_INDICES = 180_000;
  private static readonly STREAMING_FRAGMENT_MAX_VERTEX_BYTES = 8 * 1024 * 1024;

  // Sub-batch cache for partially visible batches (PERFORMANCE FIX)
  // Key = requesting slot's sourceBatchKey + ":" + sorted visible expressIds hash
  // This allows rendering partially visible batches as single draw calls instead of 10,000+ individual draws
  private partialBatchCache: Map<string, BatchedMesh> = new Map();
  private partialBatchCacheKeys: Map<string, string> = new Map(); // sourceBatchKey -> current cache key (for invalidation)
  // sourceBatchKey -> visibility/override epoch its cached partial batch was
  // built for. Lets getOrCreatePartialBatch return the cached clone WITHOUT
  // re-sorting + re-hashing every visible id each frame while the epoch holds
  // (issue: O(elements) per-frame work under hide/isolate). See render loop.
  private partialBatchCacheVersions: Map<string, number> = new Map();
  /** The three maps above as one record, so the eviction paths in
   *  `partial-batch-cache.ts` can keep them consistent together. Same Map
   *  objects, not copies — they are only ever cleared, never reassigned. */
  private readonly partialCaches: PartialBatchCaches = {
    batches: this.partialBatchCache,
    keys: this.partialBatchCacheKeys,
    versions: this.partialBatchCacheVersions,
  };

  // Colour overrides shade in the base pass from this per-entity table (#6076,
  // entity-color-table.ts): no geometry copies, nothing to rebuild on stream.
  private readonly entityColorTable = new EntityColorTable();
  // Defensively-typed: the renderer is the sole writer (via setColorOverrides),
  // external readers go through getColorOverrides() and get a ReadonlyMap.
  private colorOverrides: ReadonlyMap<number, readonly [number, number, number, number]> | null = null;
  // Bumped whenever the colour-override set changes. The partial sub-batch's
  // visible subset depends on override promotion (splitVisibleIdsByPromotion),
  // so the render loop folds this into the partial-batch cache epoch to keep the
  // per-frame fast path correct when overrides change with no visibility change.
  private colorOverrideGeneration = 0;

  // Streaming optimization: track pending batch rebuilds
  private pendingBatchKeys: Set<string> = new Set();
  // Temporary fragment batches created during streaming for immediate rendering.
  // Destroyed and replaced by proper merged batches in finalizeStreaming().
  private streamingFragments: BatchedMesh[] = [];
  private readonly fragmentPieces = new StreamingFragmentPieces();
  // Buckets that received streamed meshes since the last finalize — the only
  // ones a finalize re-groups and rebuilds (#5358).
  private streamedBucketKeys: Set<string> = new Set();
  /** Indices the transient streaming-fragment pass may still draw; see limitStreamingFragments. */
  private streamingFragmentIndexBudget = Number.POSITIVE_INFINITY;
  /** Topology verdicts and fragment runs of the current stream (finalize assembles from them). */
  private readonly streamWork = new StreamAssembly();

  // ─── Mesh command queue ────────────────────────────────────────────
  // Decouples React state updates from GPU work.  Callers push meshes
  // via queueMeshes() (instant, no GPU), and the animation loop drains
  // the queue via flushPending() with a per-frame time budget.
  private meshQueue: MeshData[] = [];
  private meshQueueReadIndex: number = 0;

  private geometryReleased: boolean = false;
  private ephemeralStreamingMode: boolean = false;

  prepareDeviceRecovery(): SceneDeviceRecoveryPreparation {
    const lostDirect = this.snapshots.hasDirect; this.snapshots.onDeviceLost(); this.compact?.onDeviceLost(); this.keyedInstancing.seal(this as unknown as InstanceUploadHost);
    // Content awaiting a released rebuild or a GPU-only direct snapshot has no CPU piece.
    if (lostDirect || this.releasedMembership?.awaitsRebuild(this)) return { ok: false, reason: 'cpu-geometry-released' };
    return prepareSceneDeviceRecovery(this as unknown as SceneRecoveryHost);
  }
  discardGpuResourcesForRecovery(): void { this.keyedInstancing.seal(this as unknown as InstanceUploadHost); this.gpuBatches.clear(); discardSceneGpuResourcesForRecovery(this as unknown as SceneRecoveryHost); this.bumpPickGeometryRevision(); this.fragmentPieces.retainOnly(this.streamingFragments); this.streamWork.clear(); freeSceneCodec(this); /* its fragments are gone */ }
  restoreGpuResourcesAfterRecovery(device: GPUDevice, pipeline: RenderPipeline): void { this.keyedInstancing.seal(this as unknown as InstanceUploadHost); restoreSceneGpuResourcesAfterRecovery(this as unknown as SceneRecoveryHost, device, pipeline); this.bumpPickGeometryRevision(); }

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

  private arenaCopySource = false;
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
  setGpuResidencyBudget(bytes: number | null): void {
    if (bytes !== null && !(Number.isFinite(bytes) && bytes > 0)) {
      console.warn('[Scene] ignoring invalid GPU residency budget:', bytes);
      return;
    }
    this.gpuBudgetBytes = bytes;
    this.residencyOverBudgetWarned = false;
  }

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
    if (this.residencyRestoreQueue.size === 0) return 0;
    const start = performance.now();
    let restored = 0;
    for (const key of this.residencyRestoreQueue) {
      this.residencyRestoreQueue.delete(key);
      const bucket = this.buckets.get(key);
      const old = bucket?.batchedMesh;
      // Only restore a still-evicted bucket batch — a recolour/finalize may
      // have rebuilt (or emptied) it in the meantime.
      if (!bucket || !old || old.gpuResident !== false) { this.subsetResidency.warmOnly.delete(key); continue; }
      // Cold bucket: geometry is on disk — kick off the async provider fetch
      // (it re-queues the key as warm when the meshes land).
      if (bucket.meshData.length === 0) {
        if (this.coldBuckets.has(key)) this.startColdRestore(key);
        continue;
      }
      if (this.subsetResidency.warmOnly.delete(key)) { restored++; continue; } // warm again, only a subset wanted it: no parent rebuild

      this.subsetResidency.rebuildEvicted(bucket, old, device, pipeline);
      restored++;
      if (performance.now() - start >= budgetMs) break;
    }
    return restored;
  }

  // ─── Cold tier (issue #1682 phase 3b) ──────────────────────────────────

  /** Wire the cold-storage source (v13 cache chunks). Null disables the tier. */
  setColdGeometryProvider(provider: ColdGeometryProvider | null): void {
    this.coldProvider = provider;
    if (provider && !coldResidency) {
      void prepareColdResidency().then(() => {
        if (this.coldProvider === provider) this.enforceHostBudget();
      }).catch(error => console.warn('[Scene] cold residency could not enforce the host budget:', error));
    }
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
  setHostResidencyBudget(bytes: number | null): void {
    if (bytes !== null && !(Number.isFinite(bytes) && bytes > 0)) {
      console.warn('[Scene] ignoring invalid host residency budget:', bytes);
      return;
    }
    this.hostBudgetBytes = bytes;
    this.hostBudgetWarning.emitted = false;
  }

  /** Notify caches when CPU geometry is discarded; return an unsubscribe handle. */
  onHostEviction(listener: () => void): () => void { this.hostEvictionListeners.add(listener); return () => { this.hostEvictionListeners.delete(listener); }; }

  /** CPU bytes held by bucket meshData (positions + normals + indices). */
  getResidentCpuBytes(): number { return residentCpuBytes(this.buckets.values()); }

  /** Diagnostic (#10264): every CPU geometry array the scene references, by holder; views only, nothing when not called. */
  visitCpuGeometry(visit: CpuGeometryVisitor): void { visitSceneCpuGeometry(this as unknown as SceneCpuGeometryHost, visit); }

  /** A bucket whose content diverged from what the cache entry holds
   *  (recolour / move / removal) must never be cold-evicted: restoring it
   *  from disk would resurrect the pre-edit geometry. */
  private markBucketDirty(key: string): void {
    this.dirtyBuckets.add(key);
  }

  /**
   * Demote warm buckets (GPU-evicted, CPU kept) to cold (shell only) until
   * bucket CPU bytes fit the host budget. Same LRU policy as the GPU tier.
   * Eligibility is strict: pristine, non-overflow ("#N" sub-buckets are
   * excluded — their piece membership cannot be re-derived unambiguously),
   * GPU-evicted, provider present. Cold eviction removes the bucket's meshes
   * from meshDataMap/meshDataBucket too — that is what actually frees the
   * typed arrays.
   */
  private enforceHostBudget(): void {
    const budget = this.hostBudgetBytes;
    if (budget === null || !this.coldProvider) return;
    if (this.geometryReleased || this.ephemeralStreamingMode) return;
    if (this.streamingFragments.length > 0 || this.finalizeInProgress) return; // see enforceGpuBudget

    coldResidency?.evictColdBuckets(this as unknown as ColdResidencyHost, budget, this.hostBudgetWarning, coldResidencyDeps);
  }

  /**
   * Restore EVERY cold bucket to warm (used before the cold provider goes
   * away, e.g. a federated add invalidates the entry-backed provider while
   * primary chunks are cold — without this they would be stranded shells).
   * Resolves when all in-flight restores settle; failures are logged by the
   * per-bucket restore path and leave those buckets cold.
   */
  async drainColdTier(): Promise<void> {
    if (this.coldProvider && !coldResidency) await prepareColdResidency();
    if (this.coldBuckets.size === 0) return;
    for (const key of Array.from(this.coldBuckets)) {
      this.startColdRestore(key);
    }
    await Promise.all(Array.from(this.coldRestoresInFlight.values()));
  }

  /** Kick off the async disk restore for a cold bucket the draw loop wants.
   *  On completion the bucket is warm again and re-queued for GPU rebuild. */
  private startColdRestore(key: string): void {
    if (this.geometryReleased || this.ephemeralStreamingMode) return;
    if (this.coldRestoresInFlight.has(key)) return;
    const bucket = this.buckets.get(key);
    const shell = bucket?.batchedMesh;
    const provider = this.coldProvider;
    if (!bucket || !shell || !shell.bounds || !provider) return;

    const sourceBounds = this.modelTranslations.sourceDrawableBounds(shell)!;
    const residency = coldResidency;
    if (!residency) return;
    const promise = provider.loadMeshesInBounds(sourceBounds.min, sourceBounds.max)
      .then(meshes => residency.restoreColdBucket(this as unknown as ColdResidencyHost, key, bucket, shell, meshes, coldResidencyDeps))
      .catch((err) => {
        console.warn('[Scene] cold restore failed (bucket stays cold, will retry on demand):', err);
      })
      .finally(() => {
        this.coldRestoresInFlight.delete(key);
      });
    this.coldRestoresInFlight.set(key, promise);
  }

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
  enforceGpuBudget(): void {
    // Host (CPU) tier rides the same post-submit hook on a slow cadence —
    // warm->cold demotion is not latency-sensitive and the CPU-bytes walk is
    // O(total meshes).
    if (this.hostBudgetBytes !== null && --this.hostEnforceCountdown <= 0) {
      this.hostEnforceCountdown = 120;
      this.enforceHostBudget();
    }

    const budget = this.gpuBudgetBytes;
    if (budget === null) return;
    if (this.geometryReleased || this.ephemeralStreamingMode) return;
    this.subsetResidency.sweep();
    // Start once the scene is stable: not while streaming, nor in a sliced finalize, whose unpublished
    // batches look never-drawn and whose old fragments still cut subsets from meshDataMap (#9254).
    if (this.streamingFragments.length > 0 || this.finalizeInProgress) return;

    // Sizes only first: this runs after every frame, and under budget (the
    // common case) the eviction bookkeeping below, whose ownership scan is
    // O(meshes) per undrawn bucket, is never needed.
    let residentBytes = 0;
    for (const bucket of this.buckets.values()) {
      const b = bucket.batchedMesh;
      if (b && b.gpuResident !== false) residentBytes += residentBatchBytes(b);
    }
    if (residentBytes <= budget) return;

    const shells: ResidencyShell[] = [];
    for (const bucket of this.buckets.values()) {
      const b = bucket.batchedMesh;
      if (!b || b.gpuResident === false) continue;
      const bytes = residentBatchBytes(b);
      const lastDrawn = this.lastDrawnFrame.get(b.id) ?? -1;
      if (lastDrawn === this.residencyFrame) continue;      // drawn this frame: not evictable
      if (bucket.meshData.length === 0) continue;           // no rebuild source: keep resident
      if (bucket.meshData.some(part => this.appearanceController?.owns(part.expressId))) continue;
      shells.push({ key: bucket.key, bytes, lastDrawnFrame: lastDrawn });
    }

    const evictKeys = selectEvictions(shells, residentBytes, budget, this.residencyFrame);
    let evictedBytes = 0;
    for (const key of evictKeys) {
      const bucket = this.buckets.get(key);
      const batch = bucket?.batchedMesh;
      if (!bucket || !batch || batch.gpuResident === false) continue;
      destroyGpuResources(batch);
      batch.gpuResident = false;
      evictedBytes += residentBatchBytes(batch);
      this.subsetResidency.noteEvicted(batch);
    }

    if (residentBytes - evictedBytes > budget && !this.residencyOverBudgetWarned) {
      this.residencyOverBudgetWarned = true;
      console.warn(
        `[Scene] GPU residency budget ${(budget / 1048576).toFixed(0)}MB exceeded by the ` +
        `recently-drawn set (${((residentBytes - evictedBytes) / 1048576).toFixed(0)}MB resident) — ` +
        `nothing old enough to evict. Rendering is unaffected.`
      );
    }
  }

  /** Rebuild now, within a per-frame cap, an evicted parent whose subset was on screen last frame (#9050). */
  restoreSubsetParentNow(batch: BatchedMesh, device: GPUDevice, pipeline: RenderPipeline): BatchedMesh | null { return this.subsetResidency.restoreParentNow(batch, device, pipeline); }

  /** Destroy + drop cached partial sub-batches derived from `batch` (their
   *  sourceBatchKeys embed the batch id, so they are stale once it is
   *  evicted/replaced). */
  private dropPartialCacheForBatch(batch: BatchedMesh): void {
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
    return this.removeMeshesWhere((mesh) => mesh.hydrated === true && !(keep.has(mesh.expressId)
      && (keepModelIndex === undefined || mesh.modelIndex === keepModelIndex)
      && (itemFilterExpressId === undefined || mesh.expressId !== itemFilterExpressId || mesh.geometryItemId === itemFilterItemId)));
  }

  /** Destroy and drop every individual mesh `remove` names, leaving the list object alone when none is. Returns how many went. */
  removeMeshesWhere(remove: (mesh: Mesh) => boolean): number {
    const kept = this.meshes.filter((mesh) => !remove(mesh) || (destroyGpuResources(mesh), false));
    const removed = this.meshes.length - kept.length;
    if (removed > 0) this.meshes = kept;
    return removed;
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
    meshData = this.modelTranslations.placeMesh(meshData); this.bumpPickGeometryRevision();
    // For color-merged batches with per-vertex entityIds, register the mesh
    // under EVERY unique entity so picking/visibility/selection can find it.
    if (meshData.entityIds && meshData.entityIds.length > 0) {
      const seen = new Set<number>();
      for (let i = 0; i < meshData.entityIds.length; i++) {
        const eid = meshData.entityIds[i];
        if (seen.has(eid)) continue;
        seen.add(eid);
        const existing = this.meshDataMap.get(eid);
        if (existing) {
          existing.push(meshData);
        } else {
          this.meshDataMap.set(eid, [meshData]);
        }
      }
      return;
    }
    const existing = this.meshDataMap.get(meshData.expressId);
    if (existing) {
      existing.push(meshData);
    } else {
      this.meshDataMap.set(meshData.expressId, [meshData]);
    }
  }

  /**
   * Get MeshData by expressId (for lazy buffer creation)
   * Returns merged MeshData if element has multiple pieces with same color,
   * or first piece if colors differ (to preserve correct per-piece colors)
   * @param expressId - The expressId to look up
   * @param modelIndex - Optional modelIndex to filter by (for multi-model support)
   */
  getMeshData(expressId: number, modelIndex?: number): MeshData | undefined {
    let pieces = this.meshDataMap.get(expressId);
    if (!pieces || pieces.length === 0) return undefined;

    // Filter by modelIndex if provided (for multi-model support)
    if (modelIndex !== undefined) {
      pieces = pieces.filter(p => p.modelIndex === modelIndex);
      if (pieces.length === 0) return undefined;
    }

    if (pieces.length === 1) {
      const single = pieces[0];
      // For color-merged batches, extract only the vertices belonging to
      // this expressId so selection highlighting is per-entity, not the
      // entire merged batch.
      if (single.entityIds) {
        return this.derivedMeshProvenance.extract(single, expressId);
      }
      return single;
    }

    // For multiple pieces that are ALL merged batches referencing the same
    // entity, extract from each and concatenate.
    if (pieces.some(p => p.entityIds)) {
      const extracted: MeshData[] = [];
      for (const piece of pieces) {
        if (piece.entityIds) {
          const ex = this.derivedMeshProvenance.extract(piece, expressId);
          if (ex) extracted.push(ex);
        } else {
          extracted.push(piece);
        }
      }
      if (extracted.length === 0) return undefined;
      if (extracted.length === 1) return extracted[0];
      pieces = extracted;
      // Fall through to the normal multi-piece merge below
    }

    // A cross-bucket singular result keeps the historical representative merge
    // (all triangles, no provenance); precise callers use the pieces accessor.
    const firstOrigin = pieces[0].origin;
    const firstSource = this.derivedMeshProvenance.placedSourceFor(pieces[0], this.modelTranslations);
    const firstBucket = this.meshDataBucket.get(firstSource);
    const sameBucket = pieces.every(piece => this.meshDataBucket.get(this.derivedMeshProvenance.placedSourceFor(piece, this.modelTranslations)) === firstBucket);
    const sameFrame = pieces.every(piece => piece.origin?.[0] === firstOrigin?.[0]
      && piece.origin?.[1] === firstOrigin?.[1] && piece.origin?.[2] === firstOrigin?.[2]);
    const precisionPlaceable = sameBucket || (!firstBucket && sameFrame);
    const mergedOrigin = precisionPlaceable
      ? firstBucket?.batchedMesh?.origin ?? firstBucket?.frameOrigin ?? firstOrigin ?? [0, 0, 0]
      : undefined;
    const merged = mergeSameColorPieces(pieces, expressId, mergedOrigin);
    if (!merged) return pieces[0]; // colours differ: keep the first piece's (multi-material elements)
    // The common frame is explicit above.  Keep a source only when every part
    // belongs to the same live bucket; an arbitrary source would give a merged
    // result the wrong quantization/frame after a re-batch.
    if (firstBucket && precisionPlaceable) {
      this.derivedMeshProvenance.remember(merged, firstSource);
    }
    return merged;
  }

  /**
   * Check if MeshData exists for an expressId
   * @param expressId - The expressId to look up
   * @param modelIndex - Optional modelIndex to filter by (for multi-model support)
   */
  hasMeshData(expressId: number, modelIndex?: number): boolean {
    const pieces = this.meshDataMap.get(expressId);
    if (!pieces || pieces.length === 0) return false;
    if (modelIndex === undefined) return true;
    // Check if any piece matches the modelIndex
    return pieces.some(p => p.modelIndex === modelIndex);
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
    let count = 0;
    for (const expressId of this.meshDataMap.keys()) {
      if (isEntityVisible(expressId, hiddenIds, isolatedIds) && ++count > limit) return true;
    }
    return false;
  }

  /** Batch-owned pieces only (not textured, not instanced), each once: the draw stream's HLOD proxy source. */
  forEachFlatMeshData(visit: (md: MeshData) => void): void {
    const seen = new Set<MeshData>();
    for (const pieces of this.meshDataMap.values()) for (const piece of pieces) { if (!seen.has(piece) && this.meshDataBucket.has(piece)) { seen.add(piece); visit(piece); } }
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
    // Keep the synchronous visitor's snapshot of instanced occurrences.
    for (const piece of this.iterateFlatMeshData()) visit(piece);
    if (!this.geometryReleased) for (const piece of this.getAllInstancedMeshData()) visit(piece);
  }

  *iterateMeshData(): IterableIterator<MeshData> {
    yield* this.iterateFlatMeshData();
    if (!this.geometryReleased) yield* this.iterateInstancedMeshData();
  }
  *iterateFlatMeshData(): IterableIterator<MeshData> {
    const seen = new Set<MeshData>();
    for (const pieces of this.meshDataMap.values()) {
      for (const piece of pieces) {
        if (seen.has(piece)) continue;
        seen.add(piece);
        yield piece;
      }
    }
  }
  *iterateInstancedPieces(): IterableIterator<SceneInstancedPiece> { if (!this.geometryReleased) yield* iterateInstancedPieces(this.instancedEntityMap, this.instancedTemplateCpu, this.instanceSuppression); }

  /** The pieces listed under `expressId`, across models, as stored (not split or copied). */
  getMeshDataPieceList(expressId: number): readonly MeshData[] | undefined { return this.meshDataMap.get(expressId); }

  /** #4382: `itemId`, when given, narrows the returned pieces to those whose
   *  `geometryItemId` matches (undefined never matches, so no silent fallback). */
  getMeshDataPieces(expressId: number, modelIndex?: number, itemId?: number): MeshData[] | undefined {
    let pieces = this.meshDataMap.get(expressId);
    if (!pieces || pieces.length === 0) return undefined;
    if (modelIndex !== undefined) {
      pieces = pieces.filter((p) => p.modelIndex === modelIndex);
      if (pieces.length === 0) return undefined;
    }
    if (itemId !== undefined) pieces = pieces.filter((p) => p.geometryItemId === itemId);
    if (pieces.length === 0) return undefined;
    // For color-merged batches, extract only this entity's vertices so
    // selection highlighting is per-entity, not the entire merged batch.
    if (pieces.some(p => p.entityIds)) {
      const extracted: MeshData[] = [];
      for (const piece of pieces) {
        if (piece.entityIds) {
          const ex = this.derivedMeshProvenance.extract(piece, expressId);
          if (ex) extracted.push(ex);
        } else {
          extracted.push(piece);
        }
      }
      return extracted.length > 0 ? extracted : undefined;
    }
    return pieces;
  }

  /**
   * Colour key for grouping meshes: `chunk-grid.ts`'s `colorKey` (RGBA
   * quantized to 1/1000), with the authored finish folded in (#5582) so one
   * batch never mixes finishes.
   */
  private colorKey(color: readonly [number, number, number, number], material?: MaterialKeySource): string {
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
  private bucketFrame(meshData: MeshData, topology: TopologyMemo): [number, number, number] | undefined {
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
  private rebuildAndPublishBatches(device: GPUDevice, pipeline: RenderPipeline): void {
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
    this.compact?.drop([expressId]); // off its pages; the registrations go below
    this.triangleCounts.remove(expressId); this.geometryChanges.changed();
    this.appearanceController?.forget(expressId);
    this.modelTranslations.forgetEntityBounds(expressId);
    const meshDataList = this.meshDataMap.get(expressId);
    if (!meshDataList || meshDataList.length === 0) {
      this.boundingBoxes.delete(expressId);
      // Instanced-only entity (lives in the shard, not meshDataMap): without this
      // the GPU occurrence keeps rendering AND picking after delete/split. Tombstone
      // it on the GPU + drop its instanced state. (#1238 review)
      const removedInst = this.removeInstancedEntity(expressId); return this.removeGpuEntity(expressId) || removedInst;
    }

    // Track which buckets need re-batching so we don't repeatedly
    // mark the same key.
    const affectedKeys = new Set<string>();
    // Separate "did we remove anything dedicated?" from "did any
    // bucket need rebatching?" — a dedicated mesh that's mid-stream
    // and not yet bucketed still counts as a removal for the
    // caller's bulk-count contract.
    let removedDedicated = false;

    for (const meshData of meshDataList) {
      // Color-merged path (entityIds naming OTHER entities): keep the shared mesh, drop our entry.
      if (hostsOtherEntities(meshData)) continue;
      removedDedicated = true;

      // Dedicated mesh — drop from its bucket and decrement the
      // bucket's vertexBytes counter so subsequent
      // resolveActiveBucket calls see the updated size and don't
      // unnecessarily split it.
      const bucket = this.meshDataBucket.get(meshData);
      if (bucket) {
        const idx = bucket.meshData.indexOf(meshData);
        if (idx >= 0) {
          bucket.meshData.splice(idx, 1);
          // Match the byte-accounting `splitMeshForStreaming` uses
          // (positions + normals). Without this, the bucket's size
          // estimate stays inflated after removal and
          // `resolveActiveBucket` may force unnecessary splits on
          // subsequent inserts.
          const bytes = meshData.positions.byteLength + meshData.normals.byteLength;
          bucket.vertexBytes = Math.max(0, bucket.vertexBytes - bytes);
        }
        affectedKeys.add(bucket.key);
        // Entity removal diverges the bucket from the cache entry.
        this.markBucketDirty(bucket.key);
      }
      this.meshDataBucket.delete(meshData);
    }

    this.meshDataMap.delete(expressId); this.bumpPickGeometryRevision();
    this.boundingBoxes.delete(expressId);

    // #961: textured meshes own GPU buffers outside the colour buckets, so the
    // bucket cleanup above never touches them. Destroy + drop them here or a
    // deleted textured entity keeps rendering (and leaks its GPU texture).
    for (let i = this.texturedMeshes.length - 1; i >= 0; i--) {
      const tm = this.texturedMeshes[i];
      if (tm.expressId !== expressId) continue;
      tm.vertexBuffer.destroy();
      tm.indexBuffer.destroy();
      tm.uniformBuffer.destroy();
      this.releaseTexturedMeshTexture(tm);
      this.texturedMeshes.splice(i, 1);
      removedDedicated = true;
    }

    for (const key of affectedKeys) {
      this.pendingBatchKeys.add(key);
    }
    // Also drop the entity's standalone selection-highlight meshes — they're not
    // in the buckets and would otherwise linger after a delete/split (same ghost
    // class as a move).
    this.evictHighlightMeshes(expressId);
    // An entity can have BOTH flat meshes and instanced occurrences; clean up the
    // instanced side here too so a mixed entity doesn't keep ghost instances.
    if (this.removeInstancedEntity(expressId)) removedDedicated = true; if (this.removeGpuEntity(expressId)) removedDedicated = true;
    // True when at least one dedicated mesh was removed — covers
    // the case where a mesh was queued but not yet bucketed.
    return removedDedicated;
  }

  /**
   * Tombstone a GPU-instanced entity on delete/split: set its HIDDEN flag on the
   * GPU (both render + pick shaders discard it) and in the CPU instance records
   * that recovery and model moves re-upload, then drop all instanced state for
   * it. The slots are not reclaimed (delete/split is rare) and never touch other
   * entities' slots; `tombstonedTemplates` keeps the discarding shader on while
   * they exist (#10639). Returns true if the id was instanced. (#1238)
   */
  private removeInstancedEntity(expressId: number): boolean {
    const occurrences = this.instancedEntityMap.get(expressId);
    if (!occurrences) return false;
    const device = this.instancedDevice;
    if (device && !this.instanceSuppression.has(expressId)) {
      // Must set the flag while the occurrence locations are still in the map.
      this.instancedHidden.add(expressId);
      this.writeInstanceFlags(device, expressId, false, true);
    }
    // Also with no device, where no flag write ran: the CPU record must carry the tombstone (#10639).
    tombstoneInstanceRecords(this.instancedTemplateCpu, occurrences);
    for (const o of occurrences) this.tombstonedTemplates.add(o.templateIndex);
    // Release the contribution-cull exemption BEFORE forgetting the occurrence
    // locations — deleting the map entry first would leak selectedCount and
    // leave the templates permanently uncullable.
    if (this.instancedSelected.has(expressId)) {
      this.bumpTemplateSelectedCount(expressId, -1);
    }
    this.instanceSuppression.forget(expressId);
    this.instancePool.removeOccurrences(occurrences.length); this.instancedEntityMap.delete(expressId); this.instancedEntityRevision++; this.bumpPickGeometryRevision();
    this.instancedSelected.delete(expressId);
    this.instancedHidden.delete(expressId);
    this.instancedOverridden.delete(expressId);
    this.boundingBoxes.delete(expressId);
    return true;
  }

  /**
   * Bulk variant of `removeMeshesForEntity`. Avoids re-marking the
   * same bucket key once per entity in the common "split N walls"
   * batch. Returns the number of entities that had at least one
   * dedicated mesh removed.
   */
  removeMeshesForEntities(expressIds: Iterable<number>): number {
    const ids = [...expressIds];
    this.compact?.drop(ids); // off their pages; the registrations go below
    let count = 0;
    for (const id of ids) {
      if (this.removeMeshesForEntity(id)) count++;
    }
    return count;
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
    this.compact?.demote({ ids: [expressId] }); // pages cannot follow this: its meshes draw from buckets first
    this.appearanceController?.cancelFor(expressId);
    // An entity can have flat meshes, GPU-instanced occurrences, or both. The
    // instanced occurrences live in the per-template instance buffers, NOT in
    // meshDataMap, so the flat path below can't reach them — without this they
    // are "left behind" when a storey lifts in Exploded mode (#1289).
    //
    // Flat runs FIRST because it deletes the entity's cached world AABB; the
    // instanced pass runs last and rebuilds that AABB from the moved occurrence
    // matrices, so a mixed flat+instanced entity never ends up with stranded
    // (null) instanced bounds.
    const flatMoved = this.translateFlatMeshesForEntity(expressId, delta, beforeWrite), instancedMoved = this.translateInstancedEntity(expressId, delta);
    const gpuMoved = this.gpuBatches.translateEntity(expressId, delta, this.modelTranslations);
    if (gpuMoved && !flatMoved && !instancedMoved && (delta[0] !== 0 || delta[1] !== 0 || delta[2] !== 0)) this.bumpPickGeometryRevision();
    return flatMoved || instancedMoved || gpuMoved;
  }

  /**
   * Mark a mesh's bucket for rebuild after its positions were mutated in
   * place (move/rotate), migrating it to a new bucket when spatial chunking
   * is on and the mesh crossed a grid-cell boundary. Without the migration
   * the mesh would keep its stale cell key, so the partial-batch piece
   * filter (which re-derives keys from CURRENT positions) would silently
   * drop it under hide/isolate. Same move mechanics as updateMeshColors.
   *
   * Also when the move took the mesh out of its bucket's f32 frame: routing
   * admitted it there for where it was, and left in place the bucket's next
   * rebuild finds no frame holding every member and throws "Unable to resolve
   * a topology-safe GPU frame". Routed again, it joins a bucket that holds it.
   */
  private rebucketMovedMesh(meshData: MeshData, affectedKeys: Set<string>): void {
    const bucket = this.meshDataBucket.get(meshData);
    if (bucket) {
      affectedKeys.add(bucket.key);
      // Moved geometry diverges from the cache entry — see markBucketDirty.
      this.markBucketDirty(bucket.key);
    }
    if (!bucket) return;
    const frame = bucket.frameOrigin ?? bucket.batchedMesh?.origin;
    const stranded = frame !== undefined && !originPreservesTriangleTopology([meshData], frame);
    if (!this.spatialChunking && !stranded) return;

    const newBaseKey = this.bucketBaseKey(meshData);
    if (!stranded && this.baseColorKey(bucket.key) === newBaseKey) return;

    const newBucketKey = this.resolveActiveBucket(newBaseKey, meshData);
    if (newBucketKey === bucket.key) {
      // Routing kept it where it is (it fits the bucket's active frame after all): undo its byte count.
      bucket.vertexBytes -= (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
      return;
    }
    this.markBucketDirty(newBucketKey);
    // Swap-remove from the old bucket + decrement its byte accounting
    const idx = bucket.meshData.indexOf(meshData);
    if (idx >= 0) {
      const last = bucket.meshData.length - 1;
      if (idx !== last) bucket.meshData[idx] = bucket.meshData[last];
      bucket.meshData.pop();
    }
    const meshBytes = (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
    bucket.vertexBytes = Math.max(0, bucket.vertexBytes - meshBytes);
    // Deliberately KEEP an emptied bucket in the map: rebuildPendingBatches
    // destroys its batchedMesh and deletes the shell. Removing it here would
    // orphan the live GPU buffers (rebuild skips keys it can't find).

    // resolveActiveBucket already created the target bucket + tracked bytes
    const newBucket = this.buckets.get(newBucketKey)!;
    newBucket.meshData.push(meshData);
    this.meshDataBucket.set(meshData, newBucket);
    affectedKeys.add(newBucketKey);
  }

  private translateFlatMeshesForEntity(expressId: number, delta: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean {
    this.streamWork.invalidate(); // positions move in place below
    const meshDataList = this.meshDataMap.get(expressId);
    if (!meshDataList || meshDataList.length === 0) return false;
    const [dx, dy, dz] = delta;
    if (dx === 0 && dy === 0 && dz === 0) return false;

    const affectedKeys = new Set<string>();
    let anyMoved = false;
    for (const meshData of meshDataList) {
      // Skip a genuinely shared color-merged mesh — one whose vertices belong to
      // MORE than this entity — because translating it would drag the others too.
      // An authored single-entity mesh (slab/space/wall added in-session) tags
      // EVERY vertex with its own id for picking; all-same-id is safe to move, so
      // only bail when a foreign id is present (was: skip on any entityIds at all,
      // which froze authored elements under the gizmo even though their placement
      // and bbox resolved fine).
      if (meshData.entityIds && meshData.entityIds.length > 0) {
        let shared = false;
        for (let i = 0; i < meshData.entityIds.length; i++) {
          if (meshData.entityIds[i] !== expressId) { shared = true; break; }
        }
        if (shared) continue;
      }
      beforeWrite?.(meshData);
      const pos = meshData.positions;
      for (let i = 0; i < pos.length; i += 3) {
        pos[i] += dx;
        pos[i + 1] += dy;
        pos[i + 2] += dz;
      }
      this.rebucketMovedMesh(meshData, affectedKeys);
      anyMoved = true;
    }
    if (!anyMoved) return false;
    this.bumpPickGeometryRevision();

    // #961: a textured mesh's GPU vertex buffer lives outside the colour buckets,
    // so the in-place position translation above won't reach the GPU on its own —
    // re-interleave + re-upload the moved textured parts (paired by expressId,
    // in creation order). Without this a moved textured entity renders stale.
    if (this.texturedDevice && this.texturedMeshes.length > 0) {
      const texturedData = meshDataList.filter((md) => Scene.hasRenderableTexture(md));
      if (texturedData.length > 0) {
        const entries = this.texturedMeshes.filter((tm) => tm.expressId === expressId);
        for (let i = 0; i < entries.length && i < texturedData.length; i++) {
          const interleaved = interleaveTexturedVertices(texturedData[i]);
          if (interleaved) {
            this.texturedDevice.queue.writeBuffer(entries[i].vertexBuffer, 0, interleaved);
            refreshTexturedBounds(this.modelTranslations, entries[i], texturedData[i]);
          }
        }
      }
    }

    this.boundingBoxes.delete(expressId);
    // The per-entity selection-highlight meshes in `this.meshes` are frozen
    // position copies made at selection time and are otherwise only cleared by
    // clear() — so a moved-while-selected entity (the gizmo holds the selection
    // through the drag) keeps drawing its highlight at the OLD position: a ghost.
    // Evict them so the highlight re-extracts from the moved geometry next frame.
    this.evictHighlightMeshes(expressId);
    for (const key of affectedKeys) {
      this.pendingBatchKeys.add(key);
    }
    return true;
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
    const occurrences = this.instancedEntityMap.get(expressId);
    if (!occurrences || occurrences.length === 0) return false;
    const [dx, dy, dz] = delta;
    if (dx === 0 && dy === 0 && dz === 0) return false;

    const device = this.instancedDevice;
    let moved = false;
    for (const occ of occurrences) {
      const cpu = this.instancedTemplateCpu[occ.templateIndex];
      if (!cpu) continue;
      const b = occ.byteOffset;
      const translation = translateInstanceRecord(cpu, b, [dx, dy, dz]);
      // Push only the 12 translation bytes to the GPU buffer (in place), and
      // repack the moved anchors' delta stream on the next upload. Guarded on
      // the cached device so CPU-only tests still exercise the matrix math.
      const gpu = this.instancedTemplates[occ.templateIndex];
      if (gpu) invalidateInstancedRteDeltas(gpu.rteDeltas);
      if (device && gpu && gpu.instanceBuffer.size >= b + 60) device.queue.writeBuffer(gpu.instanceBuffer, b + 48, translation);
      moved = true;
    }
    if (!moved) return false;
    this.bumpPickGeometryRevision();
    this.instancePool.refreshOccurrences(occurrences, this.instancedTemplateCpu);

    // Rebuild the cached world AABB from the moved occurrence matrices so pick /
    // measure / section bounds stay correct. A simple in-place shift is unsafe for
    // an entity that has BOTH flat meshes and instanced occurrences: the flat
    // translate path deletes this same cache entry, which would strand the shift
    // (a later getInstancedEntityBounds would return null). Recomputing fresh is
    // robust regardless of the flat path and the upload-time bounds.
    this.recomputeInstancedBounds(expressId);
    return true;
  }

  /** Re-upload moved templates' records and anchors into the GPU pool (radii are rigid-invariant). */
  refreshPoolTemplates(slots: Iterable<number>): void { this.instancePool.refresh(slots, this.instancedTemplateCpu); }

  /** Recompute an instanced entity's cached world AABB by unioning the transformed
   *  template AABB across its occurrences (using their CURRENT matrices). Used after
   *  a translate so bounds reflect the moved geometry. No-op for a non-instanced id. */
  private recomputeInstancedBounds(expressId: number): void {
    const occurrences = this.instancedEntityMap.get(expressId);
    if (!occurrences || occurrences.length === 0) return;
    this.boundingBoxes.delete(expressId);
    for (const occ of occurrences) {
      const cpu = this.instancedTemplateCpu[occ.templateIndex];
      if (!cpu) continue;
      const dv = new DataView(cpu.instanceData);
      const w = this.unionInstancedWorldAabb(
        expressId, dv, occ.byteOffset, cpu.canonicalAnchors,
        cpu.localMin[0], cpu.localMin[1], cpu.localMin[2],
        cpu.localMax[0], cpu.localMax[1], cpu.localMax[2],
      );
      // GROW the template's cull union so a moved occurrence (Exploded mode,
      // #1289) can't be frustum/contribution-culled by its pre-move bounds.
      // The pre-move region stays in the union — monotonic growth only ever
      // culls LESS — and translation never changes an occurrence's size, so
      // maxOccRadius needs no update.
      const template = this.instancedTemplates[occ.templateIndex];
      if (template) foldOccurrenceWorldBox(template, w);
    }
    if (this.instanceSuppression.has(expressId)) this.boundingBoxes.delete(expressId);
  }

  /** Drop the per-entity selection-highlight meshes for `expressId` (frozen
   *  copies in `this.meshes`) + free their GPU buffers, so the highlight is
   *  rebuilt from the entity's current geometry on the next render. Used after a
   *  translate or removal, which mutate the underlying geometry but don't touch
   *  these standalone highlight meshes. A pooled merge holding the entity (#9835)
   *  is a frozen copy of it too, so it goes whole and is rebuilt the same way. */
  evictHighlightMeshes(expressId: number, hydratedOnly = false): void {
    this.removeMeshesWhere((mesh) => mesh.mergedSelection?.ids?.has(expressId) === true || (mesh.expressId === expressId && (!hydratedOnly || mesh.hydrated === true)));
  }

  /** Shared `TranslationScene` view for `setModelTranslation`/`setModelRotation`
   *  (#4890) — the placement helpers in scene-model-translation.ts read scene
   *  state through this narrow interface instead of the full `Scene`. */
  private translationScope() {
    const baseBatches = this.finalizeInProgress ? [...new Set([...this.batchedMeshes,
      ...[...this.buckets.values()].flatMap((bucket) => bucket.batchedMesh ? [bucket.batchedMesh] : [])])] : this.batchedMeshes;
    const batches = this.gpuBatches.appendTo(this.snapshots.withAllSnapshotBatches(baseBatches));
    return { translations: this.modelTranslations, pieces: this.meshDataMap,
      bounds: this.boundingBoxes, batches, meshes: this.meshes, textured: this.texturedMeshes,
      templates: this.instancedTemplates, cpu: this.instancedTemplateCpu, occurrences: this.instancedEntityMap,
      device: this.instancedDevice, evictHighlight: (id: number) => this.evictHighlightMeshes(id, true),
      clearPartial: () => this.dropAllPartialCaches(),
      placedTemplate: (slot: number) => this.refreshPoolTemplates([slot]),
      unionBounds: (id: number, view: DataView, offset: number, anchors: Float64Array, min: [number, number, number], max: [number, number, number]) =>
        this.unionInstancedWorldAabb(id, view, offset, anchors, ...min, ...max) };
  }

  private dropOrphanedSuppressedBounds(): void {
    for (const id of this.instanceSuppression.suppressedIds()) if (!this.meshDataMap.has(id)) this.boundingBoxes.delete(id);
  }

  /** Absolute workspace translation, renderer Y-up metres (#4226). */
  getModelTranslation(modelIndex: number) { return this.modelTranslations.get(modelIndex); }
  setModelTranslation(modelIndex: number, translation: readonly [number, number, number]): boolean {
    assertModelTranslation(modelIndex, translation); // a refused placement moves nothing, not even pages
    // The viewer re-sends every model's placement on each geometry update: an unchanged one moves nothing, so its pages stay.
    if (translation.some((v, i) => v !== this.modelTranslations.get(modelIndex)[i])) {
      this.compact?.demote({ modelIndex }); // pages cannot follow this: the model draws from buckets first
      this.keyedInstancing.seal(this as unknown as InstanceUploadHost, modelIndex); // placement sizes records from instanceData
    }
    const previous = this.modelTranslations.get(modelIndex);
    const changed = translateSceneModel(this.translationScope(), modelIndex, translation);
    if (changed) { this.moveBucketFrames(modelIndex, previous, translation); this.gpuBatches.translateModelBounds(modelIndex, previous, translation); }
    this.dropOrphanedSuppressedBounds(); if (changed) this.bumpPickGeometryRevision();
    return changed;
  }

  /**
   * A bucket's routing frame is a placed (world) point, like its batch origin, so it moves with its
   * model. Left behind, routing judged later arrivals against a frame the bucket no longer draws in:
   * a mesh admitted there could share no frame with the meshes already in the bucket, and the next
   * rebuild threw "Unable to resolve a topology-safe GPU frame". The stream's topology verdicts
   * were taken against the old placement too.
   */
  private moveBucketFrames(modelIndex: number, from: readonly [number, number, number], to: readonly [number, number, number]): void {
    const delta = [to[0] - from[0], to[1] - from[1], to[2] - from[2]] as const;
    for (const bucket of this.buckets.values()) {
      if (!bucket.frameOrigin || bucketModelIndex(bucket.key) !== modelIndex) continue;
      const [x, y, z] = bucket.frameOrigin;
      bucket.frameOrigin = [x + delta[0], y + delta[1], z + delta[2]];
    }
    this.streamWork.forgetVerdicts();
  }

  /** Absolute workspace yaw, renderer Y-up radians about the render-frame
   *  pivot `(pivot[0], *, pivot[2])` — the GPU-instanced half of a whole-model
   *  rotation (#4890); `angle === 0` clears it. Flat/authored/batched geometry
   *  is rotated by the viewer's bake, not here. */
  getModelRotation(modelIndex: number): ModelYaw | null { return this.modelTranslations.getYaw(modelIndex); }
  setModelRotation(modelIndex: number, angle: number, pivot: readonly [number, number, number]): boolean {
    const yaw: ModelYaw | null = angle === 0 ? null : { angle, px: pivot[0], pz: pivot[2] };
    assertModelYaw(yaw); // a refused heading turns nothing, not even pages
    if (!yawEqual(this.modelTranslations.getYaw(modelIndex), yaw)) { // unchanged: nothing turns, its pages stay
      this.compact?.demote({ modelIndex }); // pages cannot follow this: the model draws from buckets first
      this.keyedInstancing.seal(this as unknown as InstanceUploadHost, modelIndex);
    }
    const changed = rotateSceneModelInstances(this.translationScope(), modelIndex, yaw);
    this.dropOrphanedSuppressedBounds(); if (changed) this.bumpPickGeometryRevision();
    return changed;
  }

  /** Bulk variant of `translateMeshesForEntity`. */
  translateMeshesForEntities(updates: Map<number, [number, number, number]>, beforeWrite?: (mesh: MeshData) => void): number {
    this.compact?.demote({ ids: updates.keys() }); // pages cannot follow this: these draw from buckets first
    let count = 0;
    for (const [id, delta] of updates) {
      if (this.translateMeshesForEntity(id, delta, beforeWrite)) count++;
    }
    return count;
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
    this.compact?.demote({ ids: [expressId] }); // pages cannot follow this: its meshes draw from buckets first
    this.appearanceController?.cancelFor(expressId);
    this.streamWork.invalidate(); // positions rotate in place below
    const meshDataList = this.meshDataMap.get(expressId);
    if (!meshDataList || meshDataList.length === 0) return false;
    if (angleRad === 0) return false;
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);

    const affectedKeys = new Set<string>();
    let anyMoved = false;
    for (const meshData of meshDataList) {
      // Skip a genuinely shared color-merged mesh (see translateFlatMeshesForEntity).
      if (meshData.entityIds && meshData.entityIds.length > 0) {
        let shared = false;
        for (let i = 0; i < meshData.entityIds.length; i++) {
          if (meshData.entityIds[i] !== expressId) { shared = true; break; }
        }
        if (shared) continue;
      }
      // Fold the per-element local-frame origin into the pivot (world = origin + pos).
      const px = pivot[0] - (meshData.origin?.[0] ?? 0);
      const pz = pivot[2] - (meshData.origin?.[2] ?? 0);
      beforeWrite?.(meshData);
      const pos = meshData.positions;
      for (let i = 0; i < pos.length; i += 3) {
        const dx = pos[i] - px;
        const dz = pos[i + 2] - pz;
        pos[i] = px + dx * cos + dz * sin;
        pos[i + 2] = pz - dx * sin + dz * cos;
      }
      const nrm = meshData.normals;
      if (nrm) {
        for (let i = 0; i < nrm.length; i += 3) {
          const nx = nrm[i];
          const nz = nrm[i + 2];
          nrm[i] = nx * cos + nz * sin;
          nrm[i + 2] = -nx * sin + nz * cos;
        }
      }
      this.rebucketMovedMesh(meshData, affectedKeys);
      anyMoved = true;
    }
    if (!anyMoved) return false;
    this.bumpPickGeometryRevision();

    // #961: textured meshes render from their own GPU vertex buffer — re-upload
    // the rotated parts so they don't render stale (mirrors the translate path).
    if (this.texturedDevice && this.texturedMeshes.length > 0) {
      const texturedData = meshDataList.filter((md) => Scene.hasRenderableTexture(md));
      if (texturedData.length > 0) {
        const entries = this.texturedMeshes.filter((tm) => tm.expressId === expressId);
        for (let i = 0; i < entries.length && i < texturedData.length; i++) {
          const interleaved = interleaveTexturedVertices(texturedData[i]);
          if (interleaved) {
            this.texturedDevice.queue.writeBuffer(entries[i].vertexBuffer, 0, interleaved);
            refreshTexturedBounds(this.modelTranslations, entries[i], texturedData[i]);
          }
        }
      }
    }

    this.boundingBoxes.delete(expressId);
    // Selection-highlight meshes are frozen copies — evict so the highlight
    // re-extracts from the rotated geometry next frame (same as translate).
    this.evictHighlightMeshes(expressId);
    for (const key of affectedKeys) {
      this.pendingBatchKeys.add(key);
    }
    return true;
  }

  /** Bulk variant of `rotateMeshesForEntity`. */
  rotateMeshesForEntities(updates: Map<number, { angle: number; pivot: [number, number, number] }>, beforeWrite?: (mesh: MeshData) => void): number {
    this.compact?.demote({ ids: updates.keys() }); // pages cannot follow this: these draw from buckets first
    let count = 0;
    for (const [id, { angle, pivot }] of updates) {
      if (this.rotateMeshesForEntity(id, angle, pivot, beforeWrite)) count++;
    }
    return count;
  }

  // ─── Mesh command queue ──────────────────────────────────────────────

  /**
   * Queue meshes for deferred GPU upload.
   * Instant (no GPU work) — safe to call from React effects.
   * The animation loop calls flushPending() each frame to drain the queue.
   */
  queueMeshes(meshes: MeshData[]): void {
    this.triangleCounts.noteSources(meshes, true); this.geometryChanges.changed();
    meshes = this.compactPages()?.take(meshes) ?? materializeCompactMeshes(meshes);
    for (let i = 0; i < meshes.length; i++) {
      const fragments = this.splitMeshForStreaming(meshes[i]);
      for (let j = 0; j < fragments.length; j++) {
        this.snapshots.notePiece(fragments[j], meshes[i]);
        this.meshQueue.push(fragments[j]);
      }
    }
  }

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
    const compacted = this.compact?.drain(device, pipeline, budgetMs) ?? false;
    if (compacted && !this.snapshots.hydrating && this.compact && !this.compact.unsettled) this.snapshots.clearAdoptedCompactBatches();
    const result = flushQueuedMeshes(this.meshQueue, this.meshQueueReadIndex, (chunk, nextReadIndex) => {
      this.meshQueueReadIndex = nextReadIndex;
      this.appendToBatches(chunk, device, pipeline, true, true);
      this.triangleCounts.uploaded(chunk);
    }, { budgetMs, trace, deterministicUploads, maxIndicesPerAppend: Scene.STREAMING_FRAGMENT_MAX_INDICES });
    this.meshQueue = result.queue;
    this.meshQueueReadIndex = result.readIndex;
    return result.processed > 0 || compacted;
  }

  /**
   * Create lightweight fragment batches from a single streaming batch.
   * Fragments are grouped by color and added to batchedMeshes for immediate
   * rendering, but tracked separately for cleanup in finalizeStreaming().
   */
  private createStreamingFragments(meshDataArray: MeshData[], device: GPUDevice, pipeline: RenderPipeline): void {
    if (meshDataArray.length === 0) return;
    const { groups, sourceOf } = groupStreamingPieces(meshDataArray,
      (meshData) => this.meshDataBucket.get(meshData)?.key ?? this.bucketBaseKey(meshData),
      (meshData) => this.splitMeshForStreaming(meshData));

    // Create one fragment batch per color group (with buffer limit splitting)
    for (const [key, group] of groups) {
      const chunks = this.splitMeshDataForBufferLimit(group, this.cachedMaxBufferSize);
      for (const chunk of chunks) {
        const color = chunk[0].color;
        // The model's shared frame once it exists (the finalize rebuild draws in it,
        // so its batch can be assembled from these bytes), else the bucket's own.
        const modelIndex = chunk[0].modelIndex ?? 0;
        const fragment = this.createBatchedMesh(
          chunk, color, device, pipeline, undefined, undefined,
          this.sharedFrame(modelIndex, chunk) ?? this.buckets.get(key)?.frameOrigin, key,
        );
        this.batchedMeshes.push(fragment);
        this.streamingFragments.push(fragment); this.bumpPickGeometryRevision();
        // Ephemeral mode registers no meshes to filter, and keeps no geometry alive.
        if (!this.ephemeralStreamingMode) this.fragmentPieces.record(fragment, chunk, sourceOf);
        if (!this.ephemeralStreamingMode && !chunk.some((piece) => sourceOf.has(piece))) this.streamWork.record(fragment, chunk);
      }
    }
  }

  private splitMeshForStreaming(meshData: MeshData): MeshData[] {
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
    this.finalizeInProgress = true;
    try {
      this.finalizeStreamingInner(device, pipeline);
    } finally {
      this.finalizeInProgress = false;
      this.streamingFragmentIndexBudget = Number.POSITIVE_INFINITY;
      this.streamWork.endFinalize(); freeSceneCodec(this, device);
    }
  }

  private regroupStreamed(): FinalizeRegroup {
    return regroupStreamedBuckets<PrecisionBucket>({
      buckets: this.buckets,
      meshDataBucket: this.meshDataBucket,
      activeBucketKey: this.activeBucketKey,
      coldBuckets: this.coldBuckets,
      pendingBatchKeys: this.pendingBatchKeys,
      streamedBucketKeys: this.streamedBucketKeys,
      bucketBaseKey: (md) => this.bucketBaseKey(md),
      resolveActiveBucket: (base, md) => this.resolveActiveBucket(base, md, this.streamWork.topology ?? undefined),
      createBucket: (key) => ({ key, meshData: [], batchedMesh: null, vertexBytes: 0 }),
      beforeJoin: (bucket) => this.fragmentPieces.recordBuilt(bucket),
      freshFrameOrigin: (md) => {
        const modelIndex = md.modelIndex ?? 0;
        return topologySafeBatchOrigin([md], undefined,
          this.sharedFrame(modelIndex, [md]),
          undefined, this.streamWork.topology ?? undefined);
      },
    });
  }

  /** Free batches the finalize swap replaced, with their per-batch caches. */
  private retireFinalizedBatches(batches: Iterable<BatchedMesh>): void {
    for (const batch of batches) {
      this.dropPartialCacheForBatch(batch);
      this.lastDrawnFrame.delete(batch.id);
      destroyGpuResources(batch);
    }
  }

  private finalizeStreamingInner(device: GPUDevice, pipeline: RenderPipeline): void {
    // Save references to old fragments/batches — keep them rendering
    // until the new proper batches are fully built (no visual gap).
    const oldFragments = this.streamingFragments;
    perfTally('render.finalize', oldFragments.length, 'fragments'); // #6957 fragment rebuilds
    this.streamWork.beginFinalize(oldFragments);
    const oldBatches = this.batchedMeshes;
    const fragmentSet = new Set(oldFragments);
    const oldBatchSet = new Set(oldBatches);
    // The re-group detaches the streamed buckets BEFORE the replacement GPU
    // buffers exist. If a createBuffer fails part-way through, callers that
    // CONTAIN the throw to keep the canvas alive would otherwise be left
    // rendering a half-built scene, turning a crash into a silently blank model.
    let regroup: FinalizeRegroup | null = null;
    let rebuilt = false;
    try {
      this.streamingFragments = [];
      regroup = this.regroupStreamed();
      this.batchedMeshes = []; this.bumpPickGeometryRevision(); // meshes past the fragment budget become pickable here
      this.rebuildAndPublishBatches(device, pipeline); // publishes untouched batches too, even with no key pending (#9154)
      rebuilt = true;
    } finally {
      if (!rebuilt) {
        // Free ONLY what this attempt created: anything live before the
        // rebuild is what the restored arrays point back at.
        for (const created of this.batchedMeshes) {
          if (!oldBatchSet.has(created) && !fragmentSet.has(created)) {
            destroyGpuResources(created);
          }
        }
        regroup?.rollback();
        this.streamingFragments = oldFragments;
        this.batchedMeshes = oldBatches;
      }
    }

    // NOW free the fragments and the dissolved buckets' batches (the
    // replacements are live). Batches of rebuilt surviving buckets were
    // already retired by rebuildAndPublishBatches.
    this.retireFinalizedBatches(oldFragments);
    this.retireFinalizedBatches(regroup?.retired ?? []);
    this.fragmentPieces.retainOnly(this.streamingFragments);
    // #6957: same batch tally as the time-sliced path (only reached when the rebuild succeeded).
    if (perfCounters.enabled) perfCount('render.finalize.batches', this.batchedMeshes.filter((b) => !oldBatchSet.has(b)).length);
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
    const span = trace?.enabled ? trace.begin('scene.finalize', { fragments: this.streamingFragments.length, ephemeral: this.ephemeralStreamingMode }) : -1;
    if (this.ephemeralStreamingMode) {
      this.finishEphemeralStreaming();
      trace?.end(span);
      return Promise.resolve();
    }
    this.compact?.settle(device, pipeline); if (!this.snapshots.hydrating && this.compact && !this.compact.unsettled && (this.compact.took || this.compact.size > 0)) this.snapshots.clearAdoptedCompactBatches();
    this.instancePool.trim();
    // A compact load with no stream (all on pages, queued, or moved to buckets by the settle): no rebuild, but its armed capture ends here (`not-exact`).
    if (!this.hasStreamingFragments()) { freeSceneCodec(this, device); if (this.compact?.took) this.snapshots.completeCapture(this.snapshots.beginFinalize(0), trace, span); trace?.end(span); return Promise.resolve(); }
    // Mark the rebuild as in-flight: the preamble empties streamingFragments
    // synchronously, so settle-sensitive consumers need this flag until the
    // time-sliced rebuild swaps the new batch array in.
    this.finalizeInProgress = true;

    // Hoisted rollback/processChunk callbacks retain this scene across turns.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const scene = this;
    const oldFragments = this.streamingFragments;
    const claimed = this.snapshots.beginFinalize(oldFragments.length); // the capture armed before this finalize, if any
    const assembling = this.streamWork.beginFinalize(oldFragments); // retired by this finalize's own end
    const oldBatches = this.batchedMeshes;
    const fragmentSet = new Set(oldFragments);
    const oldBatchSet = new Set(oldBatches);

    // The chunked rebuild spans multiple event-loop turns via setTimeout, so a
    // throw inside a LATER chunk is a distinct macrotask — it does NOT reject
    // the promise below just because that code sits inside its executor (only
    // a SYNCHRONOUS throw during the executor's own call frame does that per
    // spec). Every entry point that can fail — the synchronous preamble AND
    // each chunked continuation — must therefore run under its own try/catch
    // that explicitly calls `reject`, mirroring finalizeStreamingInner's
    // try/finally contract: restore oldFragments/oldBatches and the bucket
    // map, free only what this attempt created, and always clear
    // finalizeInProgress.
    return new Promise<void>((resolve, reject) => {
      // Every batch this attempt creates, paired with the bucket that now owns
      // it and the value it displaced. processChunk publishes each batch into
      // `bucket.batchedMesh`, so a rollback must repair the owner before the
      // free (no bucket may point at destroyed GPU resources). `previous` is
      // null for a freshly built bucket and, for a surviving bucket the
      // re-group added meshes to, the batch still drawn from the old array —
      // put back on failure, retired on success.
      type Owned = { bucket: PrecisionBucket; previous: BatchedMesh | null; previousFrameOrigin?: [number, number, number]; batch: BatchedMesh | null };
      const createdOwned: Owned[] = [];
      // Pending keys whose bucket ended up empty: deleted (and their batch
      // retired) at the swap, exactly as rebuildPendingBatches would.
      const emptied: string[] = [];
      let regroup: FinalizeRegroup | null = null;
      let pendingKeys: string[] = [];
      let keyIdx = 0;
      let chunks = 0;

      function rollback(): void {
        for (const { bucket, previous, previousFrameOrigin, batch } of createdOwned) {
          // Repair the owner BEFORE the free, so no bucket is ever observable
          // holding a destroyed batch; its frame origin (what a later
          // createBatchedMesh seeds from) must describe the restored batch.
          if (bucket.batchedMesh === batch) {
            bucket.batchedMesh = previous;
            bucket.frameOrigin = previousFrameOrigin;
          }
          if (batch && !oldBatchSet.has(batch) && !fragmentSet.has(batch)) {
            destroyGpuResources(batch);
          }
        }
        regroup?.rollback();
        scene.streamingFragments = [...oldFragments, ...scene.streamingFragments]; // + any streamed in meanwhile
        scene.batchedMeshes = oldBatches;
        scene.finalizeInProgress = false;
        scene.streamWork.endFinalize(assembling); freeSceneCodec(scene, device);
      }

      function processChunk(): void {
        try {
          const chunkStart = performance.now();
          chunks++;
          while (keyIdx < pendingKeys.length) {
            const key = pendingKeys[keyIdx++];
            const bucket = scene.buckets.get(key);
            if (!bucket || bucket.meshData.length === 0) {
              emptied.push(key);
              continue;
            }
            const previous = bucket.batchedMesh;
            const previousFrameOrigin = bucket.frameOrigin;
            const own = scene.fragmentPieces.unclaimed(bucket.meshData, scene.streamingFragments); // a window append stays its fragment's (#9270)
            const batchedMesh = own.meshes.length ? scene.createBatchedMesh(own.meshes, own.meshes[0].color, device, pipeline, key) : null;
            if (batchedMesh) own.held(batchedMesh);
            bucket.batchedMesh = batchedMesh;
            bucket.frameOrigin = batchedMesh?.origin ?? previousFrameOrigin;
            createdOwned.push({ bucket, previous, previousFrameOrigin, batch: batchedMesh });

            // Check time budget — yield if exceeded. A MessageChannel task, not
            // setTimeout(0): nested timers clamp to >= 4 ms, idling a third of
            // every 8 ms slice; rAF and input still run between slices.
            if (performance.now() - chunkStart >= budgetMs) {
              void yieldToTask().then(processChunk).catch(reject); // a throw from its own catch still settles
              return;
            }
          }

          const retired: BatchedMesh[] = [...oldFragments, ...(regroup?.retired ?? [])];
          for (const { previous } of createdOwned) if (previous) retired.push(previous);
          for (const key of emptied) {
            const batch = scene.buckets.get(key)?.batchedMesh;
            if (batch) retired.push(batch);
            scene.buckets.delete(key);
          }
          // Atomic swap so the renderer never sees an empty array: every
          // bucket's live batch (untouched models included, evicted shells
          // too — the draw loop skips gpuResident === false and the restore
          // path revives them) plus any fragment streamed in meanwhile.
          scene.batchedMeshes = [
            ...[...scene.buckets.values()].flatMap((b) => (b.batchedMesh ? [b.batchedMesh] : [])),
            ...scene.streamingFragments,
          ];
          scene.retireFinalizedBatches(retired); scene.bumpPickGeometryRevision();
          scene.fragmentPieces.retainOnly(scene.batchedMeshes); // a batch built here may already have a record
          perfCount('render.finalize.batches', createdOwned.length);
          scene.finalizeInProgress = false;
          scene.streamingFragmentIndexBudget = Number.POSITIVE_INFINITY;
          scene.streamWork.endFinalize(assembling); freeSceneCodec(scene, device);
          scene.snapshots.completeCapture(claimed, trace, span);
          trace?.end(span, { batches: createdOwned.length, chunks });
          resolve();
        } catch (err) {
          rollback();
          trace?.end(span, { error: true });
          reject(err);
        }
      }

      try {
        // --- Synchronous preamble: re-group the streamed meshes only ---
        scene.streamingFragments = [];
        const regroupStart = performance.now();
        regroup = scene.regroupStreamed();
        if (trace?.enabled) trace.record('scene.finalize.regroup', regroupStart, performance.now(), undefined, span);
        pendingKeys = Array.from(scene.pendingBatchKeys);
        scene.pendingBatchKeys.clear();
      } catch (err) {
        rollback();
        trace?.end(span, { error: true });
        reject(err);
        return;
      }

      // --- Async: rebuild batches in time-sliced chunks ---
      // Start first chunk immediately (no setTimeout delay)
      processChunk();
    });
  }

  finishEphemeralStreaming(): void {
    this.instancePool.trim();
    this.compact?.demote(); // pages cannot follow this: draw from buckets first
    this.snapshots.dropCapture();
    this.streamWork.clear(); freeSceneCodec(this);
    this.streamingFragmentIndexBudget = Number.POSITIVE_INFINITY; this.modelTranslations.forgetPlacements(); // before the early return: a rolled-back pass placed meshes too
    if (this.streamingFragments.length === 0) {
      this.ephemeralStreamingMode = false;
      return;
    }

    // Preserve lightweight per-entity bounds so large-model picking and
    // selection can continue to work after we discard CPU mesh arrays. An
    // entity with no usable vertex gets NO entry: after release, the keys of
    // `boundingBoxes` become the authoritative id set (`getAllMeshDataExpressIds`),
    // so caching the inverted-empty sentinel here would publish a geometry-less
    // entity to every CPU consumer with a garbage box (#2480).
    for (const [expressId, pieces] of this.meshDataMap) {
      cachedWorldAabb(expressId, pieces, this.boundingBoxes);
    }

    this.modelTranslations.retainEntityBounds(this.meshDataMap);
    this.streamingFragments = []; this.fragmentPieces.retainOnly([]);
    this.buckets.clear();
    this.meshDataBucket = new Map();
    this.meshDataMap.clear(); this.bumpPickGeometryRevision();
    // Keep occurrence transforms for placement; release heavy template vertices.
    this.releaseInstancedCpuGeometry();
    this.activeBucketKey.clear();
    this.lastDrawnFrame.clear();
    this.residencyRestoreQueue.clear();
    this.subsetResidency.clear();
    this.coldBuckets.clear();
    this.dirtyBuckets.clear();
    this.pendingBatchKeys.clear();
    this.streamedBucketKeys.clear();
    this.dropAllPartialCaches();
    this.geometryReleased = true;
    this.ephemeralStreamingMode = false;
    for (const listener of this.hostEvictionListeners) listener();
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
    this.compact?.demote(); // pages cannot follow this: draw from buckets first
    if (this.geometryReleased) return;
    if (this.instanceSuppression.retained) {
      console.warn('[Appearance] Retained occurrence history still needs CPU geometry');
      return;
    }

    // Guard: releasing while async batch work is in-flight would corrupt GPU state
    if (this.pendingBatchKeys.size > 0 || this.streamingFragments.length > 0) {
      console.warn(
        `[Scene] releaseGeometryData() called with ${this.pendingBatchKeys.size} pending batches ` +
        `and ${this.streamingFragments.length} streaming fragments still in-flight. ` +
        `Call finalizeStreaming()/rebuildPendingBatches() first.`
      );
      return;
    }
    this.authoredGeneration++; this.authoredPreparations.invalidate(); this.streamWork.clear();

    this.appearanceController?.forget();

    // 1. Precompute and cache ALL entity bounding boxes before releasing data.
    // Same rule as `finishEphemeralStreaming`: an entity with no usable vertex
    // gets no entry rather than the inverted-empty sentinel (#2480).
    for (const [expressId, pieces] of this.meshDataMap) {
      cachedWorldAabb(expressId, pieces, this.boundingBoxes);
    }

    this.modelTranslations.retainEntityBounds(this.meshDataMap); this.modelTranslations.forgetPlacements(); // placed copies share the source arrays
    // 2. Clear the heavy data structures — typed arrays become GC-eligible
    this.meshDataMap.clear(); this.bumpPickGeometryRevision();
    // Keep occurrence transforms for placement; release heavy template vertices.
    this.releaseInstancedCpuGeometry();
    // Clear meshData arrays in each bucket (typed arrays become GC-eligible)
    // but keep the bucket shells so batchedMesh references remain valid
    for (const bucket of this.buckets.values()) {
      bucket.meshData = [];
    }
    this.meshDataBucket = new Map();
    this.activeBucketKey.clear();
    this.lastDrawnFrame.clear();
    this.residencyRestoreQueue.clear();
    this.subsetResidency.clear();
    // Released mode has no restore source at all — drop the cold tier state
    // (the geometryReleased guards stop any further cold activity).
    this.coldBuckets.clear();
    this.dirtyBuckets.clear();

    // 3. Clear partial batch cache (would need mesh data to rebuild), and the piece records partials are cut from
    this.dropAllPartialCaches(); this.fragmentPieces.retainOnly([]);

    this.geometryReleased = true;
    for (const listener of this.hostEvictionListeners) listener();
    console.log(
      `[Scene] Released JS geometry data. ${this.boundingBoxes.size} bounding boxes cached. ` +
      `${this.batchedMeshes.length} GPU batches retained.`
    );
  }

  /**
   * Whether JS geometry data has been released (GPU-resident mode).
   */
  isGeometryDataReleased(): boolean {
    // A released recovery's reset, and any reshape since, clears the flag: content awaiting its rebuild
    // still reads released while it holds no CPU piece and a release would not refuse (#12259).
    return this.geometryReleased || (this.releasedMembership?.awaitsRebuild(this) === true && this.holdsNoCpuPiece());
  }

  private holdsNoCpuPiece(): boolean {
    return this.meshDataMap.size === 0 && !this.hasQueuedMeshes() && !this.compact?.meshCount
      && this.pendingBatchKeys.size === 0 && this.streamingFragments.length === 0 && !this.instanceSuppression.retained
      && this.instancedTemplateCpu.every((template) => !template || template.positions.length === 0);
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
    if (updates.size === 0) return;
    this.compact?.demote({ ids: updates.keys() }); // a recolour moves meshes between buckets

    if (this.geometryReleased) {
      console.warn('[Scene] updateMeshColors called after geometry data was released — skipping.');
      return;
    }

    // Cache max buffer size if not yet set
    if (this.cachedMaxBufferSize === 0) {
      this.cachedMaxBufferSize = this.getMaxBufferSize(device);
    }

    const affectedOldKeys = new Set<string>();
    const affectedNewKeys = new Set<string>();

    // Update colors in meshDataMap and track affected batches
    for (const [expressId, newColor] of updates) {
      this.appearanceController?.cancelFor(expressId);
      const meshDataList = this.meshDataMap.get(expressId);
      if (!meshDataList) continue;

      for (const meshData of meshDataList) {
        // Per-mesh, not per-entity: with spatial chunking the base key
        // carries the mesh's grid cell, which differs between an entity's
        // pieces. A recolour changes the colour part only — the mesh stays
        // in its cell.
        const newBaseKey = this.bucketBaseKey(meshData, newColor);
        // Use reverse-map for O(1) old bucket lookup
        const oldBucket = this.meshDataBucket.get(meshData);
        const oldBucketKey = oldBucket?.key ?? this.bucketBaseKey(meshData);
        // Derive old color from bucket key, NOT meshData.color.
        // meshData.color may have been mutated in-place by external code
        // (applyColorUpdatesToMeshes), making it unreliable for change detection.
        const oldBaseKey = this.baseColorKey(oldBucketKey);

        if (oldBaseKey !== newBaseKey) {
          // Route into the correct (possibly new) bucket for the target color
          const newBucketKey = this.resolveActiveBucket(newBaseKey, meshData);

          affectedOldKeys.add(oldBucketKey);
          affectedNewKeys.add(newBucketKey);
          // Both buckets now diverge from the cache entry: never cold-evict
          // them (a disk restore would resurrect the pre-recolour geometry).
          this.markBucketDirty(oldBucketKey);
          this.markBucketDirty(newBucketKey);

          // Remove from old bucket data using indexOf (O(N) within one color bucket, typically <100 items)
          if (oldBucket) {
            const idx = oldBucket.meshData.indexOf(meshData);
            if (idx >= 0) {
              // Swap-remove for O(1)
              const last = oldBucket.meshData.length - 1;
              if (idx !== last) {
                oldBucket.meshData[idx] = oldBucket.meshData[last];
              }
              oldBucket.meshData.pop();
            }
            // Do NOT delete an emptied bucket here: it is queued in
            // affectedOldKeys, and rebuildPendingBatches both destroys its
            // batchedMesh GPU buffers and removes the shell. Deleting the
            // map entry early orphaned those buffers (rebuild skips keys it
            // can't resolve) — a GPU memory leak on every recolour that
            // emptied a colour group.
          }

          // Decrease old bucket size tracking
          const meshBytes = (meshData.positions.length / 3) * BATCH_CONSTANTS.BYTES_PER_VERTEX;
          if (oldBucket) {
            oldBucket.vertexBytes = Math.max(0, oldBucket.vertexBytes - meshBytes);
          }

          // Update mesh color
          meshData.color = newColor;

          // Add to new bucket data (resolveActiveBucket already updated size tracking)
          let newBucket = this.buckets.get(newBucketKey);
          if (!newBucket) {
            newBucket = { key: newBucketKey, meshData: [], batchedMesh: null, vertexBytes: 0 };
            this.buckets.set(newBucketKey, newBucket);
          }
          newBucket.meshData.push(meshData);

          // Update reverse mapping
          this.meshDataBucket.set(meshData, newBucket);
        }
      }
    }

    // Mark affected batches for rebuild
    for (const key of affectedOldKeys) {
      this.pendingBatchKeys.add(key);
    }
    for (const key of affectedNewKeys) {
      this.pendingBatchKeys.add(key);
    }

    // Rebuild affected batches (rebuildPendingBatches handles empty-bucket
    // cleanup and O(1) flat-array updates internally)
    if (this.pendingBatchKeys.size > 0) {
      this.rebuildPendingBatches(device, pipeline);
    }
  }

  /**
   * Upload `meshes` as one GPU batch. `bucketKey` marks it as that bucket's live batch.
   * Without it the batch is derived, and its `colorKey` is `ownerKey` (the bucket a
   * streaming fragment's pieces live in, with model/cell/id-page/`#N`) or else the bare
   * colour key (overlay / partial batches).
   * @param quantization - Overrides the bucket policy for derived batches that inherit their source (#4832).
   */
  private createBatchedMesh(
    meshes: MeshData[], color: [number, number, number, number],
    device: GPUDevice, pipeline: RenderPipeline, bucketKey?: string,
    quantization?: BatchQuantization, frameOrigin?: [number, number, number], ownerKey?: string,
  ): BatchedMesh {
    const key = bucketKey ?? ownerKey;
    if (quantization === undefined) {
      quantization = key && this.baseColorKey(key).endsWith(LATTICE_KEY_SUFFIX)
        ? 'exact'
        : this.quantizedBatchesEnabled ? 'auto' : 'off';
    }
    // Keep main's model-local frame and translation registration while staging
    // every GPU allocation before publishing Scene state.
    const modelIndex = meshes[0]?.modelIndex ?? 0;
    const offset = this.modelTranslations.get(modelIndex);
    const origin = topologySafeBatchOrigin(
      meshes,
      frameOrigin ?? this.meshDataBucket.get(meshes[0])?.batchedMesh?.origin,
      this.sharedFrame(modelIndex, meshes),
      this.meshDataBucket.get(meshes[0])?.frameOrigin,
      this.ephemeralStreamingMode ? undefined : this.streamWork.topology ?? undefined,
    );
    if (!origin) throw new Error('Unable to resolve a topology-safe GPU frame for mesh geometry.');
    const onMerged = this.snapshots.mergedSink(bucketKey, this.nextBatchId);
    const fragmentOf = bucketKey === undefined && !this.ephemeralStreamingMode ? ownerKey : undefined;
    let kept: ArrayBuffer | Float32Array | undefined; sceneCodecDevices.set(this, device); // a fragment's bytes, for a capture's assembled batch
    const result = (bucketKey !== undefined && this.streamWork.assemble(meshes, color, device, pipeline,
      { id: this.nextBatchId, colorKey: bucketKey, origin, quantized: quantization, lod: this.lodBuildsEnabled, onMerged, arenaCopySource: this.arenaCopySource }))
      || createSceneBatch(meshes, color, device, pipeline, {
      // A derived batch (no bucketKey) is a subset of ONE material-uniform
      // bucket, so its first piece's finish labels it like bucketBaseKey does (#5582).
      id: this.nextBatchId, colorKey: bucketKey ?? ownerKey ?? this.colorKey(color, meshes[0]?.material),
      origin,
      quantized: quantization, lod: this.lodBuildsEnabled,
      onMerged: onMerged ?? (fragmentOf !== undefined && this.snapshots.capturing ? (bytes) => { kept = bytes.vertexData; } : undefined),
      arenaCopySource: this.arenaCopySource,
      ...(fragmentOf !== undefined ? { lattice: this.streamWork.latticeFor(fragmentOf), copySource: true } : {}),
    }, bucketKey);
    this.nextBatchId++; if (kept) this.streamWork.keepBytes(result, kept);
    if (!this.sharedFrameOrigins.has(modelIndex) && result.origin) this.sharedFrameOrigins.set(modelIndex, [result.origin[0] - offset[0], result.origin[1] - offset[1], result.origin[2] - offset[2]]);
    return this.modelTranslations.registerDrawable(result, modelIndex);
  }

  /**
   * Get the effective max buffer size for this GPU device, with a safety margin.
   */
  private getMaxBufferSize(device: GPUDevice): number {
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
  private resolveActiveBucket(baseColorKey: string, meshData: MeshData, topology?: TopologyMemo): string {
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
  private baseColorKey(bucketKey: string): string {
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
    if (batch.indexFormat) { this.compact?.requestDemotion(batch); return false; } // a compact page: whole this frame, its meshes from buckets the next
    if (this.geometryReleased || this.snapshots.hydrating || batch.laneIds) return false; // laneIds: colour-merged (#10653)
    const bucket = this.buckets.get(batch.colorKey);
    const live = bucket !== undefined && bucket.batchedMesh === batch;
    if (live && bucket.meshData.length === 0) return false;
    const record = this.fragmentPieces.forBatch(batch);
    if (record || !live) return record !== undefined && !record.colorMerged;
    for (const md of bucket.meshData) {
      if (md.entityIds && md.entityIds.length > 0) return false;
    }
    return true;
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
    // Cannot create partial batches after geometry data has been released
    if (this.geometryReleased) return undefined;

    // Fast path (PERF): while the visibility + colour-override epoch is
    // unchanged, the visible subset for this sourceBatch is provably identical
    // to what we cached (the source batch is immutable per id and both hide/
    // isolate and override promotion are folded into the epoch). Return the
    // cached clone WITHOUT the O(n) sort + FNV hash below. A rebuilt/evicted
    // source batch gets a new id → new sourceBatchKey → cache miss here.
    if (
      visibilityEpoch !== undefined &&
      this.partialBatchCacheVersions.get(sourceBatchKey) === visibilityEpoch
    ) {
      const key = this.partialBatchCacheKeys.get(sourceBatchKey);
      if (key !== undefined) {
        const cached = this.partialBatchCache.get(key);
        if (cached) return cached;
      }
    }

    // Create cache key from colorKey + deterministic hash of all visible IDs
    // Using a proper hash over all IDs to avoid collisions when middle IDs differ
    const sortedIds = Array.from(visibleIds).sort((a, b) => a - b);

    // Compute a stable hash over all IDs using FNV-1a algorithm
    let hash = 2166136261; // FNV offset basis
    for (const id of sortedIds) {
      hash ^= id;
      hash = Math.imul(hash, 16777619); // FNV prime
      hash = hash >>> 0; // Convert to unsigned 32-bit
    }
    const idsHash = `${sortedIds.length}:${hash.toString(16)}`;
    // Scoped to the REQUESTING slot, not just the colour: a parent batch can
    // own several slots at once (`:promoted`/`:remaining`, and one per X-Ray
    // alpha group), and two slots trading id sets between frames would other-
    // wise land on each other's cache entry — the second slot's invalidation
    // then destroys the clone the first one just built and is drawing from.
    const cacheKey = `${sourceBatchKey}:${idsHash}`;
    if (this.snapshots.hydrating) return this.buckets.get(colorKey)?.batchedMesh ?? undefined; // no pieces yet: draw whole

    // Check if we already have this exact partial batch cached
    const currentCacheKey = this.partialBatchCacheKeys.get(sourceBatchKey);
    if (currentCacheKey === cacheKey) {
      const cached = this.partialBatchCache.get(cacheKey);
      if (cached) {
        // Record the epoch so subsequent frames take the sort-free fast path.
        if (visibilityEpoch !== undefined) {
          this.partialBatchCacheVersions.set(sourceBatchKey, visibilityEpoch);
        }
        return cached;
      }
    }

    // Invalidate old cache for this colorKey if visibility changed
    if (currentCacheKey && currentCacheKey !== cacheKey) {
      const oldBatch = this.partialBatchCache.get(currentCacheKey);
      if (oldBatch) {
        destroyGpuResources(oldBatch);
        this.partialBatchCache.delete(currentCacheKey);
      }
    }

    // `colorKey` is the bucket key: match each piece's OWNING bucket exactly.
    // Matching the base key (suffix "#N" stripped) pulled sibling overflow
    // buckets' pieces in — drawn twice, wrong quantization inherited (#4832).
    // A fragment, or a built batch its bucket has outgrown, draws only its own
    // pieces (#9081, #9270): the bucket holds other batches' meshes too.
    const bucket = this.buckets.get(colorKey);
    const baseKey = this.baseColorKey(colorKey);
    const own = this.fragmentPieces.forSlot(sourceBatchKey, colorKey);
    // A colour-merged piece is listed under every id it holds: collect it once (#9220).
    const pieces = new Set<MeshData>();
    for (const expressId of visibleIds) {
      for (const piece of this.meshDataMap.get(expressId) ?? []) {
        if (own) own.collect(piece, pieces);
        else if (bucket ? this.meshDataBucket.get(piece) === bucket : this.bucketBaseKey(piece) === baseKey) pieces.add(piece);
      }
    }
    if (pieces.size === 0) return undefined;
    const visibleMeshData = [...pieces];

    // Drawn INSTEAD of its source batch, so it inherits the source's f32/quantized
    // decision (#4832): the overlay built from the same source must match its depth.
    const color = visibleMeshData[0].color;
    const source = own ? own.batch : bucket?.batchedMesh;
    const partialBatch = this.createBatchedMesh(visibleMeshData, color, device, pipeline, undefined,
      inheritedQuantization(this.quantizedBatchesEnabled, source), source?.origin);

    // Cache it
    this.partialBatchCache.set(cacheKey, partialBatch);
    this.partialBatchCacheKeys.set(sourceBatchKey, cacheKey);
    if (visibilityEpoch !== undefined) {
      this.partialBatchCacheVersions.set(sourceBatchKey, visibilityEpoch);
    }

    return partialBatch;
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
    // The override set is changing — invalidate the partial-batch cache epoch so
    // the render loop rebuilds any promotion-split sub-batches (see render loop).
    this.colorOverrideGeneration++;

    if (overrides.size === 0) {
      this.clearColorOverrideState();
      return;
    }

    // A caller can mutate a clash-tint tuple after this call (#5490). Keep the
    // retained map and the uploaded table in sync by copying its values.
    this.colorOverrides = cloneOverrides(overrides);
    this.entityColorTable.write(device, this.colorOverrides);

    // Instanced occurrences carry the override colour in their records; no-op without instanced data.
    // The copy too: X-Ray reads it every frame and must reach the flat verdict (#13209).
    this.setInstancedColorOverrides(this.colorOverrides);
  }

  /** Clear all color overrides — instant, no batch rebuild needed. */
  clearColorOverrides(): void {
    this.colorOverrideGeneration++;
    this.clearColorOverrideState();
  }

  private clearColorOverrideState(): void {
    this.colorOverrides = null;
    this.entityColorTable.clear();
    this.setInstancedColorOverrides(null);
  }

  /** Monotonic counter that changes whenever the colour-override set changes.
   *  The render loop folds it into the partial sub-batch cache epoch so the
   *  per-frame fast path stays correct across override changes. */
  getColorOverrideGeneration(): number {
    return this.colorOverrideGeneration;
  }

  /** Changes whenever what a CPU pick (raycast, snap) can hit may have changed: pieces added or dropped, their positions, the batch and textured lists the pick walks, instances. Selection highlight meshes, recolours and GPU or host residency demotion keep it (#8998). */
  getPickGeometryRevision(): number { return this.pickGeometryRevision; }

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
  private externalGpuBytesProvider: (() => number) | null = null;
  setExternalGpuBytesProvider(fn: (() => number) | null): void { this.externalGpuBytesProvider = fn; }
  getResidentGpuBytes(): ResidentGpuBytes {
    // GPU-driven instancing: the pool's source, state and compacted tables are instanced bytes too.
    const pool = this.instancePool.gpuBytes(); const ext = this.externalGpuBytesProvider?.() ?? 0;
    const live = this.compact?.withPages(this.batchedMeshes) ?? this.batchedMeshes;
    const batches = this.gpuBatches.appendTo(this.snapshots.withAllSnapshotBatches(live));
    const sum = sumResidentGpuBytes({
      // Evicted batches are metadata shells — their destroyed buffers still
      // report .size, so they must be excluded from the resident sum.
      batches: batches.filter((batch) => batch.gpuResident !== false),
      partialBatches: this.partialBatchCache.values(),
      meshes: this.meshes,
      textured: this.texturedMeshes,
      // Live templates only — freed slots are holes with destroyed buffers.
      instanced: this.liveInstancedTemplates,
    });
    return (pool > 0 || ext > 0) ? { ...sum, instanced: sum.instanced + pool, batches: sum.batches + ext, total: sum.total + pool + ext } : sum;
  }

  /**
   * Request the GPU-driven pool (`gpu-instance-pool.ts`): it engages once a load holds `minOccurrences` instanced
   * occurrences (`scene-gpu-instancing.ts`). Call before geometry streams in; refused while templates exist.
   */
  setGpuInstancing(enabled: boolean, minOccurrences?: number): boolean { return this.instancePool.setEnabled(enabled, this.instancedEntityMap.size > 0 || this.liveInstancedTemplates.length > 0, minOccurrences); }
  getInstancingStats(): GpuInstancingStats & { occurrences: number; templates: number } { return { ...this.instancePool.stats(), occurrences: [...this.instancedEntityMap.values()].reduce((n, occurrences) => n + occurrences.length, 0), templates: this.liveInstancedTemplates.length }; }
  /** GPU pool: keep the hovered entity's occurrences past the contribution cull (hover outline). */
  setGpuPoolHover(id: number | null, model?: number): void { this.instancePool.setHover(id === null ? undefined : this.instancedEntityMap.get(id), (loc) => model === undefined || this.instancedTemplates[loc.templateIndex]?.modelIndex === model); }

  /** The GPU-driven instance pool, or null when the per-template path is active. */
  getGpuInstancePool(): GpuInstancePool | null { return this.instancePool.pool; }

  /** Device recovery: pooled templates restore with stand-in records. */
  gpuInstancePoolEnabled(): boolean { return this.instancePool.enabled && this.instancePool.pool !== null; }

  /** Device recovery: rebuild the pool on the replacement device (`SceneInstancePool.rebuild`). */
  dropGpuInstancePool(): void { this.instancePool.disable(); this.instancedVisibilityDirty = true; this.instancedHidden.clear(); } // the per-template path from here on
  rebuildGpuInstancePool(device: GPUDevice, radiiBySlot: ReadonlyMap<number, Float32Array>): void {
    this.instancePool.rebuild(device, this.instancedTemplates, this.instancedTemplateCpu, this.instancedEntityMap, radiiBySlot);
    this.instancedVisibilityDirty = true;
  }

  setInstancedVisible(visible: boolean): void {
    if (this.instancedVisible === visible) return;
    this.instancedVisible = visible;
    this.bumpPickGeometryRevision();
  }

  /** GPU-instancing templates for the renderer's instanced draw pass. Empty when
   *  hidden (Types view mode) so the draw loop skips it. */
  getInstancedTemplates(): readonly InstancedTemplateGPU[] {
    if (!this.instancedVisible) return EMPTY_INSTANCED_TEMPLATES;
    return this.snapshots.filterVisibleInstanced(this.liveInstancedTemplates);
  }

  /** Rebuild the compacted live-template view after a slot add/remove. */
  private refreshLiveInstancedTemplates(): void {
    const live: InstancedTemplateGPU[] = [];
    for (const t of this.instancedTemplates) {
      if (t) live.push(t);
    }
    this.liveInstancedTemplates = live;
  }

  /** Model indices that currently own at least one instanced template. Unlike
   *  `getInstancedTemplates()` this ignores the Types-view visibility toggle —
   *  hiding the pass does not change who owns what. */
  getInstancedModelIndices(): number[] {
    const seen = new Set<number>();
    for (const t of this.instancedTemplates) {
      if (t) seen.add(t.modelIndex);
    }
    return [...seen];
  }

  /**
   * Free every instanced template owned by `modelIndex`: destroy exactly its
   * own vertex/index/instance buffers, blank its slots (leaving holes, so no
   * other model's `templateIndex` shifts), prune its occurrences from
   * `instancedEntityMap`, and drop the per-id selection/hidden/override
   * bookkeeping for ids that lost their LAST occurrence. Express ids shared
   * with another model — the federated case before id offsetting — keep the
   * surviving model's occurrences.
   *
   * `boundingBoxes` bookkeeping (#2073): an id that ALSO owns flat geometry is
   * a mixed id — `removeMeshesForEntity` owns that cache, so it is left alone
   * here even when the id's last instanced occurrence is pruned. An
   * instanced-only id that loses its last occurrence has nothing left to keep
   * a cached box for, so its entry is dropped — otherwise bbox-raycast and
   * `getBounds()` (post geometry-release) keep finding/sizing an element that
   * no longer has geometry. An id that keeps SOME occurrences (the shared,
   * federated case) has its box recomputed from just the survivors, not left
   * as the stale union that also covered the freed model's occurrences.
   *
   * Returns the number of templates removed (0 for an unknown model, which is a
   * no-op).
   */
  removeInstancedTemplatesForModel(modelIndex: number): number {
    this.keyedInstancing.removeModel(modelIndex);
    if (this.instanceSuppression.forgetModel(modelIndex)) { this.instancedEntityRevision++; this.geometryChanges.changed(); }
    this.releasedMembership?.drop(this, modelIndex);
    const freed = new Set<number>();
    for (let i = 0; i < this.instancedTemplates.length; i++) {
      const t = this.instancedTemplates[i];
      if (!t || t.modelIndex !== modelIndex) continue;
      destroyInstancedTemplateGpu(t, this.instancePool.removeTemplate(i, t.instanceCount)); // keeps a base mesh other pool group members draw
      this.instancedTemplates[i] = undefined;
      this.instancedTemplateCpu[i] = undefined;
      freed.add(i);
    }
    if (freed.size === 0) return 0;
    for (const slot of freed) this.tombstonedTemplates.delete(slot);
    this.bumpPickGeometryRevision();

    for (const [eid, occurrences] of this.instancedEntityMap) {
      const kept = occurrences.filter((o) => !freed.has(o.templateIndex));
      if (kept.length === occurrences.length) continue; this.instancePool.removeOccurrences(occurrences.length - kept.length);
      if (kept.length > 0) {
        this.instancedEntityMap.set(eid, kept);
        // Shared id: some occurrences survive in another model. The cached box
        // is a union that also covered the freed occurrences — recompute it
        // from exactly the survivors rather than leave it oversized.
        this.recomputeInstancedWorldAabb(eid, kept);
        continue;
      }
      // Last occurrence gone: the id is no longer instanced at all.
      this.instancedEntityMap.delete(eid); this.instancedEntityRevision++;
      this.instancedSelected.delete(eid);
      this.instancedHidden.delete(eid);
      this.instancedOverridden.delete(eid);
      // Only drop the cached box when the id has no flat geometry either — a
      // mixed id's box is owned by the flat-removal path (removeMeshesForEntity),
      // which clears it on its own schedule.
      if (!this.meshDataMap.has(eid)) {
        this.boundingBoxes.delete(eid);
      }
    }

    this.refreshLiveInstancedTemplates();
    // Occurrence population changed → force the next visibility pass to
    // recompute rather than early-return on an unchanged id set.
    this.lastInstancedVisibilityVersion = -1;
    this.instancedVisibilityDirty = true;
    return freed.size;
  }

  /**
   * Recompute `boundingBoxes[eid]` from exactly `occurrences` (REPLACING any
   * existing entry rather than unioning into it), reading each occurrence's
   * template-local AABB + packed instance matrix the same way
   * `unionInstancedWorldAabb` does at upload time. Used when a model-level
   * template removal (`removeInstancedTemplatesForModel`) prunes some but not
   * all of a shared id's occurrences — a plain union only ever grows, so it
   * cannot shrink to reflect occurrences that no longer exist. Deletes the
   * entry outright if no surviving occurrence has a finite local box (#2073).
   */
  private recomputeInstancedWorldAabb(eid: number, occurrences: InstancedOccurrence[]): void {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let any = false;
    for (const occ of occurrences) {
      const cpu = this.instancedTemplateCpu[occ.templateIndex];
      if (!cpu || !Number.isFinite(cpu.localMin[0])) continue;
      const dv = new DataView(cpu.instanceData);
      const [lmnx, lmny, lmnz] = cpu.localMin;
      const [lmxx, lmxy, lmxz] = cpu.localMax;
      const b = occ.byteOffset;
      const m0 = dv.getFloat32(b + 0, true), m1 = dv.getFloat32(b + 4, true), m2 = dv.getFloat32(b + 8, true);
      const m4 = dv.getFloat32(b + 16, true), m5 = dv.getFloat32(b + 20, true), m6 = dv.getFloat32(b + 24, true);
      const m8 = dv.getFloat32(b + 32, true), m9 = dv.getFloat32(b + 36, true), m10 = dv.getFloat32(b + 40, true);
      const m12 = dv.getFloat32(b + 48, true), m13 = dv.getFloat32(b + 52, true), m14 = dv.getFloat32(b + 56, true);
      for (let c = 0; c < 8; c++) {
        const x = (c & 1) ? lmxx : lmnx, y = (c & 2) ? lmxy : lmny, z = (c & 4) ? lmxz : lmnz;
        const wx = m0 * x + m4 * y + m8 * z + m12;
        const wy = m1 * x + m5 * y + m9 * z + m13;
        const wz = m2 * x + m6 * y + m10 * z + m14;
        if (wx < minX) minX = wx; if (wy < minY) minY = wy; if (wz < minZ) minZ = wz;
        if (wx > maxX) maxX = wx; if (wy > maxY) maxY = wy; if (wz > maxZ) maxZ = wz;
      }
      any = true;
    }
    if (any) {
      this.boundingBoxes.set(eid, { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } });
    } else {
      this.boundingBoxes.delete(eid);
    }
  }

  /**
   * Decode a per-batch IFNS instancing shard (`processGeometryBatchInstanced`)
   * and upload its templates for GPU-instanced drawing. Each unique geometry
   * becomes a slot-0 vertex buffer (28-byte pos+norm+entityId, matching the flat
   * layout — the per-vertex entityId is a 0 placeholder; vs_instanced reads the
   * per-occurrence id) + index buffer, plus a slot-1 per-instance buffer (mat4 +
   * entityId + rgba) already composed in the WebGL Y-up frame
   * (`prepareInstancedRender` folds the Z-up→Y-up swap). No-op on a non-shard or
   * empty payload. Idempotent only in the sense of "append" — call clear() to
   * reset on a new model.
   *
   * Takes an ALREADY-DECODED shard (the worker/main layer that receives the raw
   * IFNS bytes owns `decodeInstancedShard`), so this module keeps only a
   * type-only dependency on @ifc-lite/geometry and the Scene stays focused on
   * GPU upload.
   */
  addInstancedShard(device: GPUDevice, shard: DecodedInstancedShard, modelIndex = 0): void {
    if (shard.instances.some(instance => this.instanceSuppression.owns(instance.entityId))) {
      throw new Error('Cannot append geometry to a retained appearance occurrence');
    }
    this.instancedDevice = device; this.bumpPickGeometryRevision(); // cached for per-instance selection/overlay writeBuffer
    const prepared = prepareInstancedRender(shard);
    const host = this as unknown as PoolEngageHost;
    if (this.instancePool.wantsEngage(prepared.reduce((n, t) => n + t.instanceCount, 0))) engageGpuInstancePool(host, device); // a requested pool crossed its threshold
    // Selected ids whose occurrences arrived in THIS shard (selection recorded
    // before the shard streamed in) — their flags are written after upload.
    const lateSelectedEids = new Set<number>();
    // Same for COLOUR (#3890): an override is recorded against ids with no
    // occurrence yet, and nothing consulted it when they arrived. The viewer's
    // catch-up cannot cover this — a shard-only streaming event never moves the
    // geometry counter it keys on.
    const lateOverriddenEids = new Set<number>();
    const late = { selected: lateSelectedEids, overridden: lateOverriddenEids };
    // Keyed records (global instance plan) join one model-wide slot per key; the rest upload one template each.
    // Keyed slots and the GPU instance pool are separate opt-ins; with the pool on, records upload as before.
    const keyedEligible = !!shard.templateKeys && !this.instancePool.enabled && this.modelTranslations.get(modelIndex).every((v) => v === 0) && !this.modelTranslations.getYaw(modelIndex);
    const routed = this.keyedInstancing.route(shard, prepared, modelIndex, keyedEligible);
    const previousSize = this.instancedEntityMap.size;
    sceneCodecDevices.set(this, device); const batch = this.instancePool.enabled ? undefined : getGpuCodecFor(device)?.inst(device, createStaticGpuBuffer, createInstancedRteDeltaStream);
    const epoch = this.clearEpoch;
    if (batch) this.instancePool.trackUpload(batch, () => {
      if (epoch === this.clearEpoch && device === this.instancedDevice && this.instancePool.wantsEngage(0)) { engageGpuInstancePool(host, device); this.requestRenderAfterInstanceRecovery?.(); }
    });
    try {
      for (const keyed of routed.keyed) this.keyedInstancing.append(host, device, keyed, modelIndex, late, batch);
      for (const t of routed.plain) uploadInstancedTemplate(host, device, t, modelIndex, late, batch);
      batch?.finish();
    } catch (err) { batch?.abort(); throw err; } finally { if (this.instancedEntityMap.size !== previousSize) this.instancedEntityRevision++; }
    this.refreshLiveInstancedTemplates();
    // Write the selected flag for ids whose occurrences arrived after the
    // selection was recorded (idempotent for their pre-existing occurrences),
    // so the highlight shows on late-streamed geometry too.
    for (const eid of lateSelectedEids) {
      this.writeInstanceFlags(device, eid);
    }
    // Paint ids whose override predates their occurrences.
    for (const eid of lateOverriddenEids) {
      const rgba = this.instancedOverrideColors?.get(eid);
      if (rgba) writeOccurrenceColor(this.occurrenceWriter, device, eid, rgba, this.instancedGhosted.get(eid));
    }
    // New occurrences default to flags=0 (visible). Force the next setInstancedVisibility
    // to recompute so an already-active isolate/hide also applies to geometry that
    // streamed in after the visibility was set. X-Ray needs the same: new
    // occurrences of an already-ghosted id arrive at their uploaded, solid
    // colour, and the ghost set's membership has not changed to reveal it.
    this.instancedVisibilityDirty = true;
    this.instancedGhostDirty = true;
  }
  private unionInstancedWorldAabb(eid: number, dv: DataView, matOffset: number, anchors: Float64Array, lmnx: number, lmny: number, lmnz: number, lmxx: number, lmxy: number, lmxz: number): { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } {
    return unionInstanceBounds(this.boundingBoxes, eid, dv, matOffset, anchors, lmnx, lmny, lmnz, lmxx, lmxy, lmxz);
  }
  /** Drawn templates holding an occurrence of `expressId` (in `modelIndex` if given), for the hover outline (#5745). */
  getInstancedTemplatesOf(expressId: number, modelIndex?: number): InstancedTemplateGPU[] {
    if (!this.instancedVisible) return [];
    const hidden = this.snapshots.directHiddenModelIndices();
    return [...new Set((this.instancedEntityMap.get(expressId) ?? []).map((o) => o.templateIndex))].flatMap((s) => { const t = this.instancedTemplates[s]; return t && (!hidden || !hidden.has(t.modelIndex)) && (modelIndex === undefined || t.modelIndex === modelIndex) ? [t] : []; });
  }
  /** True when `expressId` has a GPU-instanced occurrence. */
  isInstancedEntity(expressId: number): boolean {
    return this.instancedEntityMap.has(expressId);
  }
  /** Retain one model-owned occurrence for reversible appearance replacement. */
  retainInstancedOccurrence(expressId: number, modelIndex: number) {
    const occurrences = this.instancedEntityMap.get(expressId);
    if (this.geometryReleased || this.finalizeInProgress || this.streamingFragments.length
      || this.pendingBatchKeys.size || !occurrences?.length
      || occurrences.some(o => this.instancedTemplates[o.templateIndex]?.modelIndex !== modelIndex
        || !this.instancedTemplateCpu[o.templateIndex]?.positions.length)) {
      throw new Error('Appearance requires resident instances owned by the specified model');
    }
    return this.instanceSuppression.acquire(expressId, modelIndex);
  }

  /** All instanced occurrence express_ids (for CPU consumers that enumerate geometry,
   *  e.g. the raycast-engine and exporters). */
  *getInstancedEntityIds(drawnPassOnly = false): IterableIterator<number> {
    if (drawnPassOnly && !this.instancedVisible) return;
    for (const id of this.instancedEntityMap.keys()) if (!this.instanceSuppression.has(id)) yield id;
  }

  getInstancedEntityRevision(): number { return this.instancedEntityRevision; }

  /** Number of distinct GPU-instanced entities. O(1) — for size heuristics
   *  (e.g. the orbit-pivot raycast skip) that must not miss instanced-heavy
   *  models where the flat mesh/batch census reads deceptively small. */
  getInstancedEntityCount(): number {
    return this.instancedEntityMap.size;
  }

  /** Materialize EVERY instanced occurrence as world-space MeshData. Transient + not
   *  retained — for one-shot full-geometry consumers (glTF / IFC5 export) that must
   *  include the instanced occurrences absent from geometryResult.meshes. Returns []
   *  when no instanced data is loaded or after geometry release (templates freed). */
  getAllInstancedMeshData(): MeshData[] { return Array.from(this.iterateInstancedMeshData()); }
  private *iterateInstancedMeshData(): IterableIterator<MeshData> {
    for (const eid of this.instancedEntityMap.keys()) {
      const pieces = this.getInstancedMeshDataPieces(eid);
      if (pieces) yield* pieces;
    }
  }

  /** World-space AABB for an instanced occurrence (union over its occurrences),
   *  or null if not instanced. Populated at upload time, so this is O(1). */
  getInstancedEntityBounds(expressId: number): BoundingBox | null {
    if (!this.instancedEntityMap.has(expressId) || this.instanceSuppression.has(expressId)) return null;
    return this.boundingBoxes.get(expressId) ?? null;
  }

  *snapOccurrences() {
    if (!this.instancedVisible) return;
    const hidden = this.snapshots.directHiddenModelIndices();
    for (const [expressId, occurrences] of this.instancedEntityMap) {
      for (const location of occurrences) {
        const template = this.instancedTemplateCpu[location.templateIndex];
        yield template && !this.instanceSuppression.has(expressId) && !hidden?.has(this.instancedTemplates[location.templateIndex]?.modelIndex ?? -1)
          ? { expressId, template, location } : null;
      }
    }
  }

  /** Lazily materialize per-occurrence world-space MeshData for an instanced entity (not retained). */
  getInstancedMeshDataPieces(expressId: number, excludeModels?: ReadonlySet<number> | null): MeshData[] | undefined {
    const occ = this.instancedEntityMap.get(expressId);
    if (!occ || occ.length === 0 || this.instanceSuppression.has(expressId)) return undefined;
    const kept = excludeModels ? occ.filter((o) => !excludeModels.has(this.instancedTemplates[o.templateIndex]?.modelIndex ?? -1)) : occ;
    return kept.length > 0 ? materializeInstances(expressId, kept, this.instancedTemplateCpu) : undefined;
  }
  getInstancedClashSnapshot(): InstancedClashSnapshot { return this.geometryReleased ? EMPTY_INSTANCED_CLASH_SNAPSHOT : { templates: this.instancedTemplateCpu, entityMap: this.instancedEntityMap, isSuppressed: (id: number) => this.instanceSuppression.has(id) }; }
  getVisibleInstancedMeshDataPieces(expressId: number): MeshData[] | undefined { return this.getInstancedMeshDataPieces(expressId, this.snapshots.directHiddenModelIndices()); }

  /**
   * Per-instance SELECTION: highlight the occurrences of `expressIds` by setting
   * their flag byte (bit 0) and clearing the previously-selected ones. The shader
   * (vs_instanced -> fs_main) applies the blue highlight per occurrence, so no
   * re-draw is needed. No-op until a shard has been uploaded.
   * #4382: when the item filter is set, only that expressId's matching-itemId
   * occurrences get the selected bit; every other selected id stays whole-product. */
  setInstancedSelection(expressIds: ReadonlySet<number>, itemFilterExpressId?: number, itemFilterItemId?: number): void {
    const device = this.instancedDevice;
    if (!device || this.instancedTemplates.length === 0) return;
    // Called every render frame from the renderer. Fast-path an UNCHANGED selection
    // (the common orbit case, especially the empty set) so we skip both the per-frame
    // writeBuffer loops AND the `new Set(...)` allocation — equal sizes + full
    // containment ⇒ set equality. The item filter is cheap to compare directly.
    const itemFilterChanged = itemFilterExpressId !== this.instancedSelectedItemExpressId || itemFilterItemId !== this.instancedSelectedItemId;
    if (!itemFilterChanged && entityIdSetsEqual(expressIds, this.instancedSelected)) return;
    // Re-derive the combined flag lane (selected | hidden) for every occurrence whose
    // selected-membership flips, so we never clobber the hidden bit.
    const prev = this.instancedSelected;
    this.instancedSelected = new Set(expressIds);
    const prevItemFilterExpressId = this.instancedSelectedItemExpressId;
    this.instancedSelectedItemExpressId = itemFilterExpressId;
    this.instancedSelectedItemId = itemFilterItemId;
    for (const eid of prev) {
      if (!expressIds.has(eid)) {
        this.writeInstanceFlags(device, eid);
        this.bumpTemplateSelectedCount(eid, -1);
      }
    }
    for (const eid of expressIds) {
      if (!prev.has(eid)) {
        this.writeInstanceFlags(device, eid);
        this.bumpTemplateSelectedCount(eid, +1);
      }
    }
    // Item filter moved without a membership change (in-product item switch) —
    // the diffs above never touch that eid; membership-flip eids are done already.
    if (itemFilterChanged) {
      const affected = [prevItemFilterExpressId, itemFilterExpressId].filter((e): e is number => e !== undefined);
      for (const eid of new Set(affected)) {
        if (prev.has(eid) === expressIds.has(eid) && expressIds.has(eid)) this.writeInstanceFlags(device, eid);
      }
    }
  }

  /** Keep each template's selectedCount in sync with selection flips so the
   *  render loop can exempt templates with selected occurrences from
   *  contribution culling (the highlight must not vanish on the user's focus). */
  private bumpTemplateSelectedCount(eid: number, delta: number): void {
    const occurrences = this.instancedEntityMap.get(eid);
    if (!occurrences) return;
    for (const occ of occurrences) {
      const t = this.instancedTemplates[occ.templateIndex];
      if (t) t.selectedCount = Math.max(0, t.selectedCount + delta);
    }
  }

  /**
   * Per-instance VISIBILITY (hide / isolate): set the hidden flag bit on occurrences
   * that should not render, mirroring the flat path's hiddenIds/isolatedIds filter.
   * The shader discards hidden occurrences in BOTH the render and pick passes, so they
   * neither draw nor are pickable. `isolatedIds != null` means "show only these"; any
   * occurrence not in the set is hidden. Diffed so an unchanged visibility set is a
   * no-op (no writeBuffer). No-op until a shard has been uploaded.
   */
  setInstancedVisibility(
    hiddenIds: ReadonlySet<number> | null | undefined,
    isolatedIds: ReadonlySet<number> | null | undefined,
  ): void {
    const device = this.instancedDevice;
    if (!device || this.instancedTemplates.length === 0) return;
    // Called every render frame. Change detection is by CONTENT (the tracker
    // snapshot-compares), matching the RenderOptions.hiddenIds contract: an
    // in-place mutation of the caller's Set is seen, a fresh identical Set is
    // not treated as a change, and the O(occurrences) rebuild below still only
    // runs on a real visibility change (orbit stays cheap). The dirty flag
    // forces a recompute after a new shard adds occurrences mid-stream, so an
    // active isolate/hide also applies to geometry that streams in afterwards.
    const visibilityVersion = this.instancedVisibilityEpochs.update(hiddenIds, isolatedIds);
    if (
      !this.instancedVisibilityDirty &&
      visibilityVersion === this.lastInstancedVisibilityVersion
    ) {
      return;
    }
    const refresh = this.instancedVisibilityDirty; this.instancedVisibilityDirty = false;
    this.lastInstancedVisibilityVersion = visibilityVersion;
    const pooled = this.instancePool.pool !== null;
    if (pooled) this.instancePool.applyVisibility(this.instancedEntityMap, hiddenIds, isolatedIds, this.instancedTemplates, this.snapshots.directHiddenModelIndices());
    const next = new Set<number>();
    for (const eid of this.instancedEntityMap.keys()) if (!isEntityVisible(eid, hiddenIds, isolatedIds)) next.add(eid);
    // Fast-path: unchanged hidden set → nothing to write.
    if (!refresh && entityIdSetsEqual(next, this.instancedHidden)) return;
    const prev = this.instancedHidden;
    this.instancedHidden = next;
    for (const eid of prev) {
      if (!next.has(eid)) this.writeInstanceFlags(device, eid, pooled);
    }
    for (const eid of next) {
      if (refresh || !prev.has(eid)) this.writeInstanceFlags(device, eid, pooled);
    }
  }

  /**
   * Per-instance COLOUR OVERRIDE (lens / IDS / compare / 4D): patch the colour
   * bytes of the affected occurrences in place; occurrences dropped from the map
   * are restored to their original colour. Pass null/empty to clear all.
   */
  setInstancedColorOverrides(
    overrides: ReadonlyMap<number, readonly [number, number, number, number]> | null,
  ): void {
    const next = overrides ?? new Map<number, readonly [number, number, number, number]>();
    // Before the first shard there is nothing to paint, but the map is still recorded:
    // the first shard paints from it and the X-Ray plan reads it (#3890, #13209).
    const device = this.instancedTemplates.length > 0 ? this.instancedDevice : null;
    if (device) {
      for (const eid of this.instancedOverridden) {
        if (!next.has(eid)) this.restoreInstanceColor(device, eid);
      }
      for (const [eid, rgba] of next) writeOccurrenceColor(this.occurrenceWriter, device, eid, rgba, this.instancedGhosted.get(eid));
    }
    // Instanced occurrences are opaque by partition; only an override can drop alpha
    // below the cutoff (lens-ghost / x-ray / compare). Track it so the renderer runs
    // the transparent instanced sub-pass only when something is actually translucent.
    const hasTransparent = [...next.values()].some((rgba) => rgba[3] < OPAQUE_ALPHA_CUTOFF);
    this.instancedOverridden = new Set(next.keys());
    this.instancedOverrideColors = next.size > 0 ? next : null;
    this.instancedHasTransparent = hasTransparent;
    // Restoring a dropped override writes FULL alpha, which un-fades a ghosted
    // occurrence. The ghost set has not changed, so only this flag gets the
    // fade re-applied on the next frame.
    this.instancedGhostDirty = true;
  }

  /** True when an active colour override made some instanced occurrence translucent,
   *  so the renderer should run the transparent instanced sub-pass. */
  hasTransparentInstances(): boolean {
    return this.instancedHasTransparent || this.instancedGhostTransparent;
  }

  /**
   * True when the opaque instanced pass's fragment discards can fire: an
   * occurrence carries the hidden bit (hide/isolate, an appearance
   * suppression, or a deleted entity's tombstone) or is translucent (the
   * opacity routing). While false the renderer may draw that pass with the
   * discard-free shader (opaque-draw-variants.ts). Conservative: any retained
   * suppression counts, and a tombstone keeps the discard path until its
   * model's templates are removed (slots are not reclaimed).
   */
  instancedMayDiscard(): boolean {
    return this.instancedHidden.size > 0 || this.tombstonedTemplates.size > 0 || this.instanceSuppression.retained || this.hasTransparentInstances();
  }

  /**
   * Per-instance X-RAY GHOSTING: fade every instanced occurrence outside
   * `ghostExceptIds` to `ghostAlpha`, leaving the excepted set and the current
   * selection solid.
   *
   * The instanced pass used to receive only the hide and isolate sets, so
   * ghosting stopped at the flat geometry: on a model whose facade is
   * instanced, X-Ray left a solid facade in front of a ghosted interior
   * (#2606). The Cesium world view had already started doing this correctly
   * (#2591), which is what surfaced the gap.
   *
   * Composes with colour overrides instead of clobbering them: a deliberate
   * one stays solid (`isDeliberateOverride`, #13209), and restoring re-applies
   * the override rather than the original colour. The two channels share the
   * instance colour bytes, so whichever wrote last would otherwise win.
   *
   * `ghostExceptIds == null` means no X-Ray: everything ghosted is restored.
   */
  setInstancedGhosting(
    ghostExceptIds: ReadonlySet<number> | null | undefined,
    selectedIds: ReadonlySet<number> | null | undefined,
    ghostAlpha: number,
    overrides?: ReadonlyMap<number, number> | null, // per-element alphas (#13179); an entry beats the ghost alpha, as on the flat path
  ): void {
    const device = this.instancedDevice;
    if (!device || this.instancedTemplates.length === 0) return;

    const { next, toFade, toRestore, changed } = planInstancedGhosting({
      ghostExceptIds, overrides, selectedIds, colorOverrides: this.instancedOverrideColors,
      instancedIds: this.instancedEntityMap,
      current: this.instancedGhosted,
      ghostAlpha,
      dirty: this.instancedGhostDirty,
    });
    if (!changed) return;

    for (const eid of toRestore) {
      // Back to whatever owns the colour now: an override if one is active,
      // otherwise the occurrence's baked colour.
      const override = this.instancedOverrideColors?.get(eid);
      if (override) writeOccurrenceColor(this.occurrenceWriter, device, eid, override, undefined); else this.restoreInstanceColor(device, eid);
    }

    for (const eid of toFade) {
      writeOccurrenceColor(this.occurrenceWriter, device, eid, this.instancedOverrideColors?.get(eid), next.get(eid) ?? ghostAlpha);
    }

    this.instancedGhosted = next;
    this.instancedGhostDirty = false;
    this.instancedGhostTransparent = next.size > 0; // the plan keeps only alphas below OPAQUE_ALPHA_CUTOFF
  }

  /** Write the combined flag lane (selected | hidden) for every occurrence of `eid`
   *  (shares one u32 lane at INSTANCE_FLAGS_OFFSET, so both bits are folded here).
   *  #4382: for the item-filtered eid, selected narrows per-occurrence to
   *  `loc.itemId === instancedSelectedItemId` instead of one shared word. */
  private writeInstanceFlags(device: GPUDevice, eid: number, directOnly = false, tombstone = false): void {
    const locs = this.instancedEntityMap.get(eid);
    if (!locs) return;
    const suppressed = tombstone || this.instanceSuppression.has(eid);
    const eidSelected = this.instancedSelected.has(eid);
    const itemRestricted = eidSelected && eid === this.instancedSelectedItemExpressId;
    for (const loc of locs) {
      const hiddenBit = suppressed || (!(this.instancePool.pool && (loc.poolIndex ?? -1) >= 0) && this.instancedHidden.has(eid)) ? INSTANCE_FLAG_HIDDEN : 0;
      if (directOnly && (loc.poolIndex ?? -1) >= 0) continue;
      const selectedBit = itemRestricted
        ? (loc.itemId === this.instancedSelectedItemId ? INSTANCE_FLAG_SELECTED : 0)
        : (eidSelected ? INSTANCE_FLAG_SELECTED : 0);
      this.writeInstanceSlot(device, loc, INSTANCE_FLAGS_OFFSET, new Uint32Array([(selectedBit | hiddenBit | (loc.finishBits ?? 0)) >>> 0]));
    }
  }

  private writeInstanceColor(
    device: GPUDevice,
    eid: number,
    rgba: readonly [number, number, number, number],
  ): void {
    const locs = this.instancedEntityMap.get(eid);
    if (!locs) return;
    const data = new Float32Array([rgba[0], rgba[1], rgba[2], rgba[3]]);
    for (const loc of locs) this.writeInstanceSlot(device, loc, INSTANCE_COLOR_OFFSET, data);
  }

  private restoreInstanceColor(device: GPUDevice, eid: number): void {
    const locs = this.instancedEntityMap.get(eid);
    if (!locs) return;
    for (const loc of locs) this.writeInstanceSlot(device, loc, INSTANCE_COLOR_OFFSET, originalColorWithAlpha(loc.originalColor, loc.originalColor[3]));
  }

  private writeOriginalInstanceColors(device: GPUDevice, eid: number, alpha: number): void {
    for (const loc of this.instancedEntityMap.get(eid) ?? []) this.writeInstanceSlot(device, loc, INSTANCE_COLOR_OFFSET, originalColorWithAlpha(loc.originalColor, alpha));
  }

  /** GPU and CPU record together, so a whole-buffer re-upload keeps the state (#10767). */
  private writeInstanceSlot(device: GPUDevice, loc: InstancedOccurrence, lane: number, data: Uint32Array | Float32Array): void {
    // GPU-driven pool: the state table owns selection/visibility/colour; one flush per frame uploads it.
    const pool = this.instancePool.pool;
    if (pool && loc.poolIndex !== undefined && loc.poolIndex >= 0) {
      pool.writeLane(loc.poolIndex, lane, data, loc.originalColor);
      return;
    }
    writeInstanceLane(device, this.instancedTemplates[loc.templateIndex]?.instanceBuffer, this.instancedTemplateCpu[loc.templateIndex]?.instanceData, loc.byteOffset + lane, data);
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
    return Boolean(meshData.uvs) &&
      Boolean(meshData.texture || (meshData.textureRef && meshData.textureBitmap));
  }

  private createTexturedMesh(meshData: MeshData, device: GPUDevice, pipeline: RenderPipeline): void {
    const tex = meshData.texture;
    const ref = meshData.textureRef;
    const bitmap = meshData.textureBitmap;
    const interleaved = interleaveTexturedVertices(meshData);
    if (!interleaved || !(tex || (ref && bitmap))) return;
    this.texturedDevice = device; // reused by translateMeshesForEntity re-upload

    let vertexBuffer: GPUBuffer | undefined;
    let indexBuffer: GPUBuffer | undefined;
    let uniformBuffer: GPUBuffer | undefined;
    let texture: GPUTexture | undefined;
    let sharedTextureKey: number | undefined;
    try {
      vertexBuffer = device.createBuffer({
        size: interleaved.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, interleaved);

      indexBuffer = device.createBuffer({
        size: meshData.indices.byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(indexBuffer, 0, meshData.indices);

      if (tex) {
        // Share room-decoded pixels across surfaces and streaming fragments (#4232).
        texture = this.rgbaTexturePool.acquire(tex, device);
      } else {
        // #1781: external image texture — the viewer decoded the `.ifcZIP`
        // sibling to an ImageBitmap once per textureId; upload it ONCE and share
        // the GPU texture across every mesh sampling it (real files map one
        // 4096² image from dozens of face sets — per-mesh copies would be GBs).
        const refKey = ref!.textureId;
        const bmp = bitmap!;
        let entry = this.sharedTextures.get(refKey);
        if (!entry) {
          const gpuTex = device.createTexture({
            size: { width: bmp.width, height: bmp.height },
            format: 'rgba8unorm',
            // RENDER_ATTACHMENT is required by copyExternalImageToTexture.
            usage:
              GPUTextureUsage.TEXTURE_BINDING |
              GPUTextureUsage.COPY_DST |
              GPUTextureUsage.RENDER_ATTACHMENT,
          });
          texture = gpuTex; // Owned locally until upload and registry insertion succeed.
          device.queue.copyExternalImageToTexture(
            { source: bmp },
            { texture: gpuTex },
            { width: bmp.width, height: bmp.height },
          );
          entry = { texture: gpuTex, refs: 0 };
          this.sharedTextures.set(refKey, entry);
        }
        entry.refs++;
        texture = entry.texture;
        sharedTextureKey = refKey;
      }

      const repeatS = tex ? tex.repeatS : ref!.repeatS;
      const repeatT = tex ? tex.repeatT : ref!.repeatT;
      const wrap = (repeat: boolean): GPUAddressMode => (repeat ? 'repeat' : 'clamp-to-edge');
      const sampler = device.createSampler({
        addressModeU: wrap(repeatS),
        addressModeV: wrap(repeatT),
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
      });

      uniformBuffer = device.createBuffer({
        size: pipeline.getUniformBufferSize(),
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const bindGroup = pipeline.createTexturedBindGroup(uniformBuffer, texture.createView(), sampler);

      const box = worldAabbFromPieces([meshData]);
      const drawable: TexturedMesh = this.modelTranslations.registerDrawable({
        expressId: meshData.expressId, modelIndex: meshData.modelIndex,
        bounds: box ? { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] } : undefined,
        vertexBuffer,
        indexBuffer,
        indexCount: meshData.indices.length,
        uniformBuffer,
        texture,
        sampler,
        bindGroup,
        color: meshData.color,
        ...(meshData.material ? { finish: meshData.material } : {}), // IFC-authored (#5984)
        // `world = origin + position` (#1973). Absent on the orphan
        // type-geometry path, whose positions are already absolute.
        origin: meshData.origin
          ? [meshData.origin[0], meshData.origin[1], meshData.origin[2]]
          : [0, 0, 0],
        ...(sharedTextureKey !== undefined ? { sharedTextureKey } : {}),
      }, meshData.modelIndex ?? 0);
      this.texturedMeshes.push(drawable); this.bumpPickGeometryRevision();
      this.texturedSources.set(drawable, captureTexturedSource(meshData));
    } catch (error) {
      vertexBuffer?.destroy();
      indexBuffer?.destroy();
      uniformBuffer?.destroy();
      if (texture) this.releaseTexturedMeshTexture({ texture, sharedTextureKey });
      throw error;
    }
  }

  /** Release a textured mesh's GPU texture: shared (#1781) entries decrement
   *  the registry refcount and die with their LAST reference. Decoded RGBA
   *  textures use the pixel pool; unregistered partial uploads are destroyed. */
  private releaseTexturedMeshTexture(tm: Pick<TexturedMesh, 'texture' | 'sharedTextureKey'>): void {
    if (tm.sharedTextureKey === undefined) {
      if (!this.rgbaTexturePool.release(tm.texture)) tm.texture.destroy();
      return;
    }
    const entry = this.sharedTextures.get(tm.sharedTextureKey);
    if (!entry) return;
    entry.refs--;
    if (entry.refs <= 0) {
      this.sharedTextures.delete(tm.sharedTextureKey);
      entry.texture.destroy();
    }
  }

  /**
   * Destroy every GPU-instanced template's buffers and reset all instanced
   * bookkeeping, regardless of owning model. Shared by `clear()` (full reset)
   * — `clearFlatGeometry()` deliberately does NOT call this, so a reshape
   * that still has models present can retain their instanced geometry
   * (#2073).
   */
  private destroyAllInstancedTemplates(): void {
    for (const it of this.instancedTemplates) {
      if (it) destroyInstancedTemplateGpu(it);
    }
    this.instancedTemplates = [];
    this.liveInstancedTemplates = [];
    this.instancedTemplateCpu.length = 0; this.keyedInstancing.clear();
    this.instancePool.reset();
    this.instanceSuppression.forget();
    if (this.instancedEntityMap.size) this.instancedEntityRevision++;
    this.instancedEntityMap.clear(); this.bumpPickGeometryRevision();
    this.instancedSelected.clear();
    this.instancedSelectedItemExpressId = this.instancedSelectedItemId = undefined;
    this.instancedHidden.clear(); this.tombstonedTemplates.clear();
    this.instancedOverridden.clear();
    this.instancedGhosted.clear();
    this.instancedGhostDirty = false;
    this.instancedOverrideColors = null;
    this.instancedHasTransparent = false;
    this.instancedGhostTransparent = false;
    // Force the next setInstancedVisibility to recompute against fresh state.
    this.lastInstancedVisibilityVersion = -1;
    this.instancedVisibilityDirty = false;
    this.instancedDevice = undefined;
  }

  /** Keep occurrence transforms, drop template vertices: the pool's draw groups held the same arrays (#11373). */
  releaseInstancedCpuGeometry(): void { releaseInstanceVertices(this.instancedTemplateCpu); this.instancePool.releaseCpuGeometry(); }
  resetReleasedForRebuild(): void { this.destroyAllInstancedTemplates(); this.gpuBatches.clear(); this.clearFlatGeometry(); this.setEphemeralStreamingMode(false); } // released device recovery (#10264): no flat, instanced, or GPU-tessellated piece, placements kept
  clear(): void {
    this.clearEpoch++; this.modelTranslations.clear(); this.releasedMembership?.forget(this); // new content; clearFlatGeometry() moves replayEpoch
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
    this.snapshots.onFlatCleared();
    this.replayEpoch++; this.authoredGeneration++; this.authoredPreparations.invalidate();
    this.instanceSuppression.restore();
    this.appearanceController?.forget();
    this.clearFlatBuffers();
  }

  /** Reconcile an ordinary source-geometry rebuild; exact surviving appearance
   * owners keep their original-instance history. Full reset remains separate. */
  clearFlatGeometryForRebuild(geometry: readonly MeshData[], models: ReadonlySet<number>, sourceGeometry = geometry): void {
    this.snapshots.onFlatCleared(models); this.releasedMembership?.keepPresent(this, models);
    this.replayEpoch++; this.authoredGeneration++; this.authoredPreparations.invalidate();
    const retained = this.appearanceController?.prepareRebuild(sourceGeometry, models) ?? new Set<number>();
    const discarded = this.appearanceController?.discardedForRebuild(retained) ?? [];
    // A discarded converted owner must not resurrect its obsolete type instance.
    // Its GPU slots are already hidden, so tombstoning after this atomic restore
    // performs no GPU writes and cannot leave a partially restored rebuild.
    this.instanceSuppression.restore(new Set([...retained, ...discarded]));
    for (const id of discarded) this.removeInstancedEntity(id);
    this.appearanceController?.finishRebuild(retained);
    this.clearFlatBuffers();
  }

  private clearFlatBuffers(): void {
    this.triangleCounts.clear(); this.compact?.clear();
    this.streamWork.clear(); freeSceneCodec(this);
    for (const mesh of this.meshes) destroyGpuResources(mesh);
    for (const batch of this.batchedMeshes) destroyGpuResources(batch);
    for (const tm of this.texturedMeshes) {
      tm.vertexBuffer.destroy();
      tm.indexBuffer.destroy();
      tm.uniformBuffer.destroy();
      this.releaseTexturedMeshTexture(tm);
    }
    this.texturedMeshes = [];
    // Belt-and-braces: refcounting above should have emptied the registry;
    // destroy any straggler so clear() can never leak a shared GPU texture.
    for (const entry of this.sharedTextures.values()) entry.texture.destroy();
    this.sharedTextures.clear();
    this.rgbaTexturePool.clear();
    // Clear partial batch cache (destroys buffers + drops all cache maps)
    this.dropAllPartialCaches();
    this.colorOverrideGeneration++;
    // Destroy streaming fragments (already included in batchedMeshes, but tracked separately)
    this.streamingFragments = []; this.fragmentPieces.retainOnly([]);
    this.colorOverrides = null;
    this.entityColorTable.clear();
    this.entityColorTable.releaseGpu();
    // Reset the shared frame origin so the next model picks its own. Retained
    // instanced templates are unaffected — their per-occurrence transforms are
    // already baked to absolute world coordinates at upload time, not relative
    // to this origin.
    this.sharedFrameOrigins.clear();
    this.meshes = [];
    this.batchedMeshes = [];
    this.buckets.clear();
    this.meshDataBucket = new Map();
    this.meshDataMap.clear(); this.bumpPickGeometryRevision();
    this.modelTranslations.clearFlatBounds();
    this.boundingBoxes.clear();
    for (const eid of this.instancedEntityMap.keys()) this.recomputeInstancedBounds(eid);
    this.activeBucketKey.clear();
    this.lastDrawnFrame.clear();
    this.residencyRestoreQueue.clear();
    this.subsetResidency.clear();
    this.coldBuckets.clear();
    this.dirtyBuckets.clear();
    this.cachedMaxBufferSize = 0;
    this.pendingBatchKeys.clear();
    this.streamedBucketKeys.clear();
    this.streamingFragmentIndexBudget = Number.POSITIVE_INFINITY;
    this.meshQueue = [];
    this.meshQueueReadIndex = 0;
    this.geometryReleased = false;
    this.ephemeralStreamingMode = false;
  }

  /** Calculate bounding box from actual mesh vertex data (and opt-in GPU batches). */
  getBounds(): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null {
    const base = this.geometryReleased ? unionOfBoxes(this.boundingBoxes.values()) : worldAabbOfPieceLists(this.meshDataMap.values());
    return this.gpuBatches.unionSceneBounds(base);
  }

  /** Get all expressIds that have mesh data (cached bounding boxes after geometry release). */
  getAllMeshDataExpressIds(): number[] {
    if (this.geometryReleased && !this.gpuBatches.hasBatches()) return Array.from(this.boundingBoxes.keys());
    const ids = new Set<number>(this.geometryReleased ? this.boundingBoxes.keys() : this.meshDataMap.keys());
    if (!this.geometryReleased) for (const eid of this.getInstancedEntityIds()) ids.add(eid);
    this.gpuBatches.appendExpressIds(ids);
    return Array.from(ids);
  }

  /** Get or compute world-space bounding box for an entity (unioned with GPU-tessellated bounds). */
  getEntityBoundingBox(expressId: number): BoundingBox | null {
    const cpu = this.instanceSuppression.has(expressId) && !this.meshDataMap.has(expressId)
      ? null : cachedWorldAabb(expressId, this.meshDataMap.get(expressId), this.boundingBoxes);
    return this.gpuBatches.mergeEntityBounds(expressId, cpu);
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
    const pieces = this.meshDataMap.get(expressId);
    if (pieces && pieces.length > 0) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let found = false;
      for (const piece of pieces) {
        const lb = piece.localBounds;
        if (!lb) continue;
        found = true;
        if (lb.min[0] < minX) minX = lb.min[0];
        if (lb.min[1] < minY) minY = lb.min[1];
        if (lb.min[2] < minZ) minZ = lb.min[2];
        if (lb.max[0] > maxX) maxX = lb.max[0];
        if (lb.max[1] > maxY) maxY = lb.max[1];
        if (lb.max[2] > maxZ) maxZ = lb.max[2];
      }
      return found ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
    }

    // GPU-instanced entity: no flat mesh piece. Union every occurrence's
    // template box (computed once at upload time, `scene.ts` instancing
    // upload path) — distinct occurrence records for one expressId can point
    // at distinct templates.
    const occurrences = this.instancedEntityMap.get(expressId);
    if (occurrences && occurrences.length > 0) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let found = false;
      for (const occ of occurrences) {
        const tmpl = this.instancedTemplateCpu[occ.templateIndex];
        if (!tmpl || !Number.isFinite(tmpl.localMin[0])) continue;
        found = true;
        if (tmpl.localMin[0] < minX) minX = tmpl.localMin[0];
        if (tmpl.localMin[1] < minY) minY = tmpl.localMin[1];
        if (tmpl.localMin[2] < minZ) minZ = tmpl.localMin[2];
        if (tmpl.localMax[0] > maxX) maxX = tmpl.localMax[0];
        if (tmpl.localMax[1] > maxY) maxY = tmpl.localMax[1];
        if (tmpl.localMax[2] > maxZ) maxZ = tmpl.localMax[2];
      }
      return found ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
    }
    return null;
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
    const pieces = this.meshDataMap.get(expressId);
    if (pieces && pieces.length > 0) {
      for (const piece of pieces) {
        if (piece.localToWorld && piece.localToWorld.length === 16) {
          return new Float64Array(piece.localToWorld);
        }
      }
      return null;
    }

    const occurrences = this.instancedEntityMap.get(expressId);
    if (occurrences && occurrences.length > 0) {
      const { templateIndex, byteOffset } = occurrences[0];
      const tmpl = this.instancedTemplateCpu[templateIndex];
      if (!tmpl) return null;
      const dv = new DataView(tmpl.instanceData);
      const row = new Float64Array(16);
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          // Source is column-major (mat[c][r] at byteOffset + (c*4+r)*4);
          // write it out row-major.
          row[r * 4 + c] = dv.getFloat32(byteOffset + (c * 4 + r) * 4, true);
        }
      }
      return row;
    }
    return null;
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
    const { rayDirInv, rayDirSign } = prepareRayDirInv(rayDir);

    // When geometry data has been released, use bounding-box-only raycast.
    if (this.geometryReleased) {
      const boxes = this.snapshots.visibleSelectionBoxes(this.boundingBoxes, this.meshDataMap, this.instancedEntityMap, this.instancedTemplates, this.instancedTemplateCpu);
      const cpu = raycastBoundingBoxes(rayOrigin, rayDir, rayDirInv, rayDirSign, boxes, hiddenIds, isolatedIds, clip);
      return this.instancedVisible ? this.gpuBatches.raycastAgainstCpu(cpu, rayOrigin, rayDir, rayDirInv, rayDirSign, hiddenIds, isolatedIds, clip) : cpu;
    }

    // Full triangle-level raycast with bounding-box pre-filter
    const flatHit = raycastTriangles(
      rayOrigin,
      rayDir,
      rayDirInv,
      rayDirSign,
      this.meshDataMap,
      (id) => this.getEntityBoundingBox(id),
      hiddenIds,
      isolatedIds,
      clip,
    );

    // Instanced-only occurrences live in the shard, not meshDataMap, so the CPU
    // pick fallback would miss them. Materialize triangles lazily ONLY for
    // entities whose world AABB the ray actually hits (never the whole instanced
    // population), then return whichever hit is closer. (#1238 review)
    let instancedHit: RaycastHit | null = null;
    if (this.instancedEntityMap.size > 0) {
      const instancedMap = new Map<number, MeshData[]>();
      for (const eid of this.instancedEntityMap.keys()) {
        if (!isEntityVisible(eid, hiddenIds, isolatedIds)) continue;
        const bounds = this.getInstancedEntityBounds(eid);
        if (!bounds || !rayIntersectsBox(rayOrigin, rayDirInv, rayDirSign, bounds)) continue;
        const pieces = this.getInstancedMeshDataPieces(eid, this.snapshots.directHiddenModelIndices());
        if (pieces && pieces.length > 0) instancedMap.set(eid, pieces);
      }
      if (instancedMap.size > 0) {
        instancedHit = raycastTriangles(
          rayOrigin,
          rayDir,
          rayDirInv,
          rayDirSign,
          instancedMap,
          (id) => this.getInstancedEntityBounds(id),
          hiddenIds,
          isolatedIds,
          clip,
        );
      }
    }

    const cpuHit = flatHit && instancedHit ? (instancedHit.distance < flatHit.distance ? instancedHit : flatHit) : (flatHit ?? instancedHit);
    return this.instancedVisible ? this.gpuBatches.raycastAgainstCpu(cpuHit, rayOrigin, rayDir, rayDirInv, rayDirSign, hiddenIds, isolatedIds, clip) : cpuHit;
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
    // After release the cache is already the complete set; before it, boxes are
    // computed lazily, so make sure every entity that still has mesh data has
    // one. Same authoritative id set pick() uses, so colour-fused fillers whose
    // id lives only in per-vertex entityIds are not skipped (#1358).
    // Cost shape: `getEntityBoundingBox` walks every vertex of an entity on a
    // miss and memoises into `boundingBoxes`, so the scan is O(total vertices)
    // but one-time — it is the same cache the CPU raycast path warms, and every
    // later drag only pays the O(entities) box loop below. Earlier picks do not
    // necessarily prime all of it, though: the raycast path applies the
    // hiddenIds/isolatedIds filters *before* it calls getEntityBoundingBox (see
    // raycastTriangles in scene-raycaster.ts), so under isolation the first
    // Ctrl+drag can still scan entities no click ever reached.
    if (!this.geometryReleased) {
      for (const expressId of this.getAllMeshDataExpressIds()) {
        this.getEntityBoundingBox(expressId);
      }
    }

    const boxes = this.snapshots.visibleSelectionBoxes(this.boundingBoxes, this.meshDataMap, this.instancedEntityMap, this.instancedTemplates, this.instancedTemplateCpu);
    const rect = { x0, y0, x1, y1 };
    const selected = selectBoundingBoxesInRect(boxes, viewProj, rect, viewportWidth, viewportHeight, hiddenIds, isolatedIds, clip, rte);
    if (this.instancedVisible) this.gpuBatches.selectRectInto(selected, viewProj, rect, viewportWidth, viewportHeight, hiddenIds, isolatedIds, clip, rte);
    return selected;
  }
}
