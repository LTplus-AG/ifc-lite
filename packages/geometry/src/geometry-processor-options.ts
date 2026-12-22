// SPDX-License-Identifier: MPL-2.0
import type { ProcessParallelOptions } from './geometry-parallel.js';
import type { DynamicBatchConfig } from './geometry-processor-events.js';
import type { GeometryWorkerOptions } from './geometry-worker-options.js';
import type { StallPhaseHandle } from './stall-phase.js';
import type { TessellationQuality } from './types.js';

export interface GeometryProcessorOptions extends GeometryWorkerOptions {
  preferNative?: boolean; // Default: true in Tauri
  /**
   * When true, the underlying IFC-Lite WASM API merges Revit-style
   * multilayer walls — `IfcBuildingElementPart` meshes whose parent
   * wall is sliceable are suppressed. Default `false` keeps the
   * existing per-layer rendering behaviour. See issue #540.
   */
  mergeLayers?: boolean;
  /**
   * GPU-instancing partition toggle (default true). Set false for FEDERATED loads:
   * the renderer's instanced path is primary-model only, so a federated model must
   * keep all geometry on the flat path or its opaque repeated occurrences are dropped.
   */
  enableInstancing?: boolean;
  /** Emit IFGP descriptors. With no class mask, true opts in to all classes. */
  gpuParametric?: boolean;
  /** IFGP kind bits. A nonzero mask opts in unless gpuParametric is false. */
  gpuParametricClassMask?: number;
  /**
   * Tessellation detail level for curved geometry (issue #976):
   * `'lowest' | 'low' | 'medium' | 'high' | 'highest'`. Unset/`'medium'`
   * reproduces the engine's historical densities byte-for-byte. Lower
   * levels trade curved-surface smoothness for throughput; higher levels
   * reduce faceting on pipes / cylinders / NURBS at a proportional
   * triangle-count cost. Applies to the WASM paths (main-thread, streaming
   * and worker-pool); the native desktop path does not consume it yet.
   */
  tessellationQuality?: TessellationQuality;
  /**
   * Tier-independent small-cut skip (issue #1286). When true, the WASM mesh pass
   * drops `IfcBooleanResult` differences whose cutter is tiny relative to its
   * host (steel copes/notches, minor detail recesses) WITHOUT lowering the
   * tessellation tier — so curves keep full density while the dominant
   * boolean-heavy load cost is skipped. Default false ⇒ every cut runs
   * (byte-identical to before). The viewer enables it for the on-screen load;
   * exporters/drawings leave it off so their geometry stays full fidelity.
   */
  skipSmallCuts?: boolean;
  /** Skip IfcRelVoidsElement cuts for gross hosts; preserve authored booleans and fillings.
   * Default false. Requires WASM; use preferNative: false in a Tauri host. */
  skipVoids?: boolean;
  /**
   * Skip eager main-thread WASM `init()` inside `processParallel` and the
   * parallel arm of `processAdaptive`. Defaults to true when `workerWasm`
   * is supplied and false otherwise. When deferred, call `init()` before
   * using `getApi()` or other main-thread bridge methods.
   */
  deferMainThreadInit?: boolean;
}

export type ProcessAdaptiveOptions = {
  sizeThreshold?: number;
  batchSize?: number | DynamicBatchConfig;
  entityIndex?: ReadonlyMap<number, unknown>;
  /** Shared RTC offset from first federated model (IFC Z-up coords).
   *  Overrides per-model RTC detection for federation alignment. */
  sharedRtcOffset?: { x: number; y: number; z: number };
  /** Reuse a SAB already populated by the caller (parser worker, etc.). */
  existingSab?: SharedArrayBuffer;
  /** Fresh per-load prepass fingerprint cell; optional optimization only. */
  sourceFingerprint?: SharedArrayBuffer;
  /**
   * Callback fired when the streaming pre-pass exports its entity
   * index. Enables a peer worker (e.g. parser) to skip its own scan.
   * Only fires on the parallel-streaming path.
   */
  onEntityIndex?: ProcessParallelOptions['onEntityIndex'];
  /** Optional `File` backing for zero-whole-file-SAB out-of-core streaming (>= 200 MiB). */
  file?: File;
  /** Fires once file-backed shard scans finish assembling the shared compressed source. */
  onBlockedSource?: ProcessParallelOptions['onBlockedSource'];
  /** Explicit wasm asset URL forwarded to the worker pool.
   * See `processParallel(...).wasmUrls` for rationale. */
  wasmUrls?: { wasm?: string };
  /**
   * Explicit geometry-worker count for A/B tuning (viewer `?geomWorkers=N`).
   * Forwarded to the parallel path; clamped to the memory budget there.
   * Geometry output is unaffected by the count.
   */
  workerCountOverride?: number;
  /** Stops worker processing or closes the fallback stream between batches. */
  signal?: AbortSignal;
  /** Opt in to hung-call recovery on the parallel path (#4884). */
  hungJobTimeoutMs?: number;
  /** See `ProcessParallelOptions.stallPhaseHandle` (#4902); parallel path only. */
  stallPhaseHandle?: StallPhaseHandle;
  trace?: ProcessParallelOptions['trace']; // parallel spans (#6956) and adaptive route markers
};

