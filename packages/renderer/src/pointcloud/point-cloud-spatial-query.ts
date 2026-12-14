/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * DDA ray-march and neighborhood query helpers for {@link PointCloudSpatialIndex}
 * (`point-cloud-spatial-index.ts`).
 */

import type { Vec3 } from '../raycaster.js';

/**
 * Cell coordinates are packed RELATIVE to the first indexed point's cell
 * (`cellOrigin*` below), clamped to ±`CELL_KEY_BIAS` cells per axis. The
 * relative range must be small enough that the packed triple stays an
 * EXACT f64 integer: with a per-axis range of 2^17 the maximum key is
 * (2^17)^3 = 2^51 < 2^53, so distinct cells always get distinct keys.
 *
 * ±2^16 relative cells at the default 0.5 m cell size covers ±32.7 km
 * around the first point — beyond any physically plausible single scan.
 * Points outside that window clamp onto the boundary cells (they merge
 * buckets there, degrading gracefully instead of breaking).
 */
export const CELL_KEY_BIAS = 1 << 16; // 65,536 cells = ±32.7 km at 0.5 m cells
export const CELL_KEY_RANGE = CELL_KEY_BIAS * 2; // 2^17 per axis → max key 2^51, f64-exact

/**
 * Cap on the per-visited-cell neighborhood dilation radius, in cells
 * (issue #1860 review finding 1). Capped so a single visited cell never tests
 * more than `(2*4+1)^3 = 729` cells worst case.
 */
const MAX_DILATION_RADIUS_CELLS = 4;

/**
 * Absolute cap on DDA march steps per query (CodeRabbit CLI review,
 * PR #1875). Bounds worst-case query work independent of the cloud's
 * geographic extent.
 */
const MAX_MARCH_CELLS = 8192;

/** √3 — a cube cell's diagonal in units of its edge length. */
const CELL_DIAGONAL = Math.sqrt(3);

/** One inserted chunk: a retained position buffer plus its global-id offset. */
export interface IndexedChunk {
  positions: Float32Array;
  /**
   * Per-point LAS classification codes, retained so `queryRay` can skip
   * points the splat shader currently hides via the class visibility
   * mask (#1783) — otherwise the measure tool would snap to invisible
   * scan data. `null` when the source chunk carried no classifications;
   * those points behave as class 0, mirroring the GPU vertex packing
   * (`appendPointSubBuffer` writes class 0 for classification-free
   * chunks, so the shader masks them under bit 0 too).
   */
  classifications: Uint8Array | null;
  count: number;
  /** Global point id of this chunk's point 0 (cumulative across chunks). */
  startId: number;
}

export interface PointCloudRayHit {
  /** World-space position of the snapped point. */
  position: Vec3;
  /** True distance along the ray (world units) to the snapped point. */
  distance: number;
}

export interface SpatialGridView {
  readonly cellSize: number;
  readonly cells: ReadonlyMap<number, readonly number[]>;
  readonly chunks: readonly IndexedChunk[];
  readonly bounds: { min: Vec3; max: Vec3 };
  readonly cellOriginX: number;
  readonly cellOriginY: number;
  readonly cellOriginZ: number;
}

/** Clamp a relative cell coordinate into the packable per-axis window. */
function clampRelCell(c: number): number {
  return c < -CELL_KEY_BIAS ? -CELL_KEY_BIAS : c >= CELL_KEY_BIAS ? CELL_KEY_BIAS - 1 : c;
}

/** Pack ABSOLUTE cell coordinates into one exact-integer key relative to `(originX, originY, originZ)`. */
export function packRelativeCellKey(
  cx: number,
  cy: number,
  cz: number,
  originX: number,
  originY: number,
  originZ: number,
): number {
  const ux = clampRelCell(cx - originX) + CELL_KEY_BIAS;
  const uy = clampRelCell(cy - originY) + CELL_KEY_BIAS;
  const uz = clampRelCell(cz - originZ) + CELL_KEY_BIAS;
  return (ux * CELL_KEY_RANGE + uy) * CELL_KEY_RANGE + uz;
}

/**
 * Is `classId` visible under a normalized 8-word class bitmask?
 * (`undefined`/missing words default to visible, matching `normalizeClassMask`.)
 */
function classVisible(classMask: Uint32Array | null | undefined, classId: number): boolean {
  if (!classMask) return true;
  const word = classMask[classId >> 5];
  if (word === undefined) return true;
  return ((word >>> (classId & 31)) & 1) === 1;
}

/** Axis-aligned ray/box entry+exit distances, or null on a miss. */
function rayBoxEntryExit(
  origin: Vec3,
  dir: Vec3,
  box: { min: Vec3; max: Vec3 },
): { tMin: number; tMax: number } | null {
  let tMin = -Infinity;
  let tMax = Infinity;
  const axes: ReadonlyArray<keyof Vec3> = ['x', 'y', 'z'];
  for (const ax of axes) {
    const o = origin[ax];
    const d = dir[ax];
    if (Math.abs(d) < 1e-12) {
      if (o < box.min[ax] || o > box.max[ax]) return null;
      continue;
    }
    let t1 = (box.min[ax] - o) / d;
    let t2 = (box.max[ax] - o) / d;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }
  if (tMax < 0) return null;
  return { tMin, tMax };
}

