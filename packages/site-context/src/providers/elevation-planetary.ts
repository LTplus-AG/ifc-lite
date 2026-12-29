/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveTransformOperation, type CrsEngine } from '@ifc-lite/geo';
import { ELEVATION_CATALOG } from './elevation.js';
import { DEFAULT_ELEVATION_BUDGET, type ElevationReadUsage } from './elevation-read.js';
import { ElevationReadError } from './elevation-range.js';
import type { ElevationCogSource, ElevationTransport, ElevationWindowGrid, ElevationWindowOptions } from './elevation-types.js';

/**
 * Copernicus GLO-30 without an operator service. The AWS bucket sends no CORS headers;
 * Planetary Computer hosts the same rasters with CORS and an anonymous read token.
 */
const TOKEN_URL = 'https://planetarycomputer.microsoft.com/api/sas/v1/token/cop-dem-glo-30';
const ASSET_ROOT = 'https://elevationeuwest.blob.core.windows.net/copernicus-dem/COP30_hh';
const TOKEN_MARGIN_MS = 5 * 60_000;
const MAX_TILES = 4;
const MAX_TOKEN_RESPONSE_BYTES = 16 * 1024;
const MAX_OBJECT_BYTES = 512 * 1024 * 1024;

type FetchFn = NonNullable<ElevationWindowOptions['fetch']>;
const tokenCache = new WeakMap<FetchFn, { token: string; expires: number }>();

