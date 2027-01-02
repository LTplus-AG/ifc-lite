/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 2D spatial-grid acceleration for Stage 1b (T-junction splitting) and Stage 2
 * (crossing splitting) of `auto-space-detect`, preserving exact `origin/main`
 * endpoint insertion ordering and safe-integer bounds on extreme coordinates.
 */

import {
  AUTO_SPACE_EPS,
  closestPointOnSegment,
} from './auto-space-geometry.js';
import type { Vertex } from './auto-space-faces.js';

export const MAX_GRID_CELLS = 256;

/**
 * Require all four cell bounds (plus `x1 + 1` / `y1 + 1` so `cx <= x1; cx++`
 * always advances) to stay within JS safe integers and within `maxCells`.
 */
export function isSafeGridRange(
  x0: number, x1: number, y0: number, y1: number, maxCells = MAX_GRID_CELLS,
): boolean {
  if (
    !Number.isSafeInteger(x0) || !Number.isSafeInteger(x1)
    || !Number.isSafeInteger(y0) || !Number.isSafeInteger(y1)
    || !Number.isSafeInteger(x1 + 1) || !Number.isSafeInteger(y1 + 1)
  ) return false;
  const dx = x1 - x0 + 1;
  const dy = y1 - y0 + 1;
  return dx > 0 && dy > 0 && dx <= maxCells && dy <= maxCells && dx * dy <= maxCells;
}

/**
 * Indexed binary min-heap keyed by vertex id (`0 <= vid < vertexCount`),
 * guaranteeing at most one queued entry per vertex (`size <= vertexCount`)
 * and O(1) no-op updates when a vertex's rank is unchanged.
 */
class RankMinHeap {
  private readonly ranks: number[] = [];
  private readonly vids: number[] = [];
  private readonly pos: Int32Array;

  constructor(vertexCount: number) {
    this.pos = new Int32Array(vertexCount).fill(-1);
  }

  get size(): number { return this.ranks.length; }

  private siftUp(i: number): void {
    const rank = this.ranks[i];
    const vid = this.vids[i];
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.ranks[parent] <= rank) break;
      const pVid = this.vids[parent];
      this.ranks[i] = this.ranks[parent];
      this.vids[i] = pVid;
      this.pos[pVid] = i;
      i = parent;
    }
    this.ranks[i] = rank;
    this.vids[i] = vid;
    this.pos[vid] = i;
  }

  private siftDown(i: number): void {
    const len = this.ranks.length;
    const rank = this.ranks[i];
    const vid = this.vids[i];
    while (true) {
      const left = (i << 1) + 1;
      if (left >= len) break;
      const right = left + 1;
      const child = right < len && this.ranks[right] < this.ranks[left] ? right : left;
      if (rank <= this.ranks[child]) break;
      const cVid = this.vids[child];
      this.ranks[i] = this.ranks[child];
      this.vids[i] = cVid;
      this.pos[cVid] = i;
      i = child;
    }
    this.ranks[i] = rank;
    this.vids[i] = vid;
    this.pos[vid] = i;
  }

  set(vid: number, rank: number): void {
    const idx = this.pos[vid];
    if (idx === -1) {
      const next = this.ranks.length;
      this.ranks.push(rank);
      this.vids.push(vid);
      this.pos[vid] = next;
      this.siftUp(next);
      return;
    }
    const prev = this.ranks[idx];
    if (prev === rank) return;
    this.ranks[idx] = rank;
    if (rank < prev) this.siftUp(idx);
    else this.siftDown(idx);
  }

  delete(vid: number): void {
    const idx = this.pos[vid];
    if (idx === -1) return;
    this.pos[vid] = -1;
    const last = this.ranks.length - 1;
    const movedRank = this.ranks.pop()!;
    const movedVid = this.vids.pop()!;
    if (idx === last) return;
    const oldRank = this.ranks[idx];
    this.ranks[idx] = movedRank;
    this.vids[idx] = movedVid;
    this.pos[movedVid] = idx;
    if (movedRank < oldRank) this.siftUp(idx);
    else if (movedRank > oldRank) this.siftDown(idx);
  }

  pop(): [number, number] {
    const topRank = this.ranks[0];
    const topVid = this.vids[0];
    this.pos[topVid] = -1;
    const lastRank = this.ranks.pop()!;
    const lastVid = this.vids.pop()!;
    if (this.ranks.length > 0) {
      this.ranks[0] = lastRank;
      this.vids[0] = lastVid;
      this.pos[lastVid] = 0;
      this.siftDown(0);
    }
    return [topRank, topVid];
  }
}

