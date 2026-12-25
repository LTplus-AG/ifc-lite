/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure geometric primitives used by `mesh-outline.ts` (#15254):
 * spatial-hash vertex welding, 2D ring area/simplicity/overlap checks,
 * collinear boundary simplification, and directed boundary loop extraction.
 */

import type { Vec3 } from './host-geometry-frame.js';
import type { Point2 } from './plan-outline.js';
import { pointInPolygon } from './polygon-2d.js';

/**
 * Zero-string-allocation spatial-hash vertex welding so hard-edged meshes (split normals)
 * pair edges cleanly without GC churn on 100k-point walls.
 */
export function weldVertices(
  placed: readonly Vec3[],
  usedIndices: readonly number[],
  weldEps: number,
  origin: readonly [number, number, number],
): { coords: Vec3[]; map: Map<number, number> } {
  const m = usedIndices.length;
  const cellSize = Math.max(weldEps * 2, 1e-12);
  let tableSize = 16;
  while (tableSize < m * 2) tableSize <<= 1;
  const mask = tableSize - 1;
  const head = new Int32Array(tableSize).fill(-1);
  const next = new Int32Array(m).fill(-1);
  const coords: Vec3[] = [];
  const map = new Map<number, number>();
  const [ox, oy, oz] = origin;

  for (let i = 0; i < m; i++) {
    const idx = usedIndices[i]!;
    const p = placed[idx]!;
    const cx = Math.floor((p[0] - ox) / cellSize);
    const cy = Math.floor((p[1] - oy) / cellSize);
    const cz = Math.floor((p[2] - oz) / cellSize);
    let match = -1;
    for (let dx = -1; dx <= 1 && match < 0; dx++) {
      const hx = Math.imul(cx + dx, 73856093);
      for (let dy = -1; dy <= 1 && match < 0; dy++) {
        const hxy = hx ^ Math.imul(cy + dy, 19349663);
        for (let dz = -1; dz <= 1 && match < 0; dz++) {
          let w = head[(hxy ^ Math.imul(cz + dz, 83492791)) & mask]!;
          while (w >= 0) {
            const q = coords[w]!;
            if (Math.abs(q[0] - p[0]) <= weldEps && Math.abs(q[1] - p[1]) <= weldEps && Math.abs(q[2] - p[2]) <= weldEps) {
              match = w;
              break;
            }
            w = next[w]!;
          }
        }
      }
    }
    if (match < 0) {
      match = coords.length;
      coords.push(p);
      const h = (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) & mask;
      next[match] = head[h]!;
      head[h] = match;
    }
    map.set(idx, match);
  }
  return { coords, map };
}

export function signedArea2D(ring: readonly Point2[], ox: number, oy: number): number {
  let doubled = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
    doubled += (a[0] - ox) * (b[1] - oy) - (b[0] - ox) * (a[1] - oy);
  }
  return doubled / 2;
}

function distPointToSegSq(p: Point2, a: Point2, b: Point2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  const px = a[0] + t * dx - p[0], py = a[1] + t * dy - p[1];
  return px * px + py * py;
}

function segmentsIntersect2D(a: Point2, b: Point2, c: Point2, d: Point2, eps: number): boolean {
  if (Math.max(a[0], b[0]) + eps < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) + eps < Math.min(a[0], b[0])
    || Math.max(a[1], b[1]) + eps < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) + eps < Math.min(a[1], b[1])) {
    return false;
  }
  const eps2 = eps * eps;
  if (distPointToSegSq(a, c, d) <= eps2 || distPointToSegSq(b, c, d) <= eps2
    || distPointToSegSq(c, a, b) <= eps2 || distPointToSegSq(d, a, b) <= eps2) {
    return true;
  }
  const cross = (u: Point2, v: Point2, w: Point2) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
  const c1 = cross(a, b, c), c2 = cross(a, b, d);
  const c3 = cross(c, d, a), c4 = cross(c, d, b);
  return ((c1 > 0 && c2 < 0) || (c1 < 0 && c2 > 0)) && ((c3 > 0 && c4 < 0) || (c3 < 0 && c4 > 0));
}

/** True iff `ring` has no non-adjacent edge intersections and no 180-degree hairpin folds. */
export function isSimpleRing(ring: readonly Point2[], eps: number): boolean {
  const n = ring.length;
  if (n < 3) return false;
  const eps2 = eps * eps;
  for (let i = 0; i < n; i++) {
    const a = ring[(i + n - 1) % n]!, b = ring[i]!, c = ring[(i + 1) % n]!;
    const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
    const uLen = Math.hypot(ux, uy), vLen = Math.hypot(vx, vy);
    if (uLen <= eps || vLen <= eps) return false;
    const dot = ux * vx + uy * vy;
    const cross = ux * vy - uy * vx;
    if (dot < 0 && Math.abs(cross) <= eps * Math.max(uLen, vLen)) return false;
    if (distPointToSegSq(a, b, c) <= eps2 && dot < 0) return false;
  }
  for (let i = 0; i < n; i++) {
    const a = ring[i]!, b = ring[(i + 1) % n]!;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsIntersect2D(a, b, ring[j]!, ring[(j + 1) % n]!, eps)) return false;
    }
  }
  return true;
}

/**
 * Collapse collinear vertices along straight edges in linear O(n) time using an
 * angular tolerance cone from the current run anchor so curves stay within
 * `collinearEps` and 180-degree spikes are never dropped.
 */
