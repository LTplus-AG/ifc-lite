/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ELEVATION_CATALOG } from './elevation.js';
import { DEFAULT_ELEVATION_BUDGET, readPinnedElevationWindow } from './elevation-read.js';
import type { ElevationCogSource, ElevationGapCode, ElevationWindowGrid, ElevationWindowOptions } from './elevation-types.js';
import { readServiceElevationCatalog } from './elevation-catalog-service.js';
import { ElevationReadError } from './elevation-range.js';

type Bounds = ElevationWindowOptions['bounds'];
export interface ElevationMosaicGap { bounds: Bounds; sourceId: string | null; code: ElevationGapCode; message: string }
export interface ElevationMosaicResult {
  kind: 'mosaic';
  /** Independent original sample grids; consumers use the shared Rust height-grid mesher. */
  grids: ElevationWindowGrid[];
  gaps: ElevationMosaicGap[];
  /** Tile edges are open unless bridged by a qualified same-lattice border stitcher. */
  seamPolicy: 'independent-grids-no-bridge' | 'qualified-same-lattice-border-bridge';
  transport: { requests: number; bytes: number };
}

/** Split an antimeridian-crossing box (west > east) into ordered west/east partitions. */
export function splitDatelineBounds(bounds: Bounds): Bounds[] {
  const [west, south, east, north] = bounds;
  if (west <= east) return [bounds];
  return [[west, south, 180, north], [-180, south, east, north]];
}

/** Finite, sequential tile mosaic with one deadline and aggregate network/decode caps.
 * No ocean fallback, reprojection, invented samples or smoothing of source heights.
 * Independent tile grids deliberately leave their centre-to-centre seam uncovered.
 */
export async function readElevationMosaic(options: ElevationWindowOptions): Promise<ElevationMosaicResult> {
  if (options.splitDateline && options.bounds[0] > options.bounds[2]) {
    const parts = splitDatelineBounds(options.bounds);
    const grids: ElevationWindowGrid[] = [];
    const gaps: ElevationMosaicGap[] = [];
    const transport = { requests: 0, bytes: 0 };
    const budget = { ...DEFAULT_ELEVATION_BUDGET, ...options.budget };
    for (const part of parts) {
      const remBudget = {
        ...budget,
        maxRequests: Math.max(1, budget.maxRequests - transport.requests),
        maxBytes: Math.max(1, budget.maxBytes - transport.bytes),
      };
      const sub = await readElevationMosaic({ ...options, bounds: part, splitDateline: false, budget: remBudget });
      grids.push(...sub.grids);
      gaps.push(...sub.gaps);
      transport.requests += sub.transport.requests;
      transport.bytes += sub.transport.bytes;
    }
    return { kind: 'mosaic', grids, gaps, seamPolicy: 'independent-grids-no-bridge', transport };
  }
  if (options.catalog === 'service') {
    // Reuse the same admission before discovery. An empty catalog performs no I/O.
    const admission = await readCatalogElevationMosaic([], options);
    if (admission.gaps.some(gap => gap.code !== 'outside-source')) return admission;
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? 15000)])
      : AbortSignal.timeout(options.timeoutMs ?? 15000);
    const usage = { requests: 0, bytes: 0 };
    try {
      if (signal.aborted) throw new ElevationReadError('cancelled', 'Elevation catalog request cancelled');
      const catalog = await readServiceElevationCatalog(options, signal, usage);
      return await readCatalogElevationMosaic(catalog.sources, { ...options, signal }, catalog.transport);
    } catch (error) {
      return { kind: 'mosaic', grids: [], seamPolicy: 'independent-grids-no-bridge', transport: usage,
        gaps: [{ bounds: options.bounds, sourceId: null, code: signal.aborted ? 'cancelled'
          : error instanceof ElevationReadError ? error.code : 'source-unavailable',
        message: error instanceof Error ? error.message : String(error) }] };
    }
  }
  return readCatalogElevationMosaic(ELEVATION_CATALOG, options);
}

