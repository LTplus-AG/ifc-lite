/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Scene's side of a finished-scene snapshot. Capture keeps one finalize's
 * merged arrays and reports them; adoption draws a snapshot's batches at once,
 * with buckets that stay pieceless until hydration attaches the source meshes.
 *
 * Compact pages (scene-compact.ts) are not in it. They need no finalize merge:
 * a page is its meshes' records as stored, so a hydrating reopen queues its
 * compact meshes for pages again (`compactPages().restore`) and the snapshot
 * holds only the bucket batches, whose pieces are the load's f32 meshes and
 * the compact ones its settle decoded into buckets (noted as queued pieces).
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { LoadTrace } from '@ifc-lite/load-trace';
import type { RenderPipeline } from './pipeline.js';
import type { BatchedMesh, Mesh } from './types.js';
import type { BoundingBox } from './scene-raycaster.js';
import type { InstancedOccurrence, InstancedTemplateCpu, InstancedTemplateGPU } from './scene-instance-types.js';
import type { SpatialChunkingConfig } from './chunk-grid.js';
import type { ModelTranslations } from './model-translation.js';
import { assignSnapshotPieces, filterVisibleSelectionBoxes, filterVisibleSelectionBoxEntries, FinishedBatchCapture, stageSnapshotBatches, stageSnapshotCompactPages, type MergedBatchBytes, pagedIdentities, samePagedIdentities } from './scene-snapshot-batches.js';
import { retainedFlatBoxesOf } from './released-entity-bounds.js';
import { requantizedFromBatchId } from './quantized-requantize.js';
import { destroyGpuResources } from './scene-geometry.js';
import { sceneSnapshotPolicy, sceneSnapshotPolicyCompatible, type SceneCaptureCallback, type SceneCaptureDrop, type SceneSnapshot } from './scene-snapshot.js';
import { SnapshotTriangleCounts } from './triangle-counts.js';
import type { CompactSceneStats } from './scene-compact-host.js';
import { collectLaneDraws, type LaneDrawScene } from './pick-lane-route.js';
import type { PrecisionBucket } from './scene-bucket-routing.js';

/** The Scene state this module reads and publishes. */
export interface SceneSnapshotHost extends LaneDrawScene {
  compact: { readonly paged: Iterable<MeshData>; readonly settled: boolean } | null;
  quantizedBatchesEnabled: boolean;
  lodBuildsEnabled: boolean;
  spatialChunking: SpatialChunkingConfig | null;
  modelTranslations: ModelTranslations;
  dirtyBuckets: Set<string>;
  coldBuckets: Set<string>;
  texturedMeshes: readonly unknown[];
  meshes: Mesh[];
  nextSplitId: number;
  nextBatchId: number;
  /** Batch buffers need COPY_SRC for draw-stream arenas (`Scene.setDrawStreamArena`). */
  arenaCopySource: boolean;
  cachedMaxBufferSize: number;
  sharedFrameOrigins: Map<number, [number, number, number]>;
  activeBucketKey: Map<string, string>;
  buckets: Map<string, PrecisionBucket>;
  batchedMeshes: BatchedMesh[];
  meshDataBucket: Map<MeshData, PrecisionBucket>;
  getInstancedModelIndices(): readonly number[];
  getMaxBufferSize(device: GPUDevice): number;
  clearFlatGeometry(): void;
  removeInstancedTemplatesForModel(modelIndex: number): void;
  addMeshData(meshData: MeshData): void;
  splitMeshForStreaming(meshData: MeshData): MeshData[];
  /** Scene's compact pages, created on first use; null when the compact module is not loaded. */
  compactPages(): { restore(meshes: readonly MeshData[]): boolean } | null;
}

export class SceneSnapshotLifecycle {
  private capture: FinishedBatchCapture | null = null;
  private hydration: { snapshot: SceneSnapshot; batches: Set<BatchedMesh>; compactPages: Set<BatchedMesh>; batchModels: Map<BatchedMesh, number> } | null = null;
  private adoptedCompact: BatchedMesh[] = [];
  private directSnapshot: { modelIndices: Set<number>; batches: BatchedMesh[]; compactPages: BatchedMesh[]; batchModels: Map<BatchedMesh, number>; hidden: boolean; triangles: SnapshotTriangleCounts | null } | null = null;
  private quantizedEnabled = true;
  private combinedCache: { base: BatchedMesh[]; list: BatchedMesh[] } | null = null;

