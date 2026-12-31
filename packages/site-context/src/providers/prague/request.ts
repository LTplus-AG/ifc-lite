/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import type { ContextSnapshotLayer } from '../../snapshot-types.js';
import {
  PRAGUE_CATALOG_HOST,
  PRAGUE_CRS,
  PRAGUE_DATA_HOST,
  PRAGUE_NATIVE_BOUNDS,
  PRAGUE_VERTICAL_CRS,
} from './catalog.js';

export interface PragueAreaOptions {
  /** [west, south, east, north], EPSG:5514 metres, up to 1 km per side. */
  bounds: ContextBounds;
  /** Optional explicit vertical CRS assertion; anything other than EPSG:8357 (Bpv) is refused. */
  expectedVerticalCrs?: string;
  /** Optional override for catalog metadata URL (must remain on `iprpraha.maps.arcgis.com`). */
  metadataUrl?: string;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

export const MAX_SIDE = 1000;
const TIMEOUT_MS = 30_000;
const ALLOWED_HOSTS = new Set([PRAGUE_CATALOG_HOST, PRAGUE_DATA_HOST]);

/** Fatal datum or CRS mismatch — never downgraded to an omitted-building warning. */
export class PragueDatumError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PragueDatumError';
  }
}

/** Matches single- or double-quoted `srsName` attributes in XML. */
export const SRS_NAME_ATTR = /\bsrsName\s*=\s*(["'])(.*?)\1/g;

/**
 * Verify a declared XML `srsName` attribute against Prague's S-JTSK (`EPSG:5514`) and Baltic 1957
 * height / Bpv (`EPSG:8357`) frame.
 * - `allowUnknown` is permitted ONLY for IPR Praha's CityGRID `BD3_*` building exports (which write
 *   `srsName="unknown"` on `<gml:Envelope>`), never for `TER_*` terrain TINs.
 * - Any explicit foreign horizontal or vertical CRS/datum (such as `EPSG:4326`, `5513`, `5705`,
 *   `5621`/EVRF2007, `3855`/EGM2008, `5703`/NAVD88, `5720`/IGN69, `5778`/Trieste, `7837`/DHHN2016)
 *   is refused with a fatal `PragueDatumError`.
 */
export function verifyPragueSrsName(
  srsName: string | undefined,
  label: string,
  allowUnknown = false,
): void {
  if (!srsName || !srsName.trim()) {
    if (allowUnknown) return;
    throw new PragueDatumError(
      `${label} CRS mismatch: empty srsName, expected ${PRAGUE_CRS} / ${PRAGUE_VERTICAL_CRS} (Bpv).`,
    );
  }
  const trimmed = srsName.trim();
  const upper = trimmed.toUpperCase();
  if (upper === 'UNKNOWN') {
    if (allowUnknown) return;
    throw new PragueDatumError(
      `${label} CRS mismatch: unverified srsName "unknown", expected ${PRAGUE_CRS} / ${PRAGUE_VERTICAL_CRS} (Bpv).`,
    );
  }
  const forbidden = /(4326|3857|5513|2065|5705|5621|EVRF|3855|EGM2008|5703|NAVD88|5720|IGN69|5778|8881|7837|5709|5701|5713|6647|25833|31256|3946|2154|2056|28992|27700|2950|KRON86|TRIESTE|ADRIATIC)/;
  if (forbidden.test(upper)) {
    throw new PragueDatumError(
      `${label} vertical or horizontal datum mismatch: declared "${trimmed}", expected ${PRAGUE_CRS} / ${PRAGUE_VERTICAL_CRS} (Bpv).`,
    );
  }
  const exactHorizontal = /^(?:EPSG[:\s]*5514|URN:OGC:DEF:CRS:EPSG:[^:]*:5514|HTTPS?:\/\/WWW\.OPENGIS\.NET\/DEF\/CRS\/EPSG\/[^/]+\/5514)$/i;
  const exactVertical = /^(?:EPSG[:\s]*8357|URN:OGC:DEF:CRS:EPSG:[^:]*:8357|HTTPS?:\/\/WWW\.OPENGIS\.NET\/DEF\/CRS\/EPSG\/[^/]+\/8357|BPV)$/i;
  const exactCompound = /(?:EPSG[:\s]*5514|S-?JTSK|5514).*(?:EPSG[:\s]*8357|BPV|8357)/i;
  if (!exactHorizontal.test(trimmed) && !exactVertical.test(trimmed) && !exactCompound.test(trimmed)) {
    throw new PragueDatumError(
      `${label} CRS mismatch: declared "${trimmed}", expected ${PRAGUE_CRS} / ${PRAGUE_VERTICAL_CRS} (Bpv).`,
    );
  }
}

export function intersectsBounds(a: ContextBounds, b: ContextBounds): boolean {
  return a[0] <= b[2] && a[1] <= b[3] && a[2] >= b[0] && a[3] >= b[1];
}

export interface PragueClient {
  requests: number;
  bytes: number;
  readonly maxRequests: number;
  readonly maxBytes: number;
  remainingBytes(): number;
  exhausted(): boolean;
  getBytes(url: string, maxItemBytes: number): Promise<Uint8Array>;
  openStream(url: string, maxItemBytes: number): Promise<{ stream: AsyncGenerator<Uint8Array>; contentLength: number | null }>;
}

function assertPinnedUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid Prague request URL: ${url}`);
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error(`Prague request host "${parsed.hostname}" is not in the pinned IPR/ArcGIS allowlist`);
  }
}

export function pragueRequest(
  options: PragueAreaOptions,
  maxRequests: number,
  maxBytes: number,
  cache: RequestCache,
) {
  if (options.expectedVerticalCrs !== undefined && options.expectedVerticalCrs !== PRAGUE_VERTICAL_CRS) {
    throw new PragueDatumError(
      `Prague Bpv (${PRAGUE_VERTICAL_CRS}) datum mismatch: requested ${options.expectedVerticalCrs}; heights are not converted.`,
    );
  }
  const bounds: ContextBounds = [...options.bounds];
  const [w, s, e, n] = bounds;
  const [minX, minY, maxX, maxY] = PRAGUE_NATIVE_BOUNDS;
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || e <= w || n <= s
    || e - w > MAX_SIDE || n - s > MAX_SIDE || e <= minX || n <= minY || w >= maxX || s >= maxY) {
    throw new RangeError('Prague requires an EPSG:5514 extent intersecting the city envelope, up to 1 km per side');
  }
  const deadline = performance.now() + TIMEOUT_MS;
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]);
  signal.throwIfAborted();
  const fetchResource = options.fetch ?? globalThis.fetch;
  const state = { requests: 0, bytes: 0 };

  const requestOnce = async (url: string): Promise<Response> => {
    assertPinnedUrl(url);
    signal.throwIfAborted();
    if (performance.now() > deadline) throw new DOMException('The Prague request took too long.', 'TimeoutError');
    if (state.requests >= maxRequests) throw new RangeError('Prague request budget exhausted');
    state.requests += 1;
    const response = await fetchResource(url, {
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

  const client: PragueClient = {
    get requests() { return state.requests; },
    get bytes() { return state.bytes; },
    maxRequests,
    maxBytes,
    remainingBytes: () => Math.max(0, maxBytes - state.bytes),
    exhausted: () => state.requests >= maxRequests || state.bytes >= maxBytes,
    async openStream(url, maxItemBytes) {
      const remaining = maxBytes - state.bytes;
      const limit = Math.min(remaining, maxItemBytes);
      if (limit <= 0) throw new RangeError('Prague transfer budget exhausted');
      const response = await requestOnce(url);
      const rawLength = response.headers.get('content-length');
      const contentLength = rawLength !== null && Number.isSafeInteger(Number(rawLength)) && Number(rawLength) >= 0
        ? Number(rawLength)
        : null;
      if (contentLength !== null && contentLength > limit) {
        await response.body?.cancel().catch(() => { /* swallow-ok: oversize resource skipped before reading */ });
        throw new RangeError('Prague sheet size exceeds transfer budget');
      }
      async function* chunks(): AsyncGenerator<Uint8Array> {
        if (!response.body) return;
        const reader = response.body.getReader();
        let itemBytes = 0;
        try {
          for (;;) {
            signal.throwIfAborted();
            if (performance.now() > deadline) throw new DOMException('The Prague request took too long.', 'TimeoutError');
            const { done, value } = await reader.read();
            if (done) break;
            itemBytes += value.byteLength;
            if (itemBytes > limit || state.bytes + value.byteLength > maxBytes) {
              throw new RangeError('Prague response exceeded byte budget');
            }
            state.bytes += value.byteLength;
            yield value;
          }
        } finally {
          await reader.cancel().catch(() => { /* swallow-ok: reader cleanup after abort or budget stop */ });
          reader.releaseLock();
        }
      }
      return { stream: chunks(), contentLength };
    },
    async getBytes(url, maxItemBytes) {
      const { stream } = await client.openStream(url, maxItemBytes);
      const parts: Uint8Array[] = [];
      let total = 0;
      for await (const chunk of stream) {
        parts.push(chunk);
        total += chunk.byteLength;
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const part of parts) {
        merged.set(part, offset);
        offset += part.byteLength;
      }
      return merged;
    },
  };

  const checkTime = () => {
    signal.throwIfAborted();
    if (performance.now() > deadline) throw new DOMException('The Prague request took too long.', 'TimeoutError');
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

export function pragueError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
