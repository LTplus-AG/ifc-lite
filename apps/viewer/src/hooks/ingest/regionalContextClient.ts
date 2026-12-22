/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { runContextWorker } from './runContextWorker';

export type FootprintMassingMode = 'planar' | 'source-heights' | 'estimated';
export interface TerrainGroundGrid {
  minE: number;
  minN: number;
  maxE: number;
  maxN: number;
  cols: number;
  rows: number;
  heights: Array<number | null>;
  /** Optional row-major `(cols - 1) * (rows - 1)` mask certifying full triangle coverage of each grid cell. */
  cellCovered?: boolean[];
  verticalCrs?: string;
  /** Explicit tag when sampled from an approximate context terrain (`context-heights-approximate`), never measured data. */
  approximateHeights?: boolean;
}
/** Bilinear ground sample requiring finite values at every corner with non-zero weight and cell coverage. */
export function sampleTerrainGroundGrid(grid: TerrainGroundGrid, x: number, y: number): number | null {
  const { minE, minN, maxE, maxN, cols, rows, heights, cellCovered } = grid;
  const spanE = maxE - minE;
  const spanN = maxN - minN;
  if (!Number.isFinite(x) || !Number.isFinite(y) || cols < 2 || rows < 2 || heights.length < cols * rows || spanE <= 0 || spanN <= 0) {
    return null;
  }
  if (x < minE || x > maxE || y < minN || y > maxN) return null;
  const u = ((x - minE) / spanE) * (cols - 1);
  const v = ((y - minN) / spanN) * (rows - 1);
  const c0 = Math.floor(u), r0 = Math.floor(v);
  const c1 = Math.min(cols - 1, c0 + 1), r1 = Math.min(rows - 1, r0 + 1);
  const fx = u - c0, fy = v - r0;
  if (cellCovered !== undefined) {
    const cellCols = cols - 1;
    const cellRows = rows - 1;
    if (cellCovered.length !== cellCols * cellRows) return null;
    const cMin = fx === 0 ? Math.max(0, c0 - 1) : c0;
    const cMax = fx === 0 ? Math.min(cellCols - 1, c0) : c0;
    const rMin = fy === 0 ? Math.max(0, r0 - 1) : r0;
    const rMax = fy === 0 ? Math.min(cellRows - 1, r0) : r0;
    let covered = false;
    for (let rr = rMin; rr <= rMax && !covered; rr += 1) {
      for (let cc = cMin; cc <= cMax; cc += 1) {
        if (cellCovered[rr * cellCols + cc] === true) {
          covered = true;
          break;
        }
      }
    }
    if (!covered) return null;
  }
  const corners: Array<[number, number | null | undefined]> = [
    [(1 - fx) * (1 - fy), heights[r0 * cols + c0]],
    [fx * (1 - fy), heights[r0 * cols + c1]],
    [(1 - fx) * fy, heights[r1 * cols + c0]],
    [fx * fy, heights[r1 * cols + c1]],
  ];
  let weighted = 0;
  for (const [weight, value] of corners) {
    if (weight === 0) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    weighted += weight * value;
  }
  return Number.isFinite(weighted) ? weighted : null;
}
export const REGIONAL_AREA_PROVIDERS = ['ign-france', 'berlin-lod2', 'berlin-dgm1', 'helsinki', 'england-cog'] as const;
export type RegionalAreaProvider = typeof REGIONAL_AREA_PROVIDERS[number];
export interface RegionalAreaRequest {
  provider: RegionalAreaProvider;
  layer: 'terrain' | 'buildings';
  bounds: [number, number, number, number];
}
export type RegionalContextRequest =
  | { provider: 'prepared-footprints'; bounds: [number, number, number, number]; targetCrs: string; massing?: FootprintMassingMode; groundGrid?: TerrainGroundGrid }
  | RegionalAreaRequest
  | { provider: '3dbag-area'; bounds: [number, number, number, number] }
  | { provider: '3dbag'; bagId: string }
  | { provider: 'basemap' }
  | { provider: 'copernicus-pilot'; bounds: [number, number, number, number] };
export type RegionalContextReply = { ok: true; name: string; bytes: ArrayBuffer } | { ok: false; error: string };

/** Prepare a finite source in its owned worker; the caller admits the returned file through loadFile. */
export function prepareRegionalContextFile(request: RegionalContextRequest, signal: AbortSignal): Promise<File> {
  return runContextWorker<RegionalContextRequest, RegionalContextReply, File>({
    request, signal, inputBytes: 0,
    createWorker: () => new Worker(new URL('./regionalContext.worker.ts', import.meta.url), { type: 'module' }),
    readReply: reply => {
      if (!reply.ok) throw new Error(reply.error);
      return new File([reply.bytes], reply.name, { type: 'model/gltf-binary' });
    },
    errorMessage: 'Regional context worker failed', cancelMessage: 'Regional context preparation cancelled',
  });
}
