/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import type { ContextSnapshotLayer } from '../../snapshot-types.js';
import { MONTREAL_CRS, MONTREAL_NATIVE_BOUNDS, MONTREAL_VERTICAL_CRS } from './catalog.js';

export interface MontrealAreaOptions {
  /** [west, south, east, north], EPSG:2950 metres, up to 1 km per side. */
  bounds: ContextBounds;
  /** Optional explicit vertical CRS assertion; anything other than EPSG:5713 (CGVD28) is refused. */
  expectedVerticalCrs?: string;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

export const MAX_SIDE = 1000;
const TIMEOUT_MS = 30_000;

/**
 * Verify a declared XML `srsName` when present. Montréal RhinoCity exports often omit `srsName`,
 * in which case coordinate bounds and catalog datum metadata govern admission; any explicit foreign
 * CRS or non-CGVD28 vertical datum (such as CGVD2013 / EPSG:6647, NAVD88 / EPSG:5703, or EGM2008)
 * is refused outright.
 */
export function verifyMontrealSrsName(srsName: string | undefined, label: string): void {
  if (!srsName || !srsName.trim()) return;
  const trimmed = srsName.trim();
  const upper = trimmed.toUpperCase();
  const forbidden = /(6647|CGVD2013|5703|NAVD88|3855|EGM2008|4326|32188|3857|7837|5728|5709|5720|5701|3900)/;
  if (forbidden.test(upper)) {
    throw new Error(`${label} vertical or horizontal datum mismatch: declared "${trimmed}", expected ${MONTREAL_CRS} / ${MONTREAL_VERTICAL_CRS} (CGVD28).`);
  }
  const exactHorizontal = /^(?:EPSG[:\s]*2950|URN:OGC:DEF:CRS:EPSG:[^:]*:2950|HTTPS?:\/\/WWW\.OPENGIS\.NET\/DEF\/CRS\/EPSG\/[^/]+\/2950)$/i;
  const exactCompound = /(?:EPSG[:\s]*2950|MTM[\s_-]*8|2950).*(?:EPSG[:\s]*5713|CGVD28|5713)/i;
  if (!exactHorizontal.test(trimmed) && !exactCompound.test(trimmed)) {
    throw new Error(`${label} CRS mismatch: declared "${trimmed}", expected ${MONTREAL_CRS} / ${MONTREAL_VERTICAL_CRS} (CGVD28).`);
  }
}

export function intersectsBounds(a: ContextBounds, b: ContextBounds): boolean {
  return a[0] <= b[2] && a[1] <= b[3] && a[2] >= b[0] && a[3] >= b[1];
}

export interface RangeBudget {
  requests: number;
  bytes: number;
  readonly maxRequests: number;
  readonly maxBytes: number;
  exhausted(): boolean;
  getRange(url: string, start: number, end: number): Promise<{ bytes: Uint8Array; totalSize: number | null; status: number }>;
  getTail(url: string, tailBytes: number): Promise<{ bytes: Uint8Array; totalSize: number; start: number }>;
  getWhole(url: string): Promise<Uint8Array>;
}

async function readBoundedBody(
  response: Response,
  limit: number,
  signal: AbortSignal,
  onBytes: (count: number) => void,
): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw new RangeError('Montréal response exceeded byte budget');
      onBytes(value.byteLength);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => { /* swallow-ok: reader cleanup after abort or budget stop */ });
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function parseContentRangeTotal(header: string | null): number | null {
  if (!header) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(header.trim());
  if (!match) return null;
  const total = Number(match[3]);
  return Number.isSafeInteger(total) && total > 0 ? total : null;
}

