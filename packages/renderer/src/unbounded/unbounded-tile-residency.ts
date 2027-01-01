/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tile visibility-buffer patching, GPU resource retirement, and LRU eviction
 * helpers for `UnboundedTileLayer`.
 */

import type { ExternalTileClipState } from '../external-tile-layer.js';
import {
  cloneVisibilityState,
  computeEntityVisFlags,
  type VisibilityFilterState,
} from './unbounded-clip.js';
import type { UnboundedGpuPagePool } from './unbounded-gpu-pool.js';
import { UNBOUNDED_INSTANCE_STRIDE } from './unbounded-pipelines.js';
import type { UnboundedPrototypeRegistry } from './unbounded-proto-registry.js';
import type { ResidentUnboundedTile, UnboundedHlodBoxRecord } from './unbounded-tile-types.js';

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
    tilePool.replaceSliceUpload(grp.instFlagsSlice, new Uint8Array(flags.buffer, flags.byteOffset, flags.byteLength));
  }
  tile.appliedVisVersion = version;
}

/** Match the flat and instanced draw paths. Cached summary counts alone cannot prove a draw. */
export function hasDrawableGeometry(tile: ResidentUnboundedTile, protos: UnboundedPrototypeRegistry): boolean {
  return (!!tile.productBuffer && (tile.opaquePages.some(p => p.indexCount >= 3)
    || tile.transparentPages.some(p => p.indexCount >= 3)))
    || tile.instancedGroups.some(g => g.instanceCount > 0 && (protos.map.get(g.protoKey)?.indexCount ?? 0) >= 3);
}

// Keep generation identity private to residency. The live map owns the preview for as long as it can retire.
const previewFor = new WeakMap<ResidentUnboundedTile, WeakRef<ResidentUnboundedTile>>();

/** Bind only to the live generation. A pending preview with a product buffer is still a preview. */
export function bindPreview(
  tile: ResidentUnboundedTile, preview: ResidentUnboundedTile | undefined,
  protos: UnboundedPrototypeRegistry, releaseUnused: () => void,
): void {
  if (!preview) return;
  if (hasDrawableGeometry(preview, protos)) previewFor.set(tile, new WeakRef(preview));
  else if (tile.opaquePages.some(p => p.indexCount >= 3) || tile.transparentPages.some(p => p.indexCount >= 3)) {
    // A pool reservation without any drawable resources will never display a preview.
    releaseUnused();
  }
}

export function canRetirePreview(
  tiles: ReadonlyMap<number, ResidentUnboundedTile>, ready: (id: number) => boolean,
): boolean {
  const generation = tiles.get(0);
  if (!generation) return false;
  for (const tile of tiles.values()) {
    if (previewFor.get(tile)?.deref() === generation && ready(tile.tileId)) return true;
  }
  return false;
}

/** Patch GPU visibility for live tiles, retire replaced previews once ready, and collect drawable tiles. */
export function collectReadyTiles(
  device: GPUDevice,
  tilePool: UnboundedGpuPagePool,
  tiles: ReadonlyMap<number, ResidentUnboundedTile>,
  vis: VisibilityFilterState,
  visVersion: number,
  isUploadComplete: (tile: ResidentUnboundedTile) => boolean,
  retirePreview: () => void,
  protos: UnboundedPrototypeRegistry,
): { readyTiles: ResidentUnboundedTile[]; readyIds: Set<number> } {
  for (const tile of tiles.values()) patchTileVisibilityGpu(device, tilePool, tile, vis, visVersion);
  retirePreview();
  const readyTiles: ResidentUnboundedTile[] = [];
  const readyIds = new Set<number>();
  for (const tile of tiles.values()) {
    if (tile.appliedVisVersion === visVersion && isUploadComplete(tile)) {
      readyTiles.push(tile);
      readyIds.add(tile.tileId);
    }
  }
  // A pick override or a newer preview may coexist with a drawable demand tile. Submit only one.
  if (readyIds.has(0) && readyTiles.some(t => previewFor.has(t) && hasDrawableGeometry(t, protos))) {
    readyIds.delete(0);
    readyTiles.splice(readyTiles.findIndex(t => t.tileId === 0), 1);
  }
  return { readyTiles, readyIds };
}

/** Release all tile-pool slices and prototype refs owned by `tile` (excluding `productBuffer`). */
export function releaseTilePoolAndProtoRefs(
  tile: ResidentUnboundedTile,
  tilePool: UnboundedGpuPagePool,
  protos: UnboundedPrototypeRegistry,
): void {
  for (const p of tile.opaquePages) { tilePool.release(p.vb); tilePool.release(p.ib); }
  for (const p of tile.transparentPages) { tilePool.release(p.vb); tilePool.release(p.ib); }
  for (const g of tile.instancedGroups) {
    tilePool.release(g.ibSlice);
    tilePool.release(g.instFlagsSlice);
    protos.releaseRef(g.protoKey);
  }
}