  constructor(private readonly scene: SceneSnapshotHost, private readonly canPickSnapshot: (withInstanced: boolean) => boolean) {}

  get hydrating(): boolean { return this.hydration !== null; }
  get hasDirect(): boolean { return this.directSnapshot !== null; }
  /** Undefined without a direct snapshot; null when its triangles have no known owner (#14759). */
  get directTriangles(): SnapshotTriangleCounts | null | undefined { return this.directSnapshot?.triangles; }

  /** Commit an adopted GPU-only snapshot so it survives federated rebuilds and supports visibility toggles. */
  commitDirect(adoption: object, modelIndex?: number): boolean {
    if (this.hydration !== adoption || !this.hydration) return false;
    const scene = this.scene;
    const { batches: ownedBatches, compactPages: ownedCompact, batchModels: ownedModels, snapshot } = this.hydration;
    const modelIndices = new Set<number>(), batchModels = new Map<BatchedMesh, number>();
    const batches: BatchedMesh[] = [], remaining: BatchedMesh[] = [];
    for (const batch of scene.batchedMeshes) (ownedBatches.has(batch) ? batches : remaining).push(batch);
    const compactPages = this.adoptedCompact.filter((batch) => ownedCompact.has(batch));
    if (batches.length !== ownedBatches.size || compactPages.length !== ownedCompact.size
      || (!this.quantizedEnabled && compactPages.length > 0)) return false;
    // Marquee picking must resolve every draw because adopted batches lack CPU meshes.
    if (!this.canPickSnapshot(scene.getInstancedModelIndices().length > 0) || !collectLaneDraws(scene, null)) return false;
    if (modelIndex !== undefined) {
      modelIndices.add(modelIndex);
      for (const batch of [...batches, ...compactPages]) {
        if (batch.modelIndices) batch.modelIndices = batch.modelIndices.map(() => modelIndex);
        scene.modelTranslations.reassignDrawable(batch, modelIndex);
        batchModels.set(batch, modelIndex);
      }
    } else {
      for (const batch of [...batches, ...compactPages]) { const idx = ownedModels.get(batch) ?? 0; modelIndices.add(idx); batchModels.set(batch, idx); }
      if (modelIndices.size === 0) modelIndices.add(0);
    }
    for (const batch of batches) { const bucket = scene.buckets.get(batch.colorKey); if (bucket && bucket.meshData.length > 0) { bucket.batchedMesh = null; scene.dirtyBuckets.add(batch.colorKey); } else scene.buckets.delete(batch.colorKey); }
    scene.batchedMeshes = remaining;
    this.adoptedCompact = this.adoptedCompact.filter((batch) => !ownedCompact.has(batch));
    this.hydration = null;
    this.directSnapshot = { modelIndices, batches, compactPages, batchModels, hidden: false, triangles: SnapshotTriangleCounts.of(snapshot) };
    this.combinedCache = null;
    return true;
  }

