/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Decides at the end of a scan which products of a streamed file share a tile (#14545).
 *
 * The grid of `SpatialTileBinner` suits a building: its cells hold many products each, and the placement of a product
 * is where the product is. A city breaks both rules. Its writer can give all objects one placement at the origin and put
 * the real place into the coordinates, and an object for every few cells makes a tile for every object. Only a limited
 * number of tiles is loaded, so nearly nothing would be drawn.
 *
 * So the grid runs as ever, and its tiles stay as they are if they are few enough and the placements are right.
 * Otherwise the products are grouped again by where their points are, first on the same grid. If that needs too many
 * tiles too, neighbouring cells are joined until a tile is full. Very long objects then get tiles of their own: one of
 * them would else make its tile look far away, since a tile is as near as the first points of its products.
 */

import type { UnboundedTileMeta } from './tile-codec.js';
import type { ProductColumns } from './unbounded-late-placements.js';
import type { ScanFrame } from './unbounded-scan-protocol.js';
import { PRODUCT_HALF_EXTENT_M, SpatialTileBinner, tileGrid } from './unbounded-tile-binning.js';

type Point = [number, number, number];
interface Box { min: Point; max: Point }
export interface TileColumns { tileKeys: Uint32Array; tileProductIds: Uint32Array }
export interface GroupedTiles { columns: Iterable<TileColumns>; tiles: UnboundedTileMeta[]; totalProducts: number; boundsMinYup: Point; boundsMaxYup: Point }

/** The grid stays with up to this many times the tiles that full ones would need. Buildings need 1.4 to 2.1 times. */
const MAX_SPREAD = 4;
/** As many tiles as can be loaded at once, so joining them would gain nothing. */
const ALWAYS_FEW = 96;
/** A placement is wrong if the first point is further from it than a cell of the smallest grid. */
const FAR_M = 16;
/** Placements are not used if more than one in this many products is far from its own. */
const FAR_SHARE = 10;
/** 1,000 m, less what a coordinate loses as a 32-bit number. */
const LONG_M = 999.5;
/** Boxes kept of long objects. Any more are grouped like the others. */
const MAX_LONG = 2 ** 16;
/** Products held until the end of the scan, 24 bytes each. A file with more keeps the grid. */
const MAX_HELD = 2 ** 21;
const ROWS_PER_BATCH = 2 ** 18;
/** Products put on the grid before its tiles are counted. */
const GRID_STEP = 2 ** 14;

/** Where the points of a product are, IFC axes in metres. `far` from its placement or not. */
export function drawnAt({ prodPoints, prodWorldXyz }: ProductColumns, row: number, lengthScale: number): Box & { at: Point; far: boolean } | null {
  if (!prodPoints) return null;
  const point = (from: number): Point => [prodPoints[from]! * lengthScale, prodPoints[from + 1]! * lengthScale, prodPoints[from + 2]! * lengthScale];
  const at = point(9 * row), min = point(9 * row + 3), max = point(9 * row + 6);
  if (![...at, ...min, ...max].every(Number.isFinite)) return null;
  const far = Math.hypot(...at.map((v, axis) => v - prodWorldXyz[3 * row + axis]! * lengthScale)) > FAR_M;
  return { at, min, max, far };
}

/** Whether the placements of a file say nothing about where its products are. */
export const placementsMislead = (far: number, products: number): boolean => far * FAR_SHARE > products;

/** The smallest box around what it was given. */
export class GrowingBox implements Box {
  readonly min: Point = [Infinity, Infinity, Infinity];
  readonly max: Point = [-Infinity, -Infinity, -Infinity];
  add(min: ArrayLike<number>, max: ArrayLike<number> = min, margin = 0): this {
    for (let axis = 0; axis < 3; axis++) {
      this.min[axis] = Math.min(this.min[axis]!, min[axis]! - margin);
      this.max[axis] = Math.max(this.max[axis]!, max[axis]! + margin);
    }
    return this;
  }
}

/** The products of some batches, one after the other. `at` is Y-up in metres, NaN without a known position. */
interface Held { ids: Uint32Array; keys: Uint32Array; rgba: Uint32Array; at: Float32Array }

function join(parts: readonly Held[]): Held {
  const n = parts.reduce((sum, part) => sum + part.ids.length, 0);
  const all: Held = { ids: new Uint32Array(n), keys: new Uint32Array(n), rgba: new Uint32Array(n), at: new Float32Array(3 * n) };
  let from = 0;
  for (const part of parts) {
    all.ids.set(part.ids, from);
    all.keys.set(part.keys, from);
    all.rgba.set(part.rgba, from);
    all.at.set(part.at, 3 * from);
    from += part.ids.length;
  }
  return all;
}

/** Each batch owns its arrays, since they are handed over to another thread. */
function* batches({ ids, keys }: Pick<Held, 'ids' | 'keys'>): Generator<TileColumns> {
  for (let from = 0; from < ids.length; from += ROWS_PER_BATCH) {
    yield { tileKeys: keys.slice(from, from + ROWS_PER_BATCH), tileProductIds: ids.slice(from, from + ROWS_PER_BATCH) };
  }
}

/** Rows of one tile. `whole` if they are all of one cell and no more. */
interface Group { rows: Uint32Array; whole: boolean }

/**
 * Cut a set of cells across the middle of its longest side until each part fits into a tile. Cutting the area and not the
 * number of products in half gives rather square tiles, so what is near is loaded with less that is not. A cell is only
 * cut if it alone holds too much, then in the order of the file. Within a group the rows keep their order.
 */
export function joinCells(rows: Uint32Array, at: Float32Array, cellMetres: number, maxProducts: number): Group[] {
  const cell = (row: number, axis: number) => Math.floor(at[3 * row + axis]! / cellMetres);
  const open = [rows], groups: Group[] = [];
  for (let part = open.pop(); part; part = open.pop()) {
    const box = new GrowingBox();
    for (const row of part) box.add([cell(row, 0), cell(row, 1), cell(row, 2)]);
    const sides = box.max.map((max, axis) => max - box.min[axis]!), side = Math.max(...sides), axis = sides.indexOf(side);
    if (part.length <= maxProducts || !side) {
      for (let from = 0; from < part.length; from += maxProducts) {
        groups.push({ rows: part.subarray(from, from + maxProducts), whole: !side && !from });
      }
      continue;
    }
    // The cell that begins nearest to the middle. The first cell of all begins no second part.
    const first = box.min[axis]!, middle = first + side / 2;
    let border = box.max[axis]!;
    for (const row of part) {
      const begin = cell(row, axis);
      if (begin > first && Math.abs(begin - middle) < Math.abs(border - middle)) border = begin;
    }
    open.push(part.filter(row => cell(row, axis) >= border), part.filter(row => cell(row, axis) < border));
  }
  return groups;
}

export class TileGrouping {
  private readonly grid: SpatialTileBinner;
  private held: Held[] | null = [];
  private heldCount = 0;
  private far = 0;
  /** Row -> box of a long object, Y-up. */
  private readonly long = new Map<number, Box>();
  private readonly drawn = new GrowingBox();
  private readonly rtc: Point;

  constructor(private readonly fileSize: number, private readonly frame: ScanFrame, private readonly maxHeld = MAX_HELD) {
    this.grid = new SpatialTileBinner(fileSize);
    this.rtc = frame.needsShift ? frame.rtcZup : [0, 0, 0];
  }

  /** Tiles of the grid, at any time of the scan. */
  get tileCount(): number { return this.grid.tileCount; }

  /** Take the products of a batch. Yields the assignments that are final. */
  *add(products: ProductColumns): Generator<TileColumns> {
    const [effRtcX, effRtcY, effRtcZ] = this.rtc, { prodIds, prodRgba8, prodWorldXyz, prodUnresolvedParent } = products;
    const tile = this.grid.assignBatch({
      prodIds, prodRgba8, prodWorldXyz, prodUnresolvedParent, lengthScale: this.frame.lengthScale, effRtcX, effRtcY, effRtcZ,
    });
    const batch = { ids: tile.tileProductIds, keys: tile.tileKeys };
    if (this.held && this.heldCount + prodIds.length > this.maxHeld) {
      const held = this.held;
      this.held = null;
      this.long.clear();
      yield* batches(join(held));
    }
    if (!this.held) { yield* batches(batch); return; }
    const at = new Float32Array(3 * prodIds.length);
    for (let row = 0; row < prodIds.length; row++) at.set(this.locate(products, row), 3 * row);
    this.held.push({ ...batch, rgba: prodRgba8, at });
    this.heldCount += prodIds.length;
  }

  /** Where the product is, Y-up. Its box counts for the box of the model. */
  private locate(products: ProductColumns, row: number): Point {
    if (products.prodUnresolvedParent[row]) return [NaN, NaN, NaN];
    const { lengthScale } = this.frame, [x, y, z] = this.rtc;
    const drawn = drawnAt(products, row, lengthScale);
    if (!drawn) {
      const [px, py, pz] = products.prodWorldXyz.subarray(3 * row, 3 * row + 3);
      // As in the grid, what is no number counts as 0.
      const at = [px! * lengthScale - x, pz! * lengthScale - z, y - py! * lengthScale].map(v => Number.isFinite(v) ? v : 0) as Point;
      this.drawn.add(at, at, PRODUCT_HALF_EXTENT_M);
      return at;
    }
    const { at, min, max, far } = drawn;
    if (far) this.far++;
    const box: Box = { min: [min[0] - x, min[2] - z, y - max[1]], max: [max[0] - x, max[2] - z, y - min[1]] };
    this.drawn.add(box.min, box.max);
    if (max.some((v, axis) => v - min[axis]! >= LONG_M) && this.long.size < MAX_LONG) this.long.set(this.heldCount + row, box);
    return [at[0] - x, at[2] - z, y - at[1]];
  }

  /** All products are added. */
  finish(): GroupedTiles {
    const { grid, held } = this, totalProducts = grid.totalProducts;
    const all = join(held ?? []);
    this.held = null;
    const most = Math.max(ALWAYS_FEW, MAX_SPREAD * Math.ceil(totalProducts / tileGrid(this.fileSize).maxProducts));
    if (!held || (!placementsMislead(this.far, totalProducts) && grid.tileCount <= most)) {
      return { columns: batches(all), tiles: grid.tiles, totalProducts, boundsMinYup: grid.getBoundsMinYup(), boundsMaxYup: grid.getBoundsMaxYup() };
    }
    return { totalProducts, ...this.regroup(all, most) };
  }

  private regroup(all: Held, most: number): Omit<GroupedTiles, 'totalProducts'> {
    const { cellMetres, maxProducts } = tileGrid(this.fileSize), { ids, keys, rgba, at } = all, { long } = this;
    const rows = Uint32Array.from(ids.keys());
    const placed = rows.filter(row => !Number.isNaN(at[3 * row]!)), ordinary = placed.filter(row => !long.has(row));
    const { min, max }: Box = placed.length ? this.drawn : { min: this.grid.getBoundsMinYup(), max: this.grid.getBoundsMaxYup() };
    const tiles: UnboundedTileMeta[] = [];
    const add = (rows: Uint32Array, box: Box, flags: Pick<UnboundedTileMeta, 'suppressHlod' | 'unplaced'>) => {
      const tileId = tiles.length + 1;
      for (const row of rows) keys[row] = tileId;
      tiles.push({ tileId, min: [...box.min], max: [...box.max], productCount: rows.length, rgba8: rgba[rows[0]!]!, sampleProductId: ids[rows[0]!]!, ...flags });
    };
    if (!this.onGrid(all, ordinary, most, tiles)) {
      for (const { rows, whole } of joinCells(ordinary, at, cellMetres, maxProducts)) {
        const box = new GrowingBox();
        for (const row of rows) box.add(at.subarray(3 * row, 3 * row + 3), undefined, PRODUCT_HALF_EXTENT_M);
        // A solid box as a stand-in for a few houses in a square kilometre would hide the rest.
        add(rows, box, whole ? {} : { suppressHlod: true });
      }
    }
    for (const { rows } of joinCells(placed.filter(row => long.has(row)), at, cellMetres, maxProducts)) {
      const box = new GrowingBox();
      for (const row of rows) { const own = long.get(row)!; box.add(own.min, own.max); }
      add(rows, box, { suppressHlod: true });
    }
    const lost = rows.filter(row => Number.isNaN(at[3 * row]!));
    for (let from = 0; from < lost.length; from += maxProducts) {
      add(lost.subarray(from, from + maxProducts), { min, max }, { suppressHlod: true, unplaced: true });
    }
    return { columns: batches(all), tiles, boundsMinYup: [...min], boundsMaxYup: [...max] };
  }

  /** Put `rows` on the grid by where they are. Changes nothing if that takes too many tiles. */
  private onGrid({ ids, keys, rgba, at }: Held, rows: Uint32Array, most: number, tiles: UnboundedTileMeta[]): boolean {
    if (!this.far) return false;
    const grid = new SpatialTileBinner(this.fileSize), found = new Uint32Array(rows.length);
    for (let from = 0; from < rows.length; from += GRID_STEP) {
      const some = rows.subarray(from, from + GRID_STEP), xyz = new Float32Array(3 * some.length);
      // The grid takes IFC axes.
      some.forEach((row, i) => xyz.set([at[3 * row]!, -at[3 * row + 2]!, at[3 * row + 1]!], 3 * i));
      found.set(grid.assignBatch({
        prodIds: some.map(row => ids[row]!), prodRgba8: some.map(row => rgba[row]!), prodWorldXyz: xyz,
        prodUnresolvedParent: new Uint32Array(some.length), lengthScale: 1, effRtcX: 0, effRtcY: 0, effRtcZ: 0,
      }).tileKeys, from);
      if (grid.tileCount > most) return false;
    }
    rows.forEach((row, i) => { keys[row] = found[i]!; });
    for (const tile of grid.tiles) tiles.push(tile);
    return true;
  }
}
