/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CPU spatial index over one point-cloud asset's positions (issue #1860).
 *
 * The measure tool picks by CPU ray-casting triangle meshes
 * (`scene-raycaster.ts` / `raycast-engine.ts`); point clouds never
 * participate because their positions are packed straight into a GPU
 * vertex buffer and discarded (`point-cloud-node.ts` `appendChunkToNode`
 * never retains the source `Float32Array`). This index is built
 * incrementally as chunks stream in (or on the one-shot IFCx upload
 * path) and keeps just enough CPU-side state to answer "which real scan
 * point is closest to this ray, within a screen-space tolerance".
 *
 * Storage: a coarse uniform voxel grid. Points bucket into
 * `floor(coord / cellSize)` cells, keyed by a single packed integer
 * (`packKey`) so the grid is a plain `Map<number, number[]>` — no
 * string hashing, and no need to know the cloud's final extent up
 * front. Keys are packed relative to the FIRST indexed point's cell so
 * they stay exact f64 integers even for un-rebased georeferenced clouds
 * (LV95 / UTM eastings in the millions of metres); see `CELL_KEY_BIAS`.
 *
 * Memory: each inserted chunk's `Float32Array` is kept BY REFERENCE
 * (never copied) — it would otherwise be garbage immediately after
 * `appendChunkToNode` finishes packing it into the GPU buffer, so
 * retaining it here is the only reason it survives. That is an
 * unavoidable 12 bytes/point (three f32) if snapping is to hit real
 * points rather than an approximation. The grid itself adds roughly
 * 8 bytes/point (one array slot per point, across however many cells)
 * plus a small constant per occupied cell — a few MB per million
 * points at typical scan density. The safety valve on extreme
 * (tens-of-millions-of-points) clouds has two independent limbs:
 * `DEFAULT_MAX_INDEXED_POINTS` bounds retained position memory (it
 * binds on dense scans), and `DEFAULT_MAX_INDEXED_CELLS` bounds the
 * `cells` Map itself below V8's 2^24-entry ceiling (it binds on sparse
 * clouds, where occupied cells track the point count nearly 1:1).
 *
 * Query: `queryRay` walks cells in ray-marching (Amanatides & Woo DDA)
 * order, so cost is O(cells touched along the ray), not O(points) —
 * a query over a 50M-point cloud still only tests a handful of cells.
 */

import type { Vec3 } from '../raycaster.js';
import {
  packRelativeCellKey,
  querySpatialGridRay,
  type IndexedChunk,
  type PointCloudRayHit,
} from './point-cloud-spatial-query.js';

export type { PointCloudRayHit } from './point-cloud-spatial-query.js';

/**
 * Default cell edge, metres. Coarse relative to typical scan spacing
 * (millimetres to a few centimetres) so a query rarely visits more than
 * a handful of cells, while small enough that a query near building
 * scale doesn't degenerate into "search almost everything".
 */
export const DEFAULT_POINTCLOUD_INDEX_CELL_SIZE = 0.5;

/**
 * Hard cap on how many points a single index will hold. Beyond this,
 * further inserted points still upload to the GPU normally (rendering
 * is unaffected) but are simply not indexed, so the measure tool can't
 * snap to them. This is the "last resort" from the design brief: full,
 * uncapped indexing is strongly preferred (snapping wants real points),
 * so this only bites on genuinely extreme clouds — at ~20 bytes/point
 * of CPU overhead (12 bytes retained positions + ~8 bytes grid), 30M
 * points is already ~600 MB of additional retained memory.
 *
 * This limb bounds RETAINED POSITION MEMORY. It does NOT bound the size
 * of the `cells` Map — see `DEFAULT_MAX_INDEXED_CELLS`, which binds
 * first on sparse clouds.
 */
export const DEFAULT_MAX_INDEXED_POINTS = 30_000_000;

/**
 * V8's hard ceiling on `Map`/`Set` entry count: exactly 2^24 entries,
 * after which `set()` throws `RangeError: Map maximum size exceeded`.
 * This is an engine limit, not a memory limit — it fires with gigabytes
 * of heap still free, and it is not catchable anywhere useful (it would
 * abort a streaming chunk insert mid-cloud).
 */
