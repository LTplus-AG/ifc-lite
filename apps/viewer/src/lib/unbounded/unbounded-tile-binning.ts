/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial voxel tile-binning accumulator for unbounded streaming scan batches.
 *
 * Groups geometry products into bounded spatial leaf tiles (<= 1,024 or 2,048
 * products per tile) while capping active voxel keys at `MAX_ACTIVE_CELLS` so
 * memory stays strictly O(1) across 100+ GiB IFC files.
 *
 * Overflow sibling tiles (created when a single voxel exceeds `maxProductsPerTile`)
 * keep accurate spatial `[min, max]` bounds across all their products so SSE
 * demand scoring always detects nearby overflow geometry, while setting
 * `suppressHlod: true` so distant HLOD box synthesis skips painting redundant
 * solid cubes over meshed sibling geometry.
 *
 * Products without a known position share tiles in file order, marked `unplaced`.
 * Products drawn far from their placement come in ready groups (`addGroup`).
 */

import type { UnboundedTileMeta } from './tile-codec.js';

const MAX_ACTIVE_CELLS = 40_000;
export const PRODUCT_HALF_EXTENT_M = 1.5;

export class SpatialTileBinner {
  private readonly all: UnboundedTileMeta[] = [];
  private activeCellToTile = new Map<string, UnboundedTileMeta | null>();
  private tileCellMetres: number;
  readonly maxProductsPerTile: number;
  private suppressPostCapHlod = false;
  private gMinX = Infinity;
  private gMinY = Infinity;
  private gMinZ = Infinity;
  private gMaxX = -Infinity;
  private gMaxY = -Infinity;
  private gMaxZ = -Infinity;
  private totalProductsCount = 0;

  constructor(fileSizeBytes: number) {
    const safeBytes = Number.isFinite(fileSizeBytes) && fileSizeBytes >= 0 ? fileSizeBytes : 0;
    this.tileCellMetres = safeBytes > 40e9
      ? 128
      : (safeBytes > 16e9 ? 64 : (safeBytes > 4e9 ? 32 : 16));
    this.maxProductsPerTile = safeBytes > 25e9 ? 2048 : 1024;
  }

  get totalProducts(): number { return this.totalProductsCount; }

  get tileCount(): number { return this.all.length; }

  /** The tiles so far. One without a position can be anywhere in the model as far as it is known. */
  get tiles(): UnboundedTileMeta[] {
    for (const tile of this.all) {
      if (!tile.unplaced) continue;
      tile.min = this.getBoundsMinYup();
      tile.max = this.getBoundsMaxYup();
    }
    return this.all;
  }

  getBoundsMinYup(): [number, number, number] {
    return Number.isFinite(this.gMinX) ? [this.gMinX, this.gMinY, this.gMinZ] : [-50, -50, -50];
  }

  getBoundsMaxYup(): [number, number, number] {
    return Number.isFinite(this.gMaxX) ? [this.gMaxX, this.gMaxY, this.gMaxZ] : [50, 50, 50];
  }

