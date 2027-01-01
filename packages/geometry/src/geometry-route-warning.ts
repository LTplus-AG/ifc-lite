/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { canShareGeometrySource, hasWorkerMemory } from './worker-count.js';

export const DEFAULT_PARALLEL_THRESHOLD = 2 * 1024 * 1024;
const GUIDE = 'https://ifclite.dev/docs/guide/geometry/#workers-without-cross-origin-isolation';

/** Called where the load actually runs. An adaptive fallback enters the
 * streaming branch, so it reports just once, even for a file-backed load. */
export function warnGeometryRoute(bytes: number, route: 'main' | 'pool', customWorkers = false): void {
  if (bytes < DEFAULT_PARALLEL_THRESHOLD || typeof document === 'undefined'
    || document.documentElement?.hasAttribute('data-ifc-lite-viewer')) return;
  if (route === 'pool') {
    if (!canShareGeometrySource()) {
      console.warn('[Geometry] Workers need private copies of this large IFC because shared memory is unavailable. Enable cross-origin isolation to share the source. ' + GUIDE);
    }
    return;
  }

  let reason: string;
  if (!customWorkers && typeof Worker === 'undefined') reason = 'Web Workers are unavailable.';
  else if (typeof navigator === 'undefined' || (navigator.hardwareConcurrency ?? 1) <= 1) reason = 'The browser reports only one available core.';
  else if (!hasWorkerMemory(bytes)) reason = 'Private worker copies exceed the memory budget. Enable cross-origin isolation to share the source.';
  else reason = 'This load uses single-threaded processing. Use processAdaptive with its default threshold to enable workers.';
  console.warn('[Geometry] Processing a large IFC on the main thread. ' + reason + ' ' + GUIDE);
}
