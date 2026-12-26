/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { distSq } from './math/vec3.js';
import type { Clash } from './types.js';

/**
 * Sub-cell side factor `h = epsilon * INV_SQRT3_SAFE`.
 * `3 * 0.577^2 = 0.998787 < 1` leaves >1e-3 relative margin so every pair inside one
 * `h`-cell is guaranteed to satisfy `distSq <= epsilonSq` even at `|coord| = 2e9 * h`
 * (where IEEE-754 rounding in `coord / h` is < 1e-6 * h), while `epsilon / h = 1.7331 < 2`
 * keeps all pairs within `epsilon` inside `|dc| <= 2` (`[-2, +2]^3`).
 */
export const INV_SQRT3_SAFE = 0.577;

/** Mixes axis by axis, so regularly spaced cells do not share their low bits and fall into one run of slots. */
export function hashCell(x: number, y: number, z: number): number {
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

/** All 124 offsets in `[-2, +2]^3` but `(0, 0, 0)`, as triples. The second half is the first one negated. */
const OFFSETS = (() => {
  const forward: number[] = [];
  for (let dx = 0; dx <= 2; dx += 1) {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dz = -2; dz <= 2; dz += 1) {
        if (dx > 0 || dy > 0 || (dy === 0 && dz > 0)) forward.push(dx, dy, dz);
      }
    }
  }
  return new Int8Array([...forward, ...forward.map((d) => -d)]);
})();

/**
 * Exact dense clustering of the points `members` via `h`-sub-cell cliques (`h = epsilon * INV_SQRT3_SAFE`).
 * Every occupied sub-cell is collapsed to a single union-find component on insert. Only the
 * sub-cells with one of the first `crowded` members then look at their neighbors (pairs without
 * such a member are the caller's), skipping already-united cells and pruning disjoint cells via
 * exact monotone AABB distance bounds. Two cells that pass the bounds without a pair in reach
 * are still compared point by point.
 * Per-cell storage follows the number of occupied cells, not the number of points.
 */
export function clusterSubcellClique(
  bucket: readonly Clash[],
  members: Int32Array,
  crowded: number,
  h: number,
  epsilonSq: number,
  find: (x: number) => number,
  union: (a: number, b: number) => void,
): void {
  const n = members.length;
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
  /** Cells with a crowded member have the lowest numbers, because those members come first. */
  let crowdedCells = 0;

  for (let i = 0; i < n; i += 1) {
    const p = bucket[members[i]].point;
    const cx = Math.floor(p[0] / h) | 0;
    const cy = Math.floor(p[1] / h) | 0;
    const cz = Math.floor(p[2] / h) | 0;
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
        union(members[i], members[head[cell]]);
        next[i] = head[cell];
        head[cell] = i;
        break;
      }
      s = (s + 1) & mask;
    }
    if (i < crowded) crowdedCells = cellCount;
  }

  const cMinX = new Float64Array(cellCount), cMaxX = new Float64Array(cellCount);
  const cMinY = new Float64Array(cellCount), cMaxY = new Float64Array(cellCount);
  const cMinZ = new Float64Array(cellCount), cMaxZ = new Float64Array(cellCount);
  for (let cid = 0; cid < cellCount; cid += 1) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = head[cid]; i !== -1; i = next[i]) {
      const p = bucket[members[i]].point;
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

  /** Two crowded cells meet once, in the forward half. */
  const half = OFFSETS.length / 2;
  const offsets = crowdedCells < cellCount ? OFFSETS.length : half;
  for (let cid = 0; cid < crowdedCells; cid += 1) {
    const cx = cellX[cid], cy = cellY[cid], cz = cellZ[cid];
    const repA = head[cid];
    const aMinX = cMinX[cid], aMinY = cMinY[cid], aMinZ = cMinZ[cid];
    const aMaxX = cMaxX[cid], aMaxY = cMaxY[cid], aMaxZ = cMaxZ[cid];

    for (let k = 0; k < offsets; k += 3) {
      const nx = (cx + OFFSETS[k]) | 0;
      const ny = (cy + OFFSETS[k + 1]) | 0;
      const nz = (cz + OFFSETS[k + 2]) | 0;
      let sB = hashCell(nx, ny, nz) & mask;
      while (true) {
        const cidB = slots[sB];
        if (cidB === -1) break;
        if (cellX[cidB] === nx && cellY[cidB] === ny && cellZ[cidB] === nz) {
          const repB = head[cidB];
          if (k >= half && cidB < crowdedCells) break;
          if (find(members[repA]) !== find(members[repB])) {
            const bMinX = cMinX[cidB], bMaxX = cMaxX[cidB];
            const bMinY = cMinY[cidB], bMaxY = cMaxY[cidB];
            const bMinZ = cMinZ[cidB], bMaxZ = cMaxZ[cidB];
            const dx = aMaxX < bMinX ? bMinX - aMaxX : (bMaxX < aMinX ? aMinX - bMaxX : 0);
            const dy = aMaxY < bMinY ? bMinY - aMaxY : (bMaxY < aMinY ? aMinY - bMaxY : 0);
            const dz = aMaxZ < bMinZ ? bMinZ - aMaxZ : (bMaxZ < aMinZ ? aMinZ - bMaxZ : 0);
            if (dx * dx + dy * dy + dz * dz <= epsilonSq) {
              let united = false;
              for (let i = repA; i !== -1 && !united; i = next[i]) {
                const p = bucket[members[i]].point;
                const px = p[0], py = p[1], pz = p[2];
                const pdx = px < bMinX ? bMinX - px : (px > bMaxX ? px - bMaxX : 0);
                const pdy = py < bMinY ? bMinY - py : (py > bMaxY ? py - bMaxY : 0);
                const pdz = pz < bMinZ ? bMinZ - pz : (pz > bMaxZ ? pz - bMaxZ : 0);
                if (pdx * pdx + pdy * pdy + pdz * pdz > epsilonSq) continue;
                for (let j = repB; j !== -1; j = next[j]) {
                  if (distSq(p, bucket[members[j]].point) <= epsilonSq) {
                    union(members[repA], members[repB]);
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