/** Capture an immutable pick visibility filter from per-call overrides and base layer state. */
export function captureEffectivePickVisibility(
  baseVis: VisibilityFilterState,
  opts: {
    hiddenIds?: ReadonlySet<number> | null;
    isolatedIds?: ReadonlySet<number> | null;
    clip?: ExternalTileClipState;
  },
): VisibilityFilterState {
  return cloneVisibilityState({
    hiddenIds: opts.hiddenIds !== undefined ? (opts.hiddenIds && opts.hiddenIds.size > 0 ? opts.hiddenIds : null) : baseVis.hiddenIds,
    isolatedIds: opts.isolatedIds !== undefined ? opts.isolatedIds : baseVis.isolatedIds,
    selectedIds: baseVis.selectedIds,
    sectionExcludedIds: opts.clip?.sectionExcludedIds !== undefined
      ? (opts.clip.sectionExcludedIds && opts.clip.sectionExcludedIds.size > 0 ? opts.clip.sectionExcludedIds : null)
      : baseVis.sectionExcludedIds,
  });
}

/** Tracks live and retiring product storage buffers with `onSubmittedWorkDone` safe destruction. */
export class ProductBufferTracker {
  private readonly device: GPUDevice;
  private readonly retiring = new Set<GPUBuffer>();
  liveBytes = 0;
  retiringBytes = 0;

  constructor(device: GPUDevice) {
    this.device = device;
  }

  get totalBytes(): number { return this.liveBytes + this.retiringBytes; }

  addLive(bytes: number): void { this.liveBytes += bytes; }

  retire(buf: GPUBuffer | null): void {
    if (!buf) return;
    this.liveBytes = Math.max(0, this.liveBytes - buf.size);
    this.retiringBytes += buf.size;
    this.retiring.add(buf);
    const finish = () => {
      if (!this.retiring.delete(buf)) return;
      this.retiringBytes = Math.max(0, this.retiringBytes - buf.size);
      buf.destroy();
    };
    const done = this.device.queue.onSubmittedWorkDone?.();
    if (done) void done.then(finish, finish);
    else finish();
  }

  destroyAll(tiles: Iterable<ResidentUnboundedTile>): void {
    for (const tile of tiles) tile.productBuffer?.destroy();
    for (const buf of this.retiring) buf.destroy();
    this.retiring.clear();
    this.liveBytes = 0;
    this.retiringBytes = 0;
  }
}

/** Select the oldest resident tile ID eligible for LRU eviction, or `-1` if none qualify. */
export function selectLruEvictionCandidate(
  tiles: ReadonlyMap<number, ResidentUnboundedTile>,
  protectTileId: number,
  requireProductBuffer: boolean,
): number {
  let oldestId = -1;
  let oldestFrame = Infinity;
  for (const [id, tile] of tiles) {
    if (id === protectTileId) continue;
    if (requireProductBuffer && !tile.productBuffer) continue;
    if (tile.lastUsedFrame < oldestFrame) {
      oldestFrame = tile.lastUsedFrame;
      oldestId = id;
    }
  }
  return oldestId;
}

function addTileOwners(tile: ResidentUnboundedTile, owners: Map<number, number>): void {
  for (let i = 0; i < tile.productIds.length; i++) {
    const eid = tile.productIds[i]! >>> 0;
    if (eid !== 0) owners.set(eid, tile.modelIndex);
  }
  for (const g of tile.instancedGroups) {
    for (let i = 0; i < g.expressIds.length; i++) {
      const eid = g.expressIds[i]! >>> 0;
      if (eid !== 0) owners.set(eid, tile.modelIndex);
    }
  }
}

/**
 * Enforce that federated models in one `UnboundedTileLayer` use globally disjoint
 * 32-bit entity IDs (e.g. via `toGlobalIdFromModels`) so marquee `pickRect` and
 * visibility sets never collapse distinct models sharing a local expressId.
 * O(tiles) zero-allocation fast path when all tiles/HLOD boxes share one `modelIndex`.
 */
