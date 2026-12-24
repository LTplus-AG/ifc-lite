/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which tiles leave for a new one, over the memory for tiles, for shared shapes and for product tables together. */

import { GPU_PAGE_BYTES, pageRoundedBytes, type GpuPageSlice, type UnboundedGpuPagePool } from './unbounded-gpu-pool.js';
import { UNBOUNDED_INSTANCE_STRIDE } from './unbounded-pipelines.js';
import { hashPairKey, type UnboundedPrototypeRegistry } from './unbounded-proto-registry.js';
import type { ResidentUnboundedTile, SharedPrototypeGpu, UnboundedPrototypePayload, UnboundedTilePayload } from './unbounded-tile-types.js';

/** Tiles together take less than this share of a pool. The rest is reserve while the GPU frees memory. A single tile may take all. */
export const FULL_SHARE = 0.8;

/** What a caller that ranks its tiles allows for a new one. */
export interface TileRoom {
  /** The tiles that may leave for it, the least important first. */
  spare: readonly number[];
  maxTiles: number;
}

/** What a new tile needs. */
export interface TileNeed {
  tileId: number;
  /** Pages of each buffer of its own, in the order in which they are allocated. */
  tileSlices: readonly number[];
  productBytes: number;
  shapes: readonly UnboundedPrototypePayload[];
  /** Keys of resident shapes that it uses. */
  residentShapes: readonly number[];
}

export interface TilePools {
  tiles: ReadonlyMap<number, ResidentUnboundedTile>;
  tilePool: UnboundedGpuPagePool;
  protoPool: UnboundedGpuPagePool;
  protos: UnboundedPrototypeRegistry;
  products: { readonly liveBytes: number };
  productBudgetBytes: number;
}

/** What a tile takes from the pool for tiles. */
const slicesOf = ({ opaquePages, transparentPages, instancedGroups }: ResidentUnboundedTile): GpuPageSlice[] => [
  ...[...opaquePages, ...transparentPages].flatMap(({ vb, ib }) => [vb, ib]),
  ...instancedGroups.flatMap(({ ibSlice, instFlagsSlice }) => [ibSlice, instFlagsSlice]),
];

const bytesOf = (pages: readonly number[]) => pages.reduce((sum, count) => sum + count, 0) * GPU_PAGE_BYTES;

/** What a tile takes from the pool for tiles at least. A group with opaque and transparent instances can take a page or two more. */
export function tilePoolBytes({ opaquePages, transparentPages, instancedGroups }: UnboundedTilePayload): number {
  const buffers = [
    ...[...opaquePages, ...transparentPages].flatMap(({ vertices, indices }) => [vertices.byteLength, indices.byteLength]),
    ...instancedGroups.flatMap(({ instances }) => [instances.byteLength, instances.byteLength / UNBOUNDED_INSTANCE_STRIDE * 4]),
  ];
  return buffers.reduce((sum, bytes) => sum + (bytes && pageRoundedBytes(bytes)), 0);
}

const poolBytes = (tile: ResidentUnboundedTile) => bytesOf(slicesOf(tile).map(slice => slice.pageCount));

/** The pages of the buffers of those shapes that are not resident yet, in the order in which they are allocated. */
function newSlices(shapes: readonly UnboundedPrototypePayload[], protos: UnboundedPrototypeRegistry): number[] {
  const seen = new Set<string>(), slices: number[] = [];
  for (const { hashLo, hashHi, vertices, indices } of shapes) {
    const key = hashPairKey(hashLo, hashHi);
    if (seen.has(key) || protos.hasHash(hashLo, hashHi)) continue;
    seen.add(key);
    slices.push(pageRoundedBytes(vertices.byteLength) / GPU_PAGE_BYTES, pageRoundedBytes(indices.byteLength) / GPU_PAGE_BYTES);
  }
  return slices;
}

/** GPU bytes of those shapes that are not resident yet. */
function newShapeBytes(shapes: readonly UnboundedPrototypePayload[], protos: UnboundedPrototypeRegistry): number {
  return bytesOf(newSlices(shapes, protos));
}

