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
 * Every unique XY edge is split where other vertices or edges meet it, and each
 * sub-segment is tested on both sides regardless of edge multiplicity — so
 * T-junction hole edges and stacked-floor walls are preserved while interior
 * seams are dropped.
 */
export function extractBoundaryEdges(tris: readonly Tri2D[]): Seg2D[] {
  const uniqueEdgeMap = new Map<string, Seg2D>();
  const uniqueVertMap = new Map<string, readonly [number, number]>();
  const keyOf = (x: number, y: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`;

  for (const t of tris) {
    const verts: ReadonlyArray<[number, number]> = [
      [t.ax, t.ay],
      [t.bx, t.by],
      [t.cx, t.cy],
    ];
    for (const [x, y] of verts) {
      const k = keyOf(x, y);
      if (!uniqueVertMap.has(k)) uniqueVertMap.set(k, [x, y]);
    }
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
      if (!uniqueEdgeMap.has(ek)) uniqueEdgeMap.set(ek, { ax, ay, bx, by });
    }
  }

  const uniqueEdges = Array.from(uniqueEdgeMap.values());
  const uniqueVerts = Array.from(uniqueVertMap.values());
  const tol = 1e-5;
  const tolSq = tol * tol;
  const boundary: Seg2D[] = [];

  for (let i = 0; i < uniqueEdges.length; i++) {
    const seg = uniqueEdges[i];
    const dx = seg.bx - seg.ax;
    const dy = seg.by - seg.ay;
    const lenSq = dx * dx + dy * dy;
    const len = Math.sqrt(lenSq);
    if (len < 1e-6) continue;

    const minX = Math.min(seg.ax, seg.bx) - tol;
    const maxX = Math.max(seg.ax, seg.bx) + tol;
    const minY = Math.min(seg.ay, seg.by) - tol;
    const maxY = Math.max(seg.ay, seg.by) + tol;
    const tEps = tol / len;
    const splits: number[] = [0, 1];

    // 1. Split at any triangle vertex lying on the interior of this edge (handles T-junctions & collinear overlaps).
    for (let v = 0; v < uniqueVerts.length; v++) {
      const [px, py] = uniqueVerts[v];
      if (px < minX || px > maxX || py < minY || py > maxY) continue;
      const t = ((px - seg.ax) * dx + (py - seg.ay) * dy) / lenSq;
      if (t <= tEps || t >= 1 - tEps) continue;
      const rx = px - (seg.ax + t * dx);
      const ry = py - (seg.ay + t * dy);
      if (rx * rx + ry * ry <= tolSq) splits.push(t);
    }

    // 2. Split at any crossing with another unique XY edge (handles non-conformal overlapping floors).
    for (let j = 0; j < uniqueEdges.length; j++) {
      if (i === j) continue;
      const other = uniqueEdges[j];
      if (
        Math.max(other.ax, other.bx) < minX ||
        Math.min(other.ax, other.bx) > maxX ||
        Math.max(other.ay, other.by) < minY ||
        Math.min(other.ay, other.by) > maxY
      ) {
        continue;
      }
      const dx2 = other.bx - other.ax;
      const dy2 = other.by - other.ay;
      const denom = dx * dy2 - dy * dx2;
      if (Math.abs(denom) <= 1e-10) continue;
      const ox = other.ax - seg.ax;
      const oy = other.ay - seg.ay;
      const t = (ox * dy2 - oy * dx2) / denom;
      if (t <= tEps || t >= 1 - tEps) continue;
      const u = (ox * dy - oy * dx) / denom;
      const otherLen = Math.hypot(dx2, dy2);
      const uEps = otherLen > 1e-6 ? tol / otherLen : 1e-6;
      if (u >= -uEps && u <= 1 + uEps) splits.push(t);
    }

    splits.sort((a, b) => a - b);
    let prevT = splits[0];
    for (let k = 1; k < splits.length; k++) {
      const curT = splits[k];
      if (curT - prevT <= tEps) continue;
      const subLen = (curT - prevT) * len;
      const x0 = seg.ax + prevT * dx;
      const y0 = seg.ay + prevT * dy;
      const x1 = seg.ax + curT * dx;
      const y1 = seg.ay + curT * dy;
      const mx = 0.5 * (x0 + x1);
      const my = 0.5 * (y0 + y1);
      const eps = Math.min(1e-4, Math.max(1e-6, subLen * 0.1));
      const nx = (-dy / len) * eps;
      const ny = (dx / len) * eps;
      if (!(pointInsideFootprint(mx + nx, my + ny, tris) && pointInsideFootprint(mx - nx, my - ny, tris))) {
        boundary.push({ ax: x0, ay: y0, bx: x1, by: y1 });
      }
      prevT = curT;
    }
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
