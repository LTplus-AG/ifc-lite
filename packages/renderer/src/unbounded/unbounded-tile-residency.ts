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
import type { UnboundedPrototypeRegistry } from './unbounded-proto-registry.js';
import type { ResidentUnboundedTile } from './unbounded-tile-types.js';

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
