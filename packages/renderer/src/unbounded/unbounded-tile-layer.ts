/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * O(1)-VRAM streaming tile & HLOD renderer implementing `ExternalTileLayer`.
 *
 * Uses fixed-page GPU pools (`UnboundedGpuPagePool`), bounded product-table
 * residency (`live + retiring`), atomic replacement-before-eviction uploads
 * with staged same-ID promotion & WebGPU OOM verification, ref-counted 64-bit
 * content-hash prototype deduplication, 1-draw far-field HLOD AABB boxes, RTE
 * section planes + exclusions + clip box, O(tile) visibility updates without
 * re-meshing, and lock-serialized untagged 32-bit `UnboundedTilePicker`.
 */

import type {
  ExternalPickRectPrePass, ExternalTileEncodeInput, ExternalTileLayer,
  ExternalTilePickInput, ExternalTilePickRectInput,
} from '../external-tile-layer.js';
import type { PickResult } from '../types.js';
import {
  cloneVisibilityState, emptyVisibilityState, isClipActive, UNBOUNDED_UNIFORM_FLOATS,
  unionUnboundedBounds, visibilityState, visibilityStatesEqual, type VisibilityFilterState,
} from './unbounded-clip.js';
import { resolveEmptyTilePass } from './unbounded-attachments.js';
import { UnboundedGpuPagePool } from './unbounded-gpu-pool.js';
import { UnboundedHlodBoxes } from './unbounded-hlod-boxes.js';
import type { HlodCameraView } from './unbounded-hlod-octree.js';
import { UnboundedTilePicker, type PreparedPickState } from './unbounded-picker.js';
import { createUnboundedPipelines, type UnboundedPipelines } from './unbounded-pipelines.js';
import { UnboundedPrototypeRegistry } from './unbounded-proto-registry.js';
import {
  encodeUnboundedTileFrame, hasTransparentTileInRange,
  isTileUploadComplete, type UniformRingState,
} from './unbounded-tile-pass.js';
import type {
  ResidentUnboundedTile, UnboundedBounds, UnboundedHlodBoxRecord, UnboundedPrototypePayload, UnboundedTilePayload, UnboundedTileStats,
} from './unbounded-tile-types.js';
import {
  assertHlodIdsDisjointAcrossModels, assertTileIdsDisjointAcrossModels, captureEffectivePickVisibility,
  bindPreview, canRetirePreview, collectReadyTiles, hasDrawableGeometry, ProductBufferTracker, releaseTilePoolAndProtoRefs, selectLruEvictionCandidate,
} from './unbounded-tile-residency.js';
import { fits, FULL_SHARE, makeTileRoom, type TileRoom } from './unbounded-tile-room.js';
import { uploadTileToGpu } from './unbounded-tile-upload.js';

const DEFAULT_TILE_POOL_BYTES = 384 * 1024 * 1024;
const DEFAULT_PROTO_POOL_BYTES = 64 * 1024 * 1024;
const DEFAULT_PRODUCT_BUDGET_BYTES = 32 * 1024 * 1024;

export class UnboundedTileLayer implements ExternalTileLayer {
  readonly supportsStageSplit = true;
  readonly supportsTransparentDepthSplit = true;
  private readonly device: GPUDevice;
  private readonly tilePool: UnboundedGpuPagePool;
  private readonly protoPool: UnboundedGpuPagePool;
  private readonly protos: UnboundedPrototypeRegistry;
  private readonly hlodBoxes: UnboundedHlodBoxes;
  private readonly picker: UnboundedTilePicker;
  private readonly productBudgetBytes: number;
  private readonly defaultModelIndex: number;
  private readonly tiles = new Map<number, ResidentUnboundedTile>();
  /** Same-ID replacements held until queued uploads drain AND WebGPU productBuffer verification succeeds. */
  private readonly stagedTiles = new Map<number, ResidentUnboundedTile>();
  private readonly products: ProductBufferTracker;
  private pipelines: UnboundedPipelines | null = null;
  private readonly uniforms: UniformRingState = { buf: null, slots: 0, epoch: 0, uniformOnlyBg: null };
  private readonly scratch = new Float32Array(UNBOUNDED_UNIFORM_FLOATS);
  private readonly scratchU32 = new Uint32Array(this.scratch.buffer);
  private baseVis: VisibilityFilterState = emptyVisibilityState();
  private gpuVis: VisibilityFilterState = emptyVisibilityState();
  private gpuVisVersion = 0; private frameCounter = 0; private tileEpoch = 0; private evictions = 0;
  private lastVisibleTriangles = 0; private lastVisibleDraws = 0; private lastColorHlodDrawn = 0; private destroyed = false;
  private onCameraFrame: ((eye: readonly [number, number, number], fovY: number, vpH: number) => void) | null = null;
  private readonly onTilesChanged: (() => void) | null;
  private readonly onUncapturedError = (ev: Event) => { console.error('[unbounded][WebGPU]', (ev as GPUUncapturedErrorEvent).error?.message ?? String(ev)); };

