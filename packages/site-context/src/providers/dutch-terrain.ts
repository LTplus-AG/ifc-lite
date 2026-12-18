/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { readAhnTile, type AhnTile, type DutchContextBounds } from './ahn.js';
import { AHN_RELAY_PATH, planDutchTileWindows, RD_NAP_FRAME, type AhnCatalogTile } from './ahn-catalog.js';
import type { ElevationReadUsage } from './elevation-read.js';
import type { ElevationCogSource, ElevationGapCode, ElevationWindowGrid } from './elevation-types.js';

export interface DutchTerrainOptions {
  bounds: DutchContextBounds;
  signal?: AbortSignal;
  /** Standard fetch semantics. Relative URLs target the fixed same-origin AHN relay. */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}
export interface DutchTerrainGrid {
  width: number;
  height: number;
  origin: readonly [east: number, north: number];
  spacing: readonly [0.5, -0.5];
  frame: typeof RD_NAP_FRAME;
  /** Row-major metre NAP values. Masked slots contain NaN. */
  elevations: Float32Array;
  /** 1 means unknown; 0 means present in the AHN DTM. */
  nodata: Uint8Array;
  validSamples: number;
}
export interface DutchTerrainResult {
  grid: DutchTerrainGrid | null;
  sources: ElevationCogSource[];
  gaps: { code: ElevationGapCode | 'no-data' | 'relay-unavailable'; bounds: DutchContextBounds; message: string }[];
  transport: { pinRequests: number; rangeRequests: number; rangeBytes: number; decodedBytes: number; cacheHit: boolean };
}

const MAX_SIDE = 250;
const DEADLINE = 15000;
const BUDGET = { maxRequests: 32, maxBytes: 16 * 1024 * 1024, maxSamples: 262144, maxDecodedBytes: 16 * 1024 * 1024 };
const CACHE_BYTES = 8 * 1024 * 1024;
const CACHE_ENTRIES = 8;
const cachedGrids = new Map<string, { grid: DutchTerrainGrid; sources: ElevationCogSource[] }>();
let cacheBytes = 0;

function weight(grid: DutchTerrainGrid): number {
  return grid.elevations.byteLength + grid.nodata.byteLength;
}
function cacheSet(key: string, grid: DutchTerrainGrid, sources: ElevationCogSource[]): void {
  // Concurrent reads can populate the same key while another call is decoding.
  const previous = cachedGrids.get(key);
  if (previous) cacheBytes -= weight(previous.grid);
  cachedGrids.delete(key);
  cachedGrids.set(key, { grid: structuredClone(grid), sources: structuredClone(sources) });
  cacheBytes += weight(grid);
  for (const [oldest, saved] of cachedGrids) {
    if (cacheBytes <= CACHE_BYTES && cachedGrids.size <= CACHE_ENTRIES) break;
    cachedGrids.delete(oldest);
    cacheBytes -= weight(saved.grid);
  }
}

function gridFor(bounds: DutchContextBounds): DutchTerrainGrid | null {
  const [west, south, east, north] = bounds;
  const x = Math.ceil((west - 0.25) * 2), maxX = Math.floor((east - 0.25) * 2);
  const y = Math.floor((north - 0.25) * 2), minY = Math.ceil((south - 0.25) * 2);
  const width = maxX - x + 1, height = y - minY + 1;
  if (width < 2 || height < 2) return null;
  return { width, height, origin: [x * 0.5 + 0.25, y * 0.5 + 0.25], spacing: [0.5, -0.5], frame: structuredClone(RD_NAP_FRAME),
    elevations: new Float32Array(width * height).fill(NaN), nodata: new Uint8Array(width * height).fill(1), validSamples: 0 };
}

function copyGrid(target: DutchTerrainGrid, tile: ElevationWindowGrid): boolean {
  const x = (tile.origin[0] - target.origin[0]) * 2;
  const y = (target.origin[1] - tile.origin[1]) * 2;
  if (!Number.isInteger(x) || !Number.isInteger(y) || tile.spacing[0] !== 0.5 || tile.spacing[1] !== -0.5) return false;
  for (let row = Math.max(0, -y); row < Math.min(tile.height, target.height - y); row++) {
    for (let col = Math.max(0, -x); col < Math.min(tile.width, target.width - x); col++) {
      const source = row * tile.width + col;
      const destination = (y + row) * target.width + x + col;
      if (tile.nodata[source] || !target.nodata[destination]) continue;
      target.elevations[destination] = tile.elevations[source];
      target.nodata[destination] = 0;
      target.validSamples++;
    }
  }
  return true;
}

function relayUrl(params: Record<string, string>): string {
  return `${AHN_RELAY_PATH}?${new URLSearchParams(params)}`;
}

