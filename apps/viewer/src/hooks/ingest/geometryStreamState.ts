/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What `loadFile`'s WASM geometry stream accumulates while it runs: the
 * meshes kept for finalize and the cache write, the instanced-only evidence
 * compare needs, the deferred colour updates, the load-stat counters, and the
 * batched publication to the active slot. Moved out of `useIfcLoader.ts`
 * (module-size budget); behaviour is unchanged.
 */

import type { LoadTrace } from '@ifc-lite/load-trace';
import {
  geometryAabbAt,
  geometryVolumeAt,
  type CoordinateInfo,
  type EntityWorldAabb,
  type GeometryDiagnostics,
  type MeshData,
  type SkippedHungElements,
  type StreamingGeometryEvent,
} from '@ifc-lite/geometry';
import { meshTriangleCount, meshVertexCount } from '@ifc-lite/geometry/compact';
import type { ViewerState } from '@/store';
import { loadedModelData, type ModelDataWriters } from './modelDataWriters.js';
import { enqueueInstancedShards } from '@/store/instancedShardQueue';
import { enqueueGpuParametricBlobs } from '@/store/gpuParametricQueue';
import { attachTextureBitmaps, type TextureBitmapStore } from '../../utils/textureResources.js';
import { compactRecordsSeen } from '../../utils/loadTelemetry.js';
import { getRenderIntervalMs } from '../../utils/localParsingUtils.js';
import { applyColorUpdatesToMeshes } from '../meshColorUpdates.js';
import type { EarlyGeometryScout } from './earlyScoutSlot.js';
import type { LiveLoadFacts } from './modelFinalize.js';
import { loadPhase } from '@/lib/file-opening-text';

type BatchEvent = Extract<StreamingGeometryEvent, { type: 'batch' }>;

/** The load's first-paint marks; the early scout may set them too. */
export interface FirstPaintMarks {
  appendMs: number | null;
  visibleMs: number | null;
}

/** Facts carried from the stream through finalization. */
export interface StreamFacts {
  unitRefused?: boolean;
  loadDiagnostics: GeometryDiagnostics | null;
  skippedHungElements: SkippedHungElements | undefined;
  omittedTypeRecords: number | undefined;
}

export interface GeometryStreamStateContext {
  file: File;
  modelId: string;
  targetKind: 'primary' | 'federated';
  fileSizeMB: number;
  trace: LoadTrace;
  isStale(): boolean;
  kernelKind: 'exact' | 'retained';
  /** The pool armed the global instance plan for this load (exact kernel). */
  globalPlanArmed(): boolean;
  streamingFileOoc: boolean;
  /** Keep meshes/shards in JS for federated finalize or cache writes; defaults to `!streamingFileOoc`. */
  retainForFinalizeOrCache?: boolean;
  textureBitmaps: TextureBitmapStore | null;
  earlyScout: EarlyGeometryScout | null;
  firstPaint: FirstPaintMarks;
  live: Pick<LiveLoadFacts, 'shardGeneration' | 'gpuParamGen' | 'gpuParamModelGen'>;
  setProgress: ViewerState['setProgress'];
  setGeometryResult: ModelDataWriters['setGeometryResult'];
  appendGeometryBatch: ViewerState['appendGeometryBatch'];
  updateMeshColors: ModelDataWriters['updateMeshColors'];
  updateCoordinateInfo: ModelDataWriters['updateCoordinateInfo'];
}

