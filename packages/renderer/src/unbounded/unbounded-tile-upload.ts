/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tile geometry/instance pool upload and O(tile) visibility buffer packing
 * helpers for `UnboundedTileLayer`.
 */

import type { ExternalTileEncodeInput } from '../external-tile-layer.js';
import { computeEntityVisFlags, UNBOUNDED_UNIFORM_STRIDE } from './unbounded-clip.js';
import { GPU_PAGE_BYTES, type GpuPageSlice, type UnboundedGpuPagePool } from './unbounded-gpu-pool.js';
import type { UnboundedHlodBoxes } from './unbounded-hlod-boxes.js';
import {
  UNBOUNDED_INSTANCE_STRIDE,
  UNBOUNDED_PRODUCT_ENTRY_BYTES,
  type UnboundedPipelines,
} from './unbounded-pipelines.js';
import type {
  ResidentFlatPageGpu,
  ResidentInstancedGroupGpu,
  ResidentUnboundedTile,
  SharedPrototypeGpu,
  UnboundedTilePayload,
} from './unbounded-tile-types.js';

export interface VisibilityFilterState {
  hiddenIds: ReadonlySet<number> | null;
  isolatedIds: ReadonlySet<number> | null;
  selectedIds: ReadonlySet<number> | null;
}

export function hashPairKey(hashLo: number, hashHi: number): string {
  return `${hashLo >>> 0}:${hashHi >>> 0}`;
}

export function buildProductTable(
  ids: Uint32Array,
  colors: Uint32Array,
  vis: VisibilityFilterState,
): Uint32Array {
  const out = new Uint32Array(ids.length * 4);
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]! >>> 0;
    const base = i * 4;
    out[base] = id;
    out[base + 1] = (colors[i] ?? 0xffffffff) >>> 0;
    out[base + 2] = computeEntityVisFlags(id, vis.hiddenIds, vis.isolatedIds, vis.selectedIds);
  }
  return out;
}

export function buildInstanceFlags(
  ids: Uint32Array,
  vis: VisibilityFilterState,
): Uint32Array {
  const out = new Uint32Array(ids.length);
  for (let i = 0; i < ids.length; i++) {
    out[i] = computeEntityVisFlags(ids[i]! >>> 0, vis.hiddenIds, vis.isolatedIds, vis.selectedIds);
  }
  return out;
}

export function patchTileVisibilityGpu(
  device: GPUDevice,
  tilePool: UnboundedGpuPagePool,
  tile: ResidentUnboundedTile,
  vis: VisibilityFilterState,
  version: number,
): void {
  if (tile.appliedVisVersion === version) return;
  if (tile.productBuffer && tile.productCount > 0) {
    const prodTable = buildProductTable(tile.productIds, tile.productColors, vis);
    device.queue.writeBuffer(tile.productBuffer, 0, prodTable);
  }
  for (const grp of tile.instancedGroups) {
    const flags = buildInstanceFlags(grp.expressIds, vis);
    tilePool.upload(grp.instFlagsSlice, new Uint8Array(flags.buffer, flags.byteOffset, flags.byteLength));
  }
  tile.appliedVisVersion = version;
}

export interface TileUploadContext {
  device: GPUDevice;
  tilePool: UnboundedGpuPagePool;
  prototypes: ReadonlyMap<number, SharedPrototypeGpu>;
  protoHashToKey: ReadonlyMap<string, number>;
  repMapToProtoKey: ReadonlyMap<number, number>;
  vis: VisibilityFilterState;
  visibilityVersion: number;
  frameCounter: number;
  requestEviction: (neededBytes: number, protectTileId: number) => void;
}

function pageRoundedBytes(byteLength: number): number {
  const aligned = Math.ceil(byteLength / 4) * 4;
  return Math.max(1, Math.ceil(aligned / GPU_PAGE_BYTES)) * GPU_PAGE_BYTES;
}

