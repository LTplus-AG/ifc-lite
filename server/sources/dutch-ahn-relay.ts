/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { AHN_RANGE_LIMIT, findAhnTile } from '../../packages/site-context/src/providers/ahn-catalog.js';

const MAX_INFLIGHT = 4;
const TIMEOUT_MS = 10000;
const RATE_WINDOW_MS = 60000;
const REQUESTS_PER_WINDOW = 256;
const BYTES_PER_WINDOW = 128 * 1024 * 1024;
const PIN = /^(?:0x[0-9A-Fa-f]{8,32}|"0x[0-9A-Fa-f]{8,32}")$/;

function failure(status: number) {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
}

function integer(value: string | null): number {
  return value && /^\d{1,12}$/.test(value) ? Number(value) : NaN;
}

async function cancel(response: Response, status: number): Promise<Response> {
  await response.body?.cancel();
  return failure(status);
}

/** Fixed, publicly licensed map-sheet objects. Never pass browser URL/headers through. */
export function createDutchAhnRelay(fetchImpl: typeof fetch = fetch) {
  let inflight = 0;
  let windowStarted = Date.now();
  let requests = 0;
  let bytesReserved = 0;
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'GET') return failure(405);
    if (request.headers.get('Sec-Fetch-Site') === 'cross-site') return failure(403);
    const params = new URL(request.url).searchParams;
    if (params.size === 0) return Response.json({ capability: 'dutch-ahn-relay', revision: 1 }, {
      headers: { 'Cache-Control': 'no-store' },
    });
    const key = params.get('tile');
    const tile = key ? findAhnTile(key) : undefined;
    if (!tile) return failure(404);
    const head = params.size === 1;
    const etag = params.get('etag');
    const start = integer(params.get('start'));
    const end = integer(params.get('end'));
    const length = end - start + 1;
    if (!head && (params.size !== 4 || !etag || !PIN.test(etag) || !Number.isSafeInteger(length)
      || length < 1 || length > AHN_RANGE_LIMIT || end >= tile.byteLength)) return failure(400);
    if (inflight >= MAX_INFLIGHT) return failure(429);

    const now = Date.now();
    if (now - windowStarted >= RATE_WINDOW_MS) {
      windowStarted = now;
      requests = 0;
      bytesReserved = 0;
    }
    const requestedBytes = head ? 0 : length;
    if (requests >= REQUESTS_PER_WINDOW || requestedBytes > BYTES_PER_WINDOW - bytesReserved) return failure(429);
    requests++;
    bytesReserved += requestedBytes;

    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    const headers = head ? undefined : { Range: `bytes=${start}-${end}`, 'If-Match': etag ?? '' };
    inflight++;
    try {
      const upstream = await fetchImpl(tile.url, { method: head ? 'HEAD' : 'GET', headers, signal, redirect: 'error', credentials: 'omit' });
      if (upstream.status === 412) return await cancel(upstream, 412);
      if (head) {
        const revision = upstream.headers.get('last-modified');
        const pin = upstream.headers.get('etag');
        if (upstream.status !== 200 || !pin || !PIN.test(pin) || !revision || !Number.isFinite(Date.parse(revision))
          || integer(upstream.headers.get('content-length')) !== tile.byteLength) return await cancel(upstream, 502);
        return Response.json({ etag: pin, lastModified: revision }, { headers: { 'Cache-Control': 'no-store' } });
      }
      const contentRange = `bytes ${start}-${end}/${tile.byteLength}`;
      const encoding = upstream.headers.get('content-encoding');
      if (upstream.status !== 206 || upstream.headers.get('etag') !== etag || upstream.headers.get('content-range') !== contentRange
        || integer(upstream.headers.get('content-length')) !== length || (encoding && encoding !== 'identity') || !upstream.body) {
        return await cancel(upstream, 502);
      }
      // Count actual bytes as well as declared size. Limit buffering per edge isolate.
      const bytes = new Uint8Array(length);
      const reader = upstream.body.getReader();
      let offset = 0;
      try {
        for (;;) {
          const block = await reader.read();
          if (block.done) break;
          if (block.value.length > bytes.length - offset) return failure(502);
          bytes.set(block.value, offset);
          offset += block.value.length;
        }
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
      if (offset !== length) return failure(502);
      return new Response(bytes, { status: 206, headers: {
        'Content-Type': 'application/octet-stream', 'Content-Length': String(length), 'Content-Range': contentRange,
        'ETag': etag ?? '', 'Cache-Control': 'no-store',
      } });
    } catch (error) {
      if (signal.aborted) return failure(504);
      if (error instanceof Error) return failure(502);
      throw error;
    } finally {
      inflight--;
    }
  };
}
