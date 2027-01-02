/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CachedResponse } from '@ifc-lite/geodata-ch';
import type { ElevationBudget, ElevationCogSource, ElevationGapCode, ElevationWindowOptions } from './elevation-types.js';

export class ElevationReadError extends Error {
  constructor(readonly code: ElevationGapCode, message: string) { super(message); this.name = 'ElevationReadError'; }
}

export function elevationServiceEndpoint(endpoint: string): string {
  if (!endpoint || /[\\\s?#]/.test(endpoint) || endpoint.startsWith('//')) {
    throw new ElevationReadError('invalid-request', 'Invalid elevation service endpoint');
  }
  if (endpoint.startsWith('/')) return endpoint.replace(/\/$/, '');
  let parsed: URL;
  try { parsed = new URL(endpoint); }
  catch { throw new ElevationReadError('invalid-request', 'Invalid elevation service endpoint'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  const sameOrigin = typeof location !== 'undefined' && parsed.origin === location.origin;
  if (parsed.username || parsed.password || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (local || sameOrigin)))) {
    throw new ElevationReadError('invalid-request', 'Elevation service requires HTTPS without URL credentials (localhost HTTP is allowed)');
  }
  return parsed.href.replace(/\/$/, '');
}

/** Strict bounded range transport injected into the shared COG client. No retries or full-file fallback. */
export function elevationRangeClient(
  source: Pick<ElevationCogSource, 'id' | 'url' | 'etag' | 'byteLength'>, budget: ElevationBudget,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, signal?: AbortSignal, transport?: ElevationWindowOptions['transport'],
  sharedUsage?: { requests: number; bytes: number; reservedBytes: number },
) {
  const usage = sharedUsage ?? { requests: 0, bytes: 0, reservedBytes: 0 };
  let failure: ElevationReadError | undefined;
  return { get usage() { return { requests: usage.requests, bytes: usage.bytes }; }, get failure() { return failure; }, async get(url: string, options: { headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<CachedResponse> {
    try {
      if (signal?.aborted || options.signal?.aborted) throw new ElevationReadError('cancelled', 'Elevation request cancelled');
      const rangeValue = Object.entries(options.headers ?? {}).find(([key]) => key.toLowerCase() === 'range')?.[1];
      const range = /^bytes=(\d+)-(\d+)$/.exec(rangeValue ?? '');
      if (url !== source.url || !range) throw new ElevationReadError('range-unavailable', 'Only explicit ranges on the pinned source are permitted');
      const start = Number(range[1]), end = Math.min(Number(range[2]), source.byteLength - 1);
      const length = end - start + 1;
      if (![start, end, length].every(Number.isSafeInteger) || start < 0 || length <= 0) throw new ElevationReadError('range-unavailable', 'Invalid source byte range');
      if (usage.requests >= budget.maxRequests || length > budget.maxBytes - usage.reservedBytes) throw new ElevationReadError('budget-exceeded', 'Elevation range request/byte budget exceeded');
      usage.requests += 1; usage.reservedBytes += length;
      let requestUrl = url;
      const service = transport?.kind === 'service';
      if (transport?.kind === 'signed') requestUrl = `${url}?${transport.token}`;
      if (transport?.kind === 'service') {
        // A service selection is explicit; never accept an endpoint from raster metadata.
        const endpoint = elevationServiceEndpoint(transport.endpoint);
        if (length > 2 * 1024 * 1024) throw new ElevationReadError('budget-exceeded', 'Elevation service range cap exceeded');
        requestUrl = `${endpoint}/${encodeURIComponent(source.id)}?start=${start}&end=${end}`;
      }
      const response = await fetchImpl(requestUrl, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: service ? {} : { Range: `bytes=${start}-${end}`, 'If-Match': source.etag },
        signal: options.signal ?? signal,
        redirect: 'error',
      });
      const fail = async (code: ElevationGapCode, message: string): Promise<never> => {
        await response.body?.cancel(); throw new ElevationReadError(code, message);
      };
      if (response.status === 412) return await fail('source-changed', 'Pinned elevation object ETag changed or is unavailable');
      if (service && response.status !== 206) return await fail('source-unavailable', `Elevation service unavailable (HTTP ${response.status}); check opt-in relay and access policy`);
      if (response.headers.get('etag') !== source.etag) return await fail('source-changed', 'Pinned elevation object ETag changed or is unavailable');
      // Azure does not expose Content-Range to browsers. The pinned ETag (also sent as
      // If-Match), the 206 status and the exact length below still identify the range.
      const contentRange = response.headers.get('content-range');
      if (response.status !== 206 || (contentRange !== `bytes ${start}-${end}/${source.byteLength}` && !(transport?.kind === 'signed' && contentRange === null))) {
        return await fail('range-unavailable', 'Source did not return the exact pinned byte range');
      }
      if (Number(response.headers.get('content-length')) !== length || !response.body) return await fail('range-unavailable', 'Source range length is missing or inconsistent');
      const reader = response.body.getReader();
      const bytes = new Uint8Array(length); let offset = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          usage.bytes += chunk.value.byteLength;
          if (chunk.value.byteLength > length - offset) throw new ElevationReadError('budget-exceeded', 'Source response exceeds its bounded range');
          bytes.set(chunk.value, offset); offset += chunk.value.byteLength;
        }
        if (offset !== length) throw new ElevationReadError('range-unavailable', 'Truncated elevation range');
      } finally { await reader.cancel(); reader.releaseLock(); }
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => { headers[key] = value; });
      return { status: response.status, headers, body: bytes.buffer };
    } catch (error) {
      if (error instanceof ElevationReadError) failure = error;
      throw error;
    }
  } };
}
