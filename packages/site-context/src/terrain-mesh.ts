/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Elevation grid → terrain meshes: square chunks of grid cells, each with its
 * own origin, plus a skirt around the outer edge.
 *
 * Grid convention (from `@ifc-lite/geodata-ch`): values at nodes,
 * `x = origin.x + col·res`, `y = origin.y − row·res`, rows north to south,
 * `NaN` where there is no data. A cell with a `NaN` corner is dropped, never
 * filled. Normals come from central differences over the whole grid, so the
 * vertices two chunks share get the same normal.
 */

import type { ElevationGrid } from '@ifc-lite/geodata-ch';
import type { SiteContextMesh } from './types.js';

/** Grid cells per chunk side. */
export const CHUNK_CELLS = 128;
/** The skirt reaches this far below the lowest terrain height, in metres. */
export const SKIRT_DEPTH = 5;

export type TerrainGrid = Pick<ElevationGrid, 'origin' | 'resolution' | 'width' | 'height' | 'values'>;

interface TerrainChunk {
  row: number;
  col: number;
  origin: [number, number, number];
  mesh: SiteContextMesh;
  cells: number;
}

export interface TerrainMeshResult {
  chunks: TerrainChunk[];
  skirt: { origin: [number, number, number]; mesh: SiteContextMesh; segments: number } | null;
  /** Cells dropped because a corner had no data. */
  droppedCells: number;
  /** Chunks with no cell left, not emitted. */
  emptyChunks: number;
  /** Outer-edge segments without a skirt wall because an end had no data. */
  skirtGaps: number;
  minHeight: number;
  maxHeight: number;
}

function heightAt(g: TerrainGrid, col: number, row: number): number {
  if (col < 0 || row < 0 || col >= g.width || row >= g.height) return NaN;
  return g.values[row * g.width + col];
}

/** Bilinear height at an EPSG:2056 point; `NaN` outside the grid or next to missing data. */
export function sampleTerrain(g: TerrainGrid, x: number, y: number): number {
  const fc = (x - g.origin.x) / g.resolution;
  const fr = (g.origin.y - y) / g.resolution;
  if (fc < -1e-9 || fr < -1e-9 || fc > g.width - 1 + 1e-9 || fr > g.height - 1 + 1e-9) return NaN;
  const c = Math.min(Math.max(Math.floor(fc), 0), g.width - 2);
  const r = Math.min(Math.max(Math.floor(fr), 0), g.height - 2);
  const tx = fc - c;
  const ty = fr - r;
  const h00 = heightAt(g, c, r);
  const h10 = heightAt(g, c + 1, r);
  const h01 = heightAt(g, c, r + 1);
  const h11 = heightAt(g, c + 1, r + 1);
  return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
}

function slope(a: number, h: number, b: number, step: number): number {
  const fa = Number.isFinite(a);
  const fb = Number.isFinite(b);
  if (fa && fb) return (b - a) / (2 * step);
  if (fb) return (b - h) / step;
  if (fa) return (h - a) / step;
  return 0;
}

function nodeNormal(values: Float32Array, width: number, height: number, res: number, col: number, row: number, out: Float32Array, at: number): void {
  const idx = row * width + col;
  const h = values[idx];
  const left = col > 0 ? values[idx - 1] : NaN;
  const right = col + 1 < width ? values[idx + 1] : NaN;
  // Rows run south, so north is row − 1.
  const south = row + 1 < height ? values[idx + width] : NaN;
  const north = row > 0 ? values[idx - width] : NaN;
  const dzdx = slope(left, h, right, res);
  const dzdy = slope(south, h, north, res);
  const len = Math.hypot(dzdx, dzdy, 1);
  out[at] = -dzdx / len;
  out[at + 1] = -dzdy / len;
  out[at + 2] = 1 / len;
}

