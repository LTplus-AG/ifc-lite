/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Atomic two-phase tile geometry/instance/product-buffer upload, WebGPU error-scope
 * verification, resource release, and O(tile) visibility patching for `UnboundedTileLayer`.
 */

import { type VisibilityFilterState } from './unbounded-clip.js';
import { GPU_PAGE_BYTES, pageRoundedBytes, type GpuPageSlice, type UnboundedGpuPagePool } from './unbounded-gpu-pool.js';
import { expandBoundsForInstancedGroup } from './unbounded-hlod-projection.js';
import {
  UNBOUNDED_INSTANCE_STRIDE,
  UNBOUNDED_PRODUCT_ENTRY_BYTES,
} from './unbounded-pipelines.js';
import { hashPairKey, type UnboundedPrototypeRegistry } from './unbounded-proto-registry.js';
import { buildInstanceFlags, buildProductTable } from './unbounded-tile-residency.js';
import type { TileNeed } from './unbounded-tile-room.js';
import type {
  ResidentFlatPageGpu,
  ResidentInstancedGroupGpu,
  ResidentUnboundedTile,
  UnboundedInstancedGroupPayload,
  UnboundedTilePayload,
} from './unbounded-tile-types.js';

export interface TileUploadContext {
  device: GPUDevice;
  tilePool: UnboundedGpuPagePool;
  protos: UnboundedPrototypeRegistry;
  vis: VisibilityFilterState;
  visibilityVersion: number;
  frameCounter: number;
  currentProductBytes: number;
  productBudgetBytes: number;
  defaultModelIndex: number;
  validateFederatedIds?: (modelIndex: number, activeGroups: ReadonlyArray<{ bytes: Uint8Array; count: number }>) => void;
  /** Makes room for the whole tile before anything is allocated. `false` when the upload can't go on now. */
  makeRoom?: (need: TileNeed) => boolean;
  requestEviction: (neededPoolBytes: number, neededProductBytes: number, protectTileId: number) => void;
}

export interface UploadedTileResult {
  tile: ResidentUnboundedTile;
  productBufferBytes: number;
  /** Non-null when WebGPU error scopes are verifying the newly allocated product buffer asynchronously. */
  productBufferVerify: Promise<boolean> | null;
}

type PreflightGroupTarget =
  | { kind: 'existing'; key: number }
  | { kind: 'incomingHash'; hashLo: number; hashHi: number };

interface PreflightProtoResolution {
  pinnedExisting: number[];
  groupTargets: PreflightGroupTarget[];
}

/**
 * Pre-validate that every active instance group resolves deterministically against
 * resident or incoming prototypes, returning BOTH pinned resident keys AND the exact
 * resolved identity for each active group so Phase 2 never re-runs raw-key fallback
 * after `commitPlannedBatch` allocates new prototype keys.
 */
interface ActiveInstancedGroup {
  grp: UnboundedInstancedGroupPayload;
  bytes: Uint8Array;
  count: number;
  transparent: boolean;
}

/** Split an instance group into opaque (alpha == 255) and translucent (alpha < 255) buckets without copying homogeneous groups. */
function partitionInstanceGroup(grp: UnboundedInstancedGroupPayload, count: number): ActiveInstancedGroup[] {
  const dv = new DataView(grp.instances.buffer, grp.instances.byteOffset, grp.instances.byteLength);
  let transCount = 0;
  for (let i = 0; i < count; i++) {
    if ((dv.getUint32(i * UNBOUNDED_INSTANCE_STRIDE + 48, true) >>> 24) < 255) transCount++;
  }
  if (transCount === 0) return [{ grp, bytes: grp.instances, count, transparent: false }];
  if (transCount === count) return [{ grp, bytes: grp.instances, count, transparent: true }];
  const opaqueBytes = new Uint8Array((count - transCount) * UNBOUNDED_INSTANCE_STRIDE);
  const transBytes = new Uint8Array(transCount * UNBOUNDED_INSTANCE_STRIDE);
  let opOff = 0, trOff = 0;
  for (let i = 0; i < count; i++) {
    const srcOff = i * UNBOUNDED_INSTANCE_STRIDE;
    const rec = grp.instances.subarray(srcOff, srcOff + UNBOUNDED_INSTANCE_STRIDE);
    if ((dv.getUint32(srcOff + 48, true) >>> 24) < 255) { transBytes.set(rec, trOff); trOff += UNBOUNDED_INSTANCE_STRIDE; }
    else { opaqueBytes.set(rec, opOff); opOff += UNBOUNDED_INSTANCE_STRIDE; }
  }
  return [
    { grp, bytes: opaqueBytes, count: count - transCount, transparent: false },
    { grp, bytes: transBytes, count: transCount, transparent: true },
  ];
}

