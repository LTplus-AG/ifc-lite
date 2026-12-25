/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { INV_SQRT3_SAFE, clusterSubcellClique, hashCell } from './grouping-subcells.js';
import { distSq } from './math/vec3.js';
import type { Clash } from './types.js';

/** Smallest normal IEEE-754 f64 (2^-1022); subnormal `epsilonSq` uses exact direct scan. */
const MIN_NORMAL_F64 = 2.2250738585072014e-308;

/** An epsilon-cell with more points than this is crowded: its pairs are left to the sub-cells. */
const CROWDED = 16;
/** Above any count a `Uint8Array` can hold. */
const NEVER_CROWDED = 255;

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
 * Clusters on a flat open-addressed `epsilon`-grid, without JS Maps or arrays. A cell with more than
 * `limit` points is not walked any further. Returns the points that the pairs left out can consist of:
 * first every point of a crowded cell, then every other point that came to one. All pairs without a
 * point of a crowded cell are done.
 */
function clusterSparseGrid(
  bucket: readonly Clash[],
  n: number,
  epsilon: number,
  epsilonSq: number,
  limit: number,
  find: (x: number) => number,
  union: (a: number, b: number) => void,
): { members: Int32Array; crowded: number } {
  let cap = 128;
  while (cap < n * 2) cap <<= 1;
  const mask = cap - 1;
  const slotX = new Int32Array(cap);
  const slotY = new Int32Array(cap);
  const slotZ = new Int32Array(cap);
  const head = new Int32Array(cap).fill(-1);
  const next = new Int32Array(n).fill(-1);
  /** Points per slot, up to one more than the limit. */
  const count = new Uint8Array(cap);
  /** 1 = the point came to a crowded cell, 2 = it lies in one. */
  let left: Uint8Array | null = null;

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
              if (count[s] > limit) {
                left ??= new Uint8Array(n);
                left[i] = 1;
                break;
              }
              for (let j = hd; j !== -1; j = next[j]) {
                if (find(i) !== find(j) && distSq(p, bucket[j].point) <= epsilonSq) union(i, j);
              }
              break;
            }
            s = (s + 1) & mask;
          }
        }
      }
    }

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
        count[s] = 1;
        break;
      }
      if (slotX[s] === cx && slotY[s] === cy && slotZ[s] === cz) {
        next[i] = hd;
        head[s] = i;
        if (count[s] <= limit) count[s] += 1;
        break;
      }
      s = (s + 1) & mask;
    }
  }
  if (!left) return { members: new Int32Array(0), crowded: 0 };
  for (let s = 0; s < cap; s += 1) {
    if (count[s] > limit) for (let j = head[s]; j !== -1; j = next[j]) left[j] = 2;
  }
  let size = 0, crowded = 0;
  for (let i = 0; i < n; i += 1) {
    if (left[i] > 0) size += 1;
    if (left[i] === 2) crowded += 1;
  }
  const members = new Int32Array(size);
  for (let i = 0, inside = 0, near = crowded; i < n; i += 1) {
    if (left[i] === 2) members[inside++] = i;
    else if (left[i] === 1) members[near++] = i;
  }
  return { members, crowded };
}

/**
 * Exact connected-components clustering under `distSq(p, q) <= epsilonSq`.
 *
 * Uses an `epsilon`-grid with scale-safe outward-rounded neighbor bounds
 * `epsilon + 1e-13 * max(epsilon, |p_k|)`. Crowded cells, and the points that
 * reach one, are left to exact sub-cell clustering, so only crowded places pay
 * for it. Falls back to the Map grid or direct scan on extreme ranges.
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
      if (n < 16_000_000 && coordsWithinLimit(bucket, n, 2_000_000_000 * epsilon)) {
        const subCells = hSafe && coordsWithinLimit(bucket, n, 2_000_000_000 * h);
        const { members, crowded } =
          clusterSparseGrid(bucket, n, epsilon, epsilonSq, subCells ? CROWDED : NEVER_CROWDED, find, union);
        if (crowded > 0) clusterSubcellClique(bucket, members, crowded, h, epsilonSq, find, union);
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
