/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * O(1)-VRAM streaming tile & HLOD renderer implementing `ExternalTileLayer`.
 *
 * Uses fixed-page GPU pools (`UnboundedGpuPagePool`), bounded product-table
 * residency (`live + retiring`), atomic replacement-before-eviction uploads,
 * ref-counted 64-bit content-hash prototype deduplication with reclamation,
 * 1-draw far-field HLOD AABB boxes, RTE section planes + exclusions + clip box,
 * O(tile) hide/isolate/multi-select visibility updates without re-meshing, and
 * dedicated untagged 32-bit `UnboundedTilePicker`.
 */

import type {
  ExternalPickRectPrePass,
  ExternalTileClipState,
  ExternalTileEncodeInput,
  ExternalTileLayer,
  ExternalTilePickInput,
  ExternalTilePickRectInput,
} from '../external-tile-layer.js';
import type { PickResult } from '../types.js';
import {
  cloneVisibilityState,
  emptyVisibilityState,
  UNBOUNDED_UNIFORM_FLOATS,
  unionUnboundedBounds,
  visibilityStatesEqual,
  type VisibilityFilterState,
} from './unbounded-clip.js';
import { UnboundedGpuPagePool } from './unbounded-gpu-pool.js';
import { UnboundedHlodBoxes } from './unbounded-hlod-boxes.js';
import { UnboundedTilePicker } from './unbounded-picker.js';
import { createUnboundedPipelines, type UnboundedPipelines } from './unbounded-pipelines.js';
import { UnboundedPrototypeRegistry } from './unbounded-proto-registry.js';
import {
  beginUnboundedRenderPass,
  encodeUnboundedTileFrame,
  isTileUploadComplete,
  type UniformRingState,
} from './unbounded-tile-pass.js';
import type {
  ResidentUnboundedTile,
  UnboundedHlodBoxRecord,
  UnboundedPrototypePayload,
  UnboundedTilePayload,
} from './unbounded-tile-types.js';
import { patchTileVisibilityGpu, uploadTileToGpu } from './unbounded-tile-upload.js';

const DEFAULT_TILE_POOL_BYTES = 384 * 1024 * 1024;
const DEFAULT_PROTO_POOL_BYTES = 64 * 1024 * 1024;
const DEFAULT_PRODUCT_BUDGET_BYTES = 32 * 1024 * 1024;

export interface UnboundedTileStats {
  residentTiles: number;
  residentGpuBytes: number;
  tilePoolAllocatedBytes: number;
  tilePoolUsedBytes: number;
  protoCount: number;
  hlodBoxCount: number;
  visibleTriangles: number;
  visibleDrawCalls: number;
  evictions: number;
}

export class UnboundedTileLayer implements ExternalTileLayer {
  private readonly device: GPUDevice;
  private readonly tilePool: UnboundedGpuPagePool;
  private readonly protoPool: UnboundedGpuPagePool;
  private readonly protos: UnboundedPrototypeRegistry;
  private readonly hlodBoxes: UnboundedHlodBoxes;
  private readonly picker: UnboundedTilePicker;
  private readonly productBudgetBytes: number;
  private readonly tiles = new Map<number, ResidentUnboundedTile>();
  private readonly retiringProductBuffers = new Set<GPUBuffer>();
  private pipelines: UnboundedPipelines | null = null;
  private readonly uniforms: UniformRingState = { buf: null, slots: 0, epoch: 0, uniformOnlyBg: null };
  private readonly scratch = new Float32Array(UNBOUNDED_UNIFORM_FLOATS);
  private readonly scratchU32 = new Uint32Array(this.scratch.buffer);
  private baseVis: VisibilityFilterState = emptyVisibilityState();
  private gpuVis: VisibilityFilterState = emptyVisibilityState();
  private gpuVisVersion = 0; private frameCounter = 0; private tileEpoch = 0; private evictions = 0;
  private lastVisibleTriangles = 0; private lastVisibleDraws = 0;
  private liveProductBytes = 0; private retiringProductBytes = 0; private destroyed = false;
  private onCameraFrame: ((eye: readonly [number, number, number], fovY: number, vpH: number) => void) | null = null;
  private readonly onUncapturedError = (ev: Event) => {
    console.error('[unbounded][WebGPU]', (ev as GPUUncapturedErrorEvent).error?.message ?? String(ev));
  };