function resolvePreflightProtos(
  payload: UnboundedTilePayload,
  activeGroups: ReadonlyArray<ActiveInstancedGroup>,
  protos: UnboundedPrototypeRegistry,
): PreflightProtoResolution | null {
  const incomingByHash = new Map<string, { hashLo: number; hashHi: number }>();
  const incomingRepHash = new Map<number, { hashLo: number; hashHi: number } | null>();
  for (const p of payload.prototypes) {
    if (p.vertices.byteLength === 0 || p.indices.length === 0) return null;
    const hk = hashPairKey(p.hashLo, p.hashHi);
    const pair = { hashLo: p.hashLo >>> 0, hashHi: p.hashHi >>> 0 };
    incomingByHash.set(hk, pair);
    const prev = incomingRepHash.get(p.repMapId);
    if (prev === undefined) incomingRepHash.set(p.repMapId, pair);
    else if (prev !== null && hashPairKey(prev.hashLo, prev.hashHi) !== hk) incomingRepHash.set(p.repMapId, null);
  }
  const pinnedExisting = new Set<number>();
  const groupTargets: PreflightGroupTarget[] = [];
  for (const { grp } of activeGroups) {
    if (grp.hashLo !== undefined && grp.hashHi !== undefined) {
      const existing = protos.getKeyByHash(grp.hashLo, grp.hashHi);
      if (existing !== undefined) {
        pinnedExisting.add(existing);
        groupTargets.push({ kind: 'existing', key: existing });
      } else {
        const inc = incomingByHash.get(hashPairKey(grp.hashLo, grp.hashHi));
        if (!inc) return null;
        groupTargets.push({ kind: 'incomingHash', hashLo: inc.hashLo, hashHi: inc.hashHi });
      }
    } else if (protos.map.has(grp.protoKey)) {
      pinnedExisting.add(grp.protoKey);
      groupTargets.push({ kind: 'existing', key: grp.protoKey });
    } else {
      const existingKey = protos.getUniqueKeyByRepMap(grp.repMapId);
      const existingAmbiguous = protos.hasRepMap(grp.repMapId) && existingKey === undefined;
      if (existingAmbiguous) return null;
      const inc = incomingRepHash.get(grp.repMapId);
      if (inc === null) return null;
      if (existingKey !== undefined && inc !== undefined) {
        const ep = protos.map.get(existingKey);
        if (!ep || hashPairKey(ep.hashLo, ep.hashHi) !== hashPairKey(inc.hashLo, inc.hashHi)) return null;
        pinnedExisting.add(existingKey);
        groupTargets.push({ kind: 'existing', key: existingKey });
      } else if (existingKey !== undefined) {
        pinnedExisting.add(existingKey);
        groupTargets.push({ kind: 'existing', key: existingKey });
      } else if (inc !== undefined) {
        groupTargets.push({ kind: 'incomingHash', hashLo: inc.hashLo, hashHi: inc.hashHi });
      } else {
        return null;
      }
    }
  }
  return { pinnedExisting: Array.from(pinnedExisting), groupTargets };
}

