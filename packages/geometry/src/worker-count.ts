/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Memory-budget-aware geometry worker count.
 *
 * Each parallel worker holds a WASM instance whose linear memory grows to
 * roughly `fileSize × 1.5` while building geometry. Spawning N workers
 * therefore costs `N × 1.5 × fileSize` plus the main-thread footprint
 * (original buffer + SAB + accumulating mesh data ≈ `fileSize × 2.5`).
 *
 * The previous heuristic only looked at core count, so a 16-core / 32 GB
 * desktop loading a 1 GB file would spawn 8 workers and OOM. The fix is to
 * cap worker count by available RAM after subtracting an OS/browser
 * headroom and the main-thread budget.
 */

import type { GeometryWorkerOptions } from './geometry-worker-options.js';
import { DEFAULT_WORKER_BLOCK_CACHE_BYTES, SHARD_WINDOW_MAX_BYTES } from './ooc-limits.js';

/** What an out-of-core worker holds beyond its arena: the largest shard-scan window and its block cache, in MiB. */
const OOC_WORKER_EXTRA_MB = (SHARD_WINDOW_MAX_BYTES + DEFAULT_WORKER_BLOCK_CACHE_BYTES) / (1024 * 1024);

export interface WorkerCountInputs {
  /** File size in megabytes. */
  fileSizeMB: number;
  /** `navigator.hardwareConcurrency`, 1+. */
  cores: number;
  /**
   * `navigator.deviceMemory` value (whole gigabytes; capped at 8 by browsers
   * when telemetry-sensitive). When unknown, callers should pass 8.
   */
  deviceMemoryGB: number;
  /** Total geometry jobs the pre-pass discovered. Workers can't exceed this. */
  totalJobs: number;
  /**
   * Lower bound on workers. Defaults to 1 — never returns 0 when there are
   * jobs to do.
   */
  minWorkers?: number;
  /**
   * Upper bound on workers regardless of resources. Defaults to 8 to match
   * the previous hard cap.
   */
  maxWorkers?: number;
  /**
   * Explicit worker count requested by the host (e.g. the viewer's
   * `?geomWorkers=N` A/B knob). When set, it overrides the cores-tier
   * heuristic — but is STILL clamped to the memory budget, job count, and
   * `maxWorkers`, because OOM is never a valid tuning outcome. Undefined ⇒
   * use the heuristic. Lets a user measure their host's true thermal optimum,
   * which is machine-specific and can't be hard-coded.
   */
  workerCountOverride?: number;
  /** Out-of-core ingest: workers hold a bounded sparse arena (~96–192 MiB) instead of `fileSize × 1.5`. */
  outOfCore?: boolean;
  /** Per-worker sparse arena budget in MiB when `outOfCore` is true. */
  oocArenaBudgetMB?: number;
}

export interface WorkerCountResult {
  count: number;
  /** For diagnostics: which constraint was binding. */
  reason: 'cores' | 'memory' | 'jobs' | 'min' | 'max';
}

/**
 * Returns the number of parallel geometry workers to spawn for a given file
 * and host capability. Pure function — the only side effect is the chosen
 * number. All inputs validated, result clamped to `[minWorkers, maxWorkers]`.
 */
