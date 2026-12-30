/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { viennaZipUrl } from '../../packages/site-context/src/providers/vienna/zip-transport.js';

const MiB = 1024 * 1024;
const ETAG = /^"[-:a-zA-Z0-9_]{1,80}"$/;

function failure(status: number): Response {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function createViennaZipRelay(fetchImpl: typeof fetch = fetch) {
  let inflight = 0;
  let windowStarted = Date.now();
  let requests = 0;
  let admittedBytes = 0;
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const site = request.headers.get('sec-fetch-site');
    const origin = request.headers.get('origin');
    if (request.method !== 'GET') return failure(405);
    if ((site && site !== 'same-origin' && site !== 'none') || (origin && origin !== url.origin)) return failure(403);
    const params = url.searchParams;
    if (!params.size) return Response.json({ capability: 'vienna-download-transport', revision: 1 }, {
      headers: { 'Cache-Control': 'no-store' },
    });
    const layer = params.get('layer');
    const sheet = params.get('sheet');
    const source = params.size === 2 && sheet ? viennaZipUrl(layer, sheet) : undefined;
    if (!source || request.headers.has('range')) return failure(400);
    if (Date.now() - windowStarted >= 60_000) {
      windowStarted = Date.now();
      requests = 0;
      admittedBytes = 0;
    }
    if (inflight >= 4 || requests >= 120 || admittedBytes >= 192 * MiB) return failure(429);
    inflight++;
    requests++;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]);
    let streaming = false;
    try {
      const validator = request.headers.get('if-none-match');
      const headers: Record<string, string> = { 'Accept-Encoding': 'identity' };
      if (validator && ETAG.test(validator)) headers['If-None-Match'] = validator;
      const upstream = await fetchImpl(source, { signal, headers, redirect: 'error', credentials: 'omit' });
      const etag = upstream.headers.get('etag');
      const cache = new Headers({ 'Cache-Control': 'private, max-age=120, must-revalidate', 'X-Content-Type-Options': 'nosniff' });
      if (etag && ETAG.test(etag)) cache.set('ETag', etag);
      if (upstream.status === 304 && validator && cache.get('ETag') === validator) {
        return new Response(null, { status: 304, headers: cache });
      }
      if (upstream.status === 404) {
        await upstream.body?.cancel();
        return failure(404);
      }
      const length = Number(upstream.headers.get('content-length'));
      const encoding = upstream.headers.get('content-encoding');
      const limit = (layer === 'buildings' ? 8 : 24) * MiB;
      if (upstream.status !== 200 || !upstream.body || !Number.isSafeInteger(length) || length < 22 || length > limit
        || (encoding && encoding !== 'identity') || !/^application\/(?:x-zip-compressed|zip|octet-stream)(?:\s*;|$)/i.test(upstream.headers.get('content-type') ?? '')) {
        await upstream.body?.cancel();
        return failure(502);
      }
      if (admittedBytes + length > 192 * MiB) {
        await upstream.body.cancel();
        return failure(429);
      }
      admittedBytes += length;
      cache.set('Content-Type', 'application/zip');
      if (!cache.has('ETag')) cache.set('Cache-Control', 'no-store');
      const reader = upstream.body.getReader();
      let remaining = length;
      let closed = false;
      const close = async () => {
        if (closed) return;
        closed = true;
        inflight--;
        signal.removeEventListener('abort', abort);
        try {
          await reader.cancel();
        } catch (error) {
          if (!signal.aborted && !(error instanceof TypeError)) throw error;
        } finally {
          reader.releaseLock();
        }
      };
      const abort = () => { void close().catch(error => console.warn('Vienna ZIP close failed', error)); };
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            signal.throwIfAborted();
            const chunk = await reader.read();
            signal.throwIfAborted();
            if (chunk.done) {
              if (remaining !== 0) throw new Error('Truncated Vienna ZIP');
              await close();
              controller.close();
              return;
            }
            remaining -= chunk.value.byteLength;
            if (remaining < 0) throw new Error('Vienna ZIP exceeded its length');
            controller.enqueue(chunk.value);
          } catch (error) {
            await close();
            controller.error(error);
          }
        },
        cancel: close,
      });
      signal.addEventListener('abort', abort, { once: true });
      streaming = true;
      // Omitting Content-Length makes the Edge response stream to the caller.
      return new Response(body, { headers: cache });
    } catch {
      return failure(signal.aborted ? 504 : 502);
    } finally {
      if (!streaming) inflight--;
    }
  };
}