function minOf(values: readonly number[]): number {
  let m = Infinity;
  for (let i = 0; i < values.length; i++) if (values[i] < m) m = values[i];
  return m;
}

/**
 * Stage 1b: snap dangling endpoints onto nearby segment interiors in the exact
 * lexicographical `(endpointIds insertion order, segment index)` order of the
 * original restart loop, using a 2D spatial grid + endpoint-rank min-heap.
 */
export function snapTJunctionsIndexed(
  vertices: readonly Vertex[],
  indexedSegs: ReadonlyArray<[number, number]>,
  snap: number,
): { splitSegs: Array<[number, number]>; splits: number; spatialCell: number } {
  const splitSegs: Array<[number, number]> = [];
  let lenSum = 0;
  for (let i = 0; i < indexedSegs.length; i++) {
    const [a, b] = indexedSegs[i];
    splitSegs.push([a, b]);
    const pa = vertices[a].pt, pb = vertices[b].pt;
    lenSum += Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
  }

  const absSnap = Math.abs(snap);
  const snapSq = snap * snap;
  const snapMargin = absSnap * (1 + 1e-9) + 1e-12;
  const avgLen = indexedSegs.length > 0 ? lenSum / indexedSegs.length : absSnap * 2;
  const baseCell = Math.max(
    snapMargin * 2,
    avgLen > 0 && Number.isFinite(avgLen) ? avgLen : AUTO_SPACE_EPS,
  );
  const spatialCell = Number.isFinite(baseCell) && baseCell > 0 ? baseCell : 1;
  const invCell = 1 / spatialCell;

  // Maintain each vertex's endpoint slot ranks (2*s, 2*s+1) so its exact
  // insertion position in `endpointIds` is `min(vertexSlots.get(v))`.
  const vertexSlots = new Map<number, number[]>();
  const firstRank = new Map<number, number>();
  const addSlot = (vid: number, slot: number): void => {
    const slots = vertexSlots.get(vid);
    if (slots) {
      slots.push(slot);
      if (slot < firstRank.get(vid)!) firstRank.set(vid, slot);
    } else {
      vertexSlots.set(vid, [slot]);
      firstRank.set(vid, slot);
    }
  };
  for (let s = 0; s < splitSegs.length; s++) {
    addSlot(splitSegs[s][0], s * 2);
    addSlot(splitSegs[s][1], s * 2 + 1);
  }

  // Index vertices once (Stage 1b never adds or moves vertices).
  const vertexGrid = new Map<string, number[]>();
  const unsafeVertices: number[] = [];
  for (const vid of vertexSlots.keys()) {
    const pt = vertices[vid].pt;
    const vx = Math.floor(pt[0] * invCell);
    const vy = Math.floor(pt[1] * invCell);
    if (Number.isSafeInteger(vx) && Number.isSafeInteger(vy)) {
      const key = `${vx},${vy}`;
      const bucket = vertexGrid.get(key);
      if (bucket) bucket.push(vid);
      else vertexGrid.set(key, [vid]);
    } else {
      unsafeVertices.push(vid);
    }
  }

  const segGrid = new Map<string, Set<number>>();
  const largeSegs = new Set<number>();
  const segBounds: Array<[number, number, number, number]> = [];
  const segRanges: Array<[number, number, number, number] | null> = [];

  const insertSeg = (s: number): void => {
    const [a, b] = splitSegs[s];
    const pa = vertices[a].pt, pb = vertices[b].pt;
    const minX = (pa[0] < pb[0] ? pa[0] : pb[0]) - snapMargin;
    const maxX = (pa[0] > pb[0] ? pa[0] : pb[0]) + snapMargin;
    const minY = (pa[1] < pb[1] ? pa[1] : pb[1]) - snapMargin;
    const maxY = (pa[1] > pb[1] ? pa[1] : pb[1]) + snapMargin;
    segBounds[s] = [minX, maxX, minY, maxY];
    const x0 = Math.floor(minX * invCell);
    const x1 = Math.floor(maxX * invCell);
    const y0 = Math.floor(minY * invCell);
    const y1 = Math.floor(maxY * invCell);
    if (!isSafeGridRange(x0, x1, y0, y1)) {
      segRanges[s] = null;
      largeSegs.add(s);
      return;
    }
    segRanges[s] = [x0, x1, y0, y1];
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const key = `${cx},${cy}`;
        let bucket = segGrid.get(key);
        if (!bucket) segGrid.set(key, bucket = new Set());
        bucket.add(s);
      }
    }
  };

  const removeSeg = (s: number): void => {
    const range = segRanges[s];
    if (range === null) {
      largeSegs.delete(s);
      return;
    }
    const [x0, x1, y0, y1] = range;
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        segGrid.get(`${cx},${cy}`)?.delete(s);
      }
    }
  };

  for (let s = 0; s < splitSegs.length; s++) insertSeg(s);

  const firstMatch = (vid: number): number => {
    const p = vertices[vid].pt;
    const px = p[0], py = p[1];
    const vx = Math.floor(px * invCell);
    const vy = Math.floor(py * invCell);
    const local = Number.isSafeInteger(vx) && Number.isSafeInteger(vy)
      ? segGrid.get(`${vx},${vy}`)
      : undefined;
    let bestS = Infinity;
    const check = (s: number): void => {
      if (s >= bestS) return;
      const [a, b] = splitSegs[s];
      if (a === vid || b === vid) return;
      const [minX, maxX, minY, maxY] = segBounds[s];
      if (px < minX || px > maxX || py < minY || py > maxY) return;
      const proj = closestPointOnSegment(p, vertices[a].pt, vertices[b].pt);
      if (!proj) return;
      const dx = proj.point[0] - px;
      const dy = proj.point[1] - py;
      if (dx * dx + dy * dy > snapSq) return;
      if (proj.t < 1e-6 || proj.t > 1 - 1e-6) return;
      bestS = s;
    };
    if (local) for (const s of local) check(s);
    if (largeSegs.size > 0) for (const s of largeSegs) check(s);
    return bestS === Infinity ? -1 : bestS;
  };

  const cachedMatch = new Map<number, number>();
  const heap = new RankMinHeap(vertices.length);
  for (const vid of vertexSlots.keys()) {
    const m = firstMatch(vid);
    cachedMatch.set(vid, m);
    if (m >= 0) heap.set(vid, firstRank.get(vid)!);
  }

  const maxSplits = Math.max(50, indexedSegs.length * 5);
  let splits = 0;
  const dirty = new Set<number>();

  while (heap.size > 0 && splits < maxSplits) {
    const [, vid] = heap.pop();
    const s = cachedMatch.get(vid) ?? -1;
    if (s < 0) continue;

    const [a, b] = splitSegs[s];
    const [oldMinX, oldMaxX, oldMinY, oldMaxY] = segBounds[s];
    removeSeg(s);

    const newS = splitSegs.length;
    splitSegs[s] = [a, vid];
    splitSegs.push([vid, b]);
    splits++;

    // Update endpoint slot ranks: slot 2*s+1 moves from b to vid; newS adds vid, b.
    const bSlots = vertexSlots.get(b)!;
    const oldSlot = s * 2 + 1;
    let replaced = false;
    for (let i = 0; i < bSlots.length; i++) {
      if (bSlots[i] === oldSlot) {
        bSlots[i] = newS * 2 + 1;
        replaced = true;
        break;
      }
    }
    if (!replaced) bSlots.push(newS * 2 + 1);
    const prevBRank = firstRank.get(b)!;
    const nextBRank = minOf(bSlots);
    if (nextBRank !== prevBRank) {
      firstRank.set(b, nextBRank);
      if ((cachedMatch.get(b) ?? -1) >= 0) heap.set(b, nextBRank);
    }
    addSlot(vid, oldSlot);
    addSlot(vid, newS * 2);

    insertSeg(s);
    insertSeg(newS);

    // Refresh vertices inside the union of old s, new s, and newS expanded AABBs.
    const b1 = segBounds[s], b2 = segBounds[newS];
    const uMinX = Math.min(oldMinX, b1[0], b2[0]);
    const uMaxX = Math.max(oldMaxX, b1[1], b2[1]);
    const uMinY = Math.min(oldMinY, b1[2], b2[2]);
    const uMaxY = Math.max(oldMaxY, b1[3], b2[3]);
    const x0 = Math.floor(uMinX * invCell);
    const x1 = Math.floor(uMaxX * invCell);
    const y0 = Math.floor(uMinY * invCell);
    const y1 = Math.floor(uMaxY * invCell);

    dirty.clear();
    dirty.add(vid);
    if (isSafeGridRange(x0, x1, y0, y1)) {
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          const bucket = vertexGrid.get(`${cx},${cy}`);
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) dirty.add(bucket[k]);
        }
      }
      for (let k = 0; k < unsafeVertices.length; k++) dirty.add(unsafeVertices[k]);
    } else {
      for (const u of vertexSlots.keys()) dirty.add(u);
    }

    for (const u of dirty) {
      const nextMatch = firstMatch(u);
      cachedMatch.set(u, nextMatch);
      if (nextMatch >= 0) heap.set(u, firstRank.get(u)!);
      else heap.delete(u);
    }
  }

  return { splitSegs, splits, spatialCell };
}