export function computeWorkerCount(inputs: WorkerCountInputs): WorkerCountResult {
  const fileSizeMB = Math.max(0, inputs.fileSizeMB);
  const cores = Math.max(1, Math.floor(inputs.cores));
  // `navigator.deviceMemory` is capped at 8 GB by browsers as a
  // fingerprinting-mitigation measure. When cores indicates a Pro/Max-tier
  // machine (10+) we know in practice it ships with ≥16 GB, so we lift
  // the floor accordingly. Without this, the memory budget computed
  // below pins us to 2 workers on huge files even on 32 GB desktops.
  const reportedMemoryGB = Math.max(1, inputs.deviceMemoryGB);
  const deviceMemoryGB = cores >= 10
    ? Math.max(reportedMemoryGB, 16)
    : reportedMemoryGB;
  const totalJobs = Math.max(0, Math.floor(inputs.totalJobs));
  const minWorkers = Math.max(1, Math.floor(inputs.minWorkers ?? 1));
  const maxWorkers = Math.max(minWorkers, Math.floor(inputs.maxWorkers ?? 8));

  if (totalJobs === 0) {
    // No jobs → no workers. Spawning even one worker pays for a
    // ~250ms WASM compile that has nothing to do; the docstring's
    // non-zero guarantee is scoped to "when there are jobs to do."
    return { count: 0, reason: 'jobs' };
  }

  // Cores-based ceiling (preserves the previous tier behaviour, but expressed
  // as upper bounds rather than exact picks).
  let coresCap: number;
  // Small files load in a few seconds (not a sustained grind) and cost trivial
  // memory, so neither the thermal nor the bandwidth/RAM concerns the per-core
  // caps below guard against bind. A small but geometry-heavy model is
  // COMPUTE-bound (boolean-clipped steel — 170_KM is 20 MB / ~5000 booleans —
  // or dense breps), which scales with cores; the 3–4-worker cap left most of
  // an active-cooled (10+ core) machine idle. The measured bandwidth ceiling
  // was a >512 MB georef result (#1159) — the opposite regime. Give small files
  // near-full parallelism; the memoryCap below still gates if RAM is tight, and
  // `?geomWorkers=N` still overrides per-host.
  //
  // Lower bound (MIN_PARALLEL_MB): the caller spawns workers from a file-size
  // PROXY (`fileSizeMB × 100`) before the pre-pass reports real job counts, so
  // the totalJobs ceiling below can't yet protect a *light* small model. Gating
  // the bump to ≥8 MB keeps tiny/simple models (which load in a couple seconds
  // on a few workers) off the fast path — so we don't pay extra WASM-init/heap
  // for idle workers on a model with little parallel work — while the 8–64 MB
  // band, where there's enough geometry to amortize the workers, still scales.
  // (#1258 review P2.)
  //
  // Narrowed from 64 to 24 MB after a 10-core browser worker-count sweep: the
  // original 8-64 MB band OVER-PROVISIONED decode- and heavy-tail-bound models in
  // the 24-64 MB range. Each worker is a separate WASM instance that re-decodes
  // the file into its own heap and rebuilds the entity index, so cores-2 = 8
  // workers ran 20-30% SLOWER than 4 at ~5x the peak memory (e.g. 882 MB vs
  // 161 MB on a 54 MB model; a 34 MB heavy-tail model went 7.2s -> 5.7s at 4).
  // Genuinely small compute-bound steel (170_KM: 20 MB / ~26k boolean jobs) still
  // measurably benefits from cores-2 (17.0s vs 22.9s at 4 workers), so the fast
  // path is kept for <= 24 MB where the per-worker re-decode/memory cost is low.
  // Above 24 MB falls through to the per-core bandwidth cap below (4 on 10-core).
  const SMALL_FILE_MB = 24;
  const MIN_PARALLEL_MB = 8;
  if (fileSizeMB >= MIN_PARALLEL_MB && fileSizeMB <= SMALL_FILE_MB && cores >= 10) {
    coresCap = Math.min(maxWorkers, cores - 2);
  } else if (cores >= 16 && deviceMemoryGB >= 16) {
    coresCap = inputs.outOfCore
      ? Math.min(maxWorkers, Math.max(6, Math.floor(cores / 2)))
      : (fileSizeMB > 512 ? 4 : Math.min(maxWorkers, Math.floor(cores / 2)));
  } else if (cores >= 12 && deviceMemoryGB >= 8) {
    coresCap = inputs.outOfCore ? Math.min(maxWorkers, 6) : (fileSizeMB > 512 ? 4 : 5);
  } else if (cores >= 10 && deviceMemoryGB >= 8) {
    coresCap = inputs.outOfCore ? Math.min(maxWorkers, 6) : (fileSizeMB > 512 ? 3 : 4);
  } else if (cores >= 8 && deviceMemoryGB >= 8) {
    // Fanless laptops (MBA M-series, 8 cores) throttle hard at 4+ whole-file
    // workers; in out-of-core mode each worker holds a bounded ~64–96 MiB sparse
    // arena so `cores - 2` (6) workers fit in 8 GB while leaving 2 cores for
    // the parser worker and main-thread GPU upload.
    coresCap = inputs.outOfCore ? Math.min(maxWorkers, Math.min(6, Math.max(4, cores - 2))) : (fileSizeMB > 512 ? 2 : 3);
  } else {
    coresCap = Math.max(1, Math.min(2, Math.floor(cores / 2)));
  }

  // Memory budget. Reserve 25% of reported RAM (or 1 GB, whichever is larger)
  // for the OS, browser, GPU pool, and other tabs.
  const totalRAMmb = deviceMemoryGB * 1024;
  const reservedHeadroomMB = Math.max(1024, totalRAMmb * 0.25);
  const mainBudgetMB = inputs.outOfCore
    ? Math.max(256, fileSizeMB * 0.65)
    : fileSizeMB * 2.5;
  const defaultOocArenaMB = fileSizeMB >= 512 ? 96 : 192;
  const oocArenaMB = inputs.oocArenaBudgetMB !== undefined
    && Number.isFinite(inputs.oocArenaBudgetMB)
    && inputs.oocArenaBudgetMB > 0
    ? inputs.oocArenaBudgetMB
    : defaultOocArenaMB;
  // An out-of-core worker holds its arena, the largest shard-scan window its wasm heap took (a wasm heap never
  // shrinks), and its block cache over a block-compressed source.
  const perWorkerMB = inputs.outOfCore
    ? Math.max(96, oocArenaMB * 1.4) + OOC_WORKER_EXTRA_MB
    : Math.max(64, fileSizeMB * 1.5);
  const remaining = totalRAMmb - reservedHeadroomMB - mainBudgetMB;
  const memoryCap = remaining > 0
    ? Math.max(1, Math.floor(remaining / perWorkerMB))
    : 1;

  // Explicit host override (A/B tuning). Honour the requested count but never
  // above the memory budget / job count / hard cap — OOM is not a tuning
  // outcome, so memoryCap stays the safety bound even when overridden. The
  // `reason` reports which bound (if any) clipped the request, so a silently
  // reduced override is visible in the dispatch log.
  if (
    inputs.workerCountOverride != null &&
    Number.isFinite(inputs.workerCountOverride)
  ) {
    let count = Math.max(1, Math.floor(inputs.workerCountOverride));
    let reason: WorkerCountResult['reason'] = 'cores'; // honouring the override
    if (memoryCap < count) {
      count = memoryCap;
      reason = 'memory';
    }
    if (totalJobs < count) {
      count = totalJobs;
      reason = 'jobs';
    }
    if (maxWorkers < count) {
      count = maxWorkers;
      reason = 'max';
    }
    if (minWorkers > count) {
      // Mirror the heuristic path's floor: never return below minWorkers, and
      // report it as the binding constraint (consistent `reason` in the log).
      count = minWorkers;
      reason = 'min';
    }
    return { count, reason };
  }

  // Final pick: tightest of the three ceilings, then clamp.
  const candidates: Array<{ value: number; reason: WorkerCountResult['reason'] }> = [
    { value: coresCap, reason: 'cores' },
    { value: memoryCap, reason: 'memory' },
    { value: totalJobs, reason: 'jobs' },
    { value: maxWorkers, reason: 'max' },
  ];

  let pick = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    if (candidates[i].value < pick.value) pick = candidates[i];
  }

  if (pick.value < minWorkers) {
    return { count: minWorkers, reason: 'min' };
  }
  return { count: pick.value, reason: pick.reason };
}

