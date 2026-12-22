/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ELEVATION_CATALOG } from './elevation.js';
import { DEFAULT_ELEVATION_BUDGET, readPinnedElevationWindow, type ElevationReadUsage } from './elevation-read.js';
import type { ElevationBudget, ElevationCogSource, ElevationGapCode, ElevationWindowGrid, ElevationWindowOptions } from './elevation-types.js';
import { readServiceElevationCatalog } from './elevation-catalog-service.js';
import { readPlanetaryElevationCatalog } from './elevation-planetary.js';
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

interface ValidatedMosaicOptions {
  timeoutMs: number;
  budget: ElevationBudget;
  parts: Bounds[];
}

function validateMosaicOptions(options: ElevationWindowOptions): ValidatedMosaicOptions | ElevationMosaicGap {
  const [west, south, east, north] = options.bounds;
  const timeoutMs = options.timeoutMs ?? 15000;
  const budget = { ...DEFAULT_ELEVATION_BUDGET, ...options.budget };
  if (!options.bounds.every(Number.isFinite) || west < -180 || west > 180 || east < -180 || east > 180
    || south < -90 || north > 90 || south > north || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1
    || !Object.values(budget).every(value => Number.isSafeInteger(value) && value > 0)
    || !Number.isSafeInteger(options.imageIndex ?? 3) || (options.imageIndex ?? 3) < 0 || (options.imageIndex ?? 3) > 8
    || !Number.isSafeInteger(options.haloPixels ?? 1) || (options.haloPixels ?? 1) < 0 || (options.haloPixels ?? 1) > 16) {
    return { bounds: options.bounds, sourceId: null, code: 'invalid-request', message: 'Invalid geographic bounds, sampling options or finite aggregate budget' };
  }
  if (west > east && !options.splitDateline) {
    return { bounds: options.bounds, sourceId: null, code: 'dateline-split-required', message: 'Split dateline requests before catalog selection' };
  }
  if (south < -85 || north > 85) {
    return { bounds: options.bounds, sourceId: null, code: 'polar-outside-source', message: 'Polar raster coverage is not qualified by this finite catalog' };
  }
  const parts = options.splitDateline && west > east ? splitDatelineBounds(options.bounds) : [options.bounds];
  return { timeoutMs, budget, parts };
}

function isBudgetExhausted(usage: ElevationReadUsage, budget: ElevationBudget): boolean {
  return usage.requests >= budget.maxRequests
    || usage.reservedBytes >= budget.maxBytes
    || usage.samples >= budget.maxSamples
    || usage.decodedBytes >= budget.maxDecodedBytes;
}

async function readCatalogPartition(
  catalog: readonly ElevationCogSource[],
  partBounds: Bounds,
  options: ElevationWindowOptions,
  signal: AbortSignal,
  budget: ElevationBudget,
  usage: ElevationReadUsage,
  state: { stopped?: 'cancelled' | 'budget-exceeded' },
  grids: ElevationWindowGrid[],
  gaps: ElevationMosaicGap[],
): Promise<void> {
  // The committed catalog is small. Do not accept an unbounded remote discovery result.
  if (catalog.length > 64) {
    gaps.push({ bounds: partBounds, sourceId: null, code: 'budget-exceeded', message: 'Elevation catalog exceeds the finite 64-tile admission limit' });
    return;
  }
  const [west, south, east, north] = partBounds;
  let uncovered: Bounds[] = [partBounds];
  for (const source of catalog) {
    const overlap: Bounds = [Math.max(west, source.bounds[0]), Math.max(south, source.bounds[1]), Math.min(east, source.bounds[2]), Math.min(north, source.bounds[3])];
    if (overlap[0] > overlap[2] || overlap[1] > overlap[3]
      || (west < east && overlap[0] === overlap[2]) || (south < north && overlap[1] === overlap[3])) continue;
    // Partition coverage geometrically, independent of source success or raster halo.
    uncovered = uncovered.flatMap(region => subtract(region, source.bounds));
    if (signal.aborted) state.stopped = 'cancelled';
    else if (!state.stopped && isBudgetExhausted(usage, budget)) state.stopped = 'budget-exceeded';
    if (state.stopped) {
      gaps.push({ bounds: overlap, sourceId: source.id, code: state.stopped, message: 'Elevation mosaic stopped before this source was read' });
      continue;
    }
    const tile = await readPinnedElevationWindow(source, { ...options, bounds: overlap, signal, budget }, usage);
    if (tile.kind === 'grid') grids.push(tile.grid);
    else gaps.push({ bounds: overlap, sourceId: source.id, code: tile.code, message: tile.message });
    if (tile.kind === 'gap' && (tile.code === 'budget-exceeded' || tile.code === 'cancelled')) state.stopped = tile.code;
  }
  for (const bounds of uncovered) {
    gaps.push({ bounds, sourceId: null, code: 'outside-source', message: 'No qualified elevation object covers this region; ocean/coarse coverage is unsupported' });
  }
}

