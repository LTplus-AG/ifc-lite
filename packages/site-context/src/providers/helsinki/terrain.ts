/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { HELSINKI_COVERAGE, HELSINKI_NATIVE_BOUNDS, HELSINKI_TERRAIN, HELSINKI_WCS } from './catalog.js';
import { decodeHelsinkiRaster } from './tiff.js';

export type HelsinkiBounds = readonly [number, number, number, number];
type GapCode = 'invalid-request' | 'outside-source' | 'budget-exceeded' | 'cancelled'
  | 'source-unavailable' | 'unsupported-raster' | 'no-data';

export type HelsinkiTerrainResult =
  | { kind: 'gap'; code: GapCode; bytes: number }
  | {
      kind: 'grid'; width: number; height: number; origin: [number, number]; spacing: [number, number];
      elevations: Float32Array; nodata: Uint8Array;
      frame: typeof HELSINKI_TERRAIN.frame; sourceUrl: string; bytes: number;
      requestedBounds: HelsinkiBounds; receivedBounds: HelsinkiBounds;
      complete: boolean; reasons: string[];
    };

const MAX_SIDE = 1000;
/** One metre samples for a 500 m square with its adjoining sample centres. */
const MAX_SAMPLES = 503 * 503;
const MAX_BYTES = 8 * 1024 * 1024;

class TransferLimit extends Error {}

async function readBounded(response: Response, signal: AbortSignal): Promise<ArrayBuffer> {
  if (!response.body) throw new Error('Missing WCS response body');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  let done = false;
  try {
    if (Number(response.headers.get('content-length')) > MAX_BYTES) throw new TransferLimit();
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) {
        done = true;
        break;
      }
      length += part.value.byteLength;
      if (length > MAX_BYTES) throw new TransferLimit();
      chunks.push(part.value);
    }
  } finally {
    if (!done) void reader.cancel().catch(() => { /* swallow-ok: preserve the original transfer failure */ });
    reader.releaseLock();
  }
  const buffer = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return buffer.buffer;
}

/** Worker input in E/N/up order. Run with the shared height-grid mesher in the caller's worker. */
export async function loadHelsinkiTerrain(
  bounds: HelsinkiBounds, signal?: AbortSignal, fetchImpl: typeof fetch = fetch,
): Promise<HelsinkiTerrainResult> {
  let bytes = 0;
  const gap = (code: GapCode): HelsinkiTerrainResult => ({ kind: 'gap', code, bytes });
  if (signal?.aborted) return gap('cancelled');
  const [west, south, east, north] = bounds;
  if (!bounds.every(Number.isFinite) || west >= east || south >= north) return gap('invalid-request');
  if (east - west > MAX_SIDE || north - south > MAX_SIDE) return gap('budget-exceeded');

  const [minE, minN, maxE, maxN] = HELSINKI_NATIVE_BOUNDS;
  // Include adjoining sample centres on the native metre lattice.
  const extent: HelsinkiBounds = [
    Math.max(minE, Math.floor(west - 0.5)), Math.max(minN, Math.floor(south - 0.5)),
    Math.min(maxE, Math.ceil(east + 0.5)), Math.min(maxN, Math.ceil(north + 0.5)),
  ];
  const spanX = extent[2] - extent[0];
  const spanY = extent[3] - extent[1];
  if (spanX < 2 || spanY < 2) return gap('outside-source');
  const stride = Math.ceil(Math.sqrt(spanX * spanY / MAX_SAMPLES));
  const width = Math.max(2, Math.floor(spanX / stride));
  const height = Math.max(2, Math.floor(spanY / stride));
  if (width * height > MAX_SAMPLES) return gap('budget-exceeded');

  const url = new URL(HELSINKI_WCS);
  url.search = new URLSearchParams({
    service: 'WCS', version: '1.0.0', request: 'GetCoverage', coverage: HELSINKI_COVERAGE,
    format: 'GeoTIFF', crs: 'EPSG:3879', bbox: extent.join(','), width: String(width), height: String(height),
  }).toString();
  const deadline = AbortSignal.timeout(15_000);
  const operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const response = await fetchImpl(url, { signal: operation, credentials: 'omit', redirect: 'error', cache: 'no-store' });
    if (!response.ok || !/^image\/tiff(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      void response.body?.cancel().catch(() => { /* swallow-ok: unusable response */ });
      return gap('source-unavailable');
    }
    const buffer = await readBounded(response, operation);
    bytes = buffer.byteLength;
    const raster = await decodeHelsinkiRaster(buffer, extent, width, height, operation);
    operation.throwIfAborted();
    if (!raster) return gap('unsupported-raster');
    if (raster.nodata.every(value => value !== 0)) return gap('no-data');
    const [e, n] = raster.origin;
    const [dx, dy] = raster.spacing;
    const receivedBounds: HelsinkiBounds = [e, n + (height - 1) * dy, e + (width - 1) * dx, n];
    const reasons: string[] = [];
    if (receivedBounds[0] > west || receivedBounds[1] > south || receivedBounds[2] < east || receivedBounds[3] < north) {
      reasons.push('Grid centre coverage does not span the full requested AOI.');
    }
    if (raster.nodata.includes(1)) reasons.push('WCS returned missing terrain samples.');
    return {
      kind: 'grid', width, height, ...raster, frame: HELSINKI_TERRAIN.frame, sourceUrl: url.toString(),
      bytes, requestedBounds: bounds, receivedBounds, complete: reasons.length === 0, reasons,
    };
  } catch (error) {
    if (signal?.aborted) return gap('cancelled');
    if (error instanceof TransferLimit) return gap('budget-exceeded');
    return gap(bytes && !deadline.aborted ? 'unsupported-raster' : 'source-unavailable');
  }
}
