/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial grids for `cut-join-pieces.ts`:
 * - `buildSegmentGrid`: index-stamped coarse grid over 2D segments (no per-query Set)
 * - `FaceBoxIndex`: uniform 2D grid over face bounding boxes to avoid O(E × F) scans
 */

import type { Point2D } from './types.js';

const MAX_STAMP = 0x7fffffff;

export interface FaceBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A coarse grid over segments: `near(q)` gives the segments whose cells `q`'s box (grown by `contact`) touches. */
export function buildSegmentGrid<S extends { a: Point2D; b: Point2D }>(
  segs: readonly S[],
  tol: number,
  contact: number,
): (q: { a: Point2D; b: Point2D }) => S[] {
  if (segs.length === 0) return () => [];

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let allFinite = true;
  for (let i = 0; i < segs.length; i++) {
    const e = segs[i];
    const ax = e.a.x, ay = e.a.y, bx = e.b.x, by = e.b.y;
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by)) {
      allFinite = false;
      break;
    }
    minX = Math.min(minX, ax, bx); maxX = Math.max(maxX, ax, bx);
    minY = Math.min(minY, ay, by); maxY = Math.max(maxY, ay, by);
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (!allFinite || !Number.isFinite(spanX) || !Number.isFinite(spanY)) {
    return () => segs.slice();
  }

  const n = Math.max(1, Math.min(1024, Math.ceil(Math.sqrt(segs.length / 4))));
  const cw = Math.max(spanX / n, tol);
  const ch = Math.max(spanY / n, tol);
  const cells = new Map<number, number[]>();
  const clamp = (v: number) => Math.max(0, Math.min(n, v));
  const seen = new Int32Array(segs.length);
  let stamp = 0;

  for (let i = 0; i < segs.length; i++) {
    const e = segs[i];
    const x0 = clamp(Math.floor((Math.min(e.a.x, e.b.x) - minX - contact) / cw));
    const x1 = clamp(Math.floor((Math.max(e.a.x, e.b.x) - minX + contact) / cw));
    const y0 = clamp(Math.floor((Math.min(e.a.y, e.b.y) - minY - contact) / ch));
    const y1 = clamp(Math.floor((Math.max(e.a.y, e.b.y) - minY + contact) / ch));
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const k = x * 1031 + y;
        const c = cells.get(k);
        if (c) c.push(i);
        else cells.set(k, [i]);
      }
    }
  }

  return (q) => {
    const ax = q.a.x, ay = q.a.y, bx = q.b.x, by = q.b.y;
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by)) {
      return [];
    }
    if (stamp >= MAX_STAMP) {
      seen.fill(0);
      stamp = 0;
    }
    const s = ++stamp;
    const out: S[] = [];
    const x0 = clamp(Math.floor((Math.min(ax, bx) - minX - contact) / cw));
    const x1 = clamp(Math.floor((Math.max(ax, bx) - minX + contact) / cw));
    const y0 = clamp(Math.floor((Math.min(ay, by) - minY - contact) / ch));
    const y1 = clamp(Math.floor((Math.max(ay, by) - minY + contact) / ch));
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const bucket = cells.get(x * 1031 + y);
        if (!bucket) continue;
        for (let b = 0; b < bucket.length; b++) {
          const idx = bucket[b];
          if (seen[idx] === s) continue;
          seen[idx] = s;
          out.push(segs[idx]);
        }
      }
    }
    return out;
  };
}

/** Spatial grid over face bounding boxes to avoid O(E × F) scans on large connected clusters. */
export class FaceBoxIndex {
  private readonly cells: number[][];
  private readonly nx: number;
  private readonly ny: number;
  private readonly minX: number;
  private readonly minY: number;
  private readonly sizeX: number;
  private readonly sizeY: number;
  private readonly seen: Int32Array;
  private stamp = 0;

  /** Build a spatial index, or return `null` when any box/extent is non-finite so callers fall back to linear scan. */
  static tryCreate(boxes: readonly FaceBox[]): FaceBoxIndex | null {
    if (boxes.length === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (!Number.isFinite(b.x0) || !Number.isFinite(b.y0) || !Number.isFinite(b.x1) || !Number.isFinite(b.y1)) {
        return null;
      }
      if (b.x0 < minX) minX = b.x0;
      if (b.y0 < minY) minY = b.y0;
      if (b.x1 > maxX) maxX = b.x1;
      if (b.y1 > maxY) maxY = b.y1;
    }
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    if (!Number.isFinite(spanX) || !Number.isFinite(spanY)) return null;
    return new FaceBoxIndex(boxes, minX, minY, spanX, spanY);
  }

  private constructor(
    private readonly boxes: readonly FaceBox[],
    minX: number,
    minY: number,
    spanX: number,
    spanY: number,
  ) {
    const count = Math.max(1, boxes.length);
    const w = Math.max(spanX, 1e-9);
    const h = Math.max(spanY, 1e-9);
    const cellSize = Math.max(Math.sqrt((w * h) / count), Math.max(w, h) / (2 * count), 1e-9);
    this.nx = Math.max(1, Math.min(2 * count, Math.ceil(w / cellSize)));
    this.ny = Math.max(1, Math.min(2 * count, Math.ceil(h / cellSize)));
    this.minX = minX;
    this.minY = minY;
    this.sizeX = Math.max(w / this.nx, 1e-9);
    this.sizeY = Math.max(h / this.ny, 1e-9);
    this.cells = Array.from({ length: this.nx * this.ny }, () => []);
    this.seen = new Int32Array(boxes.length);

    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const y0 = this.cellY(b.y0), y1 = this.cellY(b.y1);
      const x0 = this.cellX(b.x0), x1 = this.cellX(b.x1);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) this.cells[y * this.nx + x].push(i);
      }
    }
  }

  private cellX(x: number): number { return Math.max(0, Math.min(this.nx - 1, Math.floor((x - this.minX) / this.sizeX))); }
  private cellY(y: number): number { return Math.max(0, Math.min(this.ny - 1, Math.floor((y - this.minY) / this.sizeY))); }

  candidatesAt(m: Point2D, selfFace: number, touching: readonly number[], out: number[]): void {
    if (this.stamp >= MAX_STAMP) {
      this.seen.fill(0);
      this.stamp = 0;
    }
    const s = ++this.stamp;
    out.length = 0;

    if (Number.isFinite(m.x) && Number.isFinite(m.y)) {
      const bucket = this.cells[this.cellY(m.y) * this.nx + this.cellX(m.x)];
      for (let i = 0; i < bucket.length; i++) {
        const f = bucket[i];
        if (f === selfFace || this.seen[f] === s) continue;
        const box = this.boxes[f];
        if (m.x >= box.x0 && m.x <= box.x1 && m.y >= box.y0 && m.y <= box.y1) {
          this.seen[f] = s;
          out.push(f);
        }
      }
    }
    for (let i = 0; i < touching.length; i++) {
      const f = touching[i];
      if (f === selfFace || this.seen[f] === s) continue;
      this.seen[f] = s;
      out.push(f);
    }
    if (out.length > 1) out.sort((a, b) => a - b);
  }
}
