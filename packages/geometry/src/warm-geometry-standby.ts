/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tiny shared state for the standby geometry worker pool.
 *
 * Kept separate from `./scout.js` (`@ifc-lite/geometry/scout`) so the main
 * `@ifc-lite/geometry` root entry only pulls this ~50-line queue reader into
 * eager viewer bundles, while prewarming and prefix scouting stay lazy.
 */

export interface StandbyWorker {
  worker: Worker;
  wasmInitialized: boolean;
  jitWarmed: boolean;
  ready: boolean;
}

export const standbyPool: StandbyWorker[] = [];
let prewarmGeneration = 0;

export function getPrewarmGeneration(): number {
  return prewarmGeneration;
}

export function bumpPrewarmGeneration(): number {
  prewarmGeneration += 1;
  return prewarmGeneration;
}

/**
 * Pop one standby worker (preferring a JIT-warmed one when `preferWarmed` is true),
 * or return `null` when the standby pool is empty.
 */
export function takeWarmGeometryWorker(preferWarmed = false): Worker | null {
  if (standbyPool.length === 0) return null;
  let idx = -1;
  if (preferWarmed) {
    idx = standbyPool.findIndex((w) => w.jitWarmed);
  }
  if (idx === -1) {
    idx = standbyPool.findIndex((w) => w.ready);
  }
  if (idx === -1) idx = 0;
  const [entry] = standbyPool.splice(idx, 1);
  entry.worker.onmessage = null;
  entry.worker.onerror = null;
  return entry.worker;
}
