/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Residency layer of `Scene`: the GPU and host byte budgets, the cold tier,
 * batch build options (LOD1, quantized vertices) and the partial sub-batch
 * caches. State lives in scene-core.ts, the steps in scene-residency.ts.
 */

import { SceneGeometryLayer } from './scene-geometry-layer.js';
import type { BatchedMesh } from './types.js';
import type { RenderPipeline } from './pipeline.js';
import {
  detachColdStorageForReplaceIn, drainColdTierIn, enforceGpuBudgetIn, enforceHostBudgetIn, processResidencyRestoresIn, setColdGeometryProviderIn,
  setGpuResidencyBudgetIn, setHostResidencyBudgetIn, type SceneResidencyBridge,
} from './scene-residency.js';
import { residentCpuBytes, type ColdGeometryProvider } from './residency.js';
import {
  dropAllPartialCaches as dropAllPartialCachesIn, dropPartialCacheForBatch as dropPartialCacheForBatchIn,
  retireUnusedAlphaSlots as retireUnusedAlphaSlotsIn,
} from './partial-batch-cache.js';

export abstract class SceneResidencyLayer extends SceneGeometryLayer {
  // ─── GPU residency (issue #1682 phase 3a) ──────────────────────────────
  // The budget applies to bucket-owned colour/chunk batches (the evictable
  // set). Streaming fragments, partial sub-batches,
  // textured meshes and instanced templates are never evicted: fragments are
  // transient, the rest are small or lack a rebuild source. Enforcement
  // no-ops while geometry is released or in ephemeral streaming mode (no CPU
  // meshData to rebuild from — that is phase 3b's evict-to-disk territory).

  /** Set (or clear) the GPU residency budget in bytes. */
  setGpuResidencyBudget(bytes: number | null): void { setGpuResidencyBudgetIn(this, SceneResidencyLayer.residencyBridge, bytes); }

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
    return processResidencyRestoresIn(this, SceneResidencyLayer.residencyBridge, device, pipeline, budgetMs);
  }

  // ─── Cold tier (issue #1682 phase 3b) ──────────────────────────────────

  /** Wire the cold-storage source (v13 cache chunks). Null disables the tier. */
  setColdGeometryProvider(provider: ColdGeometryProvider | null): void {
    setColdGeometryProviderIn(this, SceneResidencyLayer.residencyBridge, provider);
  }

  /** Detach the model's cold source and in-flight restores on replace, keeping budgets. */
  /* @internal */ detachColdStorageForReplace(): void {
    detachColdStorageForReplaceIn(this, SceneResidencyLayer.residencyBridge);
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

  /** Set (or clear) the HOST budget in bytes for bucket CPU geometry. */
  setHostResidencyBudget(bytes: number | null): void { setHostResidencyBudgetIn(this, SceneResidencyLayer.residencyBridge, bytes); }

  /** Notify caches when CPU geometry is discarded; return an unsubscribe handle. */
  onHostEviction(listener: () => void): () => void { this.hostEvictionListeners.add(listener); return () => { this.hostEvictionListeners.delete(listener); }; }

  /** CPU bytes held by bucket meshData (positions + normals + indices). */
  getResidentCpuBytes(): number { return residentCpuBytes(this.buckets.values()); }

  /** A bucket whose content diverged from what the cache entry holds
   *  (recolour / move / removal) must never be cold-evicted: restoring it
   *  from disk would resurrect the pre-edit geometry. */
  protected markBucketDirty(key: string): void {
    this.dirtyBuckets.add(key);
  }

  private enforceHostBudget(): void { enforceHostBudgetIn(this, SceneResidencyLayer.residencyBridge); }

  /**
   * Restore EVERY cold bucket to warm (used before the cold provider goes
   * away, e.g. a federated add invalidates the entry-backed provider while
   * primary chunks are cold — without this they would be stranded shells).
   * Resolves when all in-flight restores settle; failures are logged by the
   * per-bucket restore path and leave those buckets cold.
   */
  async drainColdTier(): Promise<void> { return drainColdTierIn(this, SceneResidencyLayer.residencyBridge); }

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
  enforceGpuBudget(): void { enforceGpuBudgetIn(this, SceneResidencyLayer.residencyBridge); }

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
}