/** Internal catalog-injected entry point for invariant fixtures. Catalog size is bounded. */
export async function readCatalogElevationMosaic(catalog: readonly ElevationCogSource[], options: ElevationWindowOptions,
  initialTransport = { requests: 0, bytes: 0 }): Promise<ElevationMosaicResult> {
  const result: ElevationMosaicResult = { kind: 'mosaic', grids: [], gaps: [], seamPolicy: 'independent-grids-no-bridge', transport: { requests: 0, bytes: 0 } };
  const gap = (code: ElevationGapCode, message: string, bounds: Bounds = options.bounds, sourceId: string | null = null) => {
    result.gaps.push({ bounds, sourceId, code, message });
  };
  const [west, south, east, north] = options.bounds;
  const timeoutMs = options.timeoutMs ?? 15000;
  const budget = { ...DEFAULT_ELEVATION_BUDGET, ...options.budget };
  if (!options.bounds.every(Number.isFinite) || west < -180 || west > 180 || east < -180 || east > 180
    || south < -90 || north > 90 || south > north || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1
    || !Object.values(budget).every(value => Number.isSafeInteger(value) && value > 0)
    || !Number.isSafeInteger(options.imageIndex ?? 3) || (options.imageIndex ?? 3) < 0 || (options.imageIndex ?? 3) > 8
    || !Number.isSafeInteger(options.haloPixels ?? 1) || (options.haloPixels ?? 1) < 0 || (options.haloPixels ?? 1) > 16) {
    gap('invalid-request', 'Invalid geographic bounds, sampling options or finite aggregate budget'); return result;
  }
  if (west > east) { gap('dateline-split-required', 'Split dateline requests before catalog selection'); return result; }
  if (south < -85 || north > 85) { gap('polar-outside-source', 'Polar raster coverage is not qualified by this finite catalog'); return result; }
  // The committed catalog is small. Do not accept an unbounded remote discovery result.
  if (catalog.length > 64) { gap('budget-exceeded', 'Elevation catalog exceeds the finite 64-tile admission limit'); return result; }
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const usage = { ...initialTransport, reservedBytes: initialTransport.bytes, samples: 0, decodedBytes: 0 };
  let stopped: 'cancelled' | 'budget-exceeded' | undefined;
  let uncovered: Bounds[] = [options.bounds];
  for (const source of catalog) {
    const overlap: Bounds = [Math.max(west, source.bounds[0]), Math.max(south, source.bounds[1]), Math.min(east, source.bounds[2]), Math.min(north, source.bounds[3])];
    if (overlap[0] > overlap[2] || overlap[1] > overlap[3]
      || (west < east && overlap[0] === overlap[2]) || (south < north && overlap[1] === overlap[3])) continue;
    // Partition coverage geometrically, independent of source success or raster halo.
    uncovered = uncovered.flatMap(region => subtract(region, source.bounds));
    if (signal.aborted) stopped = 'cancelled';
    if (stopped) { gap(stopped, 'Elevation mosaic stopped before this source was read', overlap, source.id); continue; }
    const tile = await readPinnedElevationWindow(source, { ...options, bounds: overlap, signal, budget }, usage);
    if (tile.kind === 'grid') result.grids.push(tile.grid);
    else gap(tile.code, tile.message, overlap, source.id);
    if (tile.kind === 'gap' && (tile.code === 'budget-exceeded' || tile.code === 'cancelled')) stopped = tile.code;
  }
  for (const bounds of uncovered) gap('outside-source', 'No qualified elevation object covers this region; ocean/coarse coverage is unsupported', bounds);
  result.transport = { requests: usage.requests, bytes: usage.bytes };
  return result;
}

function subtract(region: Bounds, tile: Bounds): Bounds[] {
  const [w, s, e, n] = region;
  const x0 = Math.max(w, tile[0]), y0 = Math.max(s, tile[1]), x1 = Math.min(e, tile[2]), y1 = Math.min(n, tile[3]);
  if (x0 > x1 || y0 > y1) return [region];
  const rest: Bounds[] = [];
  if (w < x0) rest.push([w, s, x0, n]);
  if (x1 < e) rest.push([x1, s, e, n]);
  if (s < y0) rest.push([x0, s, x1, y0]);
  if (y1 < n) rest.push([x0, y1, x1, n]);
  return rest;
}
