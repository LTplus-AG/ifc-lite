/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { distSq } from './math/vec3.js';
import type { Clash } from './types.js';

/** Smallest normal IEEE-754 f64 (2^-1022); subnormal `epsilonSq` uses exact direct scan. */
const MIN_NORMAL_F64 = 2.2250738585072014e-308;

/**
 * Sub-cell side factor `h = epsilon * INV_SQRT3_SAFE`.
 * `3 * 0.577^2 = 0.998787 < 1` leaves >1e-3 relative margin so every pair inside one
 * `h`-cell is guaranteed to satisfy `distSq <= epsilonSq` even at `|coord| = 2e9 * h`
 * (where IEEE-754 rounding in `coord / h` is < 1e-6 * h), while `epsilon / h = 1.7331 < 2`
 * keeps all pairs within `epsilon` inside `|dc| <= 2` (`[-2, +2]^3`).
 */
const INV_SQRT3_SAFE = 0.577;

/** Leave the sparse epsilon-grid once it has looked at more candidates than this, plus the allowance per point so far. */
const FREE_CANDIDATES = 4096;
const CANDIDATES_PER_POINT = 48;

/** Mixes axis by axis, so regularly spaced cells do not share their low bits and fall into one run of slots. */
function hashCell(x: number, y: number, z: number): number {
  let h = Math.imul(x, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16) ^ y, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15) ^ z, 0xc2b2ae35);
  return h ^ (h >>> 16);
}

/** Doubles an array, never beyond `limit` entries. */
function grown(source: Int32Array, limit: number): Int32Array {
  const out = new Int32Array(Math.min(limit, source.length * 2));
  out.set(source);
  return out;
}

/** Lexicographically-positive offsets in `[-2, +2]^3` (62 triples = 186 ints) so each neighbor pair is checked once. */
const FWD_OFFSETS = (() => {
  const out: number[] = [];
  for (let dx = -2; dx <= 2; dx += 1) {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dz = -2; dz <= 2; dz += 1) {
        if (dx > 0 || (dx === 0 && dy > 0) || (dx === 0 && dy === 0 && dz > 0)) {
          out.push(dx, dy, dz);
        }
      }
    }
  }
  return new Int8Array(out);
})();