  /** Notify host of async tile residency/drain changes; may fire repeatedly so hosts should coalesce redraws. */
  private notifyTilesChanged(): void { try { this.onTilesChanged?.(); } catch (err) { console.error('[unbounded] onTilesChanged failed:', err); } }

  constructor(device: GPUDevice, opts?: { tilePoolBytes?: number; protoPoolBytes?: number; productBudgetBytes?: number; modelIndex?: number; onTilesChanged?: () => void }) {
    this.device = device;
    this.defaultModelIndex = (opts?.modelIndex ?? 0) >>> 0;
    this.onTilesChanged = opts?.onTilesChanged ?? null;
    const poolUsage = GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST;
    const onDrained = () => { if (!this.destroyed) { this.promoteReadyStagedTiles(); this.retireReady(); this.hlodBoxes.markDirty(); this.tileEpoch++; this.notifyTilesChanged(); } };
    this.tilePool = new UnboundedGpuPagePool(device, opts?.tilePoolBytes ?? DEFAULT_TILE_POOL_BYTES, poolUsage, 'unbounded-tiles', onDrained);
    this.protoPool = new UnboundedGpuPagePool(device, opts?.protoPoolBytes ?? DEFAULT_PROTO_POOL_BYTES, poolUsage, 'unbounded-protos', onDrained);
    this.protos = new UnboundedPrototypeRegistry(this.protoPool);
    this.productBudgetBytes = Math.max(1024, Math.min(opts?.productBudgetBytes ?? DEFAULT_PRODUCT_BUDGET_BYTES, 64 * 1024 * 1024));
    this.hlodBoxes = new UnboundedHlodBoxes(device);
    this.picker = new UnboundedTilePicker(device);
    this.products = new ProductBufferTracker(device);
    device.addEventListener?.('uncapturederror', this.onUncapturedError);
  }

  setOnCameraFrame(cb: ((eye: readonly [number, number, number], fovY: number, vpH: number) => void) | null): void { this.onCameraFrame = cb; }
  hasTile(tileId: number): boolean { return this.tiles.has(tileId); }
  isTileReady(tileId: number): boolean {
    const t = this.tiles.get(tileId);
    return !!t && t.appliedVisVersion === this.gpuVisVersion && visibilityStatesEqual(this.baseVis, this.gpuVis)
      && this.isUploadComplete(t) && hasDrawableGeometry(t, this.protos);
  }
  private isUploadComplete(t: ResidentUnboundedTile): boolean { return isTileUploadComplete(t, this.tilePool, this.protoPool, this.protos.map); }
  private retireReady(): void { if (canRetirePreview(this.tiles, id => this.isTileReady(id))) this.removeLiveTile(0); }
  getTileBounds(tileId: number): { min: readonly [number, number, number]; max: readonly [number, number, number] } | null {
    const t = this.tiles.get(tileId); return t ? { min: t.boundsMin, max: t.boundsMax } : null;
  }
  hasRepMapPrototype(repMapId: number): boolean { return this.protos.hasRepMap(repMapId); }
  hasPrototypeHash(hashLo: number, hashHi: number): boolean { return this.protos.hasHash(hashLo, hashHi); }
  getBuiltProtoHashes(): Uint32Array { return this.protos.getBuiltProtoHashes(); }
  canAcceptUpload(byteLength: number): boolean { return this.tilePool.canAcceptUpload(byteLength); }
  setHlodBoxes(boxes: UnboundedHlodBoxRecord[], originYup: readonly [number, number, number], modelBounds?: UnboundedBounds): void {
    if (this.destroyed) return;
    assertHlodIdsDisjointAcrossModels(boxes, this.defaultModelIndex, this.tiles, this.stagedTiles);
    this.hlodBoxes.setBoxes(boxes, originYup, this.defaultModelIndex, modelBounds);
    this.lastColorHlodDrawn = 0;
    this.tileEpoch++;
  }
  getBounds(): { min: [number, number, number]; max: [number, number, number] } | null {
    return unionUnboundedBounds(this.hlodBoxes.getBounds(), this.tiles.values());
  }