  constructor(device: GPUDevice, opts?: { tilePoolBytes?: number; protoPoolBytes?: number; productBudgetBytes?: number }) {
    this.device = device;
    const poolUsage = GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST;
    const onDrained = () => { if (!this.destroyed) { this.hlodBoxes.markDirty(); this.tileEpoch++; } };
    this.tilePool = new UnboundedGpuPagePool(device, opts?.tilePoolBytes ?? DEFAULT_TILE_POOL_BYTES, poolUsage, 'unbounded-tiles', onDrained);
    this.protoPool = new UnboundedGpuPagePool(device, opts?.protoPoolBytes ?? DEFAULT_PROTO_POOL_BYTES, poolUsage, 'unbounded-protos', onDrained);
    this.protos = new UnboundedPrototypeRegistry(this.protoPool);
    this.productBudgetBytes = Math.max(1024, Math.min(opts?.productBudgetBytes ?? DEFAULT_PRODUCT_BUDGET_BYTES, 64 * 1024 * 1024));
    this.hlodBoxes = new UnboundedHlodBoxes(device);
    this.picker = new UnboundedTilePicker(device);
    device.addEventListener?.('uncapturederror', this.onUncapturedError);
  }

  setOnCameraFrame(cb: ((eye: readonly [number, number, number], fovY: number, vpH: number) => void) | null): void { this.onCameraFrame = cb; }
  hasTile(tileId: number): boolean { return this.tiles.has(tileId); }
  getTileBounds(tileId: number): { min: readonly [number, number, number]; max: readonly [number, number, number] } | null {
    const t = this.tiles.get(tileId); return t ? { min: t.boundsMin, max: t.boundsMax } : null;
  }
  hasRepMapPrototype(repMapId: number): boolean { return this.protos.hasRepMap(repMapId); }
  hasPrototypeHash(hashLo: number, hashHi: number): boolean { return this.protos.hasHash(hashLo, hashHi); }
  getBuiltProtoHashes(): Uint32Array { return this.protos.getBuiltProtoHashes(); }
  canAcceptUpload(byteLength: number): boolean { return this.tilePool.canAcceptUpload(byteLength); }
  setHlodBoxes(boxes: UnboundedHlodBoxRecord[], originYup: readonly [number, number, number]): void {
    if (this.destroyed) return;
    this.hlodBoxes.setBoxes(boxes, originYup); this.tileEpoch++;
  }
  getBounds(): { min: [number, number, number]; max: [number, number, number] } | null {
    return unionUnboundedBounds(this.hlodBoxes.getBounds(), this.tiles.values());
  }

  /** Update persistent hide/isolate/multi-select/section-exclusion sets; resident tiles patch lazily on encode/pick. */
  setVisibilityState(
    hiddenIds?: ReadonlySet<number> | null, isolatedIds?: ReadonlySet<number> | null,
    selectedIds?: ReadonlySet<number> | null, sectionExcludedIds?: ReadonlySet<number> | null,
  ): void {
    const next: VisibilityFilterState = {
      hiddenIds: hiddenIds && hiddenIds.size > 0 ? hiddenIds : null, isolatedIds: isolatedIds ?? null,
      selectedIds: selectedIds && selectedIds.size > 0 ? selectedIds : null,
      sectionExcludedIds: sectionExcludedIds && sectionExcludedIds.size > 0 ? sectionExcludedIds : null,
    };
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
    return this.protos.register(payload, this.frameCounter);
  }

  uploadTile(payload: UnboundedTilePayload): boolean {
    if (this.destroyed) return false;
    if (payload.productIds.length !== payload.productColors.length) {
      throw new RangeError(`uploadTile: productIds (${payload.productIds.length}) and productColors (${payload.productColors.length}) length mismatch`);
    }
    const pinnedProtoKeys: number[] = [];
    for (const p of payload.prototypes) {
      const key = this.protos.register(p, this.frameCounter);
      if (key === null) {
        for (const pk of pinnedProtoKeys) this.protos.releaseRef(pk);
        return false;
      }
      this.protos.addRef(key, this.frameCounter);
      pinnedProtoKeys.push(key);
    }
    try {
      this.syncGpuVisibility(this.baseVis);
      // Reserve & upload the replacement BEFORE evicting any existing tile with the same tileId.
      const uploaded = uploadTileToGpu(payload, {
        device: this.device,
        tilePool: this.tilePool,
        protos: this.protos,
        vis: this.gpuVis,
        visibilityVersion: this.gpuVisVersion,
        frameCounter: this.frameCounter,
        currentProductBytes: this.liveProductBytes + this.retiringProductBytes,
        productBudgetBytes: this.productBudgetBytes,
        requestEviction: (needPool, needProd, protectId) => {
          while (needPool > 0 && this.tilePool.retiringBytes < needPool && this.evictLruTile(protectId, false)) { /* retire pool */ }
          while (needProd > 0 && this.retiringProductBytes < needProd && this.evictLruTile(protectId, true)) { /* retire prod */ }
        },
      });
      if (!uploaded) return false;

      if (this.tiles.has(payload.tileId)) this.evictTile(payload.tileId);
      this.liveProductBytes += uploaded.productBufferBytes;
      for (const g of uploaded.tile.instancedGroups) this.protos.addRef(g.protoKey, this.frameCounter);
      this.tiles.set(payload.tileId, uploaded.tile);
      this.evictToHighWater(payload.tileId);
      this.hlodBoxes.markDirty();
      this.tileEpoch++;
      return true;
    } finally {
      for (const pk of pinnedProtoKeys) this.protos.releaseRef(pk);
    }
  }

