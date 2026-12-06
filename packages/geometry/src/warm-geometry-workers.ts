/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Standby pool of pre-warmed `geometry.worker.ts` instances + progressive
 * prefix scout driver.
 *
 * Lifecycle:
 *  - `prewarmGeometryWorkers(count)` spawns up to `count` standby workers once
 *    the shared `WebAssembly.Module` has compiled, calls `initSync` on each,
 *    and runs the 1-shot inline ~900 B STEP warm-up on worker #0 so V8 TurboFan
 *    tiers up `buildPrePassStreaming` + `processGeometryBatchFromSource` before
 *    the user opens a file.
 *  - `takeWarmGeometryWorker()` pops an initialized worker in 0 ms for either
 *    `processParallel` or `runPrefixGeometryScout`; callers always terminate
 *    consumed workers when their load ends (never retaining large post-load
 *    WASM heaps across models), and refill clean lean standbys at idle.
 *  - `releaseWarmGeometryWorkers()` terminates all idle standbys (hidden tab /
 *    inactivity / tests).
 */

import { compileSharedWasmModule } from './wasm-shared-module.js';
import { spawnGeometryWorker } from './geometry-worker-init.js';
import type { CoordinateInfo, MeshData, TessellationQuality } from './types.js';
import type {
  GeometryWorkerPrefixScoutMessage,
  GeometryWorkerScoutResultMessage,
  PrefixScoutMeta,
} from './worker-prefix-scout.js';

interface StandbyWorker {
  worker: Worker;
  wasmInitialized: boolean;
  jitWarmed: boolean;
  ready: boolean;
}

const standbyPool: StandbyWorker[] = [];
const preinitializedWorkers = new WeakSet<Worker>();
let prewarmGeneration = 0;

/** True when `worker` was taken from the standby pool and already ran `init`. */
export function isWorkerWasmInitialized(worker: Worker): boolean {
  return preinitializedWorkers.has(worker);
}

/** Number of standby workers currently held (diagnostics & tests). */
export function warmGeometryWorkerCount(): number {
  return standbyPool.length;
}

/** Terminate and drop every idle standby worker. */
export function releaseWarmGeometryWorkers(): void {
  prewarmGeneration++;
  while (standbyPool.length > 0) {
    const entry = standbyPool.pop()!;
    entry.worker.onmessage = null;
    entry.worker.onerror = null;
    try { entry.worker.terminate(); } catch { /* swallow-ok: already terminated */ }
  }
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

/**
 * Pre-spawn up to `targetCount` standby geometry workers with the shared
 * compiled WASM module already instantiated (`initSync`). Runs the ~900 B
 * inline STEP warm-up on the first worker so TurboFan compiles the hot path
 * before the first file pick. Safe to call repeatedly; no-op when Workers or
 * WebAssembly are unavailable.
 */
export async function prewarmGeometryWorkers(
  targetCount = 4,
  wasmUrl?: string,
  options?: { warmJit?: boolean },
): Promise<number> {
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') return 0;
  const capped = Math.max(0, Math.min(targetCount, 4));
  if (standbyPool.length >= capped) return standbyPool.length;

  const gen = prewarmGeneration;
  const wasmModule = await compileSharedWasmModule(wasmUrl);
  if (!wasmModule || gen !== prewarmGeneration) return standbyPool.length;

  const need = capped - standbyPool.length;
  const shouldWarmJit = options?.warmJit !== false && !standbyPool.some((w) => w.jitWarmed);

  for (let i = 0; i < need; i++) {
    if (gen !== prewarmGeneration) break;
    let worker: Worker;
    try {
      worker = spawnGeometryWorker();
    } catch {
      break;
    }
    const warmThis = shouldWarmJit && i === 0;
    const entry: StandbyWorker = { worker, wasmInitialized: true, jitWarmed: false, ready: false };
    preinitializedWorkers.add(worker);
    standbyPool.push(entry);

    const dropDead = () => {
      const pos = standbyPool.indexOf(entry);
      if (pos >= 0) standbyPool.splice(pos, 1);
      worker.onmessage = null;
      worker.onerror = null;
      try { worker.terminate(); } catch { /* swallow-ok: dead standby */ }
    };

    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as { type?: string } | null;
      if (msg?.type === 'ready') {
        entry.ready = true;
      } else if (msg?.type === 'warmed') {
        entry.ready = true;
        entry.jitWarmed = true;
      } else if (msg?.type === 'error') {
        dropDead();
      }
    };
    worker.onerror = dropDead;

    worker.postMessage({ type: 'init', wasmModule });
    if (warmThis) worker.postMessage({ type: 'warmup-inline' });
  }
  return standbyPool.length;
}

