/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { localViewerToProjected } from '@ifc-lite/geometry';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import { useViewerStore } from '@/store';
import { sampleTerrainGroundGrid, type TerrainGroundGrid } from '@/hooks/ingest/terrainGroundGrid';
import { APPROXIMATE_HEIGHTS } from './site-context-model';

interface ProjectedTriangle {
  e0: number; n0: number; h0: number;
  e1: number; n1: number; h1: number;
  e2: number; n2: number; h2: number;
  det: number;
  minE: number; minN: number; maxE: number; maxN: number;
}

interface TerrainCandidate {
  tris: ProjectedTriangle[];
  minE: number;
  minN: number;
  maxE: number;
  maxN: number;
  coveredArea: number;
  area: number;
  verticalCrs?: string;
  approximateHeights?: boolean;
  sourceDatasetId?: string;
}

const BARY_EPS = -1e-7;

function evalTriangleBarycentric(tri: ProjectedTriangle, e: number, n: number): number | null {
  const pe = e - tri.e0;
  const pn = n - tri.n0;
  const d1e = tri.e1 - tri.e0;
  const d1n = tri.n1 - tri.n0;
  const d2e = tri.e2 - tri.e0;
  const d2n = tri.n2 - tri.n0;
  const w1 = (pe * d2n - d2e * pn) / tri.det;
  const w2 = (d1e * pn - pe * d1n) / tri.det;
  const w0 = 1 - w1 - w2;
  if (w0 < BARY_EPS || w1 < BARY_EPS || w2 < BARY_EPS) return null;
  const h = w0 * tri.h0 + w1 * tri.h1 + w2 * tri.h2;
  return Number.isFinite(h) ? h : null;
}

function sampleProjectedTriangles(tris: readonly ProjectedTriangle[], e: number, n: number): number | null {
  for (const tri of tris) {
    if (e < tri.minE - 1e-7 || e > tri.maxE + 1e-7 || n < tri.minN - 1e-7 || n > tri.maxN + 1e-7) continue;
    const h = evalTriangleBarycentric(tri, e, n);
    if (h !== null) return h;
  }
  return null;
}

type Pt2 = readonly [number, number];

function polygonArea(poly: readonly Pt2[]): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) * 0.5;
}

function clipPolygonHalfPlane(
  poly: readonly Pt2[],
  ux: number, uy: number,
  vx: number, vy: number,
  keepPositive: boolean,
  eps: number,
): Pt2[] {
  if (poly.length < 3) return [];
  const ex = vx - ux, ey = vy - uy;
  const evalSide = (p: Pt2) => {
    const signed = ex * (p[1] - uy) - ey * (p[0] - ux);
    return keepPositive ? signed : -signed;
  };
  const out: Pt2[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const sa = evalSide(a);
    const sb = evalSide(b);
    const aIn = sa >= -eps;
    const bIn = sb >= -eps;
    if (aIn !== bIn) {
      const denom = sa - sb;
      const t = denom === 0 ? 0 : Math.min(1, Math.max(0, sa / denom));
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
    if (bIn) out.push(b);
  }
  return out;
}

function isCellCoveredByTriangles(cellTris: readonly ProjectedTriangle[], x0: number, y0: number, x1: number, y1: number): boolean {
  if (cellTris.length === 0) return false;
  const cellArea = (x1 - x0) * (y1 - y0);
  if (!(cellArea > 0)) return false;
  const areaTol = cellArea * 1e-6;
  const fragTol = cellArea * 1e-9;
  let remaining: Pt2[][] = [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]];

  for (const tri of cellTris) {
    if (remaining.length === 0) return true;
    const verts: readonly Pt2[] = tri.det > 0
      ? [[tri.e0, tri.n0], [tri.e1, tri.n1], [tri.e2, tri.n2]]
      : [[tri.e0, tri.n0], [tri.e2, tri.n2], [tri.e1, tri.n1]];
    const nextRemaining: Pt2[][] = [];
    for (const poly of remaining) {
      let pMinE = Infinity, pMinN = Infinity, pMaxE = -Infinity, pMaxN = -Infinity;
      for (const [px, py] of poly) {
        if (px < pMinE) pMinE = px;
        if (px > pMaxE) pMaxE = px;
        if (py < pMinN) pMinN = py;
        if (py > pMaxN) pMaxN = py;
      }
      if (pMaxE <= tri.minE || pMinE >= tri.maxE || pMaxN <= tri.minN || pMinN >= tri.maxN) {
        nextRemaining.push(poly);
        continue;
      }
      let cur: readonly Pt2[] = poly;
      for (let k = 0; k < 3; k += 1) {
        const u = verts[k]!;
        const v = verts[(k + 1) % 3]!;
        const eps = Math.hypot(v[0] - u[0], v[1] - u[1]) * 1e-9;
        const outside = clipPolygonHalfPlane(cur, u[0], u[1], v[0], v[1], false, eps);
        if (outside.length >= 3 && polygonArea(outside) > fragTol) {
          nextRemaining.push(outside);
          if (nextRemaining.length > 64) return false;
        }
        cur = clipPolygonHalfPlane(cur, u[0], u[1], v[0], v[1], true, eps);
        if (cur.length < 3 || polygonArea(cur) <= fragTol) break;
      }
    }
    remaining = nextRemaining;
  }

  let uncoveredArea = 0;
  for (const poly of remaining) uncoveredArea += polygonArea(poly);
  return uncoveredArea <= areaTol;
}

