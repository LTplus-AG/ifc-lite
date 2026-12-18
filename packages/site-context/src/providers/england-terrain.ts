/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextSnapshotSource } from '../snapshot-types.js';
import {
  ENGLAND_TERRAIN_COVERAGE_ID, ENGLAND_TERRAIN_DOMAIN, ENGLAND_TERRAIN_ENDPOINT,
  ENGLAND_TERRAIN_INDEX, ENGLAND_TERRAIN_METADATA, englandTerrainDataset,
} from './england-terrain-catalog.js';
import { decodeEnglandTerrainRaster } from './england-terrain-raster.js';

/** Pixel edges or a requested AOI in EPSG:27700 metres, west/south/east/north. */
export type EnglandTerrainBounds = readonly [number, number, number, number];

export interface EnglandTerrainOptions {
  bounds: EnglandTerrainBounds;
  signal?: AbortSignal;
  /** Worker transport injection for explicit relay or offline replay. Receives only the fixed WCS URL. */
  fetch?: typeof globalThis.fetch;
}

type EnglandTerrainGapCode = 'invalid-request' | 'budget-exceeded' | 'outside-source' | 'no-data'
  | 'unavailable' | 'unsupported-raster' | 'cancelled' | 'timeout';
interface EnglandTerrainTransfer { requests: number; bytes: number }

export type EnglandTerrainResult =
  | { kind: 'gap'; code: EnglandTerrainGapCode; message: string; transport: EnglandTerrainTransfer }
  | {
    kind: 'grid';
    grid: {
      id: string;
      bounds: EnglandTerrainBounds;
      width: number; height: number;
      /** NW pixel centre with eastward columns and southward rows. */
      origin: readonly [number, number];
      spacing: readonly [1, -1];
      elevations: Float32Array;
      /** 1 marks a source gap. Corresponding elevation is NaN. */
      nodata: Uint8Array;
      missingSamples: number;
    };
    source: ContextSnapshotSource;
    coverage: { status: 'complete' | 'partial'; reasons: string[] };
    transport: EnglandTerrainTransfer;
    decodedBytes: number;
  };

export const ENGLAND_TERRAIN_MAX_SIDE = 1002;
const MAX_TRANSFER_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 15000;
class TransferLimit extends Error {}

async function readWindowBody(response: Response, transport: EnglandTerrainTransfer, signal: AbortSignal, limit: number) {
  const contentLength = response.headers.get('content-length');
  // Fetch may transparently decompress the HTTP response. Count the actual body.
  if (contentLength !== null && Number(contentLength) > limit) {
    await response.body?.cancel();
    throw new TransferLimit('DTM response exceeds the transfer budget');
  }
  if (!response.body) throw new Error('DTM service returned no response body');
  const reader = response.body.getReader();
  const buffer = new Uint8Array(limit);
  const abortRead = () => { void reader.cancel().catch(() => { /* swallow-ok: fetch may already have aborted the body */ }); };
  signal.addEventListener('abort', abortRead, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > buffer.length - transport.bytes) {
        transport.bytes += value.byteLength;
        throw new TransferLimit('DTM response exceeds the transfer budget');
      }
      buffer.set(value, transport.bytes);
      transport.bytes += value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', abortRead);
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  }
  signal.throwIfAborted();
  return buffer.buffer.slice(0, transport.bytes);
}

function coverageRequest([west, south, east, north]: EnglandTerrainBounds): string {
  const url = new URL(ENGLAND_TERRAIN_ENDPOINT);
  url.search = new URLSearchParams({
    service: 'WCS', version: '2.0.1', request: 'GetCoverage', coverageId: ENGLAND_TERRAIN_COVERAGE_ID, format: 'image/tiff',
  }).toString();
  // WCS trim coordinates select cell centres. Sampling and CRS remain native.
  url.searchParams.append('subset', `E(${west + 0.5},${east - 0.5})`);
  url.searchParams.append('subset', `N(${south + 0.5},${north - 0.5})`);
  return url.href;
}