async function readBoundedText(
  response: Response,
  cap: number,
  usage: { bytes: number; reservedBytes?: number },
): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    const len = new TextEncoder().encode(text).byteLength;
    usage.bytes += len;
    if (usage.reservedBytes !== undefined) usage.reservedBytes += len;
    if (len > cap) throw new ElevationReadError('budget-exceeded', 'Elevation access token response exceeds bounded size');
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      usage.bytes += chunk.value.byteLength;
      if (usage.reservedBytes !== undefined) usage.reservedBytes += chunk.value.byteLength;
      if (length > cap) throw new ElevationReadError('budget-exceeded', 'Elevation access token response exceeds bounded size');
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function readToken(
  request: FetchFn,
  signal: AbortSignal,
  budget: { maxRequests: number; maxBytes: number },
  usage: { requests: number; bytes: number; reservedBytes?: number },
): Promise<string> {
  const cached = tokenCache.get(request);
  if (cached && cached.expires - TOKEN_MARGIN_MS > Date.now()) return cached.token;
  if (signal.aborted) throw new ElevationReadError('cancelled', 'Elevation access token request cancelled');
  const usedBytes = usage.reservedBytes ?? usage.bytes;
  const remainingBytes = budget.maxBytes - usedBytes;
  if (usage.requests >= budget.maxRequests || remainingBytes <= 0) {
    throw new ElevationReadError('budget-exceeded', 'Elevation request/byte budget exceeded before token fetch');
  }
  usage.requests += 1;
  const response = await request(TOKEN_URL, { signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ElevationReadError('source-unavailable', `Elevation access token unavailable (HTTP ${response.status})`);
  }
  const text = await readBoundedText(response, Math.min(MAX_TOKEN_RESPONSE_BYTES, remainingBytes), usage);
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw new ElevationReadError('source-unavailable', 'Malformed elevation access token'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ElevationReadError('source-unavailable', 'Malformed elevation access token');
  }
  const body = parsed as { token?: unknown; 'msft:expiry'?: unknown };
  const expires = Date.parse(String(body['msft:expiry']));
  if (typeof body.token !== 'string' || body.token.length === 0 || body.token.length > 4096
    || !/^[\w%&=.:+/~-]+$/.test(body.token) || !Number.isFinite(expires)) {
    throw new ElevationReadError('source-unavailable', 'Malformed elevation access token');
  }
  tokenCache.set(request, { token: body.token, expires });
  return body.token;
}

/** One-degree tiles are named by their south-west corner. */
function tilesFor([west, south, east, north]: ElevationWindowOptions['bounds']): Array<{ id: string; x: number; y: number }> {
  const tiles: Array<{ id: string; x: number; y: number }> = [];
  for (let y = Math.floor(south); y < Math.max(north, Math.floor(south) + 1e-9); y++) {
    for (let x = Math.floor(west); x < Math.max(east, Math.floor(west) + 1e-9); x++) {
      if (x < -180 || x >= 180 || y < -90 || y >= 90) continue;
      const id = `Copernicus_DSM_COG_10_${y < 0 ? 'S' : 'N'}${String(Math.abs(y)).padStart(2, '0')}_00_${x < 0 ? 'W' : 'E'}${String(Math.abs(x)).padStart(3, '0')}_00_DEM`;
      tiles.push({ id, x, y });
    }
  }
  return tiles;
}

/** Pin every tile the bounds touch. A missing tile stays an explicit coverage gap (sea, or unreleased). */
export async function readPlanetaryElevationCatalog(
  options: ElevationWindowOptions,
  signal: AbortSignal,
  usage: Pick<ElevationReadUsage, 'requests' | 'bytes'> & { reservedBytes?: number },
): Promise<{ sources: ElevationCogSource[]; transport: ElevationTransport }> {
  const budget = { ...DEFAULT_ELEVATION_BUDGET, ...options.budget };
  if (signal.aborted) throw new ElevationReadError('cancelled', 'Elevation catalog request cancelled');
  const tiles = tilesFor(options.bounds);
  if (tiles.length > MAX_TILES) {
    throw new ElevationReadError('budget-exceeded', `Elevation request spans more than ${MAX_TILES} one-degree tiles`);
  }
  const request = options.fetch ?? fetch;
  const token = await readToken(request, signal, budget, usage);
  if (usage.requests + tiles.length > budget.maxRequests) {
    throw new ElevationReadError('budget-exceeded', 'Elevation request budget exceeded before tile pinning');
  }
  const sources = await Promise.all(tiles.map(async ({ id, x, y }): Promise<ElevationCogSource | null> => {
    if (signal.aborted) throw new ElevationReadError('cancelled', 'Elevation tile pin cancelled');
    usage.requests += 1;
    const url = `${ASSET_ROOT}/${id}.tif`;
    const head = await request(`${url}?${token}`, { method: 'HEAD', signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
    await head.body?.cancel();
    if (head.status === 404) return null;
    const etag = head.headers.get('etag');
    const byteLength = Number(head.headers.get('content-length'));
    if (!head.ok || !etag || etag.length > 128 || !Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > MAX_OBJECT_BYTES) {
      throw new ElevationReadError('source-unavailable', `Elevation tile ${id} could not be pinned (HTTP ${head.status})`);
    }
    return {
      ...ELEVATION_CATALOG[0],
      id,
      url,
      etag,
      byteLength,
      bounds: [x, y, x + 1, y + 1],
      revision: `Planetary Computer object Last-Modified ${head.headers.get('last-modified') ?? 'unknown'}; ETag ${etag}`,
    };
  }));
  return { sources: sources.filter((source): source is ElevationCogSource => source !== null), transport: { kind: 'signed', token } };
}

/** Build a projected bilinear ground sampler over one or more WGS84 elevation window grids. `engine` loads the datum grid that some `crs` need; without it they are refused. */
export async function createElevationGridSampler(
  grids: readonly ElevationWindowGrid[],
  crs: string,
  engine?: CrsEngine,
): Promise<(x: number, y: number) => number | null> {
  if (!grids.length) throw new ElevationReadError('outside-source', 'No elevation grids available for ground sampling');
  const operation = await resolveTransformOperation({
    source: { crs: { name: crs }, axisOrder: 'east-north' },
    target: { crs: { name: 'EPSG:4326' }, axisOrder: 'east-north' },
    requestedToleranceMetres: 1,
    accuracyPolicy: 'allow-unestablished',
    verticalPolicy: 'context-preview-unconverted',
  }, engine);
  if (operation.kind === 'refused') throw new ElevationReadError('invalid-request', `Elevation ground sampler refused: ${operation.reason}`);
  return (x: number, y: number): number | null => {
    const point = operation.transform([x, y, 0]);
    if (!point) return null;
    const [lon, lat] = point;
    for (const grid of grids) {
      const fxRaw = (lon - grid.origin[0]) / grid.spacing[0];
      const fyRaw = (lat - grid.origin[1]) / grid.spacing[1];
      if (!Number.isFinite(fxRaw) || !Number.isFinite(fyRaw)) continue;
      if (fxRaw < 0 || fyRaw < 0 || fxRaw > grid.width - 1 || fyRaw > grid.height - 1) continue;
      const c0 = Math.floor(fxRaw), r0 = Math.floor(fyRaw);
      const c1 = Math.min(grid.width - 1, c0 + 1), r1 = Math.min(grid.height - 1, r0 + 1);
      const fx = fxRaw - c0, fy = fyRaw - r0;
      const idx = [r0 * grid.width + c0, r0 * grid.width + c1, r1 * grid.width + c0, r1 * grid.width + c1];
      const weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
      let z = 0;
      let missing = false;
      for (let i = 0; i < 4; i++) {
        if (weights[i] === 0) continue;
        if (grid.nodata[idx[i]] !== 0 || !Number.isFinite(grid.elevations[idx[i]])) { missing = true; break; }
        z += weights[i] * grid.elevations[idx[i]];
      }
      if (!missing && Number.isFinite(z)) return z;
    }
    return null;
  };
}
