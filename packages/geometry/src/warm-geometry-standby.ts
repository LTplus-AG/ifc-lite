/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Tiny shared standby worker pool state kept out of `@ifc-lite/geometry/scout`. */

export interface StandbyWorker {
  worker: Worker;
  wasmUrl: string | undefined;
  wasmInitialized: boolean;
  jitWarming: boolean;
  jitWarmed: boolean;
  ready: boolean;
}

export const standbyPool: StandbyWorker[] = [];
let prewarmGeneration = 0;

export function getPrewarmGeneration(): number { return prewarmGeneration; }
export function bumpPrewarmGeneration(): number { return ++prewarmGeneration; }
export function hasWarmGeometryWorker(): boolean { return standbyPool.length > 0; }

/** Pop one standby worker matching `wasmUrl` (preferring a JIT-warmed one when `preferWarmed` is true), or null. */
export function takeWarmGeometryWorker(preferWarmed = false, wasmUrl?: string): Worker | null {
  if (standbyPool.length === 0) return null;
  const matches = (w: StandbyWorker) => (w.wasmUrl ?? undefined) === (wasmUrl ?? undefined);
  let idx = preferWarmed ? standbyPool.findIndex((w) => matches(w) && w.jitWarmed) : -1;
  if (idx === -1) idx = standbyPool.findIndex((w) => matches(w) && w.ready);
  if (idx === -1) idx = standbyPool.findIndex(matches);
  if (idx === -1) return null;
  const [entry] = standbyPool.splice(idx, 1);
  entry.worker.onmessage = null;
  entry.worker.onerror = null;
  return entry.worker;
}
