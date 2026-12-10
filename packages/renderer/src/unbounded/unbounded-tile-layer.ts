/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * O(1)-VRAM streaming tile & HLOD renderer implementing `ExternalTileLayer`.
 *
 * Uses fixed-page GPU pools (`UnboundedGpuPagePool`, hard-capped <= 512 MiB),
 * LRU eviction with `onSubmittedWorkDone` page retirement, 1-draw far-field
 * HLOD AABB boxes, canonical 64-bit content-hash prototype deduplication,
 * RTE section planes + clip box, O(tile) hide/isolate/multi-select visibility
 * updates without re-meshing, cached per-tile bind groups, and dedicated
 * untagged 32-bit `UnboundedTilePicker`.
 */

import type { ExternalTileEncodeInput, ExternalTileLayer, ExternalTilePickInput } from '../external-tile-layer.js';
import { tryPackRteDrawableDelta } from '../relative-to-eye.js';
import type { PickResult } from '../types.js';
import {
  packUnboundedClipUniforms,
  setsEqual,
  UNBOUNDED_UNIFORM_BYTES,
  UNBOUNDED_UNIFORM_FLOATS,
  UNBOUNDED_UNIFORM_STRIDE,
} from './unbounded-clip.js';
import { UnboundedGpuPagePool } from './unbounded-gpu-pool.js';
import { UnboundedHlodBoxes } from './unbounded-hlod-boxes.js';
import { UnboundedTilePicker } from './unbounded-picker.js';
import { createUnboundedPipelines, type UnboundedPipelines } from './unbounded-pipelines.js';
import type {
  ResidentUnboundedTile,
  SharedPrototypeGpu,
  UnboundedHlodBoxRecord,
  UnboundedPrototypePayload,
  UnboundedTilePayload,
} from './unbounded-tile-types.js';
import {
  beginUnboundedRenderPass,
  hashPairKey,
  patchTileVisibilityGpu,
  recordUnboundedPassDraws,
  uploadTileToGpu,
  type VisibilityFilterState,
} from './unbounded-tile-upload.js';