  assignBatch(args: {
    prodIds: Uint32Array;
    prodRgba8: Uint32Array;
    prodWorldXyz: Float32Array;
    prodUnresolvedParent: Uint32Array;
    lengthScale: number;
    effRtcX: number;
    effRtcY: number;
    effRtcZ: number;
  }): { tileKeys: Uint32Array; tileProductIds: Uint32Array } {
    const {
      prodIds, prodRgba8, prodWorldXyz, prodUnresolvedParent,
      lengthScale, effRtcX, effRtcY, effRtcZ,
    } = args;
    const prodN = prodIds.length;
    if (
      prodRgba8.length !== prodN
      || prodUnresolvedParent.length !== prodN
      || prodWorldXyz.length !== prodN * 3
    ) {
      throw new RangeError(
        `SpatialTileBinner.assignBatch: mismatched batch lengths (ids=${prodN}, rgba=${prodRgba8.length}, unres=${prodUnresolvedParent.length}, xyz=${prodWorldXyz.length})`,
      );
    }
    if (
      !Number.isFinite(lengthScale) || lengthScale <= 0
      || !Number.isFinite(effRtcX) || !Number.isFinite(effRtcY) || !Number.isFinite(effRtcZ)
    ) {
      throw new RangeError('SpatialTileBinner.assignBatch: lengthScale must be finite positive and RTC offsets must be finite');
    }

    const tileKeys = new Uint32Array(prodN);
    const tileProductIds = new Uint32Array(prodN);

    for (let i = 0; i < prodN; i++) {
      const pid = prodIds[i]! >>> 0;
      const rgba8 = prodRgba8[i]! >>> 0;
      const wx = prodWorldXyz[i * 3]! * lengthScale - effRtcX;
      const wy = prodWorldXyz[i * 3 + 1]! * lengthScale - effRtcY;
      const wz = prodWorldXyz[i * 3 + 2]! * lengthScale - effRtcZ;
      const yx = Number.isFinite(wx) ? wx : 0;
      const yy = Number.isFinite(wz) ? wz : 0;
      const yz = Number.isFinite(wy) ? -wy : 0;
      const unres = prodUnresolvedParent[i]! >>> 0;
      let cellKey = unres !== 0
        ? 'unplaced'
        : `${Math.floor(yx / this.tileCellMetres)},${Math.floor(yy / this.tileCellMetres)},${Math.floor(yz / this.tileCellMetres)}`;

      const prevTile = this.activeCellToTile.get(cellKey);
      let tile = prevTile;
      if (!tile || tile.productCount >= this.maxProductsPerTile) {
        if (this.activeCellToTile.size >= MAX_ACTIVE_CELLS) {
          this.coarsenActiveCells();
          if (unres === 0) {
            cellKey = `${Math.floor(yx / this.tileCellMetres)},${Math.floor(yy / this.tileCellMetres)},${Math.floor(yz / this.tileCellMetres)}`;
          }
        }
        const hasPriorTileInCell = this.activeCellToTile.has(cellKey);
        const suppressHlod = this.suppressPostCapHlod || hasPriorTileInCell;
        tile = {
          tileId: this.all.length + 1,
          min: [yx - PRODUCT_HALF_EXTENT_M, yy - PRODUCT_HALF_EXTENT_M, yz - PRODUCT_HALF_EXTENT_M],
          max: [yx + PRODUCT_HALF_EXTENT_M, yy + PRODUCT_HALF_EXTENT_M, yz + PRODUCT_HALF_EXTENT_M],
          productCount: 0,
          rgba8,
          sampleProductId: pid,
          ...(suppressHlod || unres !== 0 ? { suppressHlod: true } : {}),
          ...(unres !== 0 ? { unplaced: true } : {}),
        };
        this.all.push(tile);
        this.activeCellToTile.set(cellKey, tile);
      }
      tile.productCount++;
      tileKeys[i] = tile.tileId;
      tileProductIds[i] = pid;
      if (unres !== 0) continue;
      if (yx - PRODUCT_HALF_EXTENT_M < tile.min[0]) tile.min[0] = yx - PRODUCT_HALF_EXTENT_M;
      if (yy - PRODUCT_HALF_EXTENT_M < tile.min[1]) tile.min[1] = yy - PRODUCT_HALF_EXTENT_M;
      if (yz - PRODUCT_HALF_EXTENT_M < tile.min[2]) tile.min[2] = yz - PRODUCT_HALF_EXTENT_M;
      if (yx + PRODUCT_HALF_EXTENT_M > tile.max[0]) tile.max[0] = yx + PRODUCT_HALF_EXTENT_M;
      if (yy + PRODUCT_HALF_EXTENT_M > tile.max[1]) tile.max[1] = yy + PRODUCT_HALF_EXTENT_M;
      if (yz + PRODUCT_HALF_EXTENT_M > tile.max[2]) tile.max[2] = yz + PRODUCT_HALF_EXTENT_M;
      if (yx - PRODUCT_HALF_EXTENT_M < this.gMinX) this.gMinX = yx - PRODUCT_HALF_EXTENT_M;
      if (yy - PRODUCT_HALF_EXTENT_M < this.gMinY) this.gMinY = yy - PRODUCT_HALF_EXTENT_M;
      if (yz - PRODUCT_HALF_EXTENT_M < this.gMinZ) this.gMinZ = yz - PRODUCT_HALF_EXTENT_M;
      if (yx + PRODUCT_HALF_EXTENT_M > this.gMaxX) this.gMaxX = yx + PRODUCT_HALF_EXTENT_M;
      if (yy + PRODUCT_HALF_EXTENT_M > this.gMaxY) this.gMaxY = yy + PRODUCT_HALF_EXTENT_M;
      if (yz + PRODUCT_HALF_EXTENT_M > this.gMaxZ) this.gMaxZ = yz + PRODUCT_HALF_EXTENT_M;
    }

    this.totalProductsCount += prodN;
    return { tileKeys, tileProductIds };
  }

  /** Add one tile with these products, which are drawn in `box` and not at their placements. Returns its number. */
  addGroup(productIds: Uint32Array, rgba8: number, { min, max }: Pick<UnboundedTileMeta, 'min' | 'max'>): number {
    const tileId = this.all.length + 1;
    // One solid box over a whole neighbourhood would hide what stands there.
    this.all.push({ tileId, min: [...min], max: [...max], productCount: productIds.length, rgba8, sampleProductId: productIds[0]!, suppressHlod: true });
    this.totalProductsCount += productIds.length;
    this.gMinX = Math.min(this.gMinX, min[0]); this.gMinY = Math.min(this.gMinY, min[1]); this.gMinZ = Math.min(this.gMinZ, min[2]);
    this.gMaxX = Math.max(this.gMaxX, max[0]); this.gMaxY = Math.max(this.gMaxY, max[1]); this.gMaxZ = Math.max(this.gMaxZ, max[2]);
    return tileId;
  }

  /**
   * Coarsen the dyadic grid (`16 -> 32 -> ... -> 512 m`) when active cell keys
   * reach `MAX_ACTIVE_CELLS`, preserving `null` occupancy sentinels for every
   * previously boxed cell so revisiting an earlier position suppresses duplicate
   * HLOD proxies. If even 512 m stays saturated, clear the map and suppress HLOD
   * on subsequent post-cap tiles to keep memory O(1) without overlapping proxies.
   */
  private coarsenActiveCells(): void {
    let current = this.activeCellToTile;
    while (current.size >= MAX_ACTIVE_CELLS && this.tileCellMetres < 512) {
      this.tileCellMetres = Math.min(512, this.tileCellMetres * 2);
      const next = new Map<string, UnboundedTileMeta | null>();
      for (const key of current.keys()) {
        if (key === 'unplaced') {
          next.set(key, null);
        } else {
          const [gxStr, gyStr, gzStr] = key.split(',');
          const cx = Math.floor(Number(gxStr) / 2);
          const cy = Math.floor(Number(gyStr) / 2);
          const cz = Math.floor(Number(gzStr) / 2);
          next.set(`${cx},${cy},${cz}`, null);
        }
      }
      current = next;
    }
    if (current.size >= MAX_ACTIVE_CELLS) {
      current.clear();
      this.suppressPostCapHlod = true;
    }
    this.activeCellToTile = current;
  }
}