  private evictToHighWater(protectTileId: number): void {
    const highPool = Math.floor(this.tilePool.budgetBytes * 0.8);
    const lowPool = Math.floor(this.tilePool.budgetBytes * 0.75);
    const highProd = Math.floor(this.productBudgetBytes * 0.8);
    const lowProd = Math.floor(this.productBudgetBytes * 0.75);
    if ((this.tilePool.usedBytes < highPool && this.liveProductBytes < highProd) || this.tiles.size <= 1) return;
    while ((this.tilePool.usedBytes > lowPool || this.liveProductBytes > lowProd) && this.tiles.size > 1) {
      const requireProd = this.liveProductBytes > lowProd && this.tilePool.usedBytes <= lowPool;
      if (!this.evictLruTile(protectTileId, requireProd)) break;
    }
  }

  private evictLruTile(protectTileId: number, requireProductBuffer: boolean): boolean {
    let oldestId = -1, oldestFrame = Infinity;
    for (const [id, tile] of this.tiles) {
      if (id === protectTileId) continue;
      if (requireProductBuffer && !tile.productBuffer) continue;
      if (tile.lastUsedFrame < oldestFrame) { oldestFrame = tile.lastUsedFrame; oldestId = id; }
    }
    if (oldestId < 0) return false;
    this.evictTile(oldestId);
    this.evictions++;
    return true;
  }

  evictTile(tileId: number): void {
    const tile = this.tiles.get(tileId);
    if (!tile) return;
    this.tiles.delete(tileId);
    for (const p of tile.opaquePages) { this.tilePool.release(p.vb); this.tilePool.release(p.ib); }
    for (const p of tile.transparentPages) { this.tilePool.release(p.vb); this.tilePool.release(p.ib); }
    for (const g of tile.instancedGroups) {
      this.tilePool.release(g.ibSlice);
      this.tilePool.release(g.instFlagsSlice);
      this.protos.releaseRef(g.protoKey);
    }
    if (tile.productBuffer) {
      const buf = tile.productBuffer;
      this.liveProductBytes = Math.max(0, this.liveProductBytes - buf.size);
      this.retiringProductBytes += buf.size;
      this.retiringProductBuffers.add(buf);
      const finish = () => {
        if (!this.retiringProductBuffers.delete(buf)) return;
        this.retiringProductBytes = Math.max(0, this.retiringProductBytes - buf.size);
        buf.destroy();
      };
      const done = this.device.queue.onSubmittedWorkDone?.();
      if (done) void done.then(finish, finish);
      else finish();
    }
    this.hlodBoxes.markDirty();
    this.tileEpoch++;
  }