export const V8_MAP_MAX_ENTRIES = 2 ** 24; // 16,777,216

/**
 * Hard cap on how many OCCUPIED CELLS the grid will create — the second
 * limb of the memory safety valve, and the one that actually protects
 * the `cells` Map.
 *
 * `DEFAULT_MAX_INDEXED_POINTS` alone does not bound the Map, because
 * `insertRange` creates at most one new cell per indexed point and, on a
 * SPARSE cloud, very nearly one per point: airborne LiDAR at 1-20
 * points/m^2, or a coarse site scan, puts on the order of one point in
 * each 0.5 m cell (`DEFAULT_POINTCLOUD_INDEX_CELL_SIZE`), so occupied
 * cells track the point count almost 1:1. The worst case is therefore
 * `cells === points`, and a 30M-point cap sits ABOVE `V8_MAP_MAX_ENTRIES`
 * — the Map throws at 16,777,216 cells, i.e. the valve could never bind
 * on exactly the clouds it was written for. Dense terrestrial scans put
 * thousands of points in a cell and never come close, which is why the
 * gap survived.
 *
 * The two limbs bound different resources and neither implies the other:
 * a sparse cloud exhausts cells long before points; a dense one exhausts
 * points with a tiny grid. Both are enforced.
 *
 * Chosen 1M cells below the engine limit: high enough that it binds only
 * where V8 would otherwise have thrown (no cloud that indexes fully today
 * loses coverage), with headroom so the grid never races the ceiling.
 */
export const DEFAULT_MAX_INDEXED_CELLS = V8_MAP_MAX_ENTRIES - (1 << 20); // 15,728,640

/**
 * CPU spatial index for one point-cloud asset. Insert incrementally via
 * `insertRange` as chunks stream in; query via `queryRay`. Not thread
 * safe (single-threaded main-thread structure, matching the renderer).
 */
export class PointCloudSpatialIndex {
  private readonly cellSize: number;
  private readonly maxIndexedPoints: number;
  private readonly maxIndexedCells: number;
  private readonly cells = new Map<number, number[]>();
  private chunks: IndexedChunk[] = [];
  private total = 0;
  /** Set once a point needed a cell the grid had no room left to create. */
  private cellsExhausted = false;

  private minX = Infinity;
  private minY = Infinity;
  private minZ = Infinity;
  private maxX = -Infinity;
  private maxY = -Infinity;
  private maxZ = -Infinity;

  /**
   * Cell coordinates of the first indexed point — the origin every packed
   * cell key is relative to (see `CELL_KEY_BIAS`). Rebasing per index keeps
   * keys f64-exact even for un-rebased georeferenced clouds (e.g. Swiss
   * LV95 eastings ~2.6e6 m → absolute cell ~5.2e6, far outside any
   * absolute packing window, but within ±2^16 cells of the cloud's own
   * first point).
   */
  private cellOriginX = 0;
  private cellOriginY = 0;
  private cellOriginZ = 0;
  private hasCellOrigin = false;

  /** Pack ABSOLUTE cell coordinates into one exact-integer key. */
  private packKey(cx: number, cy: number, cz: number): number {
    return packRelativeCellKey(cx, cy, cz, this.cellOriginX, this.cellOriginY, this.cellOriginZ);
  }

  constructor(
    cellSize: number = DEFAULT_POINTCLOUD_INDEX_CELL_SIZE,
    maxIndexedPoints: number = DEFAULT_MAX_INDEXED_POINTS,
    maxIndexedCells: number = DEFAULT_MAX_INDEXED_CELLS,
  ) {
    this.cellSize = cellSize > 0 && Number.isFinite(cellSize) ? cellSize : DEFAULT_POINTCLOUD_INDEX_CELL_SIZE;
    this.maxIndexedPoints =
      maxIndexedPoints > 0 && Number.isFinite(maxIndexedPoints)
        ? Math.floor(maxIndexedPoints)
        : DEFAULT_MAX_INDEXED_POINTS;
    // Clamped BELOW the engine ceiling unconditionally: a caller that asks
    // for more cells than V8 can hold gets a bounded index, never a throw.
    const requestedCells =
      maxIndexedCells > 0 && Number.isFinite(maxIndexedCells)
        ? Math.floor(maxIndexedCells)
        : DEFAULT_MAX_INDEXED_CELLS;
    this.maxIndexedCells = Math.min(requestedCells, V8_MAP_MAX_ENTRIES - 1);
  }