  /** Toggle GPU visibility of a committed direct snapshot without freeing its buffers. */
  setDirectHidden(hidden: boolean): boolean {
    if (!this.directSnapshot || this.directSnapshot.hidden === hidden) return false;
    this.directSnapshot.hidden = hidden; this.combinedCache = null; return true;
  }
  directHiddenModelIndices(): ReadonlySet<number> | null { return this.directSnapshot?.hidden ? this.directSnapshot.modelIndices : null; }
  filterVisibleInstanced<T extends { modelIndex: number }>(templates: readonly T[]): readonly T[] {
    const hidden = this.directHiddenModelIndices();
    return hidden ? templates.filter((t) => !hidden.has(t.modelIndex)) : templates;
  }
  visibleSelectionBoxes(boxes: Map<number, BoundingBox>, meshDataMap: ReadonlyMap<number, MeshData[]>, instancedEntityMap: ReadonlyMap<number, readonly InstancedOccurrence[]>, templates: readonly (InstancedTemplateGPU | undefined)[], cpuTemplates: readonly (InstancedTemplateCpu | undefined)[]): Map<number, BoundingBox> {
    const hidden = this.directHiddenModelIndices();
    return hidden ? filterVisibleSelectionBoxes(boxes, hidden, meshDataMap, instancedEntityMap, templates, cpuTemplates,
      id => this.scene.modelTranslations.releasedEntityBounds(id, hidden)) : boxes;
  }
  visibleSelectionBoxEntries(boxes: Map<number, BoundingBox>, meshDataMap: ReadonlyMap<number, MeshData[]>, instancedEntityMap: ReadonlyMap<number, readonly InstancedOccurrence[]>, templates: readonly (InstancedTemplateGPU | undefined)[], cpuTemplates: readonly (InstancedTemplateCpu | undefined)[]): Iterable<readonly [number, BoundingBox]> {
    const hidden = this.directHiddenModelIndices();
    return hidden ? filterVisibleSelectionBoxEntries(boxes, hidden, meshDataMap, instancedEntityMap, templates, cpuTemplates, id => retainedFlatBoxesOf(this.scene.modelTranslations, this.scene.buckets, this.scene.coldBuckets, id, hidden)) : boxes;
  }

  /** Destroy a committed direct snapshot's GPU batches, compact pages, and (unless `keepInstanced`) instanced templates. */
  clearDirect(release = true, keepInstanced = false): boolean {
    const direct = this.directSnapshot;
    if (!direct) return false;
    this.directSnapshot = null; this.combinedCache = null;
    if (!release) return true;
    for (const batch of [...direct.batches, ...direct.compactPages]) destroyGpuResources(batch);
    if (!keepInstanced) for (const idx of direct.modelIndices) this.scene.removeInstancedTemplatesForModel(idx);
    return true;
  }

  /** Append GPU-staged compact snapshot pages and visible committed direct batches. */
  withAdoptedCompact(base: BatchedMesh[]): BatchedMesh[] {
    const direct = this.directSnapshot && !this.directSnapshot.hidden ? this.directSnapshot : null, includeCompact = this.quantizedEnabled;
    const extraCount = (includeCompact ? this.adoptedCompact.length : 0) + (direct ? direct.batches.length + (includeCompact ? direct.compactPages.length : 0) : 0);
    if (extraCount === 0) return base;
    const c = this.combinedCache;
    if (c && c.base === base && c.list.length === base.length + extraCount && base.every((batch, i) => c.list[i] === batch)) return c.list;
    const list = [...base, ...(direct ? [...direct.batches, ...(includeCompact ? direct.compactPages : [])] : []), ...(includeCompact ? this.adoptedCompact : [])];
    this.combinedCache = { base, list };
    return list;
  }

  /** Every snapshot-owned batch (visible or hidden) appended to `base` for model translation updates. */
  withAllSnapshotBatches(base: BatchedMesh[]): BatchedMesh[] {
    const direct = this.directSnapshot;
    return !direct && this.adoptedCompact.length === 0 ? base : [...base, ...(direct ? [...direct.batches, ...direct.compactPages] : []), ...this.adoptedCompact];
  }

  /** Free adopted compact snapshot pages once live CompactGeometryStore has drained its own. */
  clearAdoptedCompactBatches(release = true): void {
    if (this.adoptedCompact.length === 0) return;
    if (release) for (const batch of this.adoptedCompact) destroyGpuResources(batch);
    this.adoptedCompact = []; this.combinedCache = null;
  }

  setQuantizedEnabled(enabled: boolean): void { if (this.quantizedEnabled !== enabled) { this.quantizedEnabled = enabled; this.combinedCache = null; } }

  /** Compact page stats while drawing from snapshot-adopted compact pages. */
  adoptedCompactStats(): CompactSceneStats | null {
    if (!this.quantizedEnabled) return null;
    const pages = this.directSnapshot && !this.directSnapshot.hidden && this.directSnapshot.compactPages.length > 0
      ? this.directSnapshot.compactPages
      : this.adoptedCompact;
    if (pages.length === 0) return null;
    let meshes = 0, vertices = 0, triangles = 0, usedBytes = 0, lod1Bytes = 0;
    for (const b of pages) {
      meshes += b.expressIds.length;
      vertices += Math.floor(b.vertexBuffer.size / 12);
      triangles += b.indexCount / 3;
      usedBytes += b.vertexBuffer.size + b.indexCount * 2;
      lod1Bytes += (b.lod1IndexBuffer?.size ?? 0) + (b.lod1VertexBuffer?.size ?? 0);
    }
    return {
      paged: meshes, decodes: {},
      pages: { meshes, pages: pages.length, vertices, triangles, usedBytes, allocatedBytes: usedBytes, vertexWrites: 0, indexWrites: 0, grows: 0, appendMs: 0, trimMs: 0, lod1Bytes, settleMs: 0 },
    };
  }