/** The pages of each buffer the tile takes from the pool for tiles, in the order in which they are allocated. `null` when one is longer than a slab. */
function tilePoolSlices(
  payload: UnboundedTilePayload,
  activeGroups: ReadonlyArray<ActiveInstancedGroup>,
  slabCapBytes: number,
): number[] | null {
  const slices: number[] = [];
  for (const pg of [...payload.opaquePages, ...payload.transparentPages]) {
    if (pg.vertices.byteLength === 0) continue;
    const vb = pageRoundedBytes(pg.vertices.byteLength);
    const ib = pageRoundedBytes(pg.indices.byteLength);
    if (vb > slabCapBytes || ib > slabCapBytes) return null;
    slices.push(vb / GPU_PAGE_BYTES, ib / GPU_PAGE_BYTES);
  }
  for (const { bytes, count } of activeGroups) {
    const ib = pageRoundedBytes(bytes.byteLength);
    const fl = pageRoundedBytes(count * 4);
    if (ib > slabCapBytes || fl > slabCapBytes) return null;
    slices.push(ib / GPU_PAGE_BYTES, fl / GPU_PAGE_BYTES);
  }
  return slices;
}

function createVerifiedProductBuffer(
  device: GPUDevice,
  tileId: number,
  neededProdBytes: number,
  prodTable: Uint32Array<ArrayBuffer>,
): { buffer: GPUBuffer; verify: Promise<boolean> | null } | null {
  const hasScopes = typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function';
  if (hasScopes) {
    device.pushErrorScope('out-of-memory');
    device.pushErrorScope('validation');
  }
  let buffer: GPUBuffer | null = null;
  let threw = false;
  try {
    buffer = device.createBuffer({
      label: `unbounded-prod-${tileId}`,
      size: neededProdBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(buffer, 0, prodTable);
  } catch {
    threw = true;
    buffer?.destroy();
    buffer = null;
  }
  if (!hasScopes) return buffer ? { buffer, verify: null } : null;
  const valErrP = device.popErrorScope().catch(() => ({ message: 'validation scope failed' }));
  const oomErrP = device.popErrorScope().catch(() => ({ message: 'oom scope failed' }));
  if (threw || !buffer) {
    void Promise.all([valErrP, oomErrP]);
    return null;
  }
  const verify = Promise.all([valErrP, oomErrP]).then(([valErr, oomErr]) => valErr === null && oomErr === null);
  return { buffer, verify };
}

export function uploadTileToGpu(
  payload: UnboundedTilePayload,
  ctx: TileUploadContext,
): UploadedTileResult | null {
  if (payload.productIds.length !== payload.productColors.length) {
    throw new RangeError(
      `uploadTile: productIds (${payload.productIds.length}) and productColors (${payload.productColors.length}) length mismatch`,
    );
  }

  // Phase 0a: Structural validation BEFORE any budget check or GPU allocation.
  for (const pg of [...payload.opaquePages, ...payload.transparentPages]) {
    if ((pg.vertices.byteLength === 0) !== (pg.indices.length === 0)) return null;
  }
  const activeGroups: ActiveInstancedGroup[] = [];
  for (const grp of payload.instancedGroups) {
    if (grp.instances.byteLength === 0) continue;
    if (grp.instances.byteLength % UNBOUNDED_INSTANCE_STRIDE !== 0) return null;
    const count = grp.instances.byteLength / UNBOUNDED_INSTANCE_STRIDE;
    for (const part of partitionInstanceGroup(grp, count)) activeGroups.push(part);
  }
  const tileModelIndex = (payload.modelIndex ?? ctx.defaultModelIndex) >>> 0;
  ctx.validateFederatedIds?.(tileModelIndex, activeGroups);

  // Phase 0b: Impossible-size rejection (no eviction) + residency budget check.
  const neededProdBytes = payload.productIds.length * UNBOUNDED_PRODUCT_ENTRY_BYTES;
  if (neededProdBytes > ctx.productBudgetBytes) return null;
  const tileSlices = tilePoolSlices(payload, activeGroups, ctx.tilePool.slabCapBytes);
  if (!tileSlices) return null;
  const neededPoolBytes = tileSlices.reduce((sum, pages) => sum + pages, 0) * GPU_PAGE_BYTES;
  if (neededPoolBytes > ctx.tilePool.budgetBytes) return null;

  // Phase 0c: Resolve exact prototype identities for every active instance group BEFORE evicting or committing.
  const preflight = resolvePreflightProtos(payload, activeGroups, ctx.protos);
  if (!preflight) return null;
  if (ctx.makeRoom && !ctx.makeRoom({
    tileId: payload.tileId, tileSlices, productBytes: neededProdBytes,
    shapes: payload.prototypes, residentShapes: preflight.pinnedExisting, byHash: activeGroups.every(({ grp }) => grp.hashLo !== undefined && grp.hashHi !== undefined),
  })) return null;
  if (neededProdBytes > 0 && ctx.currentProductBytes + neededProdBytes > ctx.productBudgetBytes) {
    ctx.requestEviction(0, neededProdBytes, payload.tileId);
    return null;
  }

  // Phase 1a: Reserve ALL tile GPU page slices atomically BEFORE any prototype registration or GPU writes.
  const claimed: GpuPageSlice[] = [];
  const alloc = (bytes: number): GpuPageSlice | null => {
    const slice = ctx.tilePool.allocate(bytes);
    if (slice) claimed.push(slice);
    return slice;
  };
  const rollbackUnused = (requestTileEviction: boolean) => {
    for (const s of claimed) ctx.tilePool.releaseUnused(s);
    if (requestTileEviction && neededPoolBytes > 0) ctx.requestEviction(neededPoolBytes, 0, payload.tileId);
  };

  interface PlannedFlatPage { vertices: Uint8Array; idxBytes: Uint8Array; indexCount: number; vb: GpuPageSlice; ib: GpuPageSlice }
  const planPages = (pages: typeof payload.opaquePages): PlannedFlatPage[] | null => {
    const out: PlannedFlatPage[] = [];
    for (const pg of pages) {
      if (pg.vertices.byteLength === 0) continue;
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
  if (!plannedOpaque || !plannedTransparent) { rollbackUnused(true); return null; }

  interface PlannedInstGroup {
    grp: UnboundedInstancedGroupPayload;
    bytes: Uint8Array;
    transparent: boolean;
    target: PreflightGroupTarget;
    count: number;
    ibSlice: GpuPageSlice;
    instFlagsSlice: GpuPageSlice;
  }
  const plannedInst: PlannedInstGroup[] = [];
  for (let i = 0; i < activeGroups.length; i++) {
    const { grp, bytes, count, transparent } = activeGroups[i]!;
    const ibSlice = alloc(bytes.byteLength);
    const instFlagsSlice = ibSlice ? alloc(count * 4) : null;
    if (!ibSlice || !instFlagsSlice) { rollbackUnused(true); return null; }
    plannedInst.push({ grp, bytes, transparent, target: preflight.groupTargets[i]!, count, ibSlice, instFlagsSlice });
  }

  // Phase 1b: Pin referenced resident prototypes, then reserve protoPool slices.
  for (const ek of preflight.pinnedExisting) ctx.protos.addRef(ek);
  let pinnedProtoKeys: number[] = [];
  try {
    const plannedProtos = ctx.protos.planRegisterBatch(payload.prototypes);
    if (!plannedProtos) { rollbackUnused(false); return null; }

    // Allocate & initialize productBuffer BEFORE writing tile slices so synchronous createBuffer failure rolls back cleanly.
    const productIds = new Uint32Array(payload.productIds);
    const productColors = new Uint32Array(payload.productColors);
    let productBuffer: GPUBuffer | null = null;
    let productBufferVerify: Promise<boolean> | null = null;
    if (productIds.length > 0) {
      const prodTable = buildProductTable(productIds, productColors, ctx.vis) as Uint32Array<ArrayBuffer>;
      const created = createVerifiedProductBuffer(ctx.device, payload.tileId, neededProdBytes, prodTable);
      if (!created) {
        for (const p of plannedProtos) {
          if (p.vb) ctx.protos.releaseUnusedSlice(p.vb);
          if (p.ib) ctx.protos.releaseUnusedSlice(p.ib);
        }
        rollbackUnused(false);
        return null;
      }
      productBuffer = created.buffer;
      productBufferVerify = created.verify;
    }

    // Phase 2: Commit prototypes, GPU writes, and bound instance groups.
    pinnedProtoKeys = ctx.protos.commitPlannedBatch(plannedProtos);
    const commitPages = (planned: PlannedFlatPage[]): ResidentFlatPageGpu[] => planned.map((p) => {
      ctx.tilePool.upload(p.vb, p.vertices);
      ctx.tilePool.upload(p.ib, p.idxBytes);
      return { vb: p.vb, ib: p.ib, indexCount: p.indexCount };
    });
    const opaquePages = commitPages(plannedOpaque);
    const transparentPages = commitPages(plannedTransparent);

    const instancedGroups: ResidentInstancedGroupGpu[] = [];
    const tileMin: [number, number, number] = [payload.boundsMin[0], payload.boundsMin[1], payload.boundsMin[2]];
    const tileMax: [number, number, number] = [payload.boundsMax[0], payload.boundsMax[1], payload.boundsMax[2]];
    let instTriangles = 0;
    for (const { grp, bytes, transparent, target, count, ibSlice, instFlagsSlice } of plannedInst) {
      const protoKey = target.kind === 'existing'
        ? target.key
        : ctx.protos.getKeyByHash(target.hashLo, target.hashHi);
      const proto = protoKey !== undefined ? ctx.protos.map.get(protoKey) : undefined;
      if (!proto || protoKey === undefined) {
        throw new Error(`uploadTile: preflight prototype missing for repMap ${grp.repMapId}`);
      }
      const expressIds = new Uint32Array(count);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let i = 0; i < count; i++) expressIds[i] = dv.getUint32(i * UNBOUNDED_INSTANCE_STRIDE + 52, true);
      expandBoundsForInstancedGroup(tileMin, tileMax, payload.originYup, proto.localBounds, bytes, count, UNBOUNDED_INSTANCE_STRIDE);
      const flags = buildInstanceFlags(expressIds, ctx.vis);
      ctx.tilePool.upload(ibSlice, bytes);
      ctx.tilePool.upload(instFlagsSlice, new Uint8Array(flags.buffer, flags.byteOffset, flags.byteLength));
      ctx.protos.addRef(protoKey);
      instancedGroups.push({ protoKey, ibSlice, instFlagsSlice, expressIds, instanceCount: count, transparent });
      instTriangles += count * proto.triangles;
    }

    const productBufferBytes = productBuffer?.size ?? 0;
    let gpuBytes = productBufferBytes;
    for (const s of claimed) gpuBytes += s.byteLength;
    return {
      productBufferBytes,
      productBufferVerify,
      tile: {
        tileId: payload.tileId,
        modelIndex: tileModelIndex,
        originYup: payload.originYup,
        boundsMin: payload.boundsMin,
        boundsMax: payload.boundsMax,
        hlodBoundsMin: plannedInst.length > 0 ? tileMin : undefined,
        hlodBoundsMax: plannedInst.length > 0 ? tileMax : undefined,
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
        productBufferPending: productBufferVerify !== null,
      },
    };
  } finally {
    for (const pk of pinnedProtoKeys) ctx.protos.releaseRef(pk);
    for (const ek of preflight.pinnedExisting) ctx.protos.releaseRef(ek);
  }
}