/** Finite, sequential tile mosaic with one deadline and aggregate network/decode caps.
 * No ocean fallback, reprojection, invented samples or smoothing of source heights.
 * Independent tile grids deliberately leave their centre-to-centre seam uncovered.
 */
export async function readElevationMosaic(options: ElevationWindowOptions): Promise<ElevationMosaicResult> {
  if (!options.catalog) {
    return readCatalogElevationMosaic(ELEVATION_CATALOG, options);
  }
  const validated = validateMosaicOptions(options);
  if ('code' in validated) {
    return { kind: 'mosaic', grids: [], gaps: [validated], seamPolicy: 'independent-grids-no-bridge', transport: { requests: 0, bytes: 0 } };
  }
  const { timeoutMs, budget, parts } = validated;
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const usage: ElevationReadUsage = { requests: 0, bytes: 0, reservedBytes: 0, samples: 0, decodedBytes: 0 };
  const grids: ElevationWindowGrid[] = [];
  const gaps: ElevationMosaicGap[] = [];
  const state: { stopped?: 'cancelled' | 'budget-exceeded' } = {};
  for (const part of parts) {
    if (signal.aborted) state.stopped = 'cancelled';
    else if (!state.stopped && isBudgetExhausted(usage, budget)) state.stopped = 'budget-exceeded';
    if (state.stopped) {
      gaps.push({ bounds: part, sourceId: null, code: state.stopped, message: 'Elevation mosaic stopped before partition catalog discovery' });
      continue;
    }
    const partOptions: ElevationWindowOptions = { ...options, bounds: part, splitDateline: false, signal, budget };
    try {
      if (options.catalog === 'planetary-computer') {
        const catalog = await readPlanetaryElevationCatalog(partOptions, signal, usage);
        await readCatalogPartition(catalog.sources, part, { ...partOptions, transport: catalog.transport }, signal, budget, usage, state, grids, gaps);
      } else {
        const catalog = await readServiceElevationCatalog(partOptions, signal, usage);
        await readCatalogPartition(catalog.sources, part, partOptions, signal, budget, usage, state, grids, gaps);
      }
    } catch (error) {
      const code: ElevationGapCode = signal.aborted ? 'cancelled'
        : error instanceof ElevationReadError ? error.code : 'source-unavailable';
      if (code === 'cancelled' || code === 'budget-exceeded') state.stopped = code;
      gaps.push({ bounds: part, sourceId: null, code, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { kind: 'mosaic', grids, gaps, seamPolicy: 'independent-grids-no-bridge', transport: { requests: usage.requests, bytes: usage.bytes } };
}

/** Internal catalog-injected entry point for invariant fixtures. Catalog size is bounded. */
export async function readCatalogElevationMosaic(catalog: readonly ElevationCogSource[], options: ElevationWindowOptions,
  initialTransport = { requests: 0, bytes: 0 }): Promise<ElevationMosaicResult> {
  const validated = validateMosaicOptions(options);
  if ('code' in validated) {
    return { kind: 'mosaic', grids: [], gaps: [validated], seamPolicy: 'independent-grids-no-bridge', transport: { requests: 0, bytes: 0 } };
  }
  const { timeoutMs, budget, parts } = validated;
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const usage: ElevationReadUsage = { ...initialTransport, reservedBytes: initialTransport.bytes, samples: 0, decodedBytes: 0 };
  const grids: ElevationWindowGrid[] = [];
  const gaps: ElevationMosaicGap[] = [];
  const state: { stopped?: 'cancelled' | 'budget-exceeded' } = {};
  for (const part of parts) {
    await readCatalogPartition(catalog, part, { ...options, bounds: part, splitDateline: false, signal, budget }, signal, budget, usage, state, grids, gaps);
  }
  return { kind: 'mosaic', grids, gaps, seamPolicy: 'independent-grids-no-bridge', transport: { requests: usage.requests, bytes: usage.bytes } };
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
