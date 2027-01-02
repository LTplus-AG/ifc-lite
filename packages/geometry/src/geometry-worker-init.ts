/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { compileSharedWasmModule, hasUnrewrittenViteAssets } from './wasm-shared-module.js';
import { misplacedViteWorkers } from './wasm-asset-error.js';
import { takeWarmGeometryWorker } from './warm-geometry-standby.js';
import { isCompactCellSize } from './compact-geometry.js';
import { compactGeometryLoaded } from './compact-mesh.js';
import type { ProcessParallelOptions } from './geometry-parallel-options.js';

/** Worker messages carry private bytes even if the supplied view used shared memory. */
export type WorkerWasm = Uint8Array<ArrayBuffer> | ArrayBuffer | WebAssembly.Module;

/** The geometry worker bundle, freshly instantiated for each load. */
export function spawnGeometryWorker(): Worker {
  const worker = new Worker(new URL('./geometry.worker.ts', import.meta.url), { type: 'module' });
  if (hasUnrewrittenViteAssets()) misplacedViteWorkers.add(worker);
  return worker;
}

/**
 * The per-load configuration every process worker receives before any stream
 * message: wasm init plus the load-time toggles. Shared by the initial pool and
 * by a worker replaced after a hung geometry call (#4884), which must be
 * configured identically or its meshes would differ from its siblings'.
 */
export function postGeometryWorkerInit(
  worker: Worker,
  options: ProcessParallelOptions | undefined,
  sharedWasmModule: WorkerWasm | null,
): void {
  // Instantiate WASM. When the host compiled the module once (`compileSharedWasmModule`), each
  // worker `initSync`s it (cheap); otherwise it falls back to compiling from
  // bytes. The worker's tail-promise serialiser guarantees this `init`
  // completes before any subsequent `stream-start`/`stream-chunk` runs.
  //
  // `wasmUrl` is forwarded only when the consumer explicitly provided one AND
  // no shared module is available — undefined leaves the worker on
  // wasm-bindgen's default `import.meta.url`-based resolution (Vite + webpack).
  const wasmUrlForWorker = options?.wasmUrls?.wasm;
  worker.postMessage(
    {
      type: 'init',
      ...(sharedWasmModule
        ? { wasmModule: sharedWasmModule }
        : wasmUrlForWorker
          ? { wasmUrl: wasmUrlForWorker }
          : {}),
    },
  );
  // Issue #540: forward the user's "Merge Multilayer Walls" toggle
  // BEFORE any stream-start so the worker's IfcAPI has the flag set
  // before its first parse call. The tail-promise serialiser inside
  // each worker preserves this order even though the messages are
  // posted back-to-back. We always send the message so the controller
  // path doesn't have to remember whether the host called it — the
  // default `false` is a cheap no-op.
  worker.postMessage({
    type: 'set-merge-layers',
    enabled: options?.mergeLayers === true,
  });
  // GPU-instancing partition toggle — default ON; the host sets false for federated
  // loads so a federated model's geometry stays flat (instancing is primary-only).
  worker.postMessage({
    type: 'set-instancing-enabled',
    enabled: options?.enableInstancing !== false,
  });
  // Always send `set-gpu-parametric` so a reused worker resets to `false` on default-off loads.
  const enableGpuParametric = options?.gpuParametric ?? Boolean(options?.gpuParametricClassMask);
  worker.postMessage({
    type: 'set-gpu-parametric',
    enabled: enableGpuParametric ? options?.gpuParametricClassMask ?? true : false,
  });
  // Compact GPU records (compact-geometry.ts): a fresh worker has the encoder off, so only a host that asks says so.
  if (options && isCompactCellSize(options.compactCellSize) && compactRecordsFor(options)) worker.postMessage({ type: 'set-compact-geometry', cellSize: options.compactCellSize });
  // Issue #924: forward the geometry-hash tolerance the same way — always
  // sent so the controller path stays uniform; null is a cheap no-op.
  worker.postMessage({
    type: 'set-compute-geometry-hashes',
    tolerance: options?.geometryHashTolerance ?? null,
  });
  // Issue #976: forward the tessellation-quality level the same way —
  // null keeps the Rust default (Medium / historical densities).
  worker.postMessage({
    type: 'set-tessellation-quality',
    level: options?.tessellationQuality ?? null,
  });
  // Issue #1286: forward the small-cut skip the same way — always sent so a
  // worker reused by a later export (which omits it) resets to false.
  worker.postMessage({
    type: 'set-skip-small-cuts',
    enabled: options?.skipSmallCuts === true,
    skipVoids: options?.skipVoids === true,
  });
}

const compactDecided = new WeakMap<object, boolean>();
let warnedCompactUnloaded = false;

/**
 * Whether this load's workers encode compact records: only when the main
 * thread can read what comes back (`loadCompactGeometry`). Decided once per
 * load (its options object), so a worker replaced or spawned later is
 * configured like the rest of its pool.
 */
function compactRecordsFor(options: ProcessParallelOptions): boolean {
  let on = compactDecided.get(options);
  if (on === undefined) {
    on = compactGeometryLoaded();
    compactDecided.set(options, on);
    if (!on && !warnedCompactUnloaded) {
      warnedCompactUnloaded = true;
      console.warn('[geometry] compactCellSize without loadCompactGeometry(): f32 meshes');
    }
  }
  return on;
}

/** Factory and binary overrides cannot reuse a standby initialized with a different engine. */
export function acquirePoolWorker(role: 'geometry' | 'prepass', options?: ProcessParallelOptions): Worker {
  if (options?.workerFactory) return options.workerFactory(role);
  if (!options?.workerWasm) {
    const warm = takeWarmGeometryWorker(role === 'prepass', options?.wasmUrls?.wasm);
    if (warm) return warm;
  }
  return spawnGeometryWorker();
}

export function poolWasm(options?: ProcessParallelOptions): Promise<WorkerWasm | null> {
  const binary = options?.workerWasm;
  if (binary === undefined) return compileSharedWasmModule(options?.wasmUrls?.wasm);
  return Promise.resolve(snapshotWorkerWasm(binary));
}

/** Own the exact supplied bytes across initialization and retries, including subarray inputs. */
export function snapshotWorkerWasm(binary: NonNullable<ProcessParallelOptions['workerWasm']>): WorkerWasm {
  if (ArrayBuffer.isView(binary)) {
    return new Uint8Array(binary.buffer, binary.byteOffset, binary.byteLength).slice();
  }
  // An iframe's ArrayBuffer has a different constructor. Only a compiled
  // module lacks a byteLength and can safely be reused as-is.
  return 'byteLength' in binary ? binary.slice(0) : binary;
}