/** Resolve a global point id to its owning chunk, or null. */
function chunkForPoint(chunks: readonly IndexedChunk[], globalId: number): IndexedChunk | null {
  // Chunks are appended in id order, so `startId` is sorted ascending —
  // binary search for the owning chunk (dense buckets can resolve
  // thousands of ids per query; a linear chunk scan would multiply
  // that by the chunk count, ~150 for a 30M-point stream).
  let lo = 0;
  let hi = chunks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (chunks[mid].startId <= globalId) lo = mid;
    else hi = mid - 1;
  }
  const c = chunks[lo];
  if (c && globalId >= c.startId && globalId < c.startId + c.count) return c;
  // Unreachable: every id in `cells` was handed out by this instance.
  return null;
}

function testPoint(
  p: Vec3,
  origin: Vec3,
  dir: Vec3,
  maxDistance: number,
  toleranceAt: (t: number) => number,
): PointCloudRayHit | null {
  const vx = p.x - origin.x;
  const vy = p.y - origin.y;
  const vz = p.z - origin.z;
  // t = distance along the ray to the closest approach point (dir is
  // assumed unit length — true for every ray this module receives,
  // see raycast-engine.ts / camera-projection.ts unprojectToRay).
  const t = vx * dir.x + vy * dir.y + vz * dir.z;
  if (t < 0 || t > maxDistance) return null; // behind camera, or past the caller's bound
  const px = origin.x + dir.x * t;
  const py = origin.y + dir.y * t;
  const pz = origin.z + dir.z * t;
  const dx = p.x - px;
  const dy = p.y - py;
  const dz = p.z - pz;
  const perp = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (perp > toleranceAt(t)) return null;
  return { position: p, distance: t };
}

/**
 * Test points in the dilated cell block around `(cx, cy, cz)`, skipping
 * cells already visited by an earlier step of the same query.
 */
function testCellNeighborhood(
  grid: SpatialGridView,
  cx: number,
  cy: number,
  cz: number,
  radiusCells: number,
  origin: Vec3,
  dir: Vec3,
  maxDistance: number,
  toleranceAt: (t: number) => number,
  classMask: Uint32Array | null | undefined,
  visited: Set<number>,
  best: { hit: PointCloudRayHit | null },
  slabAxis: -1 | 0 | 1 | 2 = -1,
  slabDir: -1 | 1 = 1,
  accept?: (point: Vec3) => boolean,
): void {
  const r = radiusCells;
  const lead = slabDir * r;
  const xLo = slabAxis === 0 ? lead : -r;
  const xHi = slabAxis === 0 ? lead : r;
  const yLo = slabAxis === 1 ? lead : -r;
  const yHi = slabAxis === 1 ? lead : r;
  const zLo = slabAxis === 2 ? lead : -r;
  const zHi = slabAxis === 2 ? lead : r;
  for (let dx = xLo; dx <= xHi; dx++) {
    for (let dy = yLo; dy <= yHi; dy++) {
      for (let dz = zLo; dz <= zHi; dz++) {
        const key = packRelativeCellKey(
          cx + dx,
          cy + dy,
          cz + dz,
          grid.cellOriginX,
          grid.cellOriginY,
          grid.cellOriginZ,
        );
        // The `visited` dedup is only worth paying for FULL-block scans
        // (first cell / radius changes): a leading slab is disjoint from
        // every earlier block by construction. Skipping the Set here removes
        // two hash operations per probed cell — the dominant cost of long marches.
        if (slabAxis === -1) {
          if (visited.has(key)) continue;
          visited.add(key);
        }
        const bucket = grid.cells.get(key);
        if (!bucket) continue;
        for (const globalId of bucket) {
          const chunk = chunkForPoint(grid.chunks, globalId);
          if (!chunk) continue;
          const local = globalId - chunk.startId;
          // Skip points the splat shader currently hides via the LAS
          // class visibility mask (#1783) — the measure tool must not
          // snap to invisible scan data. Classification-free chunks
          // are class 0, mirroring the GPU vertex packing.
          const classId = chunk.classifications ? chunk.classifications[local] : 0;
          if (!classVisible(classMask, classId)) continue;
          const o = local * 3;
          const p = { x: chunk.positions[o], y: chunk.positions[o + 1], z: chunk.positions[o + 2] };
          const hit = testPoint(p, origin, dir, maxDistance, toleranceAt);
          if (hit && (!best.hit || hit.distance < best.hit.distance) && (!accept || accept(p))) best.hit = hit;
        }
      }
    }
  }
}