export interface PrefixScoutOptions {
  /** Maximum bytes sliced from the start of the File (default 1 MiB for <= 12 MB, 1.5 MiB above). */
  prefixBytes?: number;
  /** Maximum void-free jobs to mesh for the provisional first frame (default 12). */
  maxJobs?: number;
  mergeLayers?: boolean;
  skipSmallCuts?: boolean;
  tessellationQuality?: TessellationQuality | null;
  wasmUrl?: string;
  /** Hard timeout so a wedged scout never holds a worker (default 4000 ms). */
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

/**
 * Launch a non-blocking prefix scout on one standby (or freshly spawned)
 * geometry worker. Always terminates its worker when done or cancelled.
 */
export function startPrefixGeometryScout(file: Blob, options: PrefixScoutOptions = {}): PrefixScoutHandle {
  let cancelled = false;
  let worker: Worker | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish: ((value: PrefixScoutResult | null) => void) | null = null;

  const cleanup = () => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      try { worker.terminate(); } catch { /* swallow-ok: scout finished */ }
      worker = null;
    }
  };

  const settle = (result: PrefixScoutResult | null) => {
    const resolve = finish;
    finish = null;
    cleanup();
    resolve?.(result);
  };

  const promise = new Promise<PrefixScoutResult | null>((resolve) => {
    finish = resolve;
    if (typeof Worker === 'undefined' || file.size === 0) {
      settle(null);
      return;
    }
    const prefixBytes = options.prefixBytes ?? 512 * 1024;
    const maxJobs = options.maxJobs ?? 6;
    const timeoutMs = options.timeoutMs ?? 4_000;

    const dispatch = async () => {
      const warm = takeWarmGeometryWorker(true);
      let w: Worker;
      if (warm) {
        w = warm;
      } else {
        // Spawn worker synchronously BEFORE awaiting WASM compilation so worker
        // thread boot and module evaluation overlap with WASM download/compile.
        try {
          w = spawnGeometryWorker();
        } catch {
          settle(null);
          return;
        }
        const mod = await compileSharedWasmModule(options.wasmUrl);
        if (cancelled) {
          try { w.terminate(); } catch { /* swallow-ok: cancelled before init */ }
          settle(null);
          return;
        }
        w.postMessage(mod ? { type: 'init', wasmModule: mod } : { type: 'init' });
      }
      if (cancelled) {
        try { w.terminate(); } catch { /* swallow-ok: cancelled before dispatch */ }
        settle(null);
        return;
      }
      worker = w;
      timer = setTimeout(() => settle(null), timeoutMs);
      w.onmessage = (e: MessageEvent) => {
        const msg = e.data as GeometryWorkerScoutResultMessage | { type?: string } | null;
        if (!msg?.type) return;
        if (msg.type === 'scout-result') {
          const res = msg as GeometryWorkerScoutResultMessage;
          if (cancelled || !res.meshes || res.meshes.length === 0 || !res.meta) {
            settle(null);
            return;
          }
          settle({
            meshes: res.meshes,
            coordinateInfo: res.coordinateInfo,
            meta: res.meta,
            elapsedMs: res.elapsedMs,
          });
        } else if (msg.type === 'error') {
          settle(null);
        }
      };
      w.onerror = () => settle(null);
      const req: GeometryWorkerPrefixScoutMessage = {
        type: 'prefix-scout',
        file,
        prefixBytes,
        maxJobs,
        mergeLayers: options.mergeLayers === true,
        skipSmallCuts: options.skipSmallCuts === true,
        tessellationQuality: options.tessellationQuality ?? null,
      };
      w.postMessage(req);
    };

    void dispatch().catch(() => settle(null));
  });

  return {
    promise,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      settle(null);
    },
  };
}