async function pinTile(fetchImpl: NonNullable<DutchTerrainOptions['fetch']>, tile: AhnCatalogTile,
  signal: AbortSignal): Promise<AhnTile> {
  const response = await fetchImpl(relayUrl({ tile: tile.key }), { signal, redirect: 'error', credentials: 'omit', cache: 'no-store' });
  if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('application/json')) {
    await response.body?.cancel();
    throw new Error(`AHN pin metadata unavailable (HTTP ${response.status})`);
  }
  const reader = response.body.getReader();
  const body = new Uint8Array(1024);
  let length = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      if (item.value.byteLength > body.length - length) throw new Error('AHN pin metadata exceeds 1 KiB');
      body.set(item.value, length);
      length += item.value.byteLength;
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  const pin = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(0, length)));
  if (typeof pin?.etag !== 'string' || !/^(?:0x[0-9A-Fa-f]{8,32}|"0x[0-9A-Fa-f]{8,32}")$/.test(pin.etag)
    || typeof pin.lastModified !== 'string' || !Number.isFinite(Date.parse(pin.lastModified))) throw new Error('AHN relay returned invalid revision metadata');
  return { id: `ahn4:dtm_05m:${tile.key}`, url: tile.url, byteLength: tile.byteLength, bounds: tile.bounds,
    etag: pin.etag, revision: `AHN4; Last-Modified ${new Date(pin.lastModified).toISOString()}; ETag ${pin.etag}` };
}

/** Bounded 0.5 m AHN mosaic. Adjacent sheets share one centre lattice; gaps are never interpolated. */
export async function readDutchTerrain(options: DutchTerrainOptions): Promise<DutchTerrainResult> {
  const { bounds } = options;
  const result: DutchTerrainResult = { grid: null, sources: [], gaps: [],
    transport: { pinRequests: 0, rangeRequests: 0, rangeBytes: 0, decodedBytes: 0, cacheHit: false } };
  const [west, south, east, north] = bounds;
  if (!bounds.every(v => Number.isFinite(v) && Math.abs(v) <= 1000000)
    || east <= west || north <= south || east - west > MAX_SIDE || north - south > MAX_SIDE) {
    result.gaps.push({ bounds, code: 'invalid-request', message: `Expected positive RD New area up to ${MAX_SIDE} m on each side` });
    return result;
  }
  const target = gridFor(bounds);
  if (!target) {
    result.gaps.push({ bounds, code: 'invalid-request', message: 'AOI contains fewer than two AHN sample centres on a side' });
    return result;
  }
  const deadline = AbortSignal.timeout(DEADLINE);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const pins: { key: string; bounds: DutchContextBounds; pin: AhnTile }[] = [];
  for (const window of planDutchTileWindows(bounds)) {
    if (signal.aborted) {
      result.gaps.push({ bounds, code: 'cancelled', message: 'AHN query cancelled or timed out' });
      return result;
    }
    if (!window.tile) {
      result.gaps.push({ bounds: window.bounds, code: 'outside-source', message: 'No mapped PDOK AHN4 sheet in this area' });
      continue;
    }
    try {
      result.transport.pinRequests++;
      pins.push({ key: window.tile.key, bounds: window.bounds, pin: await pinTile(fetchImpl, window.tile, signal) });
    } catch (error) {
      result.gaps.push({ bounds: window.bounds, code: signal.aborted ? 'cancelled' : 'relay-unavailable',
        message: error instanceof Error ? error.message : 'AHN relay unavailable' });
    }
  }
  if (!pins.length) return result;

  // Only reuse immutable grid payloads when every sheet has been freshly re-pinned.
  const key = JSON.stringify([bounds, pins.map(({ pin }) => [pin.id, pin.etag, pin.byteLength])]);
  const canCache = !options.fetch && result.gaps.length === 0;
  const saved = canCache ? cachedGrids.get(key) : undefined;
  if (saved) {
    cachedGrids.delete(key);
    cachedGrids.set(key, saved);
    const { grid, sources } = structuredClone(saved);
    result.transport.cacheHit = true;
    result.grid = grid;
    result.sources = sources;
  } else {
    const usage: ElevationReadUsage = { requests: 0, bytes: 0, reservedBytes: 0, samples: 0, decodedBytes: 0 };
    for (const item of pins) {
      const decoded = await readAhnTile({ tile: item.pin, bounds: item.bounds, budget: BUDGET, signal,
        fetch: async (_url, init) => {
          const headers = new Headers(init?.headers);
          const match = /^bytes=(\d+)-(\d+)$/.exec(headers.get('range') ?? '');
          if (!match) throw new Error('AHN relay requires one explicit range');
          return fetchImpl(relayUrl({ tile: item.key, etag: item.pin.etag, start: match[1], end: match[2] }),
            { ...init, headers: undefined, cache: 'no-store' });
        } }, usage);
      if (decoded.kind === 'gap') {
        result.gaps.push({ bounds: item.bounds, code: decoded.code, message: decoded.message });
      } else if (!copyGrid(target, decoded.grid)) {
        result.gaps.push({ bounds: item.bounds, code: 'unsupported-raster', message: 'AHN sheet is off the shared half-metre pixel-centre lattice' });
      } else {
        result.sources.push(decoded.grid.source);
      }
    }
    result.transport.rangeRequests = usage.requests;
    result.transport.rangeBytes = usage.bytes;
    result.transport.decodedBytes = usage.decodedBytes;
    if (target.validSamples > 0) {
      result.grid = target;
      if (canCache && result.gaps.length === 0) cacheSet(key, target, result.sources);
    }
  }
  const missing = target.width * target.height - (result.grid?.validSamples ?? 0);
  if (missing > 0 && result.sources.length > 0) {
    result.gaps.push({ bounds, code: 'no-data', message: `${missing} sample centres have no qualified AHN height; retain the validity mask` });
  }
  return result;
}