/** Keys of the resident shapes that a new tile needs. */
function shapesToKeep(need: TileNeed, protos: UnboundedPrototypeRegistry): Set<number> {
  const keys = new Set(need.residentShapes);
  for (const { hashLo, hashHi } of need.shapes) {
    const key = protos.getKeyByHash(hashLo, hashHi);
    if (key !== undefined) keys.add(key);
  }
  return keys;
}

/** Whether `more` can stay next to `left`, and enter while the old version of the tile still takes `old`. */
export const fits = (left: number, more: number, old: number, budget: number) =>
  !more || (left + old + more <= budget && (!left || left + more < Math.floor(budget * FULL_SHARE)));

/**
 * The tiles that have to leave so that the new one fits, no more than needed. `null` when it does not fit even
 * without all of `spare`: then none should leave. Each buffer needs its memory in one piece, so where the others lie
 * decides as well, and with it the order in which they came.
 */
function planTileRoom(need: TileNeed, { spare, maxTiles }: TileRoom, pools: TilePools): number[] | null {
  const { tiles, tilePool, protoPool, protos, products, productBudgetBytes } = pools;
  const kept = shapesToKeep(need, protos), without = new Map<number, number>();
  const old = tiles.get(need.tileId), oldTileBytes = old ? poolBytes(old) : 0, oldProductBytes = old?.productBuffer?.size ?? 0;
  let count = tiles.size - Number(!!old), tileBytes = tilePool.usedBytes - oldTileBytes, productBytes = products.liveBytes - oldProductBytes;
  const needTile = bytesOf(need.tileSlices), tilePages = tilePool.freePages();
  const slices = newSlices(need.shapes, protos), pages = slices.length ? protoPool.freePages() : undefined;
  const setFree = ({ vb, ib }: SharedPrototypeGpu, free: boolean) => { pages?.set(vb, free); pages?.set(ib, free); };
  // Shapes that no tile uses make room by themselves.
  for (const shape of protos.map.values()) if (!shape.refCount && !kept.has(shape.protoKey)) setFree(shape, true);
  const enough = () => count < maxTiles &&
    fits(tileBytes, needTile, oldTileBytes, tilePool.budgetBytes) && fits(productBytes, need.productBytes, oldProductBytes, productBudgetBytes) &&
    (!pages || pages.canHold(slices)) && tilePages.canHold(need.tileSlices);
  /** Count a tile as gone (1), or as there again (-1). */
  const move = (tile: ResidentUnboundedTile, sign: 1 | -1) => {
    count -= sign;
    productBytes -= sign * (tile.productBuffer?.size ?? 0);
    tileBytes -= sign * poolBytes(tile);
    for (const slice of slicesOf(tile)) tilePages.set(slice, sign > 0);
    for (const { protoKey } of tile.instancedGroups) {
      const shape = protos.map.get(protoKey);
      if (!shape || kept.has(protoKey)) continue;
      const gone = (without.get(protoKey) ?? 0) + sign;
      without.set(protoKey, gone);
      if (gone === shape.refCount) setFree(shape, true);
      else if (gone - sign === shape.refCount) setFree(shape, false);
    }
  };
  const leave: ResidentUnboundedTile[] = [];
  // Named twice, a tile still makes room only once.
  for (const id of new Set(spare)) {
    if (enough()) break;
    const tile = tiles.get(id);
    if (!tile || id === need.tileId) continue;
    move(tile, 1);
    leave.push(tile);
  }
  if (!enough()) return null;
  // Some may have been counted before one that alone makes enough room. The most important stay first.
  const needed: number[] = [];
  for (const tile of leave.reverse()) {
    move(tile, -1);
    if (enough()) continue;
    move(tile, 1);
    needed.push(tile.tileId);
  }
  return needed;
}

/** Lets less important tiles and unused shapes leave for a new tile. `true` when it can enter at once. */
export function makeTileRoom(need: TileNeed, room: TileRoom, pools: TilePools, evict: (tileId: number) => void): boolean {
  const { protoPool, protos } = pools, leave = planTileRoom(need, room, pools);
  if (!leave) return false;
  return protos.hold(shapesToKeep(need, protos), () => {
    leave.forEach(evict);
    return !protos.retireUnusedAbove(protoPool.budgetBytes - newShapeBytes(need.shapes, protos)) && !leave.length;
  });
}
