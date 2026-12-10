/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Atomic two-phase tile geometry/instance/product-buffer upload and O(tile)
 * visibility buffer patching helpers for `UnboundedTileLayer`.
 */

import {
  computeEntityVisFlags,
  type VisibilityFilterState,
} from './unbounded-clip.js';
import { pageRoundedBytes, type GpuPageSlice, type UnboundedGpuPagePool } from './unbounded-gpu-pool.js';
import {
  UNBOUNDED_INSTANCE_STRIDE,
  UNBOUNDED_PRODUCT_ENTRY_BYTES,
} from './unbounded-pipelines.js';
import type { UnboundedPrototypeRegistry } from './unbounded-proto-registry.js';
import type {
  ResidentFlatPageGpu,
  ResidentInstancedGroupGpu,
  ResidentUnboundedTile,
  SharedPrototypeGpu,
  UnboundedTilePayload,
} from './unbounded-tile-types.js';

export type { VisibilityFilterState };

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
    out[base + 2] = computeEntityVisFlags(id, vis.hiddenIds, vis.isolatedIds, vis.selectedIds, vis.sectionExcludedIds);
  }
  return out;
}

export function buildInstanceFlags(
  ids: Uint32Array,
  vis: VisibilityFilterState,
): Uint32Array {
  const out = new Uint32Array(ids.length);
  for (let i = 0; i < ids.length; i++) {
    out[i] = computeEntityVisFlags(ids[i]! >>> 0, vis.hiddenIds, vis.isolatedIds, vis.selectedIds, vis.sectionExcludedIds);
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
  protos: UnboundedPrototypeRegistry;
  vis: VisibilityFilterState;
  visibilityVersion: number;
  frameCounter: number;
  currentProductBytes: number;
  productBudgetBytes: number;
  requestEviction: (neededPoolBytes: number, neededProductBytes: number, protectTileId: number) => void;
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

  // Phase 0: Check product storage residency budget (live + retiring) BEFORE reserving pool pages.
  const neededProdBytes = payload.productIds.length > 0
    ? Math.max(UNBOUNDED_PRODUCT_ENTRY_BYTES, payload.productIds.length * UNBOUNDED_PRODUCT_ENTRY_BYTES)
    : 0;
  if (neededProdBytes > 0 && ctx.currentProductBytes + neededProdBytes > ctx.productBudgetBytes) {
    ctx.requestEviction(0, neededProdBytes, payload.tileId);
    return null;
  }

  // Phase 1a: Resolve all required instanced prototypes strictly (reject on unresolved prototype).
  interface ResolvedGroup { protoKey: number; proto: SharedPrototypeGpu; count: number; instances: Uint8Array }
  const resolvedGroups: ResolvedGroup[] = [];
  for (const grp of payload.instancedGroups) {
    if (grp.instances.byteLength < UNBOUNDED_INSTANCE_STRIDE) continue;
    let protoKey: number | undefined;
    if (grp.hashLo !== undefined && grp.hashHi !== undefined) {
      protoKey = ctx.protos.getKeyByHash(grp.hashLo, grp.hashHi);
    } else if (ctx.protos.map.has(grp.protoKey)) {
      protoKey = grp.protoKey;
    } else {
      protoKey = ctx.protos.getUniqueKeyByRepMap(grp.repMapId);
    }
    const proto = protoKey !== undefined ? ctx.protos.map.get(protoKey) : undefined;
    if (!proto || protoKey === undefined) return null;
    resolvedGroups.push({
      protoKey,
      proto,
      count: Math.floor(grp.instances.byteLength / UNBOUNDED_INSTANCE_STRIDE),
      instances: grp.instances,
    });
  }

  // Phase 1b: Reserve all GPU page slices atomically BEFORE any queue.writeBuffer or createBuffer.
  const claimed: GpuPageSlice[] = [];
  const alloc = (bytes: number): GpuPageSlice | null => {
    const slice = ctx.tilePool.allocate(bytes);
    if (slice) claimed.push(slice);
    return slice;
  };
  const estimatePoolBytes = (): number => {
    let total = 0;
    for (const pg of [...payload.opaquePages, ...payload.transparentPages]) {
      if (pg.vertices.byteLength > 0 && pg.indices.length > 0) {
        total += pageRoundedBytes(pg.vertices.byteLength) + pageRoundedBytes(pg.indices.byteLength);
      }
    }
    for (const grp of resolvedGroups) {
      total += pageRoundedBytes(grp.instances.byteLength) + pageRoundedBytes(grp.count * 4);
    }
    return total;
  };
  const rollbackUnused = () => {
    for (const s of claimed) ctx.tilePool.releaseUnused(s);
    const needed = estimatePoolBytes();
    if (needed > 0) ctx.requestEviction(needed, 0, payload.tileId);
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

  interface PlannedInstGroup extends ResolvedGroup { ibSlice: GpuPageSlice; instFlagsSlice: GpuPageSlice }
  const plannedInst: PlannedInstGroup[] = [];
  for (const grp of resolvedGroups) {
    const ibSlice = alloc(grp.instances.byteLength);
    const instFlagsSlice = ibSlice ? alloc(grp.count * 4) : null;
    if (!ibSlice || !instFlagsSlice) { rollbackUnused(); return null; }
    plannedInst.push({ ...grp, ibSlice, instFlagsSlice });
  }

  // Phase 2: All resources reserved — commit GPU writes & product storage buffer.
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
      size: neededProdBytes,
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
