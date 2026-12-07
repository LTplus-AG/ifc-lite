/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `@ifc-lite/geometry/scout` — standby pre-warmed geometry worker pool and
 * bounded STEP prefix scout driver (dedicated subpath to keep root eager chunks lean).
 */

import { accountWorkerMessages } from '@ifc-lite/load-trace';
import { compileSharedWasmModule } from './wasm-shared-module.js';
import { spawnGeometryWorker } from './geometry-worker-init.js';
import {
  bumpPrewarmGeneration,
  getPrewarmGeneration,
  hasWarmGeometryWorker,
  standbyPool,
  takeWarmGeometryWorker,
  type StandbyWorker,
} from './warm-geometry-standby.js';
import type { CoordinateInfo, MeshData, TessellationQuality } from './types.js';
import type { GeometryWorkerPrefixScoutMessage, GeometryWorkerScoutResultMessage, PrefixScoutMeta } from './worker-prefix-scout.js';

export { hasWarmGeometryWorker };

export interface PrefixScoutOptions {
  prefixBytes?: number;
  maxJobs?: number;
  mergeLayers?: boolean;
  skipSmallCuts?: boolean;
  tessellationQuality?: TessellationQuality | null;
  wasmUrl?: string;
  timeoutMs?: number;
}

export interface PrefixScoutResult {
  meshes: MeshData[];
  coordinateInfo?: CoordinateInfo;
  meta?: PrefixScoutMeta;
  elapsedMs: number;
}

export interface PrefixScoutHandle {
  readonly promise: Promise<PrefixScoutResult | null>;
  cancel(): void;
}

/** Terminate and drop every idle standby worker. */
export function releaseWarmGeometryWorkers(): void {
  bumpPrewarmGeneration();
  while (standbyPool.length > 0) {
    const entry = standbyPool.pop()!;
    entry.worker.onmessage = null;
    entry.worker.onerror = null;
    try { entry.worker.terminate(); } catch { /* swallow-ok: already terminated */ }
  }
}

/** Pre-spawn up to `targetCount` standby workers with shared WASM + inline JIT warm-up. */
export async function prewarmGeometryWorkers(targetCount = 4, wasmUrl?: string, options?: { warmJit?: boolean }): Promise<number> {
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') return 0;
  const capped = Math.max(0, Math.min(targetCount, 4));
  const matchesUrl = (w: StandbyWorker) => (w.wasmUrl ?? undefined) === (wasmUrl ?? undefined);
  const countMatching = () => standbyPool.reduce((n, w) => n + (matchesUrl(w) ? 1 : 0), 0);
  if (countMatching() >= capped) return countMatching();

  const gen = getPrewarmGeneration();
  const wasmModule = await compileSharedWasmModule(wasmUrl);
  if (!wasmModule || gen !== getPrewarmGeneration()) return countMatching();

  const need = Math.max(0, capped - countMatching());
  const shouldWarmJit = options?.warmJit !== false && !standbyPool.some((w) => matchesUrl(w) && (w.jitWarmed || w.jitWarming));
  for (let i = 0; i < need; i++) {
    if (gen !== getPrewarmGeneration()) break;
    let worker: Worker;
    try { worker = spawnGeometryWorker(); } catch { break; }
    const warmThis = shouldWarmJit && i === 0;
    const entry: StandbyWorker = { worker, wasmUrl, wasmInitialized: true, jitWarming: warmThis, jitWarmed: false, ready: false };
    const dropDead = () => {
      const pos = standbyPool.indexOf(entry);
      if (pos >= 0) standbyPool.splice(pos, 1);
      worker.onmessage = null; worker.onerror = null;
      try { worker.terminate(); } catch { /* swallow-ok: dead standby */ }
    };
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as { type?: string } | null;
      if (msg?.type === 'ready') entry.ready = true;
      else if (msg?.type === 'warmed') { entry.ready = true; entry.jitWarming = false; entry.jitWarmed = true; }
      else if (msg?.type === 'error') dropDead();
    };
    worker.onerror = dropDead;
    standbyPool.push(entry);
    try {
      worker.postMessage({ type: 'init', wasmModule });
      if (warmThis) worker.postMessage({ type: 'warmup-inline' });
    } catch {
      dropDead();
      break;
    }
  }
  return countMatching();
}

/** Launch a non-blocking prefix scout on one standby (or fresh) geometry worker. */
export function startPrefixGeometryScout(file: Blob, options: PrefixScoutOptions = {}): PrefixScoutHandle {
  let cancelled = false;
  let settled = false;
  let worker: Worker | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish: ((value: PrefixScoutResult | null) => void) | null = null;

  const settle = (result: PrefixScoutResult | null) => {
    if (settled) return;
    settled = true;
    const resolve = finish; finish = null;
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    if (worker) {
      worker.onmessage = null; worker.onerror = null;
      try { worker.terminate(); } catch { /* swallow-ok: scout finished */ }
      worker = null;
    }
    resolve?.(result);
  };

  const promise = new Promise<PrefixScoutResult | null>((resolve) => {
    finish = resolve;
    if (typeof Worker === 'undefined' || file.size === 0) { settle(null); return; }
    const prefixBytes = options.prefixBytes ?? 512 * 1024;
    const maxJobs = options.maxJobs ?? 6;
    const timeoutMs = options.timeoutMs ?? 4_000;
    timer = setTimeout(() => settle(null), timeoutMs);

    const dispatch = async () => {
      const warm = takeWarmGeometryWorker(true, options.wasmUrl);
      let w: Worker;
      if (warm) {
        w = accountWorkerMessages(warm, 'geometry');
        worker = w;
      } else {
        try { w = accountWorkerMessages(spawnGeometryWorker(), 'geometry'); } catch { settle(null); return; }
        worker = w;
        const mod = await compileSharedWasmModule(options.wasmUrl);
        if (cancelled || settled) { settle(null); return; }
        w.postMessage(mod ? { type: 'init', wasmModule: mod } : options.wasmUrl ? { type: 'init', wasmUrl: options.wasmUrl } : { type: 'init' });
      }
      if (cancelled || settled) { settle(null); return; }
      w.onmessage = (e: MessageEvent) => {
        const msg = e.data as GeometryWorkerScoutResultMessage | { type?: string } | null;
        if (msg?.type === 'scout-result') {
          const res = msg as GeometryWorkerScoutResultMessage;
          if (cancelled || !res.meshes?.length || !res.meta) settle(null);
          else settle({ meshes: res.meshes, coordinateInfo: res.coordinateInfo, meta: res.meta, elapsedMs: res.elapsedMs });
        } else if (msg?.type === 'error') {
          settle(null);
        }
      };
      w.onerror = () => settle(null);
      const req: GeometryWorkerPrefixScoutMessage = {
        type: 'prefix-scout', file, prefixBytes, maxJobs,
        mergeLayers: options.mergeLayers === true,
        skipSmallCuts: options.skipSmallCuts === true,
        tessellationQuality: options.tessellationQuality ?? null,
      };
      w.postMessage(req);
    };
    void dispatch().catch(() => settle(null));
  });

  return { promise, cancel() { if (!cancelled) { cancelled = true; settle(null); } } };
}