/**
 * Convenience wrapper that returns just the integer count.
 */
export function pickWorkerCount(inputs: WorkerCountInputs): number {
  return computeWorkerCount(inputs).count;
}

/**
 * The worker count a parallel load of `fileSizeMB` uses on this host: the
 * browser's cores and memory, and a file-size proxy for the job count (the
 * memory cap keeps an over-estimate harmless and still bounds an explicit
 * `workerCountOverride`, so the A/B knob cannot OOM the tab). Shared by the
 * load and by the warm pool's prewarm (#7036) so both plan the same count.
 * A zero count means the private copies do not fit. Stream on the main thread.
 */
export function planLoadWorkerCount(
  fileSizeMB: number,
  workerCountOverride?: number,
  outOfCore?: boolean,
  oocArenaBudgetMB?: number,
): WorkerCountResult & { cores: number } {
  const nav = typeof navigator !== 'undefined' ? navigator as Navigator & { deviceMemory?: number } : undefined;
  const cores = nav?.hardwareConcurrency ?? 2;
  // A non-isolated page may expose a SAB constructor yet refuse to post one.
  const copy = !canShareGeometrySource();
  const result = computeWorkerCount({
    fileSizeMB,
    cores,
    deviceMemoryGB: nav?.deviceMemory ?? 8,
    totalJobs: Math.max(1, Math.ceil(fileSizeMB * 100)),
    workerCountOverride,
    outOfCore: !copy && outOfCore,
    oocArenaBudgetMB,
  });
  if (copy) {
    // Include the main snapshot, a separate pre-pass, and one JS source
    // clone per worker in addition to the WASM heaps. Never infer extra
    // memory from core count here, even for a workerCountOverride.
    const ram = (nav?.deviceMemory ?? 4) * 1024;
    const size = Math.max(0, fileSizeMB);
    const available = ram - Math.max(1024, ram * 0.25) - size * 2.5;
    const instance = Math.max(64, size * 1.5) + size;
    const cap = Math.max(0, Math.floor(available / instance) - 1);
    if (cap < result.count) return { count: cap, reason: 'memory', cores };
  }
  return { ...result, cores };
}

/** Check before allocating a private snapshot. Shared loads have their own sparse/whole-file plan. */
export function hasWorkerMemory(byteLength: number): boolean {
  return canShareGeometrySource() || planLoadWorkerCount(byteLength / (1024 * 1024)).count > 0;
}

/** Some non-isolated contexts expose the constructor but forbid posting shared buffers. */
export function canShareGeometrySource(): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated !== false;
}

/** Check worker support. Pass the source length to also check the private-copy budget. */
export function canRunWorkerPool(byteLength?: number, factory?: GeometryWorkerOptions['workerFactory']): boolean {
  return (typeof factory === 'function' || typeof Worker !== 'undefined')
    && typeof navigator !== 'undefined'
    && (navigator.hardwareConcurrency ?? 1) > 1
    && (byteLength === undefined || hasWorkerMemory(byteLength));
}