  /** Combine live CompactGeometryStore stats with any drawn adopted/direct compact snapshot pages. */
  mergeCompactStats(live: CompactSceneStats | null): CompactSceneStats | null {
    const a = this.adoptedCompactStats();
    if (!a) return live;
    if (!live || live.pages.pages === 0) return live ? { ...a, decodes: live.decodes } : a;
    const lp = live.pages, ap = a.pages;
    return {
      paged: live.paged + a.paged, decodes: live.decodes,
      pages: { ...lp, meshes: lp.meshes + ap.meshes, pages: lp.pages + ap.pages, vertices: lp.vertices + ap.vertices, triangles: lp.triangles + ap.triangles, usedBytes: lp.usedBytes + ap.usedBytes, allocatedBytes: lp.allocatedBytes + ap.allocatedBytes, lod1Bytes: lp.lod1Bytes + ap.lod1Bytes },
    };
  }

  policy(): string {
    const { quantizedBatchesEnabled, lodBuildsEnabled, spatialChunking } = this.scene;
    return sceneSnapshotPolicy(quantizedBatchesEnabled, lodBuildsEnabled, spatialChunking);
  }

  captureNextFinalize(onCaptured: SceneCaptureCallback, onDropped?: (reason: SceneCaptureDrop) => void): void {
    this.drop('replaced');
    this.capture = new FinishedBatchCapture(onCaptured, onDropped);
  }

  /** End the pending capture without a snapshot, telling its owner why. */
  private drop(reason: SceneCaptureDrop, capture = this.capture): void {
    if (capture === this.capture) this.capture = null;
    try {
      capture?.onDropped?.(reason);
    } catch (err) {
      console.warn('[Scene] capture drop handler failed', err);
    }
  }

  /**
   * The capture a finalize starting now may complete, and the only one. A capture armed while
   * it runs (a retry's or the next file's) belongs to a later finalize.
   */
  get armedCapture(): object | null { return this.capture; }

  notePiece(piece: MeshData, source: MeshData): void { this.capture?.notePiece(piece, source); }

  /** A capture waits for this finalize: streamed fragments keep their bytes for its assembled batches. */
  get capturing(): boolean { return this.capture !== null; }

  /** The upload's callback for a bucket batch while capturing; fragments and derived batches have no key. */
  mergedSink(bucketKey: string | undefined, batchId: number): ((bytes: MergedBatchBytes) => void) | undefined {
    const capture = this.capture;
    return capture && bucketKey !== undefined ? (bytes) => capture.noteMerged(bucketKey, batchId, bytes) : undefined;
  }

  dropCapture(): void { this.drop('ephemeral'); }