  getResidentGpuBytes(): number {
    return this.tilePool.capacityBytes + this.protoPool.capacityBytes
      + this.hlodBoxes.getResidentGpuBytes() + this.picker.getResidentGpuBytes()
      + this.liveProductBytes + this.retiringProductBytes + (this.uniforms.buf?.size ?? 0);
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
      visibleTriangles: this.lastVisibleTriangles, visibleDrawCalls: this.lastVisibleDraws, evictions: this.evictions,
    };
  }

  private collectReadyTiles(): { readyTiles: ResidentUnboundedTile[]; readyIds: Set<number> } {
    const readyTiles: ResidentUnboundedTile[] = [];
    const readyIds = new Set<number>();
    for (const tile of this.tiles.values()) {
      if (isTileUploadComplete(tile, this.tilePool, this.protoPool, this.protos.map)) {
        readyTiles.push(tile);
        readyIds.add(tile.tileId);
      }
    }
    return { readyTiles, readyIds };
  }

  encode(input: ExternalTileEncodeInput): { drawCalls: number; triangles: number; resolved: boolean } {
    const resolved = Boolean(input.resolveTarget);
    const stage = input.stage ?? 'all';
    if (this.destroyed) {
      if (input.resolveTarget) beginUnboundedRenderPass(input).end();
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
    if (stage !== 'transparent') this.onCameraFrame?.(input.frame.getCameraWorld(), input.fovYRadians, input.height);

    const { readyTiles, readyIds } = this.collectReadyTiles();
    const allowHlod = this.baseVis.isolatedIds === null && stage !== 'transparent';
    const hlodDrawn = allowHlod ? this.hlodBoxes.sync(readyIds) : 0;
    const hasStageWork = stage === 'transparent'
      ? readyTiles.some((t) => t.transparentPages.length > 0)
      : (readyTiles.length > 0 || hlodDrawn > 0);
    if (!hasStageWork) {
      if (input.resolveTarget) beginUnboundedRenderPass(input).end();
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
      tilePool: this.tilePool, prototypes: this.protos.map, hlodBoxes: this.hlodBoxes,
      hlodDrawn, readyTiles, gpuVis: this.gpuVis, gpuVisVersion: this.gpuVisVersion,
      frameCounter: this.frameCounter, scratch: this.scratch, scratchU32: this.scratchU32,
    });
    if (stage === 'transparent') {
      this.lastVisibleDraws += drawn.drawCalls; this.lastVisibleTriangles += drawn.triangles;
    } else {
      this.lastVisibleDraws = drawn.drawCalls; this.lastVisibleTriangles = drawn.triangles;
    }
    return { ...drawn, resolved };
  }

  private preparePickState(opts: {
    hiddenIds?: ReadonlySet<number> | null;
    isolatedIds?: ReadonlySet<number> | null;
    clip?: ExternalTileClipState;
  }): { readyTiles: ResidentUnboundedTile[]; allowHlod: boolean; hiddenIds: ReadonlySet<number> | null } | null {
    const effectiveVis: VisibilityFilterState = {
      hiddenIds: opts.hiddenIds !== undefined ? (opts.hiddenIds && opts.hiddenIds.size > 0 ? opts.hiddenIds : null) : this.baseVis.hiddenIds,
      isolatedIds: opts.isolatedIds !== undefined ? opts.isolatedIds : this.baseVis.isolatedIds,
      selectedIds: this.baseVis.selectedIds,
      sectionExcludedIds: opts.clip?.sectionExcludedIds !== undefined
        ? (opts.clip.sectionExcludedIds && opts.clip.sectionExcludedIds.size > 0 ? opts.clip.sectionExcludedIds : null)
        : this.baseVis.sectionExcludedIds,
    };
    this.syncGpuVisibility(effectiveVis);
    const { readyTiles, readyIds } = this.collectReadyTiles();
    for (const tile of readyTiles) {
      patchTileVisibilityGpu(this.device, this.tilePool, tile, this.gpuVis, this.gpuVisVersion);
    }
    const allowHlod = effectiveVis.isolatedIds === null;
    if (allowHlod) this.hlodBoxes.syncPick(readyIds, effectiveVis.hiddenIds);
    if (readyTiles.length === 0 && (!allowHlod || this.hlodBoxes.drawnPickBoxes === 0)) return null;
    return { readyTiles, allowHlod, hiddenIds: effectiveVis.hiddenIds };
  }

  async pick(input: ExternalTilePickInput): Promise<PickResult | null> {
    if (this.destroyed) return null;
    const prep = this.preparePickState(input);
    if (!prep) return null;
    return this.picker.pick(
      input.x, input.y, input.width, input.height, input.snapshot,
      prep.readyTiles, this.protos.map, this.hlodBoxes,
      () => this.tileEpoch, input.clip, prep.allowHlod, prep.hiddenIds,
    );
  }

  async pickRect(input: ExternalTilePickRectInput): Promise<Set<number>> {
    if (this.destroyed) return new Set();
    const prep = this.preparePickState(input);
    if (!prep) return new Set();
    return this.picker.pickRect(
      input.x0, input.y0, input.x1, input.y1, input.width, input.height, input.snapshot,
      prep.readyTiles, this.protos.map, this.hlodBoxes, () => this.tileEpoch, input.clip, prep.allowHlod, prep.hiddenIds,
    );
  }

  async preparePickRectPass(input: Omit<ExternalTilePickRectInput, 'x0' | 'y0' | 'x1' | 'y1' | 'width' | 'height'>): Promise<ExternalPickRectPrePass | null> {
    if (this.destroyed) return null;
    const prep = this.preparePickState(input);
    if (!prep) return { consumed: true, encode: () => null, cleanup: () => {} };
    return this.picker.preparePickRectPass(input.snapshot, prep.readyTiles, this.protos.map, this.hlodBoxes, () => this.tileEpoch, input.clip, prep.allowHlod, prep.hiddenIds);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.device.removeEventListener?.('uncapturederror', this.onUncapturedError);
    for (const tile of this.tiles.values()) tile.productBuffer?.destroy();
    for (const buf of this.retiringProductBuffers) buf.destroy();
    this.retiringProductBuffers.clear();
    this.liveProductBytes = 0; this.retiringProductBytes = 0;
    this.tiles.clear(); this.protos.clear();
    this.uniforms.buf?.destroy(); this.uniforms.buf = null; this.uniforms.uniformOnlyBg = null;
    this.tilePool.destroy(); this.protoPool.destroy(); this.hlodBoxes.destroy(); this.picker.destroy();
  }
}