export class GeometryStreamState {
  // Use adaptive processing: sync for small files, streaming for large files
  estimatedTotal = 0;
  totalMeshes = 0;
  readonly retainForFinalizeOrCache: boolean; // non-cacheable primary loads keep no duplicate mesh or shard copies
  readonly allMeshes: MeshData[] = []; // Collect all meshes for finalize, the cache write and load stats
  seenMeshCount = 0; seenVertexCount = 0; seenTriangleCount = 0;
  hasTexturedMeshes = false;
  readonly compactRecords = compactRecordsSeen(); // the records the workers returned: the cache write's key and `compact_records`
  readonly allInstancedShards: ArrayBuffer[] = []; readonly allGpuParametricBlobs: ArrayBuffer[] = []; totalInstancedShardCount = 0;
  // #924 compare parity: geometry-diff hashes for instanced-ONLY entities
  // (their meshes never enter `allMeshes`). Folded onto the GeometryResult so
  // buildEntityFingerprints can still diff repeated opaque geometry.
  readonly allInstancedGeometryHashes = new Map<number, bigint>();
  // #1891: and their world boxes, so the diff's positional tiers reach the
  // repeated components instancing exists for. A separate map because an
  // entity can be hashed with no box (NaN span on the wire).
  readonly allInstancedGeometryAabbs = new Map<number, EntityWorldAabb>();
  // #1993: and their proved enclosed volumes, so the split/merge detector
  // can weigh one element against several without an IFC quantity set. A
  // third map for the same reason the boxes are a second one: an entity can
  // be hashed and boxed with no proved volume, and absence must stay
  // distinguishable from "no fingerprint at all".
  readonly allInstancedGeometryVolumes = new Map<number, number>();
  finalCoordinateInfo: CoordinateInfo | null = null;
  // Kept at load scope so the load telemetry can report it. Two
  // loads of the SAME file on the SAME build have been observed emitting
  // different `total_triangles` with an identical mesh roster; a CSG
  // void-cut that failed and fell back on one run and not the other is the
  // leading explanation, and without this counter the field data cannot
  // distinguish that from a genuine determinism defect. (#2385)
  finalCsgFailures: number | null = null;
  // Track all deferred style updates so cache data always uses final colors.
  readonly cumulativeColorUpdates = new Map<number, [number, number, number, number]>();
  streamCompleteMs: number | null = null;

  // Timing instrumentation
  batchCount = 0;
  lastTotalMeshes = 0;

  // OPTIMIZATION: Accumulate meshes and batch state updates
  // First batch renders immediately, then accumulate for throughput
  // Adaptive interval: larger files get less frequent updates to reduce React re-render overhead
  pendingMeshes: MeshData[] = [];
  publishedAuthoritativeBatch = false; // the scout can record firstAppend before any authoritative batch
  lastRenderTime = -Infinity; // the first non-empty batch never waits
  readonly renderIntervalMs: number;
  private readonly ctx: GeometryStreamStateContext;

  constructor(ctx: GeometryStreamStateContext) {
    this.ctx = ctx;
    this.retainForFinalizeOrCache = ctx.retainForFinalizeOrCache ?? !ctx.streamingFileOoc;
    if (ctx.targetKind === 'primary' && !ctx.earlyScout?.isProvisionalActive()) ctx.setGeometryResult(null);
    this.renderIntervalMs = getRenderIntervalMs(ctx.fileSizeMB);
  }

  markFirstVisibleGeometry(): void {
    const { firstPaint, isStale, trace, file } = this.ctx;
    if (firstPaint.visibleMs !== null) return;
    requestAnimationFrame(() => {
      if (firstPaint.visibleMs !== null || isStale()) return;
      firstPaint.visibleMs = trace.milestone('geometry.firstVisible');
      console.log(`[useIfc] First visible geometry for ${file.name}: ${firstPaint.visibleMs.toFixed(0)}ms`);
    });
  }

  publishMeshes(now: number, coordinateInfo?: CoordinateInfo, final = false): void {
    const { firstPaint, isStale, trace, file, earlyScout, modelId, setGeometryResult, appendGeometryBatch, setProgress } = this.ctx;
    if (!this.pendingMeshes.length || isStale()) return;
    if (firstPaint.appendMs === null) {
      firstPaint.appendMs = trace.milestone('geometry.firstAppend');
      console.log(`[useIfc] First appendGeometryBatch for ${file.name}: ${firstPaint.appendMs.toFixed(0)}ms`);
    }
    if (earlyScout?.isProvisionalActive()) earlyScout.replaceWithAuthoritativeBatch(this.pendingMeshes, coordinateInfo, setGeometryResult);
    else { earlyScout?.supersede(); appendGeometryBatch(modelId, this.pendingMeshes, coordinateInfo); }
    this.publishedAuthoritativeBatch = true;
    this.pendingMeshes = [];
    this.lastRenderTime = now;
    this.markFirstVisibleGeometry();
    const { totalMeshes, estimatedTotal } = this;
    if (!final) setProgress({
      ...loadPhase('partialModel', { count: totalMeshes }),
      percent: 50 + Math.min(45, (totalMeshes / Math.max(estimatedTotal / 10, totalMeshes, 1)) * 45),
    });
  }

  readonly publishPending = (): void => this.publishMeshes(performance.now(), this.finalCoordinateInfo ?? undefined);