function rasterizeTerrainCandidate(candidate: TerrainCandidate, gridSize: number): TerrainGroundGrid | null {
  const { tris, minE, minN, maxE, maxN, verticalCrs, approximateHeights, sourceDatasetId } = candidate;
  const spanE = maxE - minE;
  const spanN = maxN - minN;
  if (!(spanE > 0) || !(spanN > 0)) return null;
  const cols = gridSize;
  const rows = gridSize;
  const cellCols = cols - 1;
  const cellRows = rows - 1;
  const sums = new Float64Array(cols * rows);
  const counts = new Uint32Array(cols * rows);
  const cellBuckets = Array.from({ length: cellCols * cellRows }, () => [] as ProjectedTriangle[]);
  const stepE = spanE / cellCols;
  const stepN = spanN / cellRows;
  const invSpanE = 1 / stepE;
  const invSpanN = 1 / stepN;

  for (const tri of tris) {
    const c0 = Math.max(0, Math.floor((tri.minE - minE) * invSpanE - 1e-6));
    const c1 = Math.min(cols - 1, Math.ceil((tri.maxE - minE) * invSpanE + 1e-6));
    const r0 = Math.max(0, Math.floor((tri.minN - minN) * invSpanN - 1e-6));
    const r1 = Math.min(rows - 1, Math.ceil((tri.maxN - minN) * invSpanN + 1e-6));
    for (let r = r0; r <= r1; r += 1) {
      const cn = minN + r * stepN;
      for (let c = c0; c <= c1; c += 1) {
        const ce = minE + c * stepE;
        const h = evalTriangleBarycentric(tri, ce, cn);
        if (h === null) continue;
        const idx = r * cols + c;
        sums[idx] += h;
        counts[idx] += 1;
      }
    }
    const cc0 = Math.max(0, Math.floor((tri.minE - minE) * invSpanE - 1e-6));
    const cc1 = Math.min(cellCols - 1, Math.floor((tri.maxE - minE) * invSpanE + 1e-6));
    const cr0 = Math.max(0, Math.floor((tri.minN - minN) * invSpanN - 1e-6));
    const cr1 = Math.min(cellRows - 1, Math.floor((tri.maxN - minN) * invSpanN + 1e-6));
    for (let rr = cr0; rr <= cr1; rr += 1) {
      for (let cc = cc0; cc <= cc1; cc += 1) {
        cellBuckets[rr * cellCols + cc]!.push(tri);
      }
    }
  }

  let populated = 0;
  const heights = new Array<number | null>(cols * rows);
  for (let idx = 0; idx < cols * rows; idx += 1) {
    const count = counts[idx]!;
    if (count > 0) {
      heights[idx] = Math.round((sums[idx]! / count) * 100) / 100;
      populated += 1;
    } else {
      heights[idx] = null;
    }
  }
  if (populated === 0) return null;

  const cellCovered = new Array<boolean>(cellCols * cellRows);
  let anyCovered = false;
  for (let rr = 0; rr < cellRows; rr += 1) {
    const y0 = minN + rr * stepN;
    const y1 = rr + 1 === cellRows ? maxN : minN + (rr + 1) * stepN;
    for (let cc = 0; cc < cellCols; cc += 1) {
      const c00 = heights[rr * cols + cc];
      const c10 = heights[rr * cols + cc + 1];
      const c01 = heights[(rr + 1) * cols + cc];
      const c11 = heights[(rr + 1) * cols + cc + 1];
      const cornersOk = c00 !== null && c10 !== null && c01 !== null && c11 !== null;
      const x0 = minE + cc * stepE;
      const x1 = cc + 1 === cellCols ? maxE : minE + (cc + 1) * stepE;
      const covered = cornersOk && isCellCoveredByTriangles(cellBuckets[rr * cellCols + cc]!, x0, y0, x1, y1);
      cellCovered[rr * cellCols + cc] = covered;
      if (covered) anyCovered = true;
    }
  }
  if (!anyCovered) return null;
  return {
    minE, minN, maxE, maxN, cols, rows, heights, cellCovered,
    ...(verticalCrs ? { verticalCrs } : {}),
    ...(approximateHeights ? { approximateHeights: true } : {}),
    ...(sourceDatasetId ? { sourceDatasetId } : {}),
  };
}

