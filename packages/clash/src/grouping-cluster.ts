/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { distSq } from './math/vec3.js';
import type { Clash } from './types.js';

/**
 * Exact connected-components clustering under `distSq(p, q) <= epsilonSq`.
 *
 * Uses a 3D spatial hash with outward-rounded neighbor cell bounds
 * `[floor((p - eps)/eps) - 1 .. floor((p + eps)/eps) + 1]` so boundary pairs
 * separated by floating-point rounding (e.g. `-1e-17` vs `1` at `eps = 1`
 * where `distSq === 1`) are never missed, skips already-united pairs for O(K)
 * dense cells, and falls back to exact direct scan on degenerate numeric ranges.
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
    epsilonSq > 0;

  if (canGrid) {
    const maxCoord = Math.min(1e12 * epsilon, (Number.MAX_SAFE_INTEGER / 8) * epsilon);
    let coordsSafe = true;
    for (let i = 0; i < n; i += 1) {
      const p = bucket[i].point;
      if (
        (Number.isFinite(p[0]) && Math.abs(p[0]) > maxCoord) ||
        (Number.isFinite(p[1]) && Math.abs(p[1]) > maxCoord) ||
        (Number.isFinite(p[2]) && Math.abs(p[2]) > maxCoord)
      ) {
        coordsSafe = false;
        break;
      }
    }

    if (coordsSafe) {
      const grid = new Map<number, Map<number, Map<number, number[]>>>();
      for (let i = 0; i < n; i += 1) {
        const p = bucket[i].point;
        if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
          continue;
        }
        const cx = Math.floor(p[0] / epsilon);
        const cy = Math.floor(p[1] / epsilon);
        const cz = Math.floor(p[2] / epsilon);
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

      for (let i = 0; i < n; i += 1) {
        const p = bucket[i].point;
        if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
          continue;
        }
        const xLo = Math.floor((p[0] - epsilon) / epsilon) - 1;
        const xHi = Math.floor((p[0] + epsilon) / epsilon) + 1;
        const yLo = Math.floor((p[1] - epsilon) / epsilon) - 1;
        const yHi = Math.floor((p[1] + epsilon) / epsilon) + 1;
        const zLo = Math.floor((p[2] - epsilon) / epsilon) - 1;
        const zHi = Math.floor((p[2] + epsilon) / epsilon) + 1;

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
                if (j <= i) continue;
                if (find(i) === find(j)) continue;
                if (distSq(p, bucket[j].point) <= epsilonSq) {
                  union(i, j);
                }
              }
            }
          }
        }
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