  /** Update persistent hide/isolate/multi-select/section-exclusion sets; resident tiles patch lazily on encode/pick. */
  setVisibilityState(
    hiddenIds?: ReadonlySet<number> | null, isolatedIds?: ReadonlySet<number> | null,
    selectedIds?: ReadonlySet<number> | null, sectionExcludedIds?: ReadonlySet<number> | null,
  ): void {
    const next = visibilityState(hiddenIds, isolatedIds, selectedIds, sectionExcludedIds);
    if (visibilityStatesEqual(next, this.baseVis)) return;
    this.baseVis = cloneVisibilityState(next); this.tileEpoch++;
  }

  private syncGpuVisibility(target: VisibilityFilterState): void {
    if (visibilityStatesEqual(target, this.gpuVis)) return;
    this.gpuVis = cloneVisibilityState(target);
    this.gpuVisVersion++;
  }

  registerPrototype(payload: UnboundedPrototypePayload): number | null {
    if (this.destroyed) return null;
    return this.protos.register(payload);
  }

  private retireTileResources(tile: ResidentUnboundedTile): void {
    releaseTilePoolAndProtoRefs(tile, this.tilePool, this.protos);
    this.products.retire(tile.productBuffer);
  }

  private discardStagedTile(tileId: number): void {
    const staged = this.stagedTiles.get(tileId);
    if (!staged) return;
    this.stagedTiles.delete(tileId);
    this.retireTileResources(staged);
  }

  private promoteReadyStagedTiles(): void {
    for (const [tileId, staged] of this.stagedTiles) {
      if (!this.isUploadComplete(staged)) continue;
      this.stagedTiles.delete(tileId);
      const old = this.tiles.get(tileId);
      if (old) this.retireTileResources(old);
      this.tiles.set(tileId, staged);
      this.retireReady();
      this.evictToHighWater(tileId);
      this.hlodBoxes.markDirty();
      this.tileEpoch++;
    }
  }

