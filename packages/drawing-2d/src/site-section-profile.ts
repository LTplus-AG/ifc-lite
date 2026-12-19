/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Ground profiles of a site section, from the pieces that its plane cuts. */

import type { Point2D } from './types.js';

/**
 * Ends closer than this are one point. It covers rounding and the pieces too
 * short to draw (`quantizedEdgeKey`), never a gap in the terrain.
 */
const SAME_POINT_METRES = 2e-6;

/** Join the cut pieces of a terrain into profiles, wherever their ends meet. */
export function chainTerrainSegments(segments: readonly { start: Point2D; end: Point2D }[]): Point2D[][] {
  const active = segments
    .filter((s) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) >= 1e-6)
    .sort((a, b) => a.start.x - b.start.x || a.start.y - b.start.y || a.end.x - b.end.x || a.end.y - b.end.y);
  const used = new Uint8Array(active.length);
  const chains: Point2D[][] = [];
  // Segments by the cell of each end, so that an anchor only looks next to itself.
  const cell = (v: number) => Math.floor(v / SAME_POINT_METRES);
  const ends = new Map<string, number[]>();
  active.forEach((s, i) => {
    for (const p of [s.start, s.end]) {
      const key = `${cell(p.x)},${cell(p.y)}`;
      const list = ends.get(key);
      if (list) list.push(i);
      else ends.set(key, [i]);
    }
  });
  const takeClosest = (anchor: Point2D): Point2D | null => {
    let [bestIdx, bestDist] = [-1, SAME_POINT_METRES];
    let bestNext: Point2D | null = null;
    const consider = (j: number, end: Point2D, next: Point2D) => {
      const d = Math.hypot(anchor.x - end.x, anchor.y - end.y);
      if (d < bestDist || (d === bestDist && j >= bestIdx)) [bestDist, bestIdx, bestNext] = [d, j, next];
    };
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (const j of ends.get(`${cell(anchor.x) + dx},${cell(anchor.y) + dy}`) ?? []) {
          if (used[j]) continue;
          const s = active[j]!;
          consider(j, s.start, s.end);
          consider(j, s.end, s.start);
        }
      }
    }
    if (bestIdx < 0) return null;
    used[bestIdx] = 1;
    return bestNext;
  };
  for (let i = 0; i < active.length; i += 1) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: Point2D[] = [active[i]!.start, active[i]!.end];
    for (let next = takeClosest(chain[chain.length - 1]!); next; next = takeClosest(chain[chain.length - 1]!)) chain.push(next);
    for (let prev = takeClosest(chain[0]!); prev; prev = takeClosest(chain[0]!)) chain.unshift(prev);
    if (chain[0]!.x > chain[chain.length - 1]!.x) chain.reverse();
    chains.push(chain);
  }
  return chains.sort((a, b) => a[0]!.x - b[0]!.x || a[0]!.y - b[0]!.y);
}

/** Ground height at `x`, or undefined where no profile passes. */
export function sampleElevationAt(chains: readonly Point2D[][], x: number): number | undefined {
  for (const chain of chains) {
    for (let i = 0; i + 1 < chain.length; i += 1) {
      const a = chain[i]!;
      const b = chain[i + 1]!;
      const lo = Math.min(a.x, b.x) - 1e-6;
      const hi = Math.max(a.x, b.x) + 1e-6;
      if (x >= lo && x <= hi && Math.abs(b.x - a.x) > 1e-9) {
        const t = Math.max(0, Math.min(1, (x - a.x) / (b.x - a.x)));
        return a.y + (b.y - a.y) * t;
      }
    }
  }
  return undefined;
}