  /**
   * After the finalize swap: report the scene if it is exactly what was queued;
   * `scene.finalize.capture` times it. `claimed` is the `armedCapture`
   * it started with. The capture is optional, so nothing in it can fail the finalize
   * whose swap already happened: a throw drops it with reason `failed`.
   */
  completeCapture(claimed: object | null, trace?: LoadTrace, parent?: number): void {
    const capture = this.capture;
    if (!capture || capture !== claimed) return;
    this.capture = null;
    const start = performance.now();
    let outcome: 'captured' | SceneCaptureDrop = 'not-exact';
    try {
      const scene = this.scene;
      const [x, y, z] = scene.modelTranslations.get(0);
      const snapshot = capture.build({
        policy: this.policy(),
        nextSplitId: scene.nextSplitId,
        sourceOf: (piece) => scene.modelTranslations.sourceMesh(piece),
        pristine: scene.dirtyBuckets.size === 0 && scene.coldBuckets.size === 0 && scene.texturedMeshes.length === 0
          && scene.meshes.every((mesh) => mesh.hydrated === true) // pick and highlight copies of queued pieces (#14580); any other mesh is geometry the snapshot lacks
          && x === 0 && y === 0 && z === 0 && scene.compact?.settled !== false, // no page work left that could move a mesh into a bucket
        paged: scene.compact?.paged ?? [],
        sharedFrameOrigins: scene.sharedFrameOrigins,
        activeBuckets: scene.activeBucketKey,
        buckets: scene.buckets.values(),
      });
      if (snapshot) {
        capture.onCaptured(snapshot, capture.sources, this.sceneUnchangedSince(snapshot));
        outcome = 'captured';
      } else {
        console.warn('[Scene] finished scene not captured: it is not exactly the pieces queued');
      }
    } catch (err) {
      console.warn('[Scene] finished scene not captured: the capture failed', err);
      outcome = 'failed';
    }
    if (outcome !== 'captured') this.drop(outcome, capture);
    if (trace?.enabled) trace.record('scene.finalize.capture', start, performance.now(), { captured: outcome === 'captured', outcome }, parent);
  }

  /** Whether the flat scene still draws the batches `snapshot` was built from; see {@link SceneCaptureCallback}. */
  private sceneUnchangedSince(snapshot: SceneSnapshot): () => boolean {
    const scene = this.scene;
    const batchIds = snapshot.batches.map((b) => [b.key, scene.buckets.get(b.key)?.batchedMesh?.id] as const);
    // The same meshes on pages, by identity: one that left is in a bucket the snapshot lacks, one that arrived is in no record.
    const paged = new Set(scene.compact?.paged ?? []);
    const samePaged = (): boolean => { let n = 0; for (const mesh of scene.compact?.paged ?? []) if (++n > paged.size || !paged.has(mesh)) return false; return n === paged.size; };
    return () => scene.dirtyBuckets.size === 0 && samePaged() && batchIds.every(([key, id]) => {
      const current = scene.buckets.get(key)?.batchedMesh;
      return current?.id === id || (id !== undefined && requantizedFromBatchId(current) === id);
    });
  }

  /**
   * A reshape before the first queued piece is the load's own clear, so a
   * capture survives it. A clear during hydration means the adopting load lost
   * the scene, and its shards go with its batches. Hydration ends first on a
   * mismatch, whose fallback uploads the flat meshes and keeps the shards.
   */
  onFlatCleared(preserveDirectForModels?: ReadonlySet<number>): void {
    if (this.hydration) this.scene.removeInstancedTemplatesForModel(0);
    this.hydration = null;
    this.clearAdoptedCompactBatches(true);
    const direct = this.directSnapshot;
    if (direct) {
      const drop = preserveDirectForModels ? [...direct.modelIndices].filter((idx) => !preserveDirectForModels.has(idx)) : [...direct.modelIndices];
      if (drop.length === direct.modelIndices.size) this.clearDirect(true);
      else if (drop.length > 0) {
        const dropSet = new Set(drop), keep = (b: BatchedMesh) => { const dead = dropSet.has(direct.batchModels.get(b) ?? 0); if (dead) { destroyGpuResources(b); direct.batchModels.delete(b); } return !dead; };
        direct.batches = direct.batches.filter(keep);
        direct.compactPages = direct.compactPages.filter(keep);
        for (const idx of drop) { direct.modelIndices.delete(idx); this.scene.removeInstancedTemplatesForModel(idx); }
        this.combinedCache = null; direct.triangles = null; // the pieces do not say which model they were from
      }
    }
    if (this.capture?.hasPieces) this.drop('cleared');
  }

  /** Recovery rebuilds batches from pieces; pieceless ones cannot follow, so hydration reports failure. */
  onDeviceLost(): void { this.hydration = null; this.clearAdoptedCompactBatches(false); this.clearDirect(false); }