  /**
   * Returns `false` when the GPU has no room. Without `room` the tiles drawn longest ago then leave, and also after an
   * upload that fills a pool. With `room` no other tile than those in it leaves, only as many as needed, and none when
   * all of them were not enough. In both cases try again while `memoryFreed()` says that memory became free. A shape
   * needs its memory in one piece, so gaps can keep a tile out that would fit by its size.
   */
  uploadTile(payload: UnboundedTilePayload, room?: TileRoom): boolean {
    if (this.destroyed) return false;
    this.promoteReadyStagedTiles();
    this.syncGpuVisibility(this.baseVis);
    const uploaded = uploadTileToGpu(payload, {
      device: this.device, tilePool: this.tilePool, protos: this.protos, vis: this.gpuVis,
      visibilityVersion: this.gpuVisVersion, frameCounter: this.frameCounter,
      currentProductBytes: this.products.totalBytes, productBudgetBytes: this.productBudgetBytes,
      defaultModelIndex: this.defaultModelIndex,
      validateFederatedIds: (mi, groups) => assertTileIdsDisjointAcrossModels(
        payload.tileId, mi, payload.productIds, groups, this.tiles, this.stagedTiles,
        this.hlodBoxes.records, this.hlodBoxes.uniformModelIndex, this.defaultModelIndex,
      ),
      makeRoom: room && (need => {
        const { tiles, tilePool, protoPool, protos, products, productBudgetBytes } = this;
        return makeTileRoom(need, room, { tiles, tilePool, protoPool, protos, products, productBudgetBytes }, (id) => { this.evictTile(id); this.evictions++; });
      }),
      requestEviction: (needPool, needProd, protectId) => {
        // There is room, but the GPU still has to free it.
        if (room) return;
        while (needPool > 0 && this.tilePool.retiringBytes < needPool && this.evictLruTile(protectId, false)) { /* retire pool */ }
        while (needProd > 0 && this.products.retiringBytes < needProd && this.evictLruTile(protectId, true)) { /* retire prod */ }
      },
    });
    if (!uploaded) return false;

    const tile = uploaded.tile; tile.ranked = !!room;
    if (payload.tileId !== 0 && room?.retireOnReady === 0) bindPreview(tile, this.tiles.get(0), this.protos, () => this.removeLiveTile(0));
    this.products.addLive(uploaded.productBufferBytes);
    const isReplacement = this.tiles.has(payload.tileId);
    const readyNow = this.isUploadComplete(tile);
    this.discardStagedTile(payload.tileId);
    if (isReplacement && !readyNow) {
      this.stagedTiles.set(payload.tileId, tile);
    } else {
      if (isReplacement) this.evictTile(payload.tileId);
      this.tiles.set(payload.tileId, tile);
      if (readyNow) this.retireReady();
      this.evictToHighWater(payload.tileId);
      this.hlodBoxes.markDirty();
      this.tileEpoch++;
    }
    if (uploaded.productBufferVerify) {
      void uploaded.productBufferVerify.then((ok) => this.onProductBufferVerified(payload.tileId, tile, ok));
    }
    return true;
  }

  private onProductBufferVerified(tileId: number, tile: ResidentUnboundedTile, ok: boolean): void {
    if (this.destroyed) return;
    const isStaged = this.stagedTiles.get(tileId) === tile;
    if (!isStaged && this.tiles.get(tileId) !== tile) return;
    if (!ok) { if (isStaged) this.discardStagedTile(tileId); else { this.evictTile(tileId); this.notifyTilesChanged(); } return; }
    tile.productBufferPending = false;
    if (isStaged) this.promoteReadyStagedTiles();
    else { this.retireReady(); this.hlodBoxes.markDirty(); this.tileEpoch++; }
    this.notifyTilesChanged();
  }

  /** So full that a tile without room is nothing unusual. */
  isFull(): boolean { return this.aboveLowWater() || this.protoPool.usedBytes > this.protoPool.budgetBytes * 0.75; }
  /** Whether the pool for tiles can hold a tile of `more` bytes next to others of `kept` bytes. Every tile needs that pool, whatever else it needs. */
  fitsBeside(kept: number, more: number): boolean { return fits(kept, more, 0, this.tilePool.budgetBytes); }
  private aboveLowWater(): boolean { return this.tilePool.usedBytes > this.tilePool.budgetBytes * 0.75 || this.products.liveBytes > this.productBudgetBytes * 0.75; }
  /** Resolves with `true` when the memory released so far can be used again, or with `false` at once when there is none. */
  async memoryFreed(): Promise<boolean> {
    if (this.tilePool.retiringBytes + this.protoPool.retiringBytes + this.products.retiringBytes === 0) return false;
    await this.device.queue.onSubmittedWorkDone?.();
    return true;
  }
  private evictToHighWater(protectTileId: number): void {
    if (this.tiles.get(protectTileId)?.ranked) return;
    if (this.tilePool.usedBytes < Math.floor(this.tilePool.budgetBytes * FULL_SHARE) && this.products.liveBytes < Math.floor(this.productBudgetBytes * FULL_SHARE)) return;
    while (this.aboveLowWater() && this.tiles.size > 1) {
      if (!this.evictLruTile(protectTileId, this.tilePool.usedBytes <= this.tilePool.budgetBytes * 0.75)) break;
    }
  }

  private evictLruTile(protectTileId: number, requireProductBuffer: boolean): boolean {
    const oldestId = selectLruEvictionCandidate(this.tiles, protectTileId, requireProductBuffer);
    if (oldestId < 0) return false;
    this.evictTile(oldestId);
    this.evictions++;
    return true;
  }