  /**
   * Accumulate color updates locally during streaming.
   * We apply them in a single pass at 'complete' instead of
   * calling updateMeshColors() per event (which triggers a
   * React reconciliation each time + O(n) scan over all meshes).
   */
  addColorUpdates(updates: Map<number, [number, number, number, number]>): void {
    for (const [expressId, color] of updates) {
      this.cumulativeColorUpdates.set(expressId, color);
    }
    // Keep local mesh snapshots in sync for cache serialization.
    applyColorUpdatesToMeshes(this.allMeshes, updates);
    applyColorUpdatesToMeshes(this.pendingMeshes, updates);
  }

  addBatch(event: BatchEvent, eventReceived: number): void {
    const { textureBitmaps, targetKind, earlyScout, modelId, live, kernelKind, globalPlanArmed, setGeometryResult, firstPaint, trace, appendGeometryBatch, setProgress } = this.ctx;
    this.batchCount++;

    // #1781: resolve external texture references against the decoded
    // .ifcZIP sibling images BEFORE the meshes fan out to the
    // renderer / geometryResult / cache — all share these
    // same objects.
    attachTextureBitmaps(event.meshes, textureBitmaps);

    // Collect meshes for federated finalize or cache persistence (skip on non-cacheable primary loads).
    this.seenMeshCount += event.meshes.length;
    for (let i = 0; i < event.meshes.length; i++) {
      const m = event.meshes[i];
      this.seenVertexCount += meshVertexCount(m);
      this.seenTriangleCount += meshTriangleCount(m);
      if (this.retainForFinalizeOrCache) this.allMeshes.push(m);
      if (!this.hasTexturedMeshes && (m.texture || m.textureRef)) this.hasTexturedMeshes = true;
    }
    this.compactRecords.add(event.meshes);
    // #924: fold instanced-only entity geometry hashes (no flat mesh
    // carries them) into the model map so compare can diff them.
    if (event.instancedGeometryHashIds && event.instancedGeometryHashValues) {
      const hashIds = event.instancedGeometryHashIds;
      const hashVals = event.instancedGeometryHashValues;
      // #1891: six values per id, NaN span = no box for that entity.
      // Absent array (older wasm / no box in the batch) leaves the
      // aabb map empty and compare falls back to a bare `moved`.
      const aabbVals = event.instancedGeometryAabbValues;
      // One value per id, NaN = volume not proved for that entity.
      const volumeVals = event.instancedGeometryVolumeValues;
      const hashN = Math.min(hashIds.length, hashVals.length);
      for (let i = 0; i < hashN; i++) {
        this.allInstancedGeometryHashes.set(hashIds[i], hashVals[i]);
        const aabb = geometryAabbAt(aabbVals, i);
        if (aabb) this.allInstancedGeometryAabbs.set(hashIds[i], aabb);
        const volume = geometryVolumeAt(volumeVals, i);
        if (volume !== undefined) this.allInstancedGeometryVolumes.set(hashIds[i], volume);
      }
    }
    this.finalCoordinateInfo = event.coordinateInfo ?? null;
    this.totalMeshes = event.totalSoFar;
    this.lastTotalMeshes = event.totalSoFar;

    // Primary loads queue shards live. Cache writes and federated finalize need the retained bytes.
    if (event.instancedShards?.length) {
      this.totalInstancedShardCount += event.instancedShards.length;
      if (this.retainForFinalizeOrCache) for (const shard of event.instancedShards) this.allInstancedShards.push(shard);
    }
    if (this.retainForFinalizeOrCache && event.gpuParametricBlobs?.length) for (const blob of event.gpuParametricBlobs) this.allGpuParametricBlobs.push(blob);

    if (targetKind === 'primary') {
      if (event.instancedShards?.length) { if (!earlyScout?.isProvisionalActive()) earlyScout?.supersede(); enqueueInstancedShards(modelId, event.instancedShards, live.shardGeneration); }
      if (event.gpuParametricBlobs?.length) { if (!earlyScout?.isProvisionalActive()) earlyScout?.supersede(); enqueueGpuParametricBlobs(modelId, event.gpuParametricBlobs, live.gpuParamGen, live.gpuParamModelGen); }
      // Accumulate meshes for batched rendering
      for (let i = 0; i < event.meshes.length; i++) this.pendingMeshes.push(event.meshes[i]);

      if (eventReceived - this.lastRenderTime >= this.renderIntervalMs) this.publishMeshes(eventReceived, event.coordinateInfo);
      // #7955: retained shard-only batches publish bounds and a first frame here. Under the
      // global instance plan an exact load publishes its first one, before any flat mesh: an
      // all-instanced scene has no flat batch to do it. Exact keeps its flat-batch throttle after.
      if (event.meshes.length === 0 && ((event.instancedShards?.length ?? 0) > 0 && (kernelKind === 'retained'
        || (globalPlanArmed() && !this.publishedAuthoritativeBatch && this.pendingMeshes.length === 0))
        || ((event.gpuParametricBlobs?.length ?? 0) > 0 && !this.publishedAuthoritativeBatch && this.pendingMeshes.length === 0))) {
        if (earlyScout?.isProvisionalActive()) earlyScout.clearProvisionalIfActive(setGeometryResult, 'shard-batch');
        if (firstPaint.appendMs === null) {
          firstPaint.appendMs = trace.milestone('geometry.firstAppend');
        }
        this.publishedAuthoritativeBatch = true;
        appendGeometryBatch(modelId, [], event.coordinateInfo);
        this.markFirstVisibleGeometry();
      }
    } else if (this.batchCount === 1 || eventReceived - this.lastRenderTime >= this.renderIntervalMs) {
      // Federated add: accumulate into allMeshes only (done above) and
      // surface progress at the flat throttle's cadence — it paints atomically at
      // completion via finalizeModel's addModel, never touching the active slot.
      this.lastRenderTime = eventReceived;
      setProgress({
        ...loadPhase('processedMeshes', { count: this.totalMeshes }),
        percent: 10 + Math.min(80, (this.allMeshes.length / 1000) * 0.8),
      });
    }
  }

