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
  /** Retire the live preview once this upload can draw under the current color visibility. */
  retireOnReady?: 0;
}

export type PreflightGroupTarget =
  | { kind: 'existing'; key: number }
  | { kind: 'incomingHash'; hashLo: number; hashHi: number };

/** What a new tile needs. */
export interface TileNeed {
  tileId: number;
  payload: UnboundedTilePayload;
  /** Exactly the nonempty groups resolved by the uploader before room planning. */
  groupTargets: readonly PreflightGroupTarget[];
  /** Pages of each buffer of its own, in the order in which they are allocated. */
  tileSlices: readonly number[];
  productBytes: number;
  shapes: readonly UnboundedPrototypePayload[];
  /** Keys of resident shapes that it uses. */
  residentShapes: readonly number[];
  /** It names every shape by its hash, so it finds those in `shapes` also after they were loaded again. */
  byHash: boolean;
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

/** The pages of the buffers of those shapes that are not resident yet, or are `moved`, in the order in which they are allocated. */
function newSlices(shapes: readonly UnboundedPrototypePayload[], protos: UnboundedPrototypeRegistry, moved?: ReadonlySet<number>): number[] {
  const seen = new Set<string>(), slices: number[] = [];
  for (const { hashLo, hashHi, vertices, indices } of shapes) {
    const key = hashPairKey(hashLo, hashHi);
    const resident = protos.getKeyByHash(hashLo, hashHi);
    if (seen.has(key) || (resident !== undefined && !moved?.has(resident))) continue;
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

/** Those of its resident shapes that a new tile can load again. */
function shapesToMove({ shapes, byHash }: TileNeed, protos: UnboundedPrototypeRegistry): Set<number> {
  return new Set(byHash ? shapes.flatMap(({ hashLo, hashHi }) => protos.getKeyByHash(hashLo, hashHi) ?? []) : []);
}

/** Check the same page and prototype resources that drawIndexed will use. Only run under pressure. */
function canReplacePreview(need: TileNeed, preview: ResidentUnboundedTile, protos: UnboundedPrototypeRegistry): boolean {
  const indexed = (p: UnboundedTilePayload['opaquePages'][number]) => p.vertices.byteLength > 0 && p.indices.length >= 3;
  const { opaquePages, transparentPages } = need.payload;
  // A pool-only reservation without products or instances has no preview draw to protect.
  if ((need.productBytes || (!preview.productBuffer && !preview.instancedGroups.length))
    && (opaquePages.some(indexed) || transparentPages.some(indexed))) return true;
  if (!need.groupTargets.length) return false;
  // Registration keeps the first payload per hash. Unreferenced shapes and inactive groups cannot qualify.
  const incoming = new Map<string, number>();
  for (const shape of need.shapes) {
    const key = hashPairKey(shape.hashLo, shape.hashHi);
    if (!incoming.has(key)) incoming.set(key, shape.indices.length);
  }
  return need.groupTargets.some(target => {
    if (target.kind === 'incomingHash') return (incoming.get(hashPairKey(target.hashLo, target.hashHi)) ?? 0) >= 3;
    const shape = protos.map.get(target.key);
    if (!shape || shape.indexCount < 3) return false;
    // Hash-addressed resident shapes may be moved and uploaded again by this plan.
    return !need.byHash || (incoming.get(hashPairKey(shape.hashLo, shape.hashHi)) ?? shape.indexCount) >= 3;
  });
}

/** The tiles that leave, and the shapes of the new tile that are loaded again elsewhere. */
interface RoomPlan { leave: number[]; moved: ReadonlySet<number> }

/** Whether `more` can stay next to `left`, and enter while the old version of the tile still takes `old`. */
export const fits = (left: number, more: number, old: number, budget: number) =>
  !more || (left + old + more <= budget && (!left || left + more < Math.floor(budget * FULL_SHARE)));

/**
 * The tiles that have to leave so that the new one fits, no more than needed. `null` when it does not fit even
 * without all of `spare`: then none should leave. Each buffer needs its memory in one piece, so where the others lie
 * decides as well, and with it the order in which they came. When shapes that the new tile already has are in the way,
 * those that no staying tile uses are loaded again elsewhere (#14890).
 */
function planTileRoom(need: TileNeed, { spare, maxTiles }: TileRoom, pools: TilePools): RoomPlan | null {
  const { tiles, tilePool, protoPool, protos, products, productBudgetBytes } = pools;
  const kept = shapesToKeep(need, protos), moved = new Set<number>(), without = new Map<number, number>();
  /** Its own shapes that may move, once all others leaving was not enough. */
  let movable: ReadonlySet<number> = new Set();
  const old = tiles.get(need.tileId), oldTileBytes = old ? poolBytes(old) : 0, oldProductBytes = old?.productBuffer?.size ?? 0;
  let count = tiles.size - Number(!!old), tileBytes = tilePool.usedBytes - oldTileBytes, productBytes = products.liveBytes - oldProductBytes;
  const needTile = bytesOf(need.tileSlices), tilePages = tilePool.freePages();
  let slices: number[] | undefined = newSlices(need.shapes, protos);
  const pages = slices.length ? protoPool.freePages() : undefined;
  const setFree = ({ protoKey, vb, ib }: SharedPrototypeGpu, free: boolean) => {
    pages?.set(vb, free);
    pages?.set(ib, free);
    if (!movable.has(protoKey)) return;
    if (free) moved.add(protoKey); else moved.delete(protoKey);
    slices = undefined;
  };
  // Shapes that no tile uses make room by themselves.
  for (const shape of protos.map.values()) if (!shape.refCount && !kept.has(shape.protoKey)) setFree(shape, true);
  const enough = () => count < maxTiles &&
    fits(tileBytes, needTile, oldTileBytes, tilePool.budgetBytes) && fits(productBytes, need.productBytes, oldProductBytes, productBudgetBytes) &&
    (!pages || pages.canHold(slices ??= newSlices(need.shapes, protos, moved))) && tilePages.canHold(need.tileSlices);
  /** Count a tile as gone (1), or as there again (-1). */
  const move = (tile: ResidentUnboundedTile, sign: 1 | -1) => {
    count -= sign;
    productBytes -= sign * (tile.productBuffer?.size ?? 0);
    tileBytes -= sign * poolBytes(tile);
    for (const slice of slicesOf(tile)) tilePages.set(slice, sign > 0);
    for (const { protoKey } of tile.instancedGroups) {
      const shape = protos.map.get(protoKey);
      if (!shape) continue;
      const gone = (without.get(protoKey) ?? 0) + sign;
      without.set(protoKey, gone);
      if (kept.has(protoKey) && !movable.has(protoKey)) continue;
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
    if (id === 0 && !canReplacePreview(need, tile, protos)) continue;
    move(tile, 1);
    leave.push(tile);
  }
  if (!enough()) {
    if (!pages) return null;
    movable = shapesToMove(need, protos);
    for (const key of movable) {
      const shape = protos.map.get(key);
      if (shape && (without.get(key) ?? 0) === shape.refCount) setFree(shape, true);
    }
    if (!moved.size || !enough()) return null;
  }
  // Some may have been counted before one that alone makes enough room. The most important stay first.
  const needed: number[] = [];
  for (const tile of leave.reverse()) {
    move(tile, -1);
    if (enough()) continue;
    move(tile, 1);
    needed.push(tile.tileId);
  }
  return { leave: needed, moved };
}

/** Lets less important tiles and unused shapes leave for a new tile. `true` when it can enter at once. */
export function makeTileRoom(need: TileNeed, room: TileRoom, pools: TilePools, evict: (tileId: number) => void): boolean {
  const { protoPool, protos } = pools, plan = planTileRoom(need, room, pools);
  if (!plan) return false;
  const { leave, moved } = plan;
  return protos.hold([...shapesToKeep(need, protos)].filter(key => !moved.has(key)), () => {
    leave.forEach(evict);
    moved.forEach(key => protos.retireUnused(key));
    return !protos.retireUnusedAbove(protoPool.budgetBytes - newShapeBytes(need.shapes, protos)) && !leave.length && !moved.size;
  });
}