  /** Total number of points currently indexed (may be less than the
   *  asset's true point count once `maxIndexedPoints` is hit). */
  get pointCount(): number {
    return this.total;
  }

  /** Number of occupied grid cells — the `cells` Map's entry count. */
  get cellCount(): number {
    return this.cells.size;
  }

  /**
   * The effective occupied-cell budget after clamping — always strictly
   * below `V8_MAP_MAX_ENTRIES`, whatever the caller asked for.
   */
  get cellCapacity(): number {
    return this.maxIndexedCells;
  }

  /**
   * Which limb of the safety valve closed the index, or `null` while it
   * is still accepting points. `'cells'` means the grid ran out of room
   * for new occupied cells (sparse cloud); `'points'` means the retained
   * position budget ran out (dense cloud). Callers can surface this to
   * explain why the measure tool stops snapping past a certain point.
   */
  get capReason(): 'points' | 'cells' | null {
    if (this.cellsExhausted) return 'cells';
    return this.total >= this.maxIndexedPoints ? 'points' : null;
  }

  /** True once further inserts are dropped (memory safety valve). */
  get isCapped(): boolean {
    return this.capReason !== null;
  }

  /**
   * Report the valve binding. Called at the tail of `insertRange`, which
   * returns early once `isCapped`, so this fires exactly once per index
   * (not once per streamed chunk). Truncating the index silently
   * would make degraded picking indistinguishable from "the measure tool
   * is broken", so the outcome is always announced with the numbers and
   * the reason.
   */
  private reportCapIfBound(): void {
    const reason = this.capReason;
    if (!reason) return;
    console.warn(
      `[PointCloudSpatialIndex] measure-snap index closed at its ${reason} limit ` +
        `(${this.total} points in ${this.cells.size} cells, cell size ${this.cellSize} m). ` +
        `Later points still render, but the measure tool cannot snap to them.`,
    );
  }