/** Sample complete loaded site-context terrain in `targetCrs` (and optional projected `targetPoint`) without gap fabrication. */
export function extractTerrainGroundGrid(
  targetCrs: string,
  gridSize = 12,
  targetPoint?: readonly [number, number] | null,
): TerrainGroundGrid | null {
  if (!Number.isInteger(gridSize) || gridSize < 2 || gridSize > 64) return null;
  if (targetPoint != null && (!Number.isFinite(targetPoint[0]) || !Number.isFinite(targetPoint[1]))) {
    return null;
  }
  const state = useViewerStore.getState();
  const candidates: TerrainCandidate[] = [];

  for (const [modelId, info] of state.siteContextModels) {
    if (info.kind !== 'terrain' || info.complete !== true) continue;
    if (info.snapshot !== undefined && info.snapshot.coverage.status !== 'complete') continue;
    const model = state.models.get(modelId);
    const ref = model?.spatialReference;
    const geometry = model?.geometryResult;
    if (!model || !ref?.horizontal?.id || !geometry || geometry.meshes.length === 0) continue;
    if (ref.horizontal.id.toUpperCase() !== targetCrs.toUpperCase()) continue;

    const coordInfo = model.preAlignment?.coordinateInfo ?? geometry.coordinateInfo;
    const yupOffset = totalYupOffset(coordInfo);
    const tris: ProjectedTriangle[] = [];
    let minE = Infinity, minN = Infinity, maxE = -Infinity, maxN = -Infinity;
    let coveredArea = 0;

    for (let i = 0; i < geometry.meshes.length; i += 1) {
      const mesh = geometry.meshes[i]!;
      if (mesh.material?.roughness === 0.97) continue;
      const pos = model.preAlignment?.positions[i] ?? mesh.positions;
      const orig = model.preAlignment ? model.preAlignment.origins[i] : mesh.origin;
      const ox = orig ? orig[0] : 0, oy = orig ? orig[1] : 0, oz = orig ? orig[2] : 0;
      const vertexCount = Math.floor(pos.length / 3);
      if (vertexCount < 3) continue;

      const projected = new Array<readonly [number, number, number] | null>(vertexCount);
      for (let v = 0; v < vertexCount; v += 1) {
        const base = v * 3;
        const p = localViewerToProjected(ref, [ox + pos[base]!, oy + pos[base + 1]!, oz + pos[base + 2]!], yupOffset);
        projected[v] = p && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]) ? p : null;
      }

      const indices = mesh.indices;
      const useIndices = indices && indices.length >= 3;
      const triCount = useIndices ? Math.floor(indices.length / 3) : Math.floor(vertexCount / 3);
      for (let t = 0; t < triCount; t += 1) {
        const i0 = useIndices ? indices[t * 3]! : t * 3;
        const i1 = useIndices ? indices[t * 3 + 1]! : t * 3 + 1;
        const i2 = useIndices ? indices[t * 3 + 2]! : t * 3 + 2;
        if (i0 >= vertexCount || i1 >= vertexCount || i2 >= vertexCount) continue;
        const p0 = projected[i0], p1 = projected[i1], p2 = projected[i2];
        if (!p0 || !p1 || !p2) continue;
        const det = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
        if (Math.abs(det) <= 1e-12) continue;
        const triMinE = Math.min(p0[0], p1[0], p2[0]);
        const triMaxE = Math.max(p0[0], p1[0], p2[0]);
        const triMinN = Math.min(p0[1], p1[1], p2[1]);
        const triMaxN = Math.max(p0[1], p1[1], p2[1]);
        tris.push({
          e0: p0[0], n0: p0[1], h0: p0[2],
          e1: p1[0], n1: p1[1], h1: p1[2],
          e2: p2[0], n2: p2[1], h2: p2[2],
          det, minE: triMinE, minN: triMinN, maxE: triMaxE, maxN: triMaxN,
        });
        coveredArea += 0.5 * Math.abs(det);
        if (triMinE < minE) minE = triMinE;
        if (triMaxE > maxE) maxE = triMaxE;
        if (triMinN < minN) minN = triMinN;
        if (triMaxN > maxN) maxN = triMaxN;
      }
    }

    if (tris.length === 0 || !(maxE > minE) || !(maxN > minN)) continue;
    const approximateHeights = info.issues.some((issue) => issue.code === APPROXIMATE_HEIGHTS);
    const sources = info.snapshot?.sources ?? [];
    const sourceDatasetId = sources.length === 1 ? sources[0].datasetId : undefined;
    candidates.push({
      tris,
      minE,
      minN,
      maxE,
      maxN,
      coveredArea,
      area: (maxE - minE) * (maxN - minN),
      verticalCrs: ref.vertical?.id,
      ...(approximateHeights ? { approximateHeights: true } : {}),
      ...(sourceDatasetId ? { sourceDatasetId } : {}),
    });
  }

  const hasTarget = targetPoint != null;
  const matching = hasTarget
    ? candidates.filter(
      (c) =>
        targetPoint[0] >= c.minE
        && targetPoint[0] <= c.maxE
        && targetPoint[1] >= c.minN
        && targetPoint[1] <= c.maxN
        && sampleProjectedTriangles(c.tris, targetPoint[0], targetPoint[1]) !== null,
    )
    : candidates;
  if (matching.length === 0) return null;

  matching.sort((a, b) => {
    if (a.coveredArea !== b.coveredArea) return a.coveredArea - b.coveredArea;
    if (a.area !== b.area) return a.area - b.area;
    if (!hasTarget) return 0;
    const da = ((a.minE + a.maxE) * 0.5 - targetPoint[0]) ** 2 + ((a.minN + a.maxN) * 0.5 - targetPoint[1]) ** 2;
    const db = ((b.minE + b.maxE) * 0.5 - targetPoint[0]) ** 2 + ((b.minN + b.maxN) * 0.5 - targetPoint[1]) ** 2;
    return da - db;
  });

  for (const candidate of matching) {
    const grid = rasterizeTerrainCandidate(candidate, gridSize);
    if (!grid) continue;
    if (hasTarget && sampleTerrainGroundGrid(grid, targetPoint[0], targetPoint[1]) === null) continue;
    return grid;
  }
  return null;
}