export function montrealRequest(
  options: MontrealAreaOptions,
  maxRequests: number,
  maxBytes: number,
  cache: RequestCache,
) {
  if (options.expectedVerticalCrs !== undefined && options.expectedVerticalCrs !== MONTREAL_VERTICAL_CRS) {
    throw new Error(
      `Montréal CGVD28 (${MONTREAL_VERTICAL_CRS}) datum mismatch: requested ${options.expectedVerticalCrs}; heights are not converted.`,
    );
  }
  const bounds: ContextBounds = [...options.bounds];
  const [w, s, e, n] = bounds;
  const [minX, minY, maxX, maxY] = MONTREAL_NATIVE_BOUNDS;
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || e <= w || n <= s
    || e - w > MAX_SIDE || n - s > MAX_SIDE || e <= minX || n <= minY || w >= maxX || s >= maxY) {
    throw new RangeError('Montréal requires an EPSG:2950 extent intersecting the city envelope, up to 1 km per side');
  }
  const deadline = performance.now() + TIMEOUT_MS;
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]);
  signal.throwIfAborted();
  const fetchResource = options.fetch ?? globalThis.fetch;
  const state = { requests: 0, bytes: 0 };

  const requestOnce = async (url: string, init: RequestInit): Promise<Response> => {
    signal.throwIfAborted();
    if (performance.now() > deadline) throw new DOMException('The Montréal request took too long.', 'TimeoutError');
    if (state.requests >= maxRequests) throw new RangeError('Montréal request budget exhausted');
    state.requests += 1;
    const response = await fetchResource(url, {
      ...init,
      cache,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => { /* swallow-ok: draining error response body */ });
      throw new Error(`HTTP ${response.status}`);
    }
    return response;
  };

  const client: RangeBudget = {
    get requests() { return state.requests; },
    get bytes() { return state.bytes; },
    maxRequests,
    maxBytes,
    exhausted: () => state.requests >= maxRequests || state.bytes >= maxBytes,
    async getRange(url, start, end) {
      const remaining = maxBytes - state.bytes;
      if (remaining <= 0) throw new RangeError('Montréal transfer budget exhausted');
      const cappedEnd = Math.min(end, start + remaining - 1);
      const response = await requestOnce(url, { headers: { Range: `bytes=${start}-${cappedEnd}` } });
      const totalSize = parseContentRangeTotal(response.headers.get('content-range'));
      const expectedMax = response.status === 206 ? Math.min(remaining, cappedEnd - start + 1) : remaining;
      const bytes = await readBoundedBody(response, expectedMax, signal, count => { state.bytes += count; });
      if (response.status === 206) {
        return { bytes, totalSize, status: 206 };
      }
      // Server ignored Range and returned the full small file within our budget.
      const slice = bytes.subarray(start, Math.min(bytes.length, cappedEnd + 1));
      return { bytes: slice, totalSize: bytes.length, status: response.status };
    },
    async getTail(url, tailBytes) {
      const remaining = maxBytes - state.bytes;
      if (remaining <= 0) throw new RangeError('Montréal transfer budget exhausted');
      const head = await requestOnce(url, { method: 'HEAD' });
      const lengthHeader = head.headers.get('content-length');
      const contentLength = lengthHeader !== null ? Number(lengthHeader) : NaN;
      if (Number.isSafeInteger(contentLength) && contentLength > 0) {
        const start = Math.max(0, contentLength - tailBytes);
        const { bytes } = await client.getRange(url, start, contentLength - 1);
        return { bytes, totalSize: contentLength, start };
      }
      // Fallback when HEAD omits Content-Length: probe initial range to learn total size.
      const probe = await client.getRange(url, 0, Math.min(tailBytes, remaining) - 1);
      if (probe.totalSize === null) throw new Error('Montréal archive did not declare its byte length');
      if (probe.bytes.length >= probe.totalSize) {
        return { bytes: probe.bytes, totalSize: probe.totalSize, start: 0 };
      }
      const start = Math.max(0, probe.totalSize - tailBytes);
      const { bytes } = await client.getRange(url, start, probe.totalSize - 1);
      return { bytes, totalSize: probe.totalSize, start };
    },
    async getWhole(url) {
      const remaining = maxBytes - state.bytes;
      if (remaining <= 0) throw new RangeError('Montréal transfer budget exhausted');
      const response = await requestOnce(url, {});
      return readBoundedBody(response, remaining, signal, count => { state.bytes += count; });
    },
  };

  const checkTime = () => {
    signal.throwIfAborted();
    if (performance.now() > deadline) throw new DOMException('The Montréal request took too long.', 'TimeoutError');
  };

  return { bounds, signal, client, checkTime };
}

export function coverage(
  bounds: ContextBounds,
  reasons: string[],
  extent: ContextBounds | null,
): ContextSnapshotLayer['coverage'] {
  return { status: reasons.length ? 'partial' : 'complete', requestedExtent: bounds, receivedExtent: extent, reasons };
}

export function montrealError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