export function uploadTileToGpu(
  payload: UnboundedTilePayload,
  ctx: TileUploadContext,
): { tile: ResidentUnboundedTile; productBufferBytes: number } | null {
  if (payload.productIds.length !== payload.productColors.length) {
    throw new RangeError(
      `uploadTile: productIds (${payload.productIds.length}) and productColors (${payload.productColors.length}) length mismatch`,
    );
  }

  // Phase 1: Plan & reserve all GPU page slices atomically BEFORE any queue.writeBuffer or createBuffer.
  const claimed: GpuPageSlice[] = [];
  const alloc = (bytes: number): GpuPageSlice | null => {
    const slice = ctx.tilePool.allocate(bytes);
    if (slice) claimed.push(slice);
    return slice;
  };
  const estimateNeededBytes = (): number => {
    let total = 0;
    for (const pg of [...payload.opaquePages, ...payload.transparentPages]) {
      if (pg.vertices.byteLength > 0 && pg.indices.length > 0) {
        total += pageRoundedBytes(pg.vertices.byteLength) + pageRoundedBytes(pg.indices.byteLength);
      }
    }
    for (const grp of payload.instancedGroups) {
      if (grp.instances.byteLength >= UNBOUNDED_INSTANCE_STRIDE) {
        const count = Math.floor(grp.instances.byteLength / UNBOUNDED_INSTANCE_STRIDE);
        total += pageRoundedBytes(grp.instances.byteLength) + pageRoundedBytes(count * 4);
      }
    }
    return total;
  };
  const rollbackUnused = () => {
    for (const s of claimed) ctx.tilePool.releaseUnused(s);
    const needed = estimateNeededBytes();
    if (needed > 0) ctx.requestEviction(needed, payload.tileId);
  };

  interface PlannedFlatPage { vertices: Uint8Array; idxBytes: Uint8Array; indexCount: number; vb: GpuPageSlice; ib: GpuPageSlice }
  const planPages = (pages: typeof payload.opaquePages): PlannedFlatPage[] | null => {
    const out: PlannedFlatPage[] = [];
    for (const pg of pages) {
      if (pg.vertices.byteLength === 0 || pg.indices.length === 0) continue;
      const idxBytes = new Uint8Array(pg.indices.buffer, pg.indices.byteOffset, pg.indices.byteLength);
      const vb = alloc(pg.vertices.byteLength);
      const ib = vb ? alloc(idxBytes.byteLength) : null;
      if (!vb || !ib) return null;
      out.push({ vertices: pg.vertices, idxBytes, indexCount: pg.indices.length, vb, ib });
    }
    return out;
  };

  const plannedOpaque = planPages(payload.opaquePages);
  const plannedTransparent = plannedOpaque ? planPages(payload.transparentPages) : null;
  if (!plannedOpaque || !plannedTransparent) { rollbackUnused(); return null; }

  interface PlannedInstGroup {
    protoKey: number; proto: SharedPrototypeGpu; count: number; instances: Uint8Array;
    ibSlice: GpuPageSlice; instFlagsSlice: GpuPageSlice;
  }
  const plannedInst: PlannedInstGroup[] = [];
  for (const grp of payload.instancedGroups) {
    if (grp.instances.byteLength < UNBOUNDED_INSTANCE_STRIDE) continue;
    const protoKey = (grp.hashLo !== undefined && grp.hashHi !== undefined
      ? ctx.protoHashToKey.get(hashPairKey(grp.hashLo, grp.hashHi))
      : undefined) ?? ctx.repMapToProtoKey.get(grp.repMapId) ?? grp.protoKey;
    const proto = ctx.prototypes.get(protoKey);
    if (!proto) continue;
    const count = Math.floor(grp.instances.byteLength / UNBOUNDED_INSTANCE_STRIDE);
    const ibSlice = alloc(grp.instances.byteLength);
    const instFlagsSlice = ibSlice ? alloc(count * 4) : null;
    if (!ibSlice || !instFlagsSlice) { rollbackUnused(); return null; }
    plannedInst.push({ protoKey, proto, count, instances: grp.instances, ibSlice, instFlagsSlice });
  }

  // Phase 2: All slices reserved — commit GPU writes & product storage buffer.
  const commitPages = (planned: PlannedFlatPage[]): ResidentFlatPageGpu[] => planned.map((p) => {
    ctx.tilePool.upload(p.vb, p.vertices);
    ctx.tilePool.upload(p.ib, p.idxBytes);
    return { vb: p.vb, ib: p.ib, indexCount: p.indexCount };
  });
  const opaquePages = commitPages(plannedOpaque);
  const transparentPages = commitPages(plannedTransparent);

  const productIds = new Uint32Array(payload.productIds);
  const productColors = new Uint32Array(payload.productColors);
  let productBuffer: GPUBuffer | null = null;
  if (productIds.length > 0) {
    const prodTable = buildProductTable(productIds, productColors, ctx.vis);
    productBuffer = ctx.device.createBuffer({
      label: `unbounded-prod-${payload.tileId}`,
      size: Math.max(UNBOUNDED_PRODUCT_ENTRY_BYTES, prodTable.byteLength),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    ctx.device.queue.writeBuffer(productBuffer, 0, prodTable);
  }

  const instancedGroups: ResidentInstancedGroupGpu[] = [];
  let instTriangles = 0;
  for (const grp of plannedInst) {
    const expressIds = new Uint32Array(grp.count);
    const dv = new DataView(grp.instances.buffer, grp.instances.byteOffset, grp.instances.byteLength);
    for (let i = 0; i < grp.count; i++) expressIds[i] = dv.getUint32(i * UNBOUNDED_INSTANCE_STRIDE + 52, true);
    const flags = buildInstanceFlags(expressIds, ctx.vis);
    ctx.tilePool.upload(grp.ibSlice, grp.instances);
    ctx.tilePool.upload(grp.instFlagsSlice, new Uint8Array(flags.buffer, flags.byteOffset, flags.byteLength));
    instancedGroups.push({
      protoKey: grp.protoKey, ibSlice: grp.ibSlice, instFlagsSlice: grp.instFlagsSlice,
      expressIds, instanceCount: grp.count,
    });
    instTriangles += grp.count * grp.proto.triangles;
  }

  const productBufferBytes = productBuffer?.size ?? 0;
  let gpuBytes = productBufferBytes;
  for (const s of claimed) gpuBytes += s.byteLength;
  return {
    productBufferBytes,
    tile: {
      tileId: payload.tileId,
      originYup: payload.originYup,
      boundsMin: payload.boundsMin,
      boundsMax: payload.boundsMax,
      opaquePages,
      transparentPages,
      productBuffer,
      productIds,
      productColors,
      productCount: productIds.length,
      instancedGroups,
      flatTriangles: payload.flatTriangles,
      instanceCount: payload.instanceCount,
      totalTriangles: payload.flatTriangles + instTriangles,
      gpuBytes,
      lastUsedFrame: ctx.frameCounter,
      appliedVisVersion: ctx.visibilityVersion,
    },
  };
}

export function recordUnboundedPassDraws(
  pass: GPURenderPassEncoder,
  pipes: UnboundedPipelines,
  drawableTiles: readonly Array<{ tile: ResidentUnboundedTile; slot: number }>[number][],
  prototypes: ReadonlyMap<number, SharedPrototypeGpu>,
  hlodBoxes: UnboundedHlodBoxes,
  hlodValid: boolean,
  uniformOnlyBg: GPUBindGroup | null,
  getTileFlatBg: (tile: ResidentUnboundedTile) => GPUBindGroup,
): { drawCalls: number; triangles: number } {
  let drawCalls = 0;
  let triangles = 0;
  if (hlodValid && uniformOnlyBg) {
    pass.setPipeline(pipes.hlod);
    pass.setBindGroup(0, uniformOnlyBg, [0]);
    triangles += hlodBoxes.encode(pass);
    drawCalls++;
  }
  pass.setPipeline(pipes.flatOpaque);
  for (const { tile, slot } of drawableTiles) {
    if (!tile.productBuffer || tile.opaquePages.length === 0) continue;
    pass.setBindGroup(0, getTileFlatBg(tile), [slot * UNBOUNDED_UNIFORM_STRIDE]);
    for (const p of tile.opaquePages) {
      pass.setVertexBuffer(0, p.vb.buffer, p.vb.byteOffset, p.vb.byteLength);
      pass.setIndexBuffer(p.ib.buffer, 'uint16', p.ib.byteOffset, p.ib.byteLength);
      pass.drawIndexed(p.indexCount);
      drawCalls++;
      triangles += Math.floor(p.indexCount / 3);
    }
  }
  if (uniformOnlyBg) {
    pass.setPipeline(pipes.instanced);
    for (const { tile, slot } of drawableTiles) {
      if (tile.instancedGroups.length === 0) continue;
      pass.setBindGroup(0, uniformOnlyBg, [slot * UNBOUNDED_UNIFORM_STRIDE]);
      for (const grp of tile.instancedGroups) {
        const proto = prototypes.get(grp.protoKey);
        if (!proto) continue;
        pass.setVertexBuffer(0, proto.vb.buffer, proto.vb.byteOffset, proto.vb.byteLength);
        pass.setVertexBuffer(1, grp.ibSlice.buffer, grp.ibSlice.byteOffset, grp.ibSlice.byteLength);
        pass.setVertexBuffer(2, grp.instFlagsSlice.buffer, grp.instFlagsSlice.byteOffset, grp.instFlagsSlice.byteLength);
        pass.setIndexBuffer(proto.ib.buffer, 'uint32', proto.ib.byteOffset, proto.ib.byteLength);
        pass.drawIndexed(proto.indexCount, grp.instanceCount);
        drawCalls++;
        triangles += proto.triangles * grp.instanceCount;
      }
    }
  }
  pass.setPipeline(pipes.flatTransparent);
  for (const { tile, slot } of drawableTiles) {
    if (!tile.productBuffer || tile.transparentPages.length === 0) continue;
    pass.setBindGroup(0, getTileFlatBg(tile), [slot * UNBOUNDED_UNIFORM_STRIDE]);
    for (const p of tile.transparentPages) {
      pass.setVertexBuffer(0, p.vb.buffer, p.vb.byteOffset, p.vb.byteLength);
      pass.setIndexBuffer(p.ib.buffer, 'uint16', p.ib.byteOffset, p.ib.byteLength);
      pass.drawIndexed(p.indexCount);
      drawCalls++;
      triangles += Math.floor(p.indexCount / 3);
    }
  }
  return { drawCalls, triangles };
}

export function beginUnboundedRenderPass(input: ExternalTileEncodeInput): GPURenderPassEncoder {
  return input.encoder.beginRenderPass({
    label: 'unbounded-tile-pass',
    colorAttachments: [{
      view: input.colorView,
      ...(input.resolveTarget ? { resolveTarget: input.resolveTarget } : {}),
      loadOp: 'load',
      storeOp: input.resolveTarget ? 'discard' : 'store',
    }],
    depthStencilAttachment: {
      view: input.depthView,
      depthLoadOp: 'load',
      depthStoreOp: 'store',
      ...(input.depthFormat.includes('stencil') ? { stencilLoadOp: 'load', stencilStoreOp: 'store' } : {}),
    },
  });
}