function buildChunk(g: TerrainGrid, c0: number, c1: number, r0: number, r1: number, h0: number): TerrainChunk | null {
  const res = g.resolution;
  const w = g.width;
  const h = g.height;
  const values = g.values;
  const cellCols = c1 - c0;
  const cellRows = r1 - r0;
  const nodeCols = cellCols + 1;
  const maxNodes = nodeCols * (cellRows + 1);
  const maxCells = cellCols * cellRows;
  let vertexOf: Int32Array | null = null;
  let usedCols: Int32Array | null = null;
  let usedRows: Int32Array | null = null;
  let indicesBuf: Uint32Array | null = null;
  let n = 0;
  let t = 0;
  for (let r = r0; r < r1; r++) {
    const rowOff = r * w;
    const nextRowOff = rowOff + w;
    const localRowOff = (r - r0) * nodeCols;
    const nextLocalRowOff = localRowOff + nodeCols;
    for (let c = c0; c < c1; c++) {
      if (
        !Number.isFinite(values[rowOff + c]) ||
        !Number.isFinite(values[rowOff + c + 1]) ||
        !Number.isFinite(values[nextRowOff + c]) ||
        !Number.isFinite(values[nextRowOff + c + 1])
      ) continue;
      if (vertexOf === null || usedCols === null || usedRows === null || indicesBuf === null) {
        vertexOf = new Int32Array(maxNodes).fill(-1);
        usedCols = new Int32Array(maxNodes);
        usedRows = new Int32Array(maxNodes);
        indicesBuf = new Uint32Array(maxCells * 6);
      }
      const kNw = localRowOff + (c - c0);
      let nw = vertexOf[kNw];
      if (nw < 0) { nw = n; vertexOf[kNw] = n; usedCols[n] = c; usedRows[n] = r; n++; }
      const kNe = kNw + 1;
      let ne = vertexOf[kNe];
      if (ne < 0) { ne = n; vertexOf[kNe] = n; usedCols[n] = c + 1; usedRows[n] = r; n++; }
      const kSw = nextLocalRowOff + (c - c0);
      let sw = vertexOf[kSw];
      if (sw < 0) { sw = n; vertexOf[kSw] = n; usedCols[n] = c; usedRows[n] = r + 1; n++; }
      const kSe = kSw + 1;
      let se = vertexOf[kSe];
      if (se < 0) { se = n; vertexOf[kSe] = n; usedCols[n] = c + 1; usedRows[n] = r + 1; n++; }
      // Counter-clockwise seen from above (x east, y north, z up).
      indicesBuf[t] = sw;
      indicesBuf[t + 1] = se;
      indicesBuf[t + 2] = ne;
      indicesBuf[t + 3] = sw;
      indicesBuf[t + 4] = ne;
      indicesBuf[t + 5] = nw;
      t += 6;
    }
  }
  if (t === 0 || indicesBuf === null || usedCols === null || usedRows === null) return null;
  const indices = t === indicesBuf.length ? indicesBuf : indicesBuf.slice(0, t);
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const uvs = new Float32Array(n * 2);
  const wMinus1 = w - 1;
  const hMinus1 = h - 1;
  for (let v = 0; v < n; v++) {
    const c = usedCols[v];
    const r = usedRows[v];
    const pOff = 3 * v;
    positions[pOff] = (c - c0) * res;
    positions[pOff + 1] = (r1 - r) * res;
    positions[pOff + 2] = values[r * w + c] - h0;
    nodeNormal(values, w, h, res, c, r, normals, pOff);
    uvs[2 * v] = c / wMinus1;
    uvs[2 * v + 1] = r / hMinus1;
  }
  return {
    row: r0 / CHUNK_CELLS,
    col: c0 / CHUNK_CELLS,
    origin: [g.origin.x + c0 * res, g.origin.y - r1 * res, h0],
    mesh: { positions, normals, uvs, indices },
    cells: t / 6,
  };
}