  /**
   * Insert the first `count` xyz triples of `positions` (renderer/world
   * space — the same frame `queryRay` expects). Keeps `positions` (and
   * `classifications`, when given) BY REFERENCE; the caller must not
   * mutate them afterwards. A no-op once either cap has bound (see class
   * docs) — points beyond the cap render normally but are not indexed
   * for picking. When a chunk CROSSES either cap, only the accepted
   * prefix is retained (copied) so the cap genuinely bounds retained
   * memory — keeping the whole source array by reference would retain
   * e.g. a 100M-point one-shot chunk's full 1.2 GB for a 30M-point cap.
   *
   * Two caps apply (see `DEFAULT_MAX_INDEXED_POINTS` and
   * `DEFAULT_MAX_INDEXED_CELLS`): whichever binds first closes the index.
   */
  insertRange(positions: Float32Array, count: number, classifications?: Uint8Array | null): void {
    if (count <= 0 || this.isCapped) return;
    const room = Math.min(count, this.maxIndexedPoints - this.total);
    const startId = this.total;
    // Index first, then record the chunk: the cell cap can stop us part
    // way through, and only the prefix we actually indexed may be retained.
    let accepted = room;
    for (let i = 0; i < room; i++) {
      const o = i * 3;
      const x = positions[o];
      const y = positions[o + 1];
      const z = positions[o + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const cx = Math.floor(x / this.cellSize);
      const cy = Math.floor(y / this.cellSize);
      const cz = Math.floor(z / this.cellSize);
      if (!this.hasCellOrigin) {
        this.cellOriginX = cx;
        this.cellOriginY = cy;
        this.cellOriginZ = cz;
        this.hasCellOrigin = true;
      }
      const key = this.packKey(cx, cy, cz);
      let bucket = this.cells.get(key);
      if (!bucket) {
        // A point landing in an ALREADY occupied cell costs no Map entry,
        // so the cap is only consulted where a new entry would be created.
        if (this.cells.size >= this.maxIndexedCells) {
          this.cellsExhausted = true;
          accepted = i;
          break;
        }
        bucket = [];
        this.cells.set(key, bucket);
      }
      // Bounds fold in only points that are actually indexed, so `getBounds`
      // never advertises a region `queryRay` cannot reach.
      if (x < this.minX) this.minX = x;
      if (x > this.maxX) this.maxX = x;
      if (y < this.minY) this.minY = y;
      if (y > this.maxY) this.maxY = y;
      if (z < this.minZ) this.minZ = z;
      if (z > this.maxZ) this.maxZ = z;
      bucket.push(startId + i);
    }
    if (accepted <= 0) {
      this.reportCapIfBound();
      return;
    }
    const truncated = accepted < count;
    this.chunks.push({
      positions: truncated ? positions.slice(0, accepted * 3) : positions,
      classifications: classifications
        ? (truncated ? classifications.slice(0, accepted) : classifications)
        : null,
      count: accepted,
      startId,
    });
    this.total += accepted;
    this.reportCapIfBound();
  }

  /** World-space bounds of every indexed point, or null when empty. */
  getBounds(): { min: Vec3; max: Vec3 } | null {
    if (this.total === 0 || !Number.isFinite(this.minX)) return null;
    return {
      min: { x: this.minX, y: this.minY, z: this.minZ },
      max: { x: this.maxX, y: this.maxY, z: this.maxZ },
    };
  }

  /**
   * Nearest indexed point to `ray` (origin + unit `dir`) within
   * `toleranceAt(t)` world units of the ray axis at depth `t`,
   * restricted to `[0, maxDistance]`. Returns the candidate with the
   * SMALLEST `t` (nearest along the ray) among everything within
   * tolerance — not necessarily the one closest to the ray's infinite
   * line — matching how a real surface point would occlude anything
   * behind it.
   *
   * O(cells touched) via an Amanatides & Woo DDA march from the ray's
   * entry into the index's bounding box. `toleranceAt(t)` grows with
   * depth, so each visited cell's neighborhood dilation radius is
   * recomputed from `toleranceAt` at that cell's ray parameter —
   * `clamp(ceil(toleranceAt(t)/cellSize), 1, MAX_DILATION_RADIUS_CELLS)`
   * — instead of a fixed +-1 cell, so a point within the true
   * screen-space tolerance is never missed just because it's more than
   * half a cell off the ray's exact cell path at long range (#1860
   * review finding 1). Marching stops one cell past the first
   * tolerance hit (using the largest radius seen so far, conservative),
   * since DDA visits cells in non-decreasing ray-parameter order.
   */
  queryRay(
    origin: Vec3,
    dir: Vec3,
    maxDistance: number,
    toleranceAt: (t: number) => number,
    /** Normalized 8-word LAS class visibility bitmask (#1783); points of
     *  hidden classes are skipped. Omit/null for "everything visible". */
    classMask?: Uint32Array | null,
    /** Skips a point without ending the search, so a section-clipped point cannot shadow a visible one behind it. */
    accept?: (point: Vec3) => boolean,
  ): PointCloudRayHit | null {
    if (this.total === 0 || maxDistance <= 0) return null;
    const bounds = this.getBounds();
    if (!bounds) return null;
    return querySpatialGridRay(
      {
        cellSize: this.cellSize,
        cells: this.cells,
        chunks: this.chunks,
        bounds,
        cellOriginX: this.cellOriginX,
        cellOriginY: this.cellOriginY,
        cellOriginZ: this.cellOriginZ,
      },
      origin,
      dir,
      maxDistance,
      toleranceAt,
      classMask,
      accept,
    );
  }

  /** Drop every retained position array and grid bucket. Call when the
   *  owning PointCloudNode is destroyed so nothing outlives its GPU
   *  resources (see `destroyNode` in point-cloud-node.ts). */
  dispose(): void {
    this.cells.clear();
    this.chunks = [];
    this.total = 0;
    this.cellsExhausted = false;
    this.minX = this.minY = this.minZ = Infinity;
    this.maxX = this.maxY = this.maxZ = -Infinity;
    this.cellOriginX = this.cellOriginY = this.cellOriginZ = 0;
    this.hasCellOrigin = false;
  }
}