function coordsWithinLimit(bucket: readonly Clash[], n: number, limit: number): boolean {
  for (let i = 0; i < n; i += 1) {
    const p = bucket[i].point;
    if (
      (Number.isFinite(p[0]) && Math.abs(p[0]) > limit) ||
      (Number.isFinite(p[1]) && Math.abs(p[1]) > limit) ||
      (Number.isFinite(p[2]) && Math.abs(p[2]) > limit)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Exact dense clustering via `h`-sub-cell cliques (`h = epsilon * INV_SQRT3_SAFE`).
 * Every occupied sub-cell is collapsed to a single union-find component on insert, then
 * occupied sub-cells probe only their 62 forward `[-2, +2]^3` neighbors, skipping already-
 * united cells and pruning disjoint cells via exact monotone AABB distance bounds. Two
 * crowded cells that pass the bounds without a pair in reach are still compared point by point.
 * Per-cell storage follows the number of occupied cells, not the number of points.
 */
function clusterSubcellClique(
  bucket: readonly Clash[],
  n: number,
  h: number,
  epsilonSq: number,
  find: (x: number) => number,
  union: (a: number, b: number) => void,
): void {
  let cap = 128;
  while (cap < n * 2) cap <<= 1;
  const mask = cap - 1;
  /** Cell number per slot, -1 = free. */
  const slots = new Int32Array(cap).fill(-1);
  const next = new Int32Array(n).fill(-1);
  let cellX: Int32Array = new Int32Array(Math.min(n, 1024));
  let cellY: Int32Array = new Int32Array(cellX.length);
  let cellZ: Int32Array = new Int32Array(cellX.length);
  let head: Int32Array = new Int32Array(cellX.length);
  let cellCount = 0;

  for (let i = 0; i < n; i += 1) {
    const p = bucket[i].point;
    const px = p[0], py = p[1], pz = p[2];
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
    const cx = Math.floor(px / h) | 0;
    const cy = Math.floor(py / h) | 0;
    const cz = Math.floor(pz / h) | 0;
    let s = hashCell(cx, cy, cz) & mask;
    while (true) {
      const cell = slots[s];
      if (cell === -1) {
        if (cellCount === head.length) {
          cellX = grown(cellX, n);
          cellY = grown(cellY, n);
          cellZ = grown(cellZ, n);
          head = grown(head, n);
        }
        cellX[cellCount] = cx;
        cellY[cellCount] = cy;
        cellZ[cellCount] = cz;
        head[cellCount] = i;
        slots[s] = cellCount;
        cellCount += 1;
        break;
      }
      if (cellX[cell] === cx && cellY[cell] === cy && cellZ[cell] === cz) {
        union(i, head[cell]);
        next[i] = head[cell];
        head[cell] = i;
        break;
      }
      s = (s + 1) & mask;
    }
  }

  const cMinX = new Float64Array(cellCount), cMaxX = new Float64Array(cellCount);
  const cMinY = new Float64Array(cellCount), cMaxY = new Float64Array(cellCount);
  const cMinZ = new Float64Array(cellCount), cMaxZ = new Float64Array(cellCount);
  for (let cid = 0; cid < cellCount; cid += 1) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = head[cid]; i !== -1; i = next[i]) {
      const p = bucket[i].point;
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[2] > maxZ) maxZ = p[2];
    }
    cMinX[cid] = minX; cMaxX[cid] = maxX;
    cMinY[cid] = minY; cMaxY[cid] = maxY;
    cMinZ[cid] = minZ; cMaxZ[cid] = maxZ;
  }

  const offLen = FWD_OFFSETS.length;
  for (let cid = 0; cid < cellCount; cid += 1) {
    const cx = cellX[cid], cy = cellY[cid], cz = cellZ[cid];
    const repA = head[cid];
    const aMinX = cMinX[cid], aMinY = cMinY[cid], aMinZ = cMinZ[cid];
    const aMaxX = cMaxX[cid], aMaxY = cMaxY[cid], aMaxZ = cMaxZ[cid];

    for (let k = 0; k < offLen; k += 3) {
      const nx = (cx + FWD_OFFSETS[k]) | 0;
      const ny = (cy + FWD_OFFSETS[k + 1]) | 0;
      const nz = (cz + FWD_OFFSETS[k + 2]) | 0;
      let sB = hashCell(nx, ny, nz) & mask;
      while (true) {
        const cidB = slots[sB];
        if (cidB === -1) break;
        if (cellX[cidB] === nx && cellY[cidB] === ny && cellZ[cidB] === nz) {
          const repB = head[cidB];
          if (find(repA) !== find(repB)) {
            const bMinX = cMinX[cidB], bMaxX = cMaxX[cidB];
            const bMinY = cMinY[cidB], bMaxY = cMaxY[cidB];
            const bMinZ = cMinZ[cidB], bMaxZ = cMaxZ[cidB];
            const dx = aMaxX < bMinX ? bMinX - aMaxX : (bMaxX < aMinX ? aMinX - bMaxX : 0);
            const dy = aMaxY < bMinY ? bMinY - aMaxY : (bMaxY < aMinY ? aMinY - bMaxY : 0);
            const dz = aMaxZ < bMinZ ? bMinZ - aMaxZ : (bMaxZ < aMinZ ? aMinZ - bMaxZ : 0);
            if (dx * dx + dy * dy + dz * dz <= epsilonSq) {
              let united = false;
              for (let i = repA; i !== -1 && !united; i = next[i]) {
                const p = bucket[i].point;
                const px = p[0], py = p[1], pz = p[2];
                const pdx = px < bMinX ? bMinX - px : (px > bMaxX ? px - bMaxX : 0);
                const pdy = py < bMinY ? bMinY - py : (py > bMaxY ? py - bMaxY : 0);
                const pdz = pz < bMinZ ? bMinZ - pz : (pz > bMaxZ ? pz - bMaxZ : 0);
                if (pdx * pdx + pdy * pdy + pdz * pdz > epsilonSq) continue;
                for (let j = repB; j !== -1; j = next[j]) {
                  if (distSq(p, bucket[j].point) <= epsilonSq) {
                    union(repA, repB);
                    united = true;
                    break;
                  }
                }
              }
            }
          }
          break;
        }
        sB = (sB + 1) & mask;
      }
    }
  }
}

