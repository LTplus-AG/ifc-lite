// SPDX-License-Identifier: MPL-2.0

/** Portable pool configuration for GeometryProcessor.processParallel and the parallel arm of processAdaptive. */
export interface GeometryWorkerOptions {
  /**
   * Return a fresh dedicated worker running the matching @ifc-lite/geometry/worker
   * bundle. The pool owns and terminates it. Called for each role and replacement.
   * Omit to use the bundled module worker.
   */
  workerFactory?: (role: 'geometry' | 'prepass') => Worker;
  /**
   * Supply the matching @ifc-lite/wasm core binary or compiled module to every
   * worker. Takes precedence over wasmUrls.wasm and defers main-thread init by
   * default. A streaming fallback can initialize the main engine from the
   * same binary offline. Bytes are cloned, so the caller retains ownership.
   */
  workerWasm?: Uint8Array | ArrayBuffer | WebAssembly.Module;
}
