/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 2D footprint boundary extraction and exact wall-clearance geometry helpers
 * for Radiance room sensor grids.
 */

export interface Tri2D {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx: number; cy: number; cz: number;
}

export interface Seg2D {
  ax: number; ay: number;
  bx: number; by: number;
}

export function pointInTri2D(px: number, py: number, t: Tri2D): boolean {
  const d1 = (px - t.bx) * (t.ay - t.by) - (t.ax - t.bx) * (py - t.by);
  const d2 = (px - t.cx) * (t.by - t.cy) - (t.bx - t.cx) * (py - t.cy);
  const d3 = (px - t.ax) * (t.cy - t.ay) - (t.cx - t.ax) * (py - t.ay);
  const hasNeg = d1 < -1e-7 || d2 < -1e-7 || d3 < -1e-7;
  const hasPos = d1 > 1e-7 || d2 > 1e-7 || d3 > 1e-7;
  return !(hasNeg && hasPos);
}

export function pointInsideFootprint(px: number, py: number, tris: readonly Tri2D[]): boolean {
  for (let i = 0; i < tris.length; i++) {
    if (pointInTri2D(px, py, tris[i])) return true;
  }
  return false;
}

/**
 * Extract all true 2D boundary segments (outer perimeter and internal hole
 * boundaries such as column openings) of a triangulated floor footprint.
 * Shared internal edges and non-conformal interior T-junction seams (where
 * both sides of the edge lie inside the footprint) are excluded.
 */
export function extractBoundaryEdges(tris: readonly Tri2D[]): Seg2D[] {
  const counts = new Map<string, { count: number; seg: Seg2D }>();
  const keyOf = (x: number, y: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`;

  for (const t of tris) {
    const edges: ReadonlyArray<[number, number, number, number]> = [
      [t.ax, t.ay, t.bx, t.by],
      [t.bx, t.by, t.cx, t.cy],
      [t.cx, t.cy, t.ax, t.ay],
    ];
    for (const [ax, ay, bx, by] of edges) {
      const ka = keyOf(ax, ay);
      const kb = keyOf(bx, by);
      if (ka === kb) continue;
      const ek = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const existing = counts.get(ek);
      if (existing) existing.count++;
      else counts.set(ek, { count: 1, seg: { ax, ay, bx, by } });
    }
  }

  const boundary: Seg2D[] = [];
  for (const { count, seg } of counts.values()) {
    if (count !== 1) continue;
    const dx = seg.bx - seg.ax;
    const dy = seg.by - seg.ay;
    const len = Math.hypot(dx, dy);
    if (len < 1e-7) continue;
    const nx = (-dy / len) * 1e-4;
    const ny = (dx / len) * 1e-4;
    const mx = 0.5 * (seg.ax + seg.bx);
    const my = 0.5 * (seg.ay + seg.by);
    // Exclude non-conformal interior T-junction edges whose both sides lie inside the footprint.
    if (pointInsideFootprint(mx + nx, my + ny, tris) && pointInsideFootprint(mx - nx, my - ny, tris)) {
      continue;
    }
    boundary.push(seg);
  }
  return boundary;
}

function pointToSegmentDistSq(px: number, py: number, s: Seg2D): number {
  const vx = s.bx - s.ax;
  const vy = s.by - s.ay;
  const lenSq = vx * vx + vy * vy;
  let t = 0;
  if (lenSq > 1e-12) {
    t = ((px - s.ax) * vx + (py - s.ay) * vy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const dx = px - (s.ax + t * vx);
  const dy = py - (s.ay + t * vy);
  return dx * dx + dy * dy;
}

/**
 * Verify that `(px, py)` lies inside the floor footprint AND is at least
 * `offset` metres from every outer perimeter and internal hole boundary edge.
 */
export function pointClearedOfPerimeter(
  px: number,
  py: number,
  tris: readonly Tri2D[],
  boundaryEdges: readonly Seg2D[],
  offset: number,
): boolean {
  if (!pointInsideFootprint(px, py, tris)) return false;
  if (offset <= 1e-6) return true;
  const minDistSq = (offset - 1e-6) * (offset - 1e-6);
  for (let i = 0; i < boundaryEdges.length; i++) {
    if (pointToSegmentDistSq(px, py, boundaryEdges[i]) < minDistSq) return false;
  }
  return true;
}

export function triArea2D(t: Tri2D): number {
  return 0.5 * Math.abs((t.bx - t.ax) * (t.cy - t.ay) - (t.cx - t.ax) * (t.by - t.ay));
}

function triZAt(px: number, py: number, t: Tri2D): number {
  const det = (t.by - t.cy) * (t.ax - t.cx) + (t.cx - t.bx) * (t.ay - t.cy);
  if (Math.abs(det) < 1e-12) return (t.az + t.bz + t.cz) / 3;
  const w0 = ((t.by - t.cy) * (px - t.cx) + (t.cx - t.bx) * (py - t.cy)) / det;
  const w1 = ((t.cy - t.ay) * (px - t.cx) + (t.ax - t.cx) * (py - t.cy)) / det;
  return w0 * t.az + w1 * t.bz + (1 - w0 - w1) * t.cz;
}

export function floorElevationsAt(px: number, py: number, tris: readonly Tri2D[]): number[] {
  const zs: number[] = [];
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    if (!pointInTri2D(px, py, t)) continue;
    const z = triZAt(px, py, t);
    if (!zs.some((prev) => Math.abs(prev - z) < 0.05)) zs.push(z);
  }
  return zs;
}