/** Worker-safe native window. Uses the HTTP cache's freshness/validators for this mutable service. */
export async function loadEnglandTerrain(options: EnglandTerrainOptions): Promise<EnglandTerrainResult> {
  const transport = { requests: 0, bytes: 0 };
  const gap = (code: EnglandTerrainGapCode, message: string): EnglandTerrainResult => ({ kind: 'gap', code, message, transport });
  const [west, south, east, north] = options.bounds;
  if (options.signal?.aborted) return gap('cancelled', 'DTM request cancelled');
  if (options.bounds.length !== 4 || !options.bounds.every(Number.isFinite) || west >= east || south >= north) {
    return gap('invalid-request', 'Expected an ordered, finite British National Grid AOI');
  }
  // Include the neighbouring pixel centre where needed to bracket a fractional AOI.
  const requested = [Math.floor(west - 0.5), Math.floor(south - 0.5), Math.ceil(east - 0.5) + 1, Math.ceil(north - 0.5) + 1] as const;
  if (requested[2] - requested[0] > ENGLAND_TERRAIN_MAX_SIDE || requested[3] - requested[1] > ENGLAND_TERRAIN_MAX_SIDE) {
    return gap('budget-exceeded', 'DTM window exceeds 1002 samples on one axis');
  }
  const [minE, minN, maxE, maxN] = ENGLAND_TERRAIN_DOMAIN;
  if (west >= maxE || east <= minE || south >= maxN || north <= minN) {
    return gap('outside-source', 'AOI is outside the England DTM service extent');
  }
  const edges = [Math.max(requested[0], minE), Math.max(requested[1], minN), Math.min(requested[2], maxE), Math.min(requested[3], maxN)] as const;
  const url = coverageRequest(edges);
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let response: Response;
  let bytes: ArrayBuffer;
  try {
    transport.requests += 1;
    response = await (options.fetch ?? globalThis.fetch)(url, { method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal });
    if (!response.ok || !/^image\/tiff(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      return gap('unavailable', `DTM coverage service returned HTTP ${response.status} or a non-TIFF response`);
    }
    const sampleBytes = (edges[2] - edges[0]) * (edges[3] - edges[1]) * 4;
    bytes = await readWindowBody(response, transport, signal, Math.min(sampleBytes + 1024 * 1024, MAX_TRANSFER_BYTES));
  } catch (error) {
    if (options.signal?.aborted) return gap('cancelled', 'DTM request cancelled');
    if (timeout.aborted) return gap('timeout', 'DTM request exceeded 15 seconds');
    if (error instanceof TransferLimit) return gap('budget-exceeded', error.message);
    return gap('unavailable', 'DTM coverage service could not be reached or read');
  }

  try {
    const { width, height, elevations, nodata, missingSamples, decodedBytes } = await decodeEnglandTerrainRaster(bytes, edges, signal);
    if (missingSamples === elevations.length) return gap('no-data', 'DTM window contains only missing samples');
    const reasons = [];
    if (edges.some((edge, i) => edge !== requested[i])) reasons.push('Window clipped to the DTM service extent');
    if (missingSamples) reasons.push('DTM source has missing samples');
    const dataset = englandTerrainDataset;
    return {
      kind: 'grid',
      grid: {
        id: `${dataset.datasetId}/${edges.join('/')}`, bounds: edges, width, height,
        origin: [edges[0] + 0.5, edges[3] - 0.5], spacing: [1, -1],
        elevations, nodata, missingSamples,
      },
      source: {
        id: dataset.datasetId, providerId: dataset.providerId, datasetId: dataset.datasetId,
        release: dataset.release, frame: dataset.frame, rights: dataset.rights,
        operation: { kind: 'identity', description: 'Native British National Grid / Ordnance Datum Newlyn; no datum or sample conversion', accuracyMetres: null },
        provenance: {
          coverageId: ENGLAND_TERRAIN_COVERAGE_ID, sourceRevision: dataset.sourceRevision,
          metadata: ENGLAND_TERRAIN_METADATA, surveyIndex: ENGLAND_TERRAIN_INDEX,
          request: url, etag: response.headers.get('etag'), surveyRmseMetres: 0.15,
        },
      },
      coverage: { status: reasons.length ? 'partial' : 'complete', reasons },
      transport, decodedBytes,
    };
  } catch (error) {
    if (options.signal?.aborted) return gap('cancelled', 'DTM request cancelled');
    if (timeout.aborted) return gap('timeout', 'DTM request exceeded 15 seconds');
    return gap('unsupported-raster', error instanceof Error ? error.message : 'DTM could not be decoded');
  }
}
