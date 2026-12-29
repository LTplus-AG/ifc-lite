/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { ContextBounds } from '../../catalog/types.js';
import type { ContextSnapshotLayer } from '../../snapshot-types.js';
import { BERLIN_NATIVE_BOUNDS } from './catalog.js';

export interface BerlinAreaOptions {
  /** [west, south, east, north], EPSG:25833 metres, up to 1 km per side. */
  bounds: ContextBounds;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

export const MAX_SIDE = 1000;
const TIMEOUT_MS = 30_000;

export function berlinRequest(options: BerlinAreaOptions, maxRequests: number, maxBytes: number, cache: RequestCache, requestTimeoutMs = TIMEOUT_MS) {
  const bounds: ContextBounds = [...options.bounds];
  const [w, s, e, n] = bounds;
  const [minX, minY, maxX, maxY] = BERLIN_NATIVE_BOUNDS;
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || e <= w || n <= s
    || e - w > MAX_SIDE || n - s > MAX_SIDE || e <= minX || n <= minY || w >= maxX || s >= maxY) {
    throw new RangeError('Berlin requires an EPSG:25833 extent intersecting the city envelope, up to 1 km per side');
  }
  const deadline = performance.now() + TIMEOUT_MS;
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]);
  signal.throwIfAborted();
  const fetchResource = options.fetch ?? globalThis.fetch;
  const client = new BudgetedFetcher({
    maxRequests, maxBytes, signal, timeoutMs: requestTimeoutMs,
    fetch: async (url, init) => {
      const response = await fetchResource(url, { ...init, cache, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
      if (!response.ok || !response.body || !url.endsWith('/0.atom')) return response;
      let size = 0;
      const bounded = response.body.pipeThrough(new TransformStream({
        transform(chunk, output) {
          size += chunk.length;
          if (size > 256 * 1024) throw new RangeError('Berlin ATOM inventory exceeds 256 KiB');
          output.enqueue(chunk);
        },
      }));
      return new Response(bounded, { status: response.status, headers: response.headers });
    },
  });
  /** The timer behind `signal` cannot fire during synchronous work, so that work reads the clock. */
  const checkTime = () => {
    signal.throwIfAborted();
    if (performance.now() > deadline) throw new DOMException('The Berlin request took too long.', 'TimeoutError');
  };
  return { bounds, signal, client, checkTime };
}

export function coverage(bounds: ContextBounds, reasons: string[], extent: ContextBounds | null): ContextSnapshotLayer['coverage'] {
  return { status: reasons.length ? 'partial' : 'complete', requestedExtent: bounds, receivedExtent: extent, reasons };
}

export function berlinError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