export function simplifyCollinear(ring: readonly Point2[], collinearEps: number): Point2[] {
  const n = ring.length;
  if (n <= 3) return [...ring];
  const eps2 = collinearEps * collinearEps;
  const isCorner = (prev: Point2, curr: Point2, next: Point2): boolean => {
    const ux = curr[0] - prev[0], uy = curr[1] - prev[1];
    const vx = next[0] - curr[0], vy = next[1] - curr[1];
    if (ux * vx + uy * vy <= 0) return true;
    return distPointToSegSq(curr, prev, next) > eps2;
  };
  let start = 0;
  for (let i = 0; i < n; i++) {
    if (isCorner(ring[(i + n - 1) % n]!, ring[i]!, ring[(i + 1) % n]!)) {
      start = i;
      break;
    }
  }
  const wrapAngle = (a: number) => {
    while (a > Math.PI) a -= 2 * Math.PI;
    while (a <= -Math.PI) a += 2 * Math.PI;
    return a;
  };
  const out: Point2[] = [ring[start]!];
  let runStart = ring[start]!;
  let curr = ring[(start + 1) % n]!;
  let baseAngle = Math.atan2(curr[1] - runStart[1], curr[0] - runStart[0]);
  let coneLo = -Math.PI, coneHi = Math.PI;
  for (let step = 2; step <= n; step++) {
    const next = ring[(start + step) % n]!;
    const ux = curr[0] - runStart[0], uy = curr[1] - runStart[1];
    const vx = next[0] - curr[0], vy = next[1] - curr[1];
    const forward = ux * vx + uy * vy > 0;
    let flat = false;
    if (forward) {
      const rCurr = Math.hypot(ux, uy);
      let nextLo = coneLo, nextHi = coneHi;
      if (rCurr > collinearEps) {
        const relCurr = wrapAngle(Math.atan2(uy, ux) - baseAngle);
        const delta = Math.asin(Math.min(1, collinearEps / rCurr));
        if (relCurr - delta > nextLo) nextLo = relCurr - delta;
        if (relCurr + delta < nextHi) nextHi = relCurr + delta;
      }
      const nx = next[0] - runStart[0], ny = next[1] - runStart[1];
      const relNext = wrapAngle(Math.atan2(ny, nx) - baseAngle);
      if (nextLo <= nextHi && relNext >= nextLo && relNext <= nextHi && distPointToSegSq(curr, runStart, next) <= eps2) {
        coneLo = nextLo;
        coneHi = nextHi;
        flat = true;
      }
    }
    if (flat) {
      curr = next;
    } else {
      out.push(curr);
      runStart = curr;
      curr = next;
      baseAngle = Math.atan2(curr[1] - runStart[1], curr[0] - runStart[0]);
      coneLo = -Math.PI;
      coneHi = Math.PI;
    }
  }
  if (out.length > 3) {
    const first = out[0]!, last = out[out.length - 1]!;
    if (first[0] === last[0] && first[1] === last[1]) out.pop();
  }
  return out;
}

/** Extract closed directed boundary loops of a horizontal face subset; null on pinch vertices. */
export function extractBoundaryLoops(
  faces: readonly (readonly number[])[],
  orient: 1 | -1,
  nVerts: number,
): number[][] | null {
  const edgeSet = new Set<number>();
  for (const f of faces) {
    const len = f.length;
    for (let i = 0; i < len; i++) {
      const a = orient === 1 ? f[i]! : f[(i + 1) % len]!;
      const b = orient === 1 ? f[(i + 1) % len]! : f[i]!;
      edgeSet.add(a * nVerts + b);
    }
  }

  const nextOf = new Map<number, number>();
  const inCount = new Map<number, number>();
  for (const key of edgeSet) {
    const a = Math.floor(key / nVerts);
    const b = key - a * nVerts;
    if (edgeSet.has(b * nVerts + a)) continue;
    if (nextOf.has(a)) return null;
    nextOf.set(a, b);
    inCount.set(b, (inCount.get(b) ?? 0) + 1);
    if (inCount.get(b)! > 1) return null;
  }
  if (nextOf.size < 3) return null;

  const loops: number[][] = [];
  const visited = new Set<number>();
  for (const start of nextOf.keys()) {
    if (visited.has(start)) continue;
    const loop: number[] = [];
    let cur: number | undefined = start;
    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      loop.push(cur);
      cur = nextOf.get(cur);
    }
    if (cur !== start || loop.length < 3) return null;
    loops.push(loop);
  }
  return loops;
}

export function ringsOverlap2D(a: readonly Point2[], b: readonly Point2[], eps: number): boolean {
  let ax0 = Infinity, ay0 = Infinity, ax1 = -Infinity, ay1 = -Infinity;
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const [x, y] of a) { ax0 = Math.min(ax0, x); ay0 = Math.min(ay0, y); ax1 = Math.max(ax1, x); ay1 = Math.max(ay1, y); }
  for (const [x, y] of b) { bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y); }
  if (ax1 + eps < bx0 || bx1 + eps < ax0 || ay1 + eps < by0 || by1 + eps < ay0) return false;
  for (let i = 0; i < a.length; i++) {
    const a0 = a[i]!, a1 = a[(i + 1) % a.length]!;
    for (let j = 0; j < b.length; j++) {
      if (segmentsIntersect2D(a0, a1, b[j]!, b[(j + 1) % b.length]!, eps)) return true;
    }
  }
  return pointInPolygon(a[0]![0], a[0]![1], b) || pointInPolygon(b[0]![0], b[0]![1], a);
}
