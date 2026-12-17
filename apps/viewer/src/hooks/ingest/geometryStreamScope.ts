/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { canRunWorkerPool, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { ADAPTIVE_SYNC_THRESHOLD_BYTES } from './adaptiveGeometryOptions.js';
import { openGeometryEvents, type GeometryEventRequest, type GeometryKernelLoad } from './geometryEventSource.js';
import { boundedIteratorReturn } from './streamCleanup.js';

type Release = () => void;

// Fallback iterators share a module-wide WASM guard, so the queue must span
// loader instances. Hand off in arrival order and remove cancelled waiters.
let occupied = false;
const waiting = new Set<() => void>();

function release(): void {
  const next = waiting.values().next().value;
  if (next) next();
  else occupied = false;
}

function waitForFallbackGeometry(
  byteLength: number,
  signal: AbortSignal,
): Promise<Release> | undefined {
  if (byteLength < ADAPTIVE_SYNC_THRESHOLD_BYTES || canRunWorkerPool(byteLength)) return;
  if (signal.aborted) return Promise.reject(signal.reason);
  if (!occupied) {
    occupied = true;
    return Promise.resolve(release);
  }
  return new Promise((resolve, reject) => {
    const grant = () => {
      waiting.delete(grant);
      signal.removeEventListener('abort', cancel);
      resolve(release);
    };
    const cancel = () => {
      waiting.delete(grant);
      reject(signal.reason);
    };
    waiting.add(grant);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

/** Own the geometry iterator through shutdown, including any fallback slot. */
export function createGeometryStreamScope(kernel: GeometryKernelLoad, releaseParser: () => void) {
  const abort = new AbortController();
  let iterator: AsyncIterator<StreamingGeometryEvent> | undefined;
  let releaseFallback: Release | undefined;
  let closed = false;
  return {
    abort: () => abort.abort(),
    admit(byteLength: number, isStale: () => boolean): Promise<void> | undefined {
      if (kernel.kind !== 'exact') return;
      return waitForFallbackGeometry(byteLength, abort.signal)?.then(releaseSlot => {
        releaseFallback = releaseSlot;
        if (isStale()) throw new DOMException('Geometry load superseded', 'AbortError');
      });
    },
    open(request: Omit<GeometryEventRequest, 'signal'>): AsyncIterator<StreamingGeometryEvent> {
      iterator = openGeometryEvents(kernel, { ...request, signal: abort.signal })[Symbol.asyncIterator]();
      return iterator;
    },
    async close(): Promise<void> {
      try {
        releaseParser();
      } finally {
        // Abort stops worker pools parked on a job. Fallback ownership follows
        // the actual iterator return, even when the bounded cleanup times out.
        abort.abort();
        if (!closed) {
          closed = true;
          await boundedIteratorReturn({ return: async () => {
            try {
              await iterator?.return?.();
            } finally {
              releaseFallback?.();
            }
          } });
        }
      }
    },
  };
}