/**
 * Clusters on a flat open-addressed `epsilon`-grid, without JS Maps or arrays. Returns false when
 * the points are too crowded for it; the unions made so far are correct and can be kept.
 */
function clusterSparseGrid(
  bucket: readonly Clash[],
  n: number,
  epsilon: number,
  epsilonSq: number,
  find: (x: number) => number,
  union: (a: number, b: number) => void,
): boolean {
  let cap = 128;
  while (cap < n * 2) cap <<= 1;
  const mask = cap - 1;
  const slotX = new Int32Array(cap);
  const slotY = new Int32Array(cap);
  const slotZ = new Int32Array(cap);
  const head = new Int32Array(cap).fill(-1);
  const next = new Int32Array(n).fill(-1);
  let candidatesLeft = FREE_CANDIDATES;

  for (let i = 0; i < n; i += 1) {
    const p = bucket[i].point;
    const px = p[0], py = p[1], pz = p[2];
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
    const padX = epsilon + 1e-13 * Math.max(epsilon, Math.abs(px));
    const padY = epsilon + 1e-13 * Math.max(epsilon, Math.abs(py));
    const padZ = epsilon + 1e-13 * Math.max(epsilon, Math.abs(pz));
    const xLo = Math.floor((px - padX) / epsilon) | 0;
    const xHi = Math.floor((px + padX) / epsilon) | 0;
    const yLo = Math.floor((py - padY) / epsilon) | 0;
    const yHi = Math.floor((py + padY) / epsilon) | 0;
    const zLo = Math.floor((pz - padZ) / epsilon) | 0;
    const zHi = Math.floor((pz + padZ) / epsilon) | 0;

    for (let cx = xLo; cx <= xHi; cx += 1) {
      for (let cy = yLo; cy <= yHi; cy += 1) {
        for (let cz = zLo; cz <= zHi; cz += 1) {
          let s = hashCell(cx, cy, cz) & mask;
          while (true) {
            const hd = head[s];
            if (hd === -1) break;
            if (slotX[s] === cx && slotY[s] === cy && slotZ[s] === cz) {
              for (let j = hd; j !== -1; j = next[j]) {
                candidatesLeft -= 1;
                if (find(i) !== find(j) && distSq(p, bucket[j].point) <= epsilonSq) union(i, j);
              }
              break;
            }
            s = (s + 1) & mask;
          }
        }
      }
    }

    if (candidatesLeft < 0) return false;
    candidatesLeft += CANDIDATES_PER_POINT;

    const cx = Math.floor(px / epsilon) | 0;
    const cy = Math.floor(py / epsilon) | 0;
    const cz = Math.floor(pz / epsilon) | 0;
    let s = hashCell(cx, cy, cz) & mask;
    while (true) {
      const hd = head[s];
      if (hd === -1) {
        slotX[s] = cx;
        slotY[s] = cy;
        slotZ[s] = cz;
        head[s] = i;
        break;
      }
      if (slotX[s] === cx && slotY[s] === cy && slotZ[s] === cz) {
        next[i] = hd;
        head[s] = i;
        break;
      }
      s = (s + 1) & mask;
    }
  }
  return true;
}