const DEFAULT_TILE_POOL_BYTES = 384 * 1024 * 1024;
const DEFAULT_PROTO_POOL_BYTES = 64 * 1024 * 1024;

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
  private readonly hlodBoxes: UnboundedHlodBoxes;
  private readonly picker: UnboundedTilePicker;
  private readonly tiles = new Map<number, ResidentUnboundedTile>();
  private readonly prototypes = new Map<number, SharedPrototypeGpu>();
  private readonly protoHashToKey = new Map<string, number>();
  private readonly repMapToProtoKey = new Map<number, number>();
  private readonly builtProtoHashes: number[] = [];
  private readonly residentTileIdSet = new Set<number>();
  private readonly retiringProductBuffers = new Set<GPUBuffer>();
  private pipelines: UnboundedPipelines | null = null;
  private uniformBuf: GPUBuffer | null = null;
  private uniformSlots = 0;
  private uniformEpoch = 0;
  private uniformOnlyBg: GPUBindGroup | null = null;
  private readonly scratch = new Float32Array(UNBOUNDED_UNIFORM_FLOATS);
  private readonly scratchU32 = new Uint32Array(this.scratch.buffer);
  private vis: VisibilityFilterState = { hiddenIds: null, isolatedIds: null, selectedIds: null };
  private visibilityVersion = 0;
  private nextProtoKey = 1;
  private frameCounter = 0;
  private tileEpoch = 0;
  private evictions = 0;
  private lastVisibleTriangles = 0;
  private lastVisibleDraws = 0;
  private productTablesBytes = 0;
  private destroyed = false;
  private onCameraFrame: ((eye: readonly [number, number, number], fovY: number, vpH: number) => void) | null = null;
  private readonly onUncapturedError = (ev: Event) => {
    console.error('[unbounded][WebGPU]', (ev as GPUUncapturedErrorEvent).error?.message ?? String(ev));
  };

  constructor(device: GPUDevice, opts?: { tilePoolBytes?: number; protoPoolBytes?: number }) {
    this.device = device;
    const poolUsage = GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST;
    this.tilePool = new UnboundedGpuPagePool(device, opts?.tilePoolBytes ?? DEFAULT_TILE_POOL_BYTES, poolUsage, 'unbounded-tiles');
    this.protoPool = new UnboundedGpuPagePool(device, opts?.protoPoolBytes ?? DEFAULT_PROTO_POOL_BYTES, poolUsage, 'unbounded-protos');
    this.hlodBoxes = new UnboundedHlodBoxes(device);
    this.picker = new UnboundedTilePicker(device);
    device.addEventListener?.('uncapturederror', this.onUncapturedError);
  }

  setOnCameraFrame(cb: ((eye: readonly [number, number, number], fovY: number, vpH: number) => void) | null): void { this.onCameraFrame = cb; }
  hasTile(tileId: number): boolean { return this.tiles.has(tileId); }
  getTileBounds(tileId: number): { min: readonly [number, number, number]; max: readonly [number, number, number] } | null {
    const t = this.tiles.get(tileId);
    return t ? { min: t.boundsMin, max: t.boundsMax } : null;
  }
  hasRepMapPrototype(repMapId: number): boolean { return this.repMapToProtoKey.has(repMapId); }
  hasPrototypeHash(hashLo: number, hashHi: number): boolean { return this.protoHashToKey.has(hashPairKey(hashLo, hashHi)); }
  /** Interleaved `[hashLo, hashHi, ...]` pairs ready to pass to `meshUnboundedTileSparse`. */
  getBuiltProtoHashes(): Uint32Array { return Uint32Array.from(this.builtProtoHashes); }
  canAcceptUpload(byteLength: number): boolean { return this.tilePool.canAcceptUpload(byteLength); }
  setHlodBoxes(boxes: UnboundedHlodBoxRecord[], originYup: readonly [number, number, number]): void { if (!this.destroyed) this.hlodBoxes.setBoxes(boxes, originYup); }

  /** Update active hide/isolate/multi-select sets; resident tiles patch lazily on next encode/pick without re-meshing. */
  setVisibilityState(
    hiddenIds?: ReadonlySet<number> | null,
    isolatedIds?: ReadonlySet<number> | null,
    selectedIds?: ReadonlySet<number> | null,
  ): void {
    const nextHidden = hiddenIds && hiddenIds.size > 0 ? hiddenIds : null;
    const nextIsolated = isolatedIds ?? null; // empty Set means isolate nothing -> hide all
    const nextSelected = selectedIds && selectedIds.size > 0 ? selectedIds : null;
    if (
      setsEqual(nextHidden, this.vis.hiddenIds)
      && setsEqual(nextIsolated, this.vis.isolatedIds)
      && setsEqual(nextSelected, this.vis.selectedIds)
    ) return;
    this.vis = {
      hiddenIds: nextHidden ? new Set(nextHidden) : null,
      isolatedIds: nextIsolated ? new Set(nextIsolated) : null,
      selectedIds: nextSelected ? new Set(nextSelected) : null,
    };
    this.visibilityVersion++;
  }

  registerPrototype(payload: UnboundedPrototypePayload): number | null {
    if (this.destroyed) return null;
    const hKey = hashPairKey(payload.hashLo, payload.hashHi);
    const existing = this.protoHashToKey.get(hKey);
    if (existing !== undefined) {
      this.repMapToProtoKey.set(payload.repMapId, existing);
      return existing;
    }
    const vb = this.protoPool.allocate(payload.vertices.byteLength);
    const idxBytes = new Uint8Array(payload.indices.buffer, payload.indices.byteOffset, payload.indices.byteLength);
    const ib = vb ? this.protoPool.allocate(idxBytes.byteLength) : null;
    if (!vb || !ib) {
      if (vb) this.protoPool.release(vb);
      return null;
    }
    this.protoPool.upload(vb, payload.vertices);
    this.protoPool.upload(ib, idxBytes);
    const protoKey = this.nextProtoKey++;
    this.prototypes.set(protoKey, {
      protoKey, hashLo: payload.hashLo >>> 0, hashHi: payload.hashHi >>> 0,
      vb, ib, indexCount: payload.indices.length, triangles: Math.floor(payload.indices.length / 3),
    });
    this.protoHashToKey.set(hKey, protoKey);
    this.repMapToProtoKey.set(payload.repMapId, protoKey);
    this.builtProtoHashes.push(payload.hashLo >>> 0, payload.hashHi >>> 0);
    return protoKey;
  }

  uploadTile(payload: UnboundedTilePayload): boolean {
    if (this.destroyed) return false;
    if (payload.productIds.length !== payload.productColors.length) {
      throw new RangeError(`uploadTile: productIds (${payload.productIds.length}) and productColors (${payload.productColors.length}) length mismatch`);
    }
    for (const p of payload.prototypes) this.registerPrototype(p);
    if (this.tiles.has(payload.tileId)) this.evictTile(payload.tileId);
    const uploaded = uploadTileToGpu(payload, {
      device: this.device,
      tilePool: this.tilePool,
      prototypes: this.prototypes,
      protoHashToKey: this.protoHashToKey,
      repMapToProtoKey: this.repMapToProtoKey,
      vis: this.vis,
      visibilityVersion: this.visibilityVersion,
      frameCounter: this.frameCounter,
      requestEviction: (need, protectId) => {
        while (this.tilePool.retiringBytes < need && this.evictLruTile(protectId)) { /* retire minimum tiles */ }
      },
    });
    if (!uploaded) return false;
    this.productTablesBytes += uploaded.productBufferBytes;
    this.tiles.set(payload.tileId, uploaded.tile);
    this.residentTileIdSet.add(payload.tileId);
    this.evictToHighWater(payload.tileId);
    this.hlodBoxes.markDirty();
    this.tileEpoch++;
    return true;
  }

  private evictToHighWater(protectTileId: number): void {
    const high = Math.floor(this.tilePool.budgetBytes * 0.8);
    const low = Math.floor(this.tilePool.budgetBytes * 0.75);
    if (this.tilePool.usedBytes < high || this.tiles.size <= 1) return;
    while (this.tilePool.usedBytes > low && this.tiles.size > 1 && this.evictLruTile(protectTileId)) { /* headroom */ }
  }

  private evictLruTile(protectTileId: number): boolean {
    let oldestId = -1, oldestFrame = Infinity;
    for (const [id, tile] of this.tiles) {
      if (id !== protectTileId && tile.lastUsedFrame < oldestFrame) { oldestFrame = tile.lastUsedFrame; oldestId = id; }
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
    this.residentTileIdSet.delete(tileId);
    for (const p of tile.opaquePages) { this.tilePool.release(p.vb); this.tilePool.release(p.ib); }
    for (const p of tile.transparentPages) { this.tilePool.release(p.vb); this.tilePool.release(p.ib); }
    for (const g of tile.instancedGroups) { this.tilePool.release(g.ibSlice); this.tilePool.release(g.instFlagsSlice); }
    if (tile.productBuffer) {
      const buf = tile.productBuffer;
      this.retiringProductBuffers.add(buf);
      const finish = () => {
        if (!this.retiringProductBuffers.delete(buf)) return;
        this.productTablesBytes = Math.max(0, this.productTablesBytes - buf.size);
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
      + this.productTablesBytes + (this.uniformBuf?.size ?? 0);
  }

  getTriangleCount(): number {
    let total = this.vis.isolatedIds === null ? this.hlodBoxes.drawnBoxes * 12 : 0;
    for (const t of this.tiles.values()) total += t.totalTriangles;
    return total;
  }

  getStats(): UnboundedTileStats {
    return {
      residentTiles: this.tiles.size, residentGpuBytes: this.getResidentGpuBytes(),
      tilePoolAllocatedBytes: this.tilePool.capacityBytes, tilePoolUsedBytes: this.tilePool.usedBytes,
      protoCount: this.prototypes.size, hlodBoxCount: this.hlodBoxes.totalBoxes,
      visibleTriangles: this.lastVisibleTriangles, visibleDrawCalls: this.lastVisibleDraws, evictions: this.evictions,
    };
  }

  private getTileFlatBg(tile: ResidentUnboundedTile, uBuf: GPUBuffer, layout: GPUBindGroupLayout): GPUBindGroup {
    if (tile.flatBindGroup && tile.flatBindGroupEpoch === this.uniformEpoch) return tile.flatBindGroup;
    const bg = this.device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: uBuf, offset: 0, size: UNBOUNDED_UNIFORM_BYTES } },
        { binding: 1, resource: { buffer: tile.productBuffer! } },
      ],
    });
    tile.flatBindGroup = bg;
    tile.flatBindGroupEpoch = this.uniformEpoch;
    return bg;
  }

  encode(input: ExternalTileEncodeInput): { drawCalls: number; triangles: number } {
    if (this.destroyed) {
      if (input.resolveTarget) beginUnboundedRenderPass(input).end();
      return { drawCalls: 0, triangles: 0 };
    }
    this.frameCounter++;
    this.setVisibilityState(input.hiddenIds, input.isolatedIds, input.selectedIds);
    const eye = input.frame.getCameraWorld();
    this.onCameraFrame?.(eye, input.fovYRadians, input.height);

    const allowHlod = this.vis.isolatedIds === null;
    const hlodDrawn = allowHlod ? this.hlodBoxes.sync(this.residentTileIdSet) : 0;
    if (this.tiles.size === 0 && hlodDrawn === 0) {
      if (input.resolveTarget) beginUnboundedRenderPass(input).end();
      this.lastVisibleDraws = 0; this.lastVisibleTriangles = 0;
      return { drawCalls: 0, triangles: 0 };
    }

    const pipeKey = `${input.colorFormat}:${input.depthFormat}:${input.sampleCount}`;
    if (!this.pipelines || this.pipelines.key !== pipeKey) {
      this.pipelines = createUnboundedPipelines(this.device, input.colorFormat, input.depthFormat, input.sampleCount);
      this.uniformOnlyBg = null;
      this.uniformEpoch++;
    }
    const pipes = this.pipelines;
    const vp = input.frame.getViewProjection().m;
    const sel = (input.selectedExpressId ?? 0) >>> 0;
    const uBuf = this.ensureUniformSlots(this.tiles.size + 1, pipes.uniformOnlyLayout);

    let hlodValid = false;
    if (hlodDrawn > 0) {
      this.scratch.fill(0); this.scratch.set(vp, 0);
      if (tryPackRteDrawableDelta(this.hlodBoxes.origin, eye, this.scratch, 16)) {
        packUnboundedClipUniforms(input.clip, eye, this.scratch, this.scratchU32);
        this.device.queue.writeBuffer(uBuf, 0, this.scratch);
        hlodValid = true;
      }
    }
    const drawableTiles: Array<{ tile: ResidentUnboundedTile; slot: number }> = [];
    for (const tile of this.tiles.values()) {
      patchTileVisibilityGpu(this.device, this.tilePool, tile, this.vis, this.visibilityVersion);
      this.scratch.fill(0); this.scratch.set(vp, 0);
      if (!tryPackRteDrawableDelta(tile.originYup, eye, this.scratch, 16)) continue;
      this.scratchU32[25] = sel;
      packUnboundedClipUniforms(input.clip, eye, this.scratch, this.scratchU32);
      const slot = drawableTiles.length + 1;
      this.device.queue.writeBuffer(uBuf, slot * UNBOUNDED_UNIFORM_STRIDE, this.scratch);
      tile.lastUsedFrame = this.frameCounter;
      drawableTiles.push({ tile, slot });
    }

    const pass = beginUnboundedRenderPass(input);
    const drawn = recordUnboundedPassDraws(
      pass,
      pipes,
      drawableTiles,
      this.prototypes,
      this.hlodBoxes,
      hlodValid,
      this.uniformOnlyBg,
      (tile) => this.getTileFlatBg(tile, uBuf, pipes.flatLayout),
    );
    pass.end();
    this.lastVisibleDraws = drawn.drawCalls;
    this.lastVisibleTriangles = drawn.triangles;
    return drawn;
  }

  async pick(input: ExternalTilePickInput): Promise<PickResult | null> {
    if (this.destroyed) return null;
    if (input.hiddenIds !== undefined || input.isolatedIds !== undefined) {
      this.setVisibilityState(
        input.hiddenIds !== undefined ? input.hiddenIds : this.vis.hiddenIds,
        input.isolatedIds !== undefined ? input.isolatedIds : this.vis.isolatedIds,
        this.vis.selectedIds,
      );
    }
    for (const tile of this.tiles.values()) {
      patchTileVisibilityGpu(this.device, this.tilePool, tile, this.vis, this.visibilityVersion);
    }
    const allowHlod = this.vis.isolatedIds === null;
    if (allowHlod) this.hlodBoxes.sync(this.residentTileIdSet);
    if (this.tiles.size === 0 && (!allowHlod || this.hlodBoxes.drawnBoxes === 0)) return null;
    return this.picker.pick(
      input.x, input.y, input.width, input.height, input.snapshot,
      [...this.tiles.values()], this.prototypes, this.hlodBoxes, () => this.tileEpoch, input.clip, allowHlod,
    );
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.device.removeEventListener?.('uncapturederror', this.onUncapturedError);
    for (const tile of this.tiles.values()) tile.productBuffer?.destroy();
    for (const buf of this.retiringProductBuffers) buf.destroy();
    this.retiringProductBuffers.clear();
    this.productTablesBytes = 0;
    this.tiles.clear(); this.residentTileIdSet.clear();
    this.prototypes.clear(); this.protoHashToKey.clear(); this.repMapToProtoKey.clear(); this.builtProtoHashes.length = 0;
    this.uniformBuf?.destroy(); this.uniformBuf = null; this.uniformOnlyBg = null;
    this.tilePool.destroy(); this.protoPool.destroy(); this.hlodBoxes.destroy(); this.picker.destroy();
  }

  private ensureUniformSlots(count: number, layout: GPUBindGroupLayout): GPUBuffer {
    const need = Math.max(64, count);
    if (this.uniformBuf && this.uniformSlots >= need && this.uniformOnlyBg) return this.uniformBuf;
    if (!this.uniformBuf || this.uniformSlots < need) {
      this.uniformBuf?.destroy();
      this.uniformSlots = Math.ceil(need * 1.25);
      this.uniformBuf = this.device.createBuffer({
        label: 'unbounded-tile-uniforms',
        size: this.uniformSlots * UNBOUNDED_UNIFORM_STRIDE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.uniformEpoch++;
    }
    this.uniformOnlyBg = this.device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: { buffer: this.uniformBuf, offset: 0, size: UNBOUNDED_UNIFORM_BYTES } }],
    });
    return this.uniformBuf;
  }
}
