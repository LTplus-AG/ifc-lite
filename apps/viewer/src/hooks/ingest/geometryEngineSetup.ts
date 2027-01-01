/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `loadFile`'s geometry engine for one load: the processor configured from
 * the load-time snapshot (the same inputs as the cache key), its handle, the
 * engine init and the parser worker code fetched beside it. Moved out of
 * `useIfcLoader.ts` (module-size budget); behaviour is unchanged.
 */

import { GeometryProcessor, canRunWorkerPool, prewarmSharedWasmModule, type TessellationQuality } from '@ifc-lite/geometry';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { getGpuTessellationAdmission } from '../../utils/gpuTessellationConfig.js';
import { configureOutOfCore } from '../../utils/outOfCoreConfig.js';
import { configureGlobalInstancing } from '../../utils/gpuInstancingConfig.js';
import { ADAPTIVE_SYNC_THRESHOLD_BYTES, type GeometryKernelLoad } from './geometryEventSource.js';
import { createGeometryProcessorDisposer, type GeometryProcessorDisposer } from './geometryHandleDisposal.js';

export interface GeometryEngineContext {
  targetKind: 'primary' | 'federated';
  fileSizeMB: number;
  /** Bytes this load holds privately; the worker pool is charged for them. */
  loadedBufferByteLength: number;
  trace: LoadTrace;
  isStale(): boolean;
  isCurrent(): boolean;
  geometryKernel: GeometryKernelLoad;
  streamingFileOoc: boolean;
  loadTessellationTier: TessellationQuality | undefined;
  skipSmallCutsAtLoad: boolean;
  mergeLayersAtLoad: boolean;
  compactSizeForLoad(): Promise<number | undefined>;
  /** Receives the processor's handle as soon as it is armed, before init. */
  onDisposer(handle: GeometryProcessorDisposer): void;
  setStage(stage: 'engine-init' | 'parse'): void;
}

/** `null` when the load went stale during engine init. */
export async function setUpGeometryEngine(ctx: GeometryEngineContext) {
  const {
    targetKind, loadedBufferByteLength, trace, isStale, isCurrent, geometryKernel, streamingFileOoc, loadTessellationTier, skipSmallCutsAtLoad, mergeLayersAtLoad,
    compactSizeForLoad, onDisposer, setStage,
  } = ctx;
  // Initialize geometry processor first (WASM init is fast if already loaded)
  // Reuses the merge-layers snapshot taken above for the cache key so the
  // key and the WASM tessellation always agree (issues #540, #1107).
  let globalPlanArmed = false; // the pool armed the global instance plan for this load (exact kernel)
  const processorOptions = {
    // Auto-low vertex density for heavy models (or `?geomTier=` override);
    // `undefined` keeps the engine default (medium, full-density curves).
    // Must match the tier folded into `cacheKey` above so the cached bytes
    // and the live tessellation agree (issues #540, #1107).
    tessellationQuality: loadTessellationTier,
    // Skip tiny detail boolean cuts in `fast` mode for quick first paint
    // (#1286); `exact` mode keeps every cut. Must match the flag folded into
    // `cacheKey` above so cached bytes and live tessellation agree (#540, #1107).
    skipSmallCuts: skipSmallCutsAtLoad,
    preferNative: false,
    // The viewer already reports slow loads. This host hint is internal.
    reportsGeometryRoute: true,
    // Issue #540: snapshot at load time so the WASM bridge applies
    // the flag before the first parseMeshes* call.
    mergeLayers: mergeLayersAtLoad,
    // GPU instancing (#1912 step 2): enabled for every load, primary and
    // federated. It used to be primary-only — the scene's instanced
    // templates were untagged, so a federated model's opaque repeated
    // occurrences would land in shards the federated path never consumed
    // and silently dropped. `addInstancedShard` now takes an owning
    // `modelIndex` (#2172) and the federated finalize branch below
    // forwards its collected shards with that model's index + its
    // express-id offset, so the shards this produces have somewhere to
    // go.
    enableInstancing: true, deferMainThreadInit: true,
    gpuParametricClassMask: getGlobalRenderer()?.isGpuTessellationEnabled() === false ? undefined : getGpuTessellationAdmission() || undefined,
  };
  const geometryProcessor = new GeometryProcessor(processorOptions);
  configureGlobalInstancing(geometryProcessor, { recordArm: targetKind === 'primary', onDecision: (ran) => { globalPlanArmed = ran; } }); // the plan's flag incl. its PostHog ramp, for this load's pool only
  // Armed BEFORE init() so an engine-init failure still frees whatever the
  // partially-initialised bridge allocated (dispose() is a no-op when it
  // allocated nothing).
  const geometryHandle = createGeometryProcessorDisposer(() => geometryProcessor.dispose()); onDisposer(geometryHandle); configureOutOfCore(geometryProcessor, { primary: targetKind === 'primary', isCurrent }); // out-of-core, for this load's pool only
  if (streamingFileOoc) { geometryProcessor.outOfCore = true; geometryProcessor.globalInstancing = false; } // a streamed load read no whole file: keep the arm it streamed under
  setStage('engine-init');
  // Match processAdaptive: an IFCZIP archive and its unwrapped STEP can cross the threshold in either direction.
  const willUseWorkerPool = geometryKernel.kind === 'exact' && loadedBufferByteLength >= ADAPTIVE_SYNC_THRESHOLD_BYTES
    && canRunWorkerPool(loadedBufferByteLength);
  // Fetch load-only parser code beside the engine. A failed chunk load
  // still leaves the main-thread parser available for this request.
  const [, , parserBrowser] = await trace.span('engine.init', () => Promise.all([
    willUseWorkerPool ? (void prewarmSharedWasmModule(), Promise.resolve()) : geometryProcessor.init(),
    compactSizeForLoad().then((size) => { geometryProcessor.compactCellSize = size; }),
    import('@ifc-lite/parser/browser').catch((error: unknown) => {
      console.warn('[useIfc] Parser worker code unavailable:', error);
      return null;
    }),
  ]));
  if (isStale()) return null;
  setStage('parse');
  // #924: RTC-invariant per-entity geometry fingerprints for model-compare.
  geometryProcessor.enableGeometryHashes();
  return { geometryProcessor, geometryHandle, parserBrowser, willUseWorkerPool, globalPlanArmed: () => globalPlanArmed };
}