  /** At `complete`, PRIMARY only: finalize the model's own record; federated geometry is published by addModel. */
  completePrimarySlot(finalCoordinateInfo: CoordinateInfo): void {
    const { earlyScout, setGeometryResult, updateMeshColors, appendGeometryBatch, modelId, updateCoordinateInfo } = this.ctx;
    if (this.seenMeshCount === 0) earlyScout?.clearProvisionalIfActive(setGeometryResult, 'instanced-only');
    if (this.cumulativeColorUpdates.size > 0) {
      updateMeshColors(this.cumulativeColorUpdates);
    }
    // Empty models still need the exact producer metadata for authoring.
    if (!loadedModelData(modelId).geometryResult && finalCoordinateInfo) appendGeometryBatch(modelId, [], finalCoordinateInfo);
    updateCoordinateInfo(finalCoordinateInfo);
    this.foldInstancedEvidence();
  }

  /** The stream broke, PRIMARY only: its instances stay on screen, so the model keeps the evidence that names them (#14549). */
  keepDrawnInstances(): void {
    const { targetKind, modelId, appendGeometryBatch } = this.ctx;
    if (targetKind !== 'primary' || this.totalInstancedShardCount === 0) return;
    // An element can have both: its shard is out, but no hash came for it, only the flat mesh that may still wait here.
    this.publishMeshes(performance.now(), this.finalCoordinateInfo ?? undefined, true);
    if (!loadedModelData(modelId).geometryResult) appendGeometryBatch(modelId, [], this.finalCoordinateInfo ?? undefined);
    this.foldInstancedEvidence();
  }

  private foldInstancedEvidence(): void {
    const { setGeometryResult, modelId } = this.ctx;
    const { allInstancedGeometryHashes, allInstancedGeometryAabbs, allInstancedGeometryVolumes } = this;
    // #924 compare parity: the streamed geometryResult holds flat
    // meshes only, so fold the instanced-only entity hashes onto it
    // before finalize reads it (no-op when hashing is off / nothing
    // was fully instanced).
    if (allInstancedGeometryHashes.size > 0) {
      const gr = loadedModelData(modelId).geometryResult;
      if (gr) {
        setGeometryResult({
          ...gr,
          instancedGeometryHashes: allInstancedGeometryHashes,
          ...(allInstancedGeometryAabbs.size > 0
            ? { instancedGeometryAabbs: allInstancedGeometryAabbs }
            : {}),
          ...(allInstancedGeometryVolumes.size > 0
            ? { instancedGeometryVolumes: allInstancedGeometryVolumes }
            : {}),
        });
      }
    }
  }
}