  evictTile(tileId: number): void { this.discardStagedTile(tileId); this.removeLiveTile(tileId); }
  private removeLiveTile(tileId: number): void {
    const tile = this.tiles.get(tileId);
    if (!tile) return;
    this.tiles.delete(tileId);
    this.retireTileResources(tile);
    this.hlodBoxes.markDirty();
    this.tileEpoch++;
  }

  getResidentGpuBytes(): number {
    return this.tilePool.capacityBytes + this.protoPool.capacityBytes
      + this.hlodBoxes.getResidentGpuBytes() + this.picker.getResidentGpuBytes()
      + this.products.totalBytes + (this.uniforms.buf?.size ?? 0);
  }

  getTriangleCount(): number {
    let total = this.baseVis.isolatedIds === null ? this.hlodBoxes.drawnBoxes * 12 : 0;
    for (const t of this.tiles.values()) total += t.totalTriangles;
    return total;
  }

  getStats(): UnboundedTileStats {
    return {
      residentTiles: this.tiles.size, residentGpuBytes: this.getResidentGpuBytes(),
      tilePoolAllocatedBytes: this.tilePool.capacityBytes, tilePoolUsedBytes: this.tilePool.usedBytes,
      protoCount: this.protos.size, hlodBoxCount: this.hlodBoxes.totalBoxes,
      hlodDrawnBoxes: this.lastColorHlodDrawn, hlodOctreeLevels: this.hlodBoxes.octreeLevels,
      visibleTriangles: this.lastVisibleTriangles, visibleDrawCalls: this.lastVisibleDraws, evictions: this.evictions,
    };
  }

  /** Patch visibility first, then admit only tiles whose geometry, prototypes, productBuffer, and visibility flags are all submitted. */
  private collectReadyTilesForCurrentVis(): { readyTiles: ResidentUnboundedTile[]; readyIds: Set<number> } {
    this.promoteReadyStagedTiles();
    return collectReadyTiles(this.device, this.tilePool, this.tiles, this.gpuVis, this.gpuVisVersion, t => this.isUploadComplete(t), () => this.retireReady(), this.protos);
  }

  encode(input: ExternalTileEncodeInput): { drawCalls: number; triangles: number; resolved: boolean } {
    const resolved = Boolean(input.resolveTarget);
    const stage = input.stage ?? 'all';
    if (this.destroyed) {
      resolveEmptyTilePass(input);
      return { drawCalls: 0, triangles: 0, resolved };
    }
    if (stage !== 'transparent') this.frameCounter++;
    this.setVisibilityState(
      input.hiddenIds !== undefined ? input.hiddenIds : this.baseVis.hiddenIds,
      input.isolatedIds !== undefined ? input.isolatedIds : this.baseVis.isolatedIds,
      input.selectedIds !== undefined ? input.selectedIds : this.baseVis.selectedIds,
      input.clip?.sectionExcludedIds !== undefined ? input.clip.sectionExcludedIds : this.baseVis.sectionExcludedIds,
    );
    this.syncGpuVisibility(this.baseVis);
    const camEye = input.frame.getCameraWorld();
    const camView: HlodCameraView = {
      eye: camEye, fovYRadians: input.fovYRadians, viewportWidth: input.width, viewportHeight: input.height,
      ortho: input.ortho, orthoHalfHeight: input.orthoHalfHeight, clipActive: isClipActive(input.clip), viewProj: input.frame.getViewProjection().m,
    };
    if (stage !== 'transparent') this.onCameraFrame?.(camEye, input.fovYRadians, input.height);

    const { readyTiles, readyIds } = this.collectReadyTilesForCurrentVis();
    const allowHlod = this.baseVis.isolatedIds === null && stage !== 'transparent';
    const hlodDrawn = allowHlod ? this.hlodBoxes.sync(readyIds, this.baseVis.hiddenIds, camView, readyTiles) : 0;
    if (stage !== 'transparent') this.lastColorHlodDrawn = hlodDrawn;
    const hasStageWork = stage === 'transparent'
      ? hasTransparentTileInRange(readyTiles, input.frame.getCameraWorld(), input.frame.getViewProjection().m, input.transparentDepthRange)
      : (readyTiles.length > 0 || hlodDrawn > 0);
    if (!hasStageWork) {
      resolveEmptyTilePass(input);
      if (stage !== 'transparent') { this.lastVisibleDraws = 0; this.lastVisibleTriangles = 0; }
      return { drawCalls: 0, triangles: 0, resolved };
    }

    const pipeKey = `${input.colorFormat}:${input.depthFormat}:${input.sampleCount}`;
    if (!this.pipelines || this.pipelines.key !== pipeKey) {
      this.pipelines = createUnboundedPipelines(this.device, input.colorFormat, input.depthFormat, input.sampleCount);
      this.uniforms.uniformOnlyBg = null;
      this.uniforms.epoch++;
    }
    const drawn = encodeUnboundedTileFrame({
      device: this.device, input, pipes: this.pipelines, uniforms: this.uniforms,
      prototypes: this.protos.map, hlodBoxes: this.hlodBoxes,
      hlodDrawn, readyTiles, frameCounter: this.frameCounter,
      scratch: this.scratch, scratchU32: this.scratchU32,
    });
    if (stage === 'transparent') {
      this.lastVisibleDraws += drawn.drawCalls; this.lastVisibleTriangles += drawn.triangles;
    } else {
      this.lastVisibleDraws = drawn.drawCalls; this.lastVisibleTriangles = drawn.triangles;
    }
    return { ...drawn, resolved };
  }