export function querySpatialGridRay(
  grid: SpatialGridView,
  origin: Vec3,
  dir: Vec3,
  maxDistance: number,
  toleranceAt: (t: number) => number,
  classMask?: Uint32Array | null,
  accept?: (point: Vec3) => boolean,
): PointCloudRayHit | null {
  const { bounds, cellSize: cs } = grid;
  // Pad the coarse bounding-box cull by the MAX dilation radius, not one
  // cell: `bounds` is the exact (often near-zero-thickness, e.g. a flat
  // wall scan) extent of the points, so an UNPADDED test rejects a ray
  // passing just outside the box though a point within tolerance sits
  // past its face. The per-cell radius below grows up to
  // `MAX_DILATION_RADIUS_CELLS` at long range, so the cull pads the same
  // or a near-miss at the cloud's edge is rejected before the march starts.
  const maxPad = MAX_DILATION_RADIUS_CELLS * cs;
  const paddedBounds = {
    min: { x: bounds.min.x - maxPad, y: bounds.min.y - maxPad, z: bounds.min.z - maxPad },
    max: { x: bounds.max.x + maxPad, y: bounds.max.y + maxPad, z: bounds.max.z + maxPad },
  };

  const entry = rayBoxEntryExit(origin, dir, paddedBounds);
  if (!entry) return null;
  const tMin = Math.max(0, entry.tMin);
  const tMax = Math.min(maxDistance, entry.tMax);
  if (tMax < tMin) return null;

  const startX = origin.x + dir.x * tMin;
  const startY = origin.y + dir.y * tMin;
  const startZ = origin.z + dir.z * tMin;

  let cx = Math.floor(startX / cs);
  let cy = Math.floor(startY / cs);
  let cz = Math.floor(startZ / cs);

  const stepX = dir.x > 0 ? 1 : dir.x < 0 ? -1 : 0;
  const stepY = dir.y > 0 ? 1 : dir.y < 0 ? -1 : 0;
  const stepZ = dir.z > 0 ? 1 : dir.z < 0 ? -1 : 0;

  const axisTMax = (o: number, d: number, cell: number): number => {
    if (d === 0) return Infinity;
    const boundary = d > 0 ? (cell + 1) * cs : cell * cs;
    return (boundary - o) / d;
  };
  const axisTDelta = (d: number): number => (d === 0 ? Infinity : Math.abs(cs / d));

  let tMaxX = axisTMax(origin.x, dir.x, cx);
  let tMaxY = axisTMax(origin.y, dir.y, cy);
  let tMaxZ = axisTMax(origin.z, dir.z, cz);
  const tDeltaX = axisTDelta(dir.x);
  const tDeltaY = axisTDelta(dir.y);
  const tDeltaZ = axisTDelta(dir.z);

  const best: { hit: PointCloudRayHit | null } = { hit: null };
  const visited = new Set<number>();
  let t = tMin;
  // Largest dilation radius (in cells) used by any step so far — the
  // early-break margin below must use this, not a fixed 1, since a
  // hit found under a wide (long-range) radius could still have a
  // nearer neighbor one radius-worth of cells further along the ray.
  let maxRadiusUsed = 1;

  // Safety cap: bounds the loop even if DDA step math misbehaves at a
  // grazing angle, AND bounds worst-case work per query via `MAX_MARCH_CELLS`.
  const maxSteps = Math.min(MAX_MARCH_CELLS, 8 + Math.ceil((tMax - tMin) / cs) * 3);
  let steppedAxis: -1 | 0 | 1 | 2 = -1;
  let steppedDir: -1 | 1 = 1;
  let prevRadius = 0;
  for (let step = 0; step < maxSteps && t <= tMax; step++) {
    // Dilation radius covering toleranceAt(t) at THIS cell's ray parameter.
    const tolWorld = toleranceAt(Math.max(0, t));
    const radius = Math.min(
      MAX_DILATION_RADIUS_CELLS,
      Math.max(1, Math.ceil(tolWorld / cs)),
    );
    if (radius > maxRadiusUsed) maxRadiusUsed = radius;

    const slabAxis = radius === prevRadius ? steppedAxis : -1;
    testCellNeighborhood(
      grid,
      cx,
      cy,
      cz,
      radius,
      origin,
      dir,
      tMax,
      toleranceAt,
      classMask,
      visited,
      best,
      slabAxis,
      steppedDir,
      accept,
    );
    prevRadius = radius;

    // DDA visits cells in non-decreasing t order, so once we have a
    // hit and have advanced well past it, no later cell can hold a
    // nearer point — stop early instead of walking to tMax.
    const breakMargin = (maxRadiusUsed + 1) * cs * CELL_DIAGONAL;
    if (best.hit && t > best.hit.distance + breakMargin) break;

    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        t = tMaxX;
        cx += stepX;
        tMaxX += tDeltaX;
        steppedAxis = 0;
        steppedDir = stepX < 0 ? -1 : 1;
      } else {
        t = tMaxZ;
        cz += stepZ;
        tMaxZ += tDeltaZ;
        steppedAxis = 2;
        steppedDir = stepZ < 0 ? -1 : 1;
      }
    } else if (tMaxY < tMaxZ) {
      t = tMaxY;
      cy += stepY;
      tMaxY += tDeltaY;
      steppedAxis = 1;
      steppedDir = stepY < 0 ? -1 : 1;
    } else {
      t = tMaxZ;
      cz += stepZ;
      tMaxZ += tDeltaZ;
      steppedAxis = 2;
      steppedDir = stepZ < 0 ? -1 : 1;
    }
  }
  return best.hit;
}