function buildSkirt(g: TerrainGrid, h0: number, bottom: number): { mesh: SiteContextMesh; segments: number; gaps: number } {
  const res = g.resolution;
  const width = g.width;
  const height = g.height;
  const values = g.values;
  const w = width - 1;
  const h = height - 1;
  // Outer-edge nodes counter-clockwise seen from above, starting at the south-west corner.
  const perimLen = 2 * (w + h);
  const perimCol = new Int32Array(perimLen);
  const perimRow = new Int32Array(perimLen);
  let k = 0;
  for (let c = 0; c < w; c++) { perimCol[k] = c; perimRow[k++] = h; }
  for (let r = h; r > 0; r--) { perimCol[k] = w; perimRow[k++] = r; }
  for (let c = w; c > 0; c--) { perimCol[k] = c; perimRow[k++] = 0; }
  for (let r = 0; r < h; r++) { perimCol[k] = 0; perimRow[k++] = r; }

  let segments = 0;
  let gaps = 0;
  for (let i = 0; i < perimLen; i++) {
    const next = i + 1 === perimLen ? 0 : i + 1;
    const hp = values[perimRow[i] * width + perimCol[i]];
    const hq = values[perimRow[next] * width + perimCol[next]];
    if (!Number.isFinite(hp) || !Number.isFinite(hq)) gaps++;
    else segments++;
  }

  const vertCount = segments * 4 + 4;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = new Uint32Array(segments * 6 + 6);
  const zb = bottom - h0;
  let v = 0;
  let t = 0;
  const writeVertex = (c: number, r: number, z: number, nx: number, ny: number, nz: number): number => {
    const id = v++;
    const pOff = id * 3;
    positions[pOff] = c * res;
    positions[pOff + 1] = (h - r) * res;
    positions[pOff + 2] = z;
    normals[pOff] = nx;
    normals[pOff + 1] = ny;
    normals[pOff + 2] = nz;
    uvs[id * 2] = c / w;
    uvs[id * 2 + 1] = r / h;
    return id;
  };

  for (let i = 0; i < perimLen; i++) {
    const next = i + 1 === perimLen ? 0 : i + 1;
    const pc = perimCol[i];
    const pr = perimRow[i];
    const qc = perimCol[next];
    const qr = perimRow[next];
    const hp = values[pr * width + pc];
    const hq = values[qr * width + qc];
    if (!Number.isFinite(hp) || !Number.isFinite(hq)) continue;
    // Direction of travel in (east, north); outward is to its right.
    const dx = Math.sign(qc - pc);
    const dy = Math.sign(pr - qr);
    const nx = dy;
    const ny = -dx;
    const pb = writeVertex(pc, pr, zb, nx, ny, 0);
    const qb = writeVertex(qc, qr, zb, nx, ny, 0);
    const qt = writeVertex(qc, qr, hq - h0, nx, ny, 0);
    const pt = writeVertex(pc, pr, hp - h0, nx, ny, 0);
    indices[t] = pb;
    indices[t + 1] = qb;
    indices[t + 2] = qt;
    indices[t + 3] = pb;
    indices[t + 4] = qt;
    indices[t + 5] = pt;
    t += 6;
  }
  // Bottom plate, facing down.
  const sw = writeVertex(0, h, zb, 0, 0, -1);
  const se = writeVertex(w, h, zb, 0, 0, -1);
  const ne = writeVertex(w, 0, zb, 0, 0, -1);
  const nw = writeVertex(0, 0, zb, 0, 0, -1);
  indices[t] = sw;
  indices[t + 1] = nw;
  indices[t + 2] = ne;
  indices[t + 3] = sw;
  indices[t + 4] = ne;
  indices[t + 5] = se;
  return {
    mesh: { positions, normals, uvs, indices },
    segments,
    gaps,
  };
}

export function buildTerrainMeshes(g: TerrainGrid, h0: number): TerrainMeshResult {
  if (g.width < 2 || g.height < 2) throw new RangeError(`terrain grid needs at least 2 × 2 nodes, got ${g.width} × ${g.height}`);
  let minHeight = Infinity;
  let maxHeight = -Infinity;
  const values = g.values;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v < minHeight) minHeight = v;
    if (v > maxHeight) maxHeight = v;
  }
  const chunks: TerrainChunk[] = [];
  let emptyChunks = 0;
  let keptCells = 0;
  for (let r0 = 0; r0 < g.height - 1; r0 += CHUNK_CELLS) {
    for (let c0 = 0; c0 < g.width - 1; c0 += CHUNK_CELLS) {
      const chunk = buildChunk(g, c0, Math.min(c0 + CHUNK_CELLS, g.width - 1), r0, Math.min(r0 + CHUNK_CELLS, g.height - 1), h0);
      if (chunk) {
        chunks.push(chunk);
        keptCells += chunk.cells;
      } else emptyChunks++;
    }
  }
  const droppedCells = (g.width - 1) * (g.height - 1) - keptCells;
  let skirt: TerrainMeshResult['skirt'] = null;
  let skirtGaps = 0;
  if (Number.isFinite(minHeight)) {
    const s = buildSkirt(g, h0, minHeight - SKIRT_DEPTH);
    skirtGaps = s.gaps;
    skirt = { origin: [g.origin.x, g.origin.y - (g.height - 1) * g.resolution, h0], mesh: s.mesh, segments: s.segments };
  }
  return { chunks, skirt, droppedCells, emptyChunks, skirtGaps, minHeight, maxHeight };
}