  private preparePickUnderLock(capturedVis: VisibilityFilterState): PreparedPickState | null {
    if (this.destroyed) return null;
    this.syncGpuVisibility(capturedVis);
    const { readyTiles, readyIds } = this.collectReadyTilesForCurrentVis();
    const allowHlod = capturedVis.isolatedIds === null;
    if (allowHlod) this.hlodBoxes.syncPick(readyIds, capturedVis.hiddenIds, this.defaultModelIndex);
    if (readyTiles.length === 0 && (!allowHlod || this.hlodBoxes.drawnPickBoxes === 0)) return null;
    return { readyTiles, allowHlod, hiddenIds: capturedVis.hiddenIds, isolatedIds: capturedVis.isolatedIds };
  }

  async pick(input: ExternalTilePickInput): Promise<PickResult | null> {
    if (this.destroyed) return null;
    const capturedVis = captureEffectivePickVisibility(this.baseVis, input);
    return this.picker.pick(input.x, input.y, input.width, input.height, input.snapshot,
      () => this.preparePickUnderLock(capturedVis),
      this.protos.map, this.hlodBoxes, () => this.tileEpoch, input.clip);
  }

  async pickRect(input: ExternalTilePickRectInput): Promise<Set<number>> {
    if (this.destroyed) return new Set();
    const capturedVis = captureEffectivePickVisibility(this.baseVis, input);
    return this.picker.pickRect(input.x0, input.y0, input.x1, input.y1, input.width, input.height, input.snapshot,
      () => this.preparePickUnderLock(capturedVis),
      this.protos.map, this.hlodBoxes, () => this.tileEpoch, input.clip);
  }

  async preparePickRectPass(input: Omit<ExternalTilePickRectInput, 'x0' | 'y0' | 'x1' | 'y1' | 'width' | 'height'>): Promise<ExternalPickRectPrePass | null> {
    if (this.destroyed) return null;
    const capturedVis = captureEffectivePickVisibility(this.baseVis, input);
    return this.picker.preparePickRectPass(input.snapshot, () => this.preparePickUnderLock(capturedVis),
      () => this.tiles.size > 0 || (capturedVis.isolatedIds === null && this.hlodBoxes.totalBoxes > 0),
      this.protos.map, this.hlodBoxes, () => this.tileEpoch, input.clip);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.lastColorHlodDrawn = 0;
    this.device.removeEventListener?.('uncapturederror', this.onUncapturedError);
    this.products.destroyAll([...this.tiles.values(), ...this.stagedTiles.values()]);
    this.tiles.clear(); this.stagedTiles.clear(); this.protos.clear();
    this.uniforms.buf?.destroy(); this.uniforms.buf = null; this.uniforms.uniformOnlyBg = null;
    this.tilePool.destroy(); this.protoPool.destroy(); this.hlodBoxes.destroy(); this.picker.destroy();
  }
}