  adopt(snapshot: SceneSnapshot, device: GPUDevice, pipeline: RenderPipeline): object | null {
    const scene = this.scene;
    if (!sceneSnapshotPolicyCompatible(snapshot.policy, this.policy())) return null;
    if (snapshot.compactPages?.length && !scene.quantizedBatchesEnabled) return null;
    const maxBuffer = scene.getMaxBufferSize(device);
    if (snapshot.batches.some((b) => b.vertexData.byteLength > maxBuffer || b.indices.byteLength > maxBuffer || (b.lod1Indices && b.lod1Indices.byteLength > maxBuffer))) return null;
    if (snapshot.compactPages?.some((p) => p.vertexData.byteLength > maxBuffer || p.indices.byteLength > maxBuffer
      || (p.lod1Indices && p.lod1Indices.byteLength > maxBuffer) || (p.lod1VertexData && p.lod1VertexData.byteLength > maxBuffer))) return null;
    let staged: BatchedMesh[] = [];
    let stagedCompact: BatchedMesh[] = [];
    try {
      staged = stageSnapshotBatches(snapshot, device, pipeline, scene.nextBatchId, scene.arenaCopySource);
      if (snapshot.compactPages && snapshot.compactPages.length > 0) {
        stagedCompact = stageSnapshotCompactPages(snapshot.compactPages, device, pipeline, scene.nextBatchId + staged.length, scene.arenaCopySource);
      }
    } catch (err) {
      for (const batch of staged) destroyGpuResources(batch);
      console.warn('[Scene] snapshot batches could not be staged', err);
      return null;
    }
    scene.clearFlatGeometry();
    scene.nextBatchId += staged.length + stagedCompact.length;
    scene.cachedMaxBufferSize = maxBuffer;
    scene.nextSplitId = Math.max(scene.nextSplitId, snapshot.nextSplitId);
    for (const [model, origin] of snapshot.sharedFrameOrigins) scene.sharedFrameOrigins.set(model, origin);
    for (const [base, active] of snapshot.activeBuckets) scene.activeBucketKey.set(base, active);
    const batchModels = new Map<BatchedMesh, number>();
    staged.forEach((batch, i) => {
      const idx = snapshot.batches[i].modelIndex ?? 0;
      batchModels.set(batch, idx);
      scene.modelTranslations.registerDrawable(batch, idx, false);
      scene.buckets.set(batch.colorKey, { key: batch.colorKey, meshData: [], batchedMesh: batch, vertexBytes: snapshot.batches[i].vertexBytes, frameOrigin: batch.origin });
    });
    stagedCompact.forEach((batch, i) => {
      const idx = snapshot.compactPages![i].modelIndex ?? 0;
      batchModels.set(batch, idx);
      scene.modelTranslations.registerDrawable(batch, idx, false);
    });
    scene.batchedMeshes = staged;
    this.clearAdoptedCompactBatches(true);
    this.adoptedCompact = stagedCompact;
    this.combinedCache = null;
    this.hydration = { snapshot, batches: new Set(staged), compactPages: new Set(stagedCompact), batchModels };
    return this.hydration;
  }

  hydrate(adoption: object, meshes: readonly MeshData[]): boolean {
    const scene = this.scene;
    if (this.hydration !== adoption || !this.hydration) return false;
    // Compact meshes are not the snapshot's pieces: they go back to pages, after every check passed.
    const flat = meshes.filter((mesh) => !mesh.compact), paged = meshes.filter((mesh) => mesh.compact);
    const { snapshot } = this.hydration;
    const assigned = assignSnapshotPieces(snapshot, flat.flatMap((mesh) => scene.splitMeshForStreaming(mesh)));
    this.hydration = null;
    // All or nothing, like the pieces: the reopen's compact meshes must have the paged set's structural identity (none missing, none extra).
    if (!assigned || !samePagedIdentities(pagedIdentities(paged), snapshot.paged) || (paged.length > 0 && !(scene.compactPages()?.restore(paged) ?? false))) {
      scene.clearFlatGeometry();
      return false;
    }
    for (const [key, parts] of assigned) {
      const bucket = scene.buckets.get(key)!;
      bucket.meshData = parts.map((part) => scene.modelTranslations.placeMesh(part));
      for (const part of bucket.meshData) {
        scene.meshDataBucket.set(part, bucket);
        scene.addMeshData(part);
      }
    }
    return true;
  }

  abandon(adoption: object): void {
    if (this.hydration === adoption) this.scene.clearFlatGeometry();
  }
}