/**
 * Exact connected-components clustering under `distSq(p, q) <= epsilonSq`.
 *
 * Uses an adaptive 3D spatial hash: starts on the sparse `epsilon`-grid with
 * scale-safe outward-rounded neighbor bounds `epsilon + 1e-13 * max(epsilon, |p_k|)`
 * so sparse buckets pay zero extra overhead, and switches to exact `h`-sub-cell
 * clique clustering (`h = 0.577 * epsilon`) once it looks at too many
 * candidates per point, so one crowded spot in a sparse bucket causes no rebuild.
 * Falls back to the Map grid or direct scan on extreme ranges.
 */
export function clusterBucketPoints(
  bucket: readonly Clash[],
  epsilon: number,
  epsilonSq: number,
  find: (x: number) => number,
  union: (a: number, b: number) => void,
): void {
  const n = bucket.length;
  if (n <= 1) return;

  const canGrid =
    n > 64 &&
    epsilon > 0 &&
    Number.isFinite(epsilon) &&
    Number.isFinite(epsilonSq) &&
    epsilonSq >= MIN_NORMAL_F64;

  if (canGrid) {
    const maxCoord = Math.min(1e12 * epsilon, (Number.MAX_SAFE_INTEGER / 8) * epsilon);
    if (coordsWithinLimit(bucket, n, maxCoord)) {
      const h = epsilon * INV_SQRT3_SAFE;
      const hSafe =
        h > 0 &&
        Number.isFinite(h) &&
        3 * (h * 1.0001) * (h * 1.0001) < epsilonSq &&
        epsilonSq < Number.MAX_VALUE / 16;
      const int32Safe = n < 16_000_000 && hSafe && coordsWithinLimit(bucket, n, 2_000_000_000 * h);
      if (int32Safe) {
        if (!clusterSparseGrid(bucket, n, epsilon, epsilonSq, find, union)) {
          clusterSubcellClique(bucket, n, h, epsilonSq, find, union);
        }
        return;
      }

      const grid = new Map<number, Map<number, Map<number, number[]>>>();
      for (let i = 0; i < n; i += 1) {
        const p = bucket[i].point;
        const px = p[0];
        const py = p[1];
        const pz = p[2];
        if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
          continue;
        }
        const padX = epsilon + 1e-13 * Math.max(epsilon, Math.abs(px));
        const padY = epsilon + 1e-13 * Math.max(epsilon, Math.abs(py));
        const padZ = epsilon + 1e-13 * Math.max(epsilon, Math.abs(pz));
        const xLo = Math.floor((px - padX) / epsilon);
        const xHi = Math.floor((px + padX) / epsilon);
        const yLo = Math.floor((py - padY) / epsilon);
        const yHi = Math.floor((py + padY) / epsilon);
        const zLo = Math.floor((pz - padZ) / epsilon);
        const zHi = Math.floor((pz + padZ) / epsilon);

        for (let cx = xLo; cx <= xHi; cx += 1) {
          const yMap = grid.get(cx);
          if (!yMap) continue;
          for (let cy = yLo; cy <= yHi; cy += 1) {
            const zMap = yMap.get(cy);
            if (!zMap) continue;
            for (let cz = zLo; cz <= zHi; cz += 1) {
              const cell = zMap.get(cz);
              if (!cell) continue;
              for (let k = 0; k < cell.length; k += 1) {
                const j = cell[k];
                if (find(i) === find(j)) continue;
                if (distSq(p, bucket[j].point) <= epsilonSq) {
                  union(i, j);
                }
              }
            }
          }
        }

        const cx = Math.floor(px / epsilon);
        const cy = Math.floor(py / epsilon);
        const cz = Math.floor(pz / epsilon);
        let yMap = grid.get(cx);
        if (!yMap) {
          yMap = new Map();
          grid.set(cx, yMap);
        }
        let zMap = yMap.get(cy);
        if (!zMap) {
          zMap = new Map();
          yMap.set(cy, zMap);
        }
        let cell = zMap.get(cz);
        if (!cell) {
          cell = [];
          zMap.set(cz, cell);
        }
        cell.push(i);
      }
      return;
    }
  }

  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (find(i) === find(j)) continue;
      if (distSq(bucket[i].point, bucket[j].point) <= epsilonSq) {
        union(i, j);
      }
    }
  }
}
