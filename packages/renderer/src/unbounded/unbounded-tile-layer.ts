/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * O(1)-VRAM streaming tile & HLOD renderer implementing `ExternalTileLayer`
 * for `?perf.unbounded=1`.
 *
 * Uses fixed-page GPU pools (`UnboundedGpuPagePool`, hard-capped <= 512 MiB),
 * LRU eviction with `onSubmittedWorkDone` page retirement, 1-draw far-field
 * HLOD AABB boxes, cached per-tile bind groups (zero per-frame GPU allocations),
 * and dedicated untagged 32-bit `UnboundedTilePicker`.
 */

import type { ExternalTileEncodeInput, ExternalTileLayer, ExternalTilePickInput } from '../external-tile-layer.js';
import type { PickResult } from '../types.js';
import { tryPackRteDrawableDelta } from '../relative-to-eye.js';
import { UnboundedGpuPagePool, type GpuPageSlice } from './unbounded-gpu-pool.js';
import { UnboundedHlodBoxes } from './unbounded-hlod-boxes.js';
import { UnboundedTilePicker } from './unbounded-picker.js';
import {
  createUnboundedPipelines,
  UNBOUNDED_INSTANCE_STRIDE,
  UNBOUNDED_UNIFORM_BYTES,
  UNBOUNDED_UNIFORM_STRIDE,
  type UnboundedPipelines,
} from './unbounded-pipelines.js';
import type {
  ResidentFlatPageGpu,
  ResidentInstancedGroupGpu,
  ResidentUnboundedTile,
  SharedPrototypeGpu,
  UnboundedHlodBoxRecord,
  UnboundedPrototypePayload,
  UnboundedTilePayload,
} from './unbounded-tile-types.js';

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
  private readonly device: GPUDevice; private readonly tilePool: UnboundedGpuPagePool;
  private readonly protoPool: UnboundedGpuPagePool; private readonly hlodBoxes: UnboundedHlodBoxes;
  private readonly picker: UnboundedTilePicker; private readonly tiles = new Map<number, ResidentUnboundedTile>();
  private readonly prototypes = new Map<number, SharedPrototypeGpu>();
  private readonly protoHashToKey = new Map<string, number>(); private readonly repMapToProtoKey = new Map<number, number>();
  private readonly residentTileIdSet = new Set<number>();
  private pipelines: UnboundedPipelines | null = null; private uniformBuf: GPUBuffer | null = null;
  private uniformSlots = 0; private uniformEpoch = 0; private uniformOnlyBg: GPUBindGroup | null = null;
  private readonly scratch = new Float32Array(UNBOUNDED_UNIFORM_BYTES / 4);
  private readonly scratchU32 = new Uint32Array(this.scratch.buffer);
  private frameCounter = 0; private tileEpoch = 0; private evictions = 0;
  private lastVisibleTriangles = 0; private lastVisibleDraws = 0; private productTablesBytes = 0; private destroyed = false;
  private onCameraFrame: ((eye: readonly [number, number, number], fovY: number, vpH: number) => void) | null = null;

  constructor(device: GPUDevice, opts?: { tilePoolBytes?: number; protoPoolBytes?: number }) {
    this.device = device;
    const poolUsage = GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST;
    this.tilePool = new UnboundedGpuPagePool(device, opts?.tilePoolBytes ?? DEFAULT_TILE_POOL_BYTES, poolUsage, 'unbounded-tiles');
    this.protoPool = new UnboundedGpuPagePool(device, opts?.protoPoolBytes ?? DEFAULT_PROTO_POOL_BYTES, poolUsage, 'unbounded-protos');
    this.hlodBoxes = new UnboundedHlodBoxes(device);
    this.picker = new UnboundedTilePicker(device);
    device.addEventListener?.('uncapturederror', (ev) => {
      console.error('[unbounded][WebGPU]', (ev as GPUUncapturedErrorEvent).error?.message ?? String(ev));
    });
  }

  setOnCameraFrame(cb: ((eye: readonly [number, number, number], fovY: number, vpH: number) => void) | null): void { this.onCameraFrame = cb; }
  hasTile(tileId: number): boolean { return this.tiles.has(tileId); }
  getTileBounds(tileId: number): { min: readonly [number, number, number]; max: readonly [number, number, number] } | null {
    const t = this.tiles.get(tileId);
    return t ? { min: t.boundsMin, max: t.boundsMax } : null;
  }
  hasRepMapPrototype(repMapId: number): boolean { return this.repMapToProtoKey.has(repMapId); }
  canAcceptUpload(byteLength: number): boolean { return this.tilePool.canAcceptUpload(byteLength); }
  setHlodBoxes(boxes: UnboundedHlodBoxRecord[], originYup: readonly [number, number, number]): void { if (!this.destroyed) this.hlodBoxes.setBoxes(boxes, originYup); }

  registerPrototype(payload: UnboundedPrototypePayload): number | null {
    if (this.destroyed) return null;
    const hashKey = `${payload.hashLo >>> 0}:${payload.hashHi >>> 0}:${payload.indices.length}`;
    const existing = this.protoHashToKey.get(hashKey);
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
    const protoKey = payload.repMapId;
    this.prototypes.set(protoKey, {
      protoKey, vb, ib, indexCount: payload.indices.length, triangles: Math.floor(payload.indices.length / 3),
    });
    this.protoHashToKey.set(hashKey, protoKey);
    this.repMapToProtoKey.set(payload.repMapId, protoKey);
    return protoKey;
  }

  uploadTile(payload: UnboundedTilePayload): boolean {
    if (this.destroyed) return false;
    for (const p of payload.prototypes) this.registerPrototype(p);
    if (this.tiles.has(payload.tileId)) this.evictTile(payload.tileId);

    const claimed: GpuPageSlice[] = [];
    const allocWithEvict = (bytes: number): GpuPageSlice | null => {
      let slice = this.tilePool.allocate(bytes);
      while (!slice && this.evictLruTile(payload.tileId)) slice = this.tilePool.allocate(bytes);
      if (slice) claimed.push(slice);
      return slice;
    };
    const rollback = (prodBuf: GPUBuffer | null) => {
      for (const s of claimed) this.tilePool.release(s);
      if (prodBuf) { this.productTablesBytes = Math.max(0, this.productTablesBytes - prodBuf.size); prodBuf.destroy(); }
    };
    const uploadPages = (pages: typeof payload.opaquePages): ResidentFlatPageGpu[] | null => {
      const out: ResidentFlatPageGpu[] = [];
      for (const pg of pages) {
        if (pg.vertices.byteLength === 0 || pg.indices.length === 0) continue;
        const vb = allocWithEvict(pg.vertices.byteLength);
        const idxBytes = new Uint8Array(pg.indices.buffer, pg.indices.byteOffset, pg.indices.byteLength);
        const ib = vb ? allocWithEvict(idxBytes.byteLength) : null;
        if (!vb || !ib) return null;
        this.tilePool.upload(vb, pg.vertices);
        this.tilePool.upload(ib, idxBytes);
        out.push({ vb, ib, indexCount: pg.indices.length });
      }
      return out;
    };

    const opaquePages = uploadPages(payload.opaquePages);
    const transparentPages = opaquePages ? uploadPages(payload.transparentPages) : null;
    if (!opaquePages || !transparentPages) { rollback(null); return false; }

    let productBuffer: GPUBuffer | null = null;
    if (payload.productIds.length > 0) {
      const prodTable = new Uint32Array(payload.productIds.length * 2);
      for (let i = 0; i < payload.productIds.length; i++) {
        prodTable[i * 2] = payload.productIds[i]! >>> 0;
        prodTable[i * 2 + 1] = payload.productColors[i]! >>> 0;
      }
      productBuffer = this.device.createBuffer({
        label: `unbounded-prod-${payload.tileId}`,
        size: Math.max(16, prodTable.byteLength),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.device.queue.writeBuffer(productBuffer, 0, prodTable);
      this.productTablesBytes += productBuffer.size;
    }

    const instancedGroups: ResidentInstancedGroupGpu[] = [];
    let instTriangles = 0;
    for (const grp of payload.instancedGroups) {
      if (grp.instances.byteLength < UNBOUNDED_INSTANCE_STRIDE) continue;
      const protoKey = this.repMapToProtoKey.get(grp.repMapId) ?? grp.protoKey;
      const proto = this.prototypes.get(protoKey);
      if (!proto) continue;
      const ibSlice = allocWithEvict(grp.instances.byteLength);
      if (!ibSlice) { rollback(productBuffer); return false; }
      this.tilePool.upload(ibSlice, grp.instances);
      const count = Math.floor(grp.instances.byteLength / UNBOUNDED_INSTANCE_STRIDE);
      instancedGroups.push({ protoKey, ibSlice, instanceCount: count });
      instTriangles += count * proto.triangles;
    }

    let gpuBytes = productBuffer?.size ?? 0;
    for (const s of claimed) gpuBytes += s.byteLength;
    this.tiles.set(payload.tileId, {
      tileId: payload.tileId, originYup: payload.originYup, boundsMin: payload.boundsMin, boundsMax: payload.boundsMax,
      opaquePages, transparentPages, productBuffer, productCount: payload.productIds.length, instancedGroups,
      flatTriangles: payload.flatTriangles, instanceCount: payload.instanceCount,
      totalTriangles: payload.flatTriangles + instTriangles, gpuBytes, lastUsedFrame: this.frameCounter,
    });
    this.residentTileIdSet.add(payload.tileId);
    this.hlodBoxes.markDirty();
    this.tileEpoch++;
    return true;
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
    for (const g of tile.instancedGroups) this.tilePool.release(g.ibSlice);
    if (tile.productBuffer) {
      this.productTablesBytes = Math.max(0, this.productTablesBytes - tile.productBuffer.size);
      tile.productBuffer.destroy();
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
    let total = this.hlodBoxes.drawnBoxes * 12;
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
    if (this.destroyed) return { drawCalls: 0, triangles: 0 };
    this.frameCounter++;
    const eye = input.frame.getCameraWorld();
    this.onCameraFrame?.(eye, input.fovYRadians, input.height);

    const hlodDrawn = this.hlodBoxes.sync(this.residentTileIdSet);
    if (this.tiles.size === 0 && hlodDrawn === 0) {
      this.lastVisibleDraws = 0; this.lastVisibleTriangles = 0; return { drawCalls: 0, triangles: 0 };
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

    let drawCalls = 0, triangles = 0, hlodValid = false;
    if (hlodDrawn > 0) {
      this.scratch.fill(0); this.scratch.set(vp, 0);
      if (tryPackRteDrawableDelta(this.hlodBoxes.origin, eye, this.scratch, 16)) {
        this.device.queue.writeBuffer(uBuf, 0, this.scratch);
        hlodValid = true;
      }
    }
    const drawableTiles: Array<{ tile: ResidentUnboundedTile; slot: number }> = [];
    for (const tile of this.tiles.values()) {
      this.scratch.fill(0); this.scratch.set(vp, 0);
      if (!tryPackRteDrawableDelta(tile.originYup, eye, this.scratch, 16)) continue;
      this.scratchU32[25] = sel;
      const slot = drawableTiles.length + 1;
      this.device.queue.writeBuffer(uBuf, slot * UNBOUNDED_UNIFORM_STRIDE, this.scratch);
      tile.lastUsedFrame = this.frameCounter;
      drawableTiles.push({ tile, slot });
    }

    const pass = input.encoder.beginRenderPass({
      label: 'unbounded-tile-pass',
      colorAttachments: [{
        view: input.colorView, ...(input.resolveTarget ? { resolveTarget: input.resolveTarget } : {}),
        loadOp: 'load', storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: input.depthView, depthLoadOp: 'load', depthStoreOp: 'store',
        ...(input.depthFormat.includes('stencil') ? { stencilLoadOp: 'load', stencilStoreOp: 'store' } : {}),
      },
    });

    if (hlodValid && this.uniformOnlyBg) {
      pass.setPipeline(pipes.hlod);
      pass.setBindGroup(0, this.uniformOnlyBg, [0]);
      triangles += this.hlodBoxes.encode(pass);
      drawCalls++;
    }
    pass.setPipeline(pipes.flatOpaque);
    for (const { tile, slot } of drawableTiles) {
      if (!tile.productBuffer || tile.opaquePages.length === 0) continue;
      pass.setBindGroup(0, this.getTileFlatBg(tile, uBuf, pipes.flatLayout), [slot * UNBOUNDED_UNIFORM_STRIDE]);
      for (const p of tile.opaquePages) {
        pass.setVertexBuffer(0, p.vb.buffer, p.vb.byteOffset, p.vb.byteLength);
        pass.setIndexBuffer(p.ib.buffer, 'uint16', p.ib.byteOffset, p.ib.byteLength);
        pass.drawIndexed(p.indexCount);
        drawCalls++; triangles += Math.floor(p.indexCount / 3);
      }
    }
    if (this.uniformOnlyBg) {
      pass.setPipeline(pipes.instanced);
      for (const { tile, slot } of drawableTiles) {
        if (tile.instancedGroups.length === 0) continue;
        pass.setBindGroup(0, this.uniformOnlyBg, [slot * UNBOUNDED_UNIFORM_STRIDE]);
        for (const grp of tile.instancedGroups) {
          const proto = this.prototypes.get(grp.protoKey);
          if (!proto) continue;
          pass.setVertexBuffer(0, proto.vb.buffer, proto.vb.byteOffset, proto.vb.byteLength);
          pass.setVertexBuffer(1, grp.ibSlice.buffer, grp.ibSlice.byteOffset, grp.ibSlice.byteLength);
          pass.setIndexBuffer(proto.ib.buffer, 'uint32', proto.ib.byteOffset, proto.ib.byteLength);
          pass.drawIndexed(proto.indexCount, grp.instanceCount);
          drawCalls++; triangles += proto.triangles * grp.instanceCount;
        }
      }
    }
    pass.setPipeline(pipes.flatTransparent);
    for (const { tile, slot } of drawableTiles) {
      if (!tile.productBuffer || tile.transparentPages.length === 0) continue;
      pass.setBindGroup(0, this.getTileFlatBg(tile, uBuf, pipes.flatLayout), [slot * UNBOUNDED_UNIFORM_STRIDE]);
      for (const p of tile.transparentPages) {
        pass.setVertexBuffer(0, p.vb.buffer, p.vb.byteOffset, p.vb.byteLength);
        pass.setIndexBuffer(p.ib.buffer, 'uint16', p.ib.byteOffset, p.ib.byteLength);
        pass.drawIndexed(p.indexCount);
        drawCalls++; triangles += Math.floor(p.indexCount / 3);
      }
    }
    pass.end();
    this.lastVisibleDraws = drawCalls; this.lastVisibleTriangles = triangles;
    return { drawCalls, triangles };
  }

  async pick(input: ExternalTilePickInput): Promise<PickResult | null> {
    if (this.destroyed) return null;
    this.hlodBoxes.sync(this.residentTileIdSet);
    if (this.tiles.size === 0 && this.hlodBoxes.drawnBoxes === 0) return null;
    return this.picker.pick(
      input.x, input.y, input.width, input.height, input.snapshot,
      [...this.tiles.values()], this.prototypes, this.hlodBoxes, () => this.tileEpoch,
    );
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const tile of this.tiles.values()) tile.productBuffer?.destroy();
    this.tiles.clear(); this.residentTileIdSet.clear();
    this.prototypes.clear(); this.protoHashToKey.clear(); this.repMapToProtoKey.clear();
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