export function assertTileIdsDisjointAcrossModels(
  tileId: number,
  tileModel: number,
  productIds: Uint32Array,
  activeGroups: ReadonlyArray<{ bytes: Uint8Array; count: number }>,
  tiles: ReadonlyMap<number, ResidentUnboundedTile>,
  stagedTiles: ReadonlyMap<number, ResidentUnboundedTile>,
  hlodRecords: readonly UnboundedHlodBoxRecord[],
  hlodUniformModel: number | null,
  defaultModelIndex: number,
): void {
  let hasOther = hlodUniformModel !== null && hlodUniformModel !== tileModel;
  if (!hasOther) {
    for (const [id, t] of tiles) { if (id !== tileId && t.modelIndex !== tileModel) { hasOther = true; break; } }
  }
  if (!hasOther) {
    for (const [id, t] of stagedTiles) { if (id !== tileId && t.modelIndex !== tileModel) { hasOther = true; break; } }
  }
  if (!hasOther) return;

  const owners = new Map<number, number>();
  for (const [id, t] of tiles) { if (id !== tileId && t.modelIndex !== tileModel) addTileOwners(t, owners); }
  for (const [id, t] of stagedTiles) { if (id !== tileId && t.modelIndex !== tileModel) addTileOwners(t, owners); }
  for (let i = 0; i < hlodRecords.length; i++) {
    const b = hlodRecords[i]!;
    const sid = (b.sampleProductId ?? 0) >>> 0;
    if (sid === 0) continue;
    const mi = (b.modelIndex ?? defaultModelIndex) >>> 0;
    if (mi !== tileModel) owners.set(sid, mi);
  }
  if (owners.size === 0) return;

  for (let i = 0; i < productIds.length; i++) {
    const eid = productIds[i]! >>> 0;
    if (eid === 0) continue;
    const prev = owners.get(eid);
    if (prev !== undefined) {
      throw new RangeError(
        `uploadTile: expressId ${eid} (modelIndex ${tileModel}) collides with modelIndex ${prev}; federated tiles must use globally unique IDs`,
      );
    }
  }
  for (const { bytes, count } of activeGroups) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < count; i++) {
      const eid = dv.getUint32(i * UNBOUNDED_INSTANCE_STRIDE + 52, true);
      if (eid === 0) continue;
      const prev = owners.get(eid);
      if (prev !== undefined) {
        throw new RangeError(
          `uploadTile: instanced expressId ${eid} (modelIndex ${tileModel}) collides with modelIndex ${prev}; federated tiles must use globally unique IDs`,
        );
      }
    }
  }
}

/** Validate that incoming HLOD boxes carry globally disjoint `sampleProductId`s across distinct `modelIndex` values. */
export function assertHlodIdsDisjointAcrossModels(
  boxes: readonly UnboundedHlodBoxRecord[],
  defaultModelIndex: number,
  tiles: ReadonlyMap<number, ResidentUnboundedTile>,
  stagedTiles: ReadonlyMap<number, ResidentUnboundedTile>,
): void {
  let singleModel: number | null = null;
  let multiModel = false;
  const note = (mi: number) => {
    if (singleModel === null) singleModel = mi;
    else if (singleModel !== mi) multiModel = true;
  };
  for (const t of tiles.values()) note(t.modelIndex);
  for (const t of stagedTiles.values()) note(t.modelIndex);
  for (let i = 0; i < boxes.length && !multiModel; i++) {
    if (((boxes[i]!.sampleProductId ?? 0) >>> 0) === 0) continue;
    note((boxes[i]!.modelIndex ?? defaultModelIndex) >>> 0);
  }
  if (!multiModel) return;

  const owners = new Map<number, number>();
  for (const t of tiles.values()) addTileOwners(t, owners);
  for (const t of stagedTiles.values()) addTileOwners(t, owners);
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    const sid = (b.sampleProductId ?? 0) >>> 0;
    if (sid === 0) continue;
    const mi = (b.modelIndex ?? defaultModelIndex) >>> 0;
    const prev = owners.get(sid);
    if (prev !== undefined && prev !== mi) {
      throw new RangeError(
        `setHlodBoxes: sampleProductId ${sid} (modelIndex ${mi}) collides with modelIndex ${prev}; federated models must use globally unique IDs`,
      );
    }
    owners.set(sid, mi);
  }
}

/** Defense-in-depth check ensuring `pickRect` never collapses distinct `modelIndex` entities sharing one `expressId`. */
export function assertPickSourcesDisjoint(
  readyTiles: readonly ResidentUnboundedTile[],
  hlodRecords: readonly UnboundedHlodBoxRecord[],
  hlodUniformModel: number | null,
  defaultModelIndex: number,
  useHlod: boolean,
): void {
  let singleModel: number | null = useHlod && hlodUniformModel !== null && hlodUniformModel >= 0 ? hlodUniformModel : null;
  let multiModel = useHlod && hlodUniformModel === -1;
  for (let i = 0; i < readyTiles.length && !multiModel; i++) {
    const mi = readyTiles[i]!.modelIndex;
    if (singleModel === null) singleModel = mi;
    else if (singleModel !== mi) multiModel = true;
  }
  if (!multiModel) return;

  const owners = new Map<number, number>();
  const claim = (eid: number, mi: number) => {
    if (eid === 0) return;
    const prev = owners.get(eid);
    if (prev !== undefined && prev !== mi) {
      throw new RangeError(
        `pickRect: expressId ${eid} collides across modelIndex ${prev} and ${mi}; federated models must use globally unique IDs`,
      );
    }
    owners.set(eid, mi);
  };
  const readyIds = useHlod ? new Set<number>() : null;
  for (const t of readyTiles) {
    readyIds?.add(t.tileId);
    for (let i = 0; i < t.productIds.length; i++) claim(t.productIds[i]! >>> 0, t.modelIndex);
    for (const g of t.instancedGroups) {
      for (let i = 0; i < g.expressIds.length; i++) claim(g.expressIds[i]! >>> 0, t.modelIndex);
    }
  }
  if (useHlod) {
    for (let i = 0; i < hlodRecords.length; i++) {
      const b = hlodRecords[i]!;
      if (readyIds!.has(b.tileId)) continue;
      claim((b.sampleProductId ?? 0) >>> 0, (b.modelIndex ?? defaultModelIndex) >>> 0);
    }
  }
}
