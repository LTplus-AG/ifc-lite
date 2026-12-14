/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Production wiring of the small-file fast path (fastPathRuntime.ts). Loaded
 * with a dynamic import at idle by bootstrap, so none of it is in the entry
 * chunk.
 */

import { compileSharedWasmModule, DEFAULT_GEOM_HASH_TOLERANCE } from '@ifc-lite/geometry';
import { hasWarmGeometryWorker, prewarmGeometryWorkers, releaseWarmGeometryWorkers } from '@ifc-lite/geometry/scout';
import { accountWorkerMessages } from '@ifc-lite/load-trace';
import { installEarlyGeometryScout } from '@/hooks/ingest/earlyGeometryScout';
import { hasSpareParserWorker, isSpareParserWorkerWarming, prepareSpareParser, releaseSpareParserWorker } from '@ifc-lite/parser/browser';
import { useViewerStore } from '@/store';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { getGpuTessellationAdmission } from '@/utils/gpuTessellationConfig';
import { getGeomWorkerOverride, resolveLoadTessellationTier } from '@/store/constants';
import { onPendingProcessedModelChange, processedModelRequested } from '@/lib/processed-model';
import { serverUploadsEnabled } from '@/lib/processing-server';
import { getPerfFlagDefinition, readPerfFlag } from '@/lib/perf/flags';
import { isFeatureEnabled, type FeatureId } from '@/lib/features';
import { mayWarmUp, scheduleWhenIdle } from '@/lib/warm-runtime-gate';
import { afterSceneSettled, isSceneSettled } from '@/lib/scene-settled';
import { registerPickStarter } from '@/hooks/ingest/pickStart';
import { setFastGeometryClaimer } from '@/hooks/ingest/fastPath';
import { createFastPathRuntime, type FastPathRuntime } from './fastPathRuntime';

/** Shipped samples (never the user's file) that compile the engine's hot paths. */
const WARM_SAMPLES = ['samples/hello-wall.ifc', 'samples/building-architecture.ifc'];
const INPUT_EVENTS = ['pointerdown', 'keydown', 'dragenter'] as const;

async function fetchWarmSamples(): Promise<Uint8Array[]> {
  const base = import.meta.env.BASE_URL ?? '/';
  const out: Uint8Array[] = [];
  for (const path of WARM_SAMPLES) {
    try {
      const response = await fetch(`${base}${path}`);
      if (response.ok) out.push(new Uint8Array(await response.arrayBuffer()));
    } catch { /* swallow-ok: missing warmup sample only means a colder first parse */ }
  }
  return out;
}

let runtime: FastPathRuntime | null = null;
let offPreRuntimeVisibility: (() => void) | null = null;

function armPreRuntimeStandbyRelease(): void {
  if (runtime || offPreRuntimeVisibility || typeof document === 'undefined') return;
  let timer: number | null = null;
  const onVisibility = () => {
    if (document.visibilityState !== 'visible') {
      if (timer === null) timer = window.setTimeout(() => { timer = null; releaseWarmGeometryWorkers(); }, 30_000);
    } else if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  offPreRuntimeVisibility = () => {
    document.removeEventListener('visibilitychange', onVisibility);
    if (timer !== null) { window.clearTimeout(timer); timer = null; }
    offPreRuntimeVisibility = null;
  };
}

/**
 * The switch: `?perf.fastPath=0` for a session, or the registry default
 * (`default: true` for `fastPath` in lib/perf/flags.ts) for everyone, a
 * one-line change. With it off nothing is prepared and every load meshes as before.
 */
export function fastPathSwitch(): unknown {
  // The global instance plan applies only past this tier (`GLOBAL_INSTANCING_MIN_BYTES`), so it keeps the fast path.
  return readPerfFlag('fastPath') ?? getPerfFlagDefinition('fastPath').default;
}

/** The features that each open a model in the browser (a federation setup has its own file picker). */
const MODEL_SOURCES = ['files.local', 'files.samples', 'files.sources', 'files.federation-setup'] as const satisfies readonly FeatureId[];

/**
 * Whether this page can open a model at all. A host can switch off every
 * picker; then the warm-up's sample fetch and spare workers would serve no
 * load. `?model=` still autoloads with the pickers off, so it counts.
 */
export function pageCanOpenModels(): boolean {
  return MODEL_SOURCES.some((id) => isFeatureEnabled(id)) || Boolean(new URLSearchParams(window.location.search).get('model'));
}

// The request may precede React mount, or wait for the WebGPU probe. The loader
// then owns its loading state and releases the warm-up when the attempt settles.
const isLoading = () => processedModelRequested() || !isSceneSettled(useViewerStore.getState());

/** Pre-spawn standby geometry workers as soon as the shared WASM compiles at boot. */
export function prewarmStandbyGeometryPool(count = 1): Promise<number> {
  if (!serverUploadsEnabled()) installEarlyGeometryScout();
  if (typeof Worker === 'undefined' || typeof document === 'undefined' || document.visibilityState !== 'visible') {
    return Promise.resolve(0);
  }
  if (isLoading() || serverUploadsEnabled() || !pageCanOpenModels() || !mayWarmUp(fastPathSwitch())) {
    return Promise.resolve(0);
  }
  if (fastPathSwitch() === 'parser') return Promise.resolve(0);
  armPreRuntimeStandbyRelease();
  return prewarmGeometryWorkers(count);
}

/** Start the fast-path runtime once (idempotent). Returns whether it runs. */
export function startFastPath(): boolean {
  if (!serverUploadsEnabled()) installEarlyGeometryScout();
  if (runtime) return true;
  if (typeof Worker === 'undefined' || typeof document === 'undefined') return false;
  if (document.visibilityState !== 'visible') releaseWarmGeometryWorkers();
  offPreRuntimeVisibility?.();
  runtime = createFastPathRuntime({
    // A server-backed build meshes on the server; nothing to prepare here.
    allowed: () => !serverUploadsEnabled() && pageCanOpenModels() && mayWarmUp(fastPathSwitch()),
    // Measurement only: `?perf.fastPath=parser` or `=geometry` prepares one spare alone.
    parts: { parser: fastPathSwitch() !== 'geometry', geometry: fastPathSwitch() !== 'parser' },
    whenIdle: scheduleWhenIdle,
    isLoading,
    subscribeLoading: (listener) => {
      let previous = isLoading();
      let cancelSettle: (() => void) | null = null;
      const emit = (loading: boolean) => {
        if (loading === previous) return;
        previous = loading;
        listener(loading);
      };
      const onChange = () => {
        const busy = isLoading();
        if (busy) {
          cancelSettle?.(); cancelSettle = null;
          emit(true);
          if (!processedModelRequested() && !useViewerStore.getState().loading) {
            cancelSettle = afterSceneSettled(() => { cancelSettle = null; if (!isLoading()) emit(false); });
          }
        } else {
          cancelSettle?.(); cancelSettle = null;
          emit(false);
        }
      };
      const offStore = useViewerStore.subscribe((state, previousState) => {
        if (state.loading !== previousState.loading || state.geometryStreamingActive !== previousState.geometryStreamingActive) onChange();
      });
      const offPending = onPendingProcessedModelChange(onChange);
      onChange();
      return () => { cancelSettle?.(); offStore(); offPending(); };
    },
    isHidden: () => document.visibilityState !== 'visible',
    onVisibilityChange: (listener) => {
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    },
    onInput: (listener) => {
      for (const type of INPUT_EVENTS) window.addEventListener(type, listener, { capture: true, passive: true });
      return () => { for (const type of INPUT_EVENTS) window.removeEventListener(type, listener, { capture: true }); };
    },
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
    compileModule: () => compileSharedWasmModule(),
    warmSamples: fetchWarmSamples,
    // #6957: count this worker's messages like the pooled geometry workers (identity unless traced).
    spawnGeometryWorker: () => accountWorkerMessages(
      new Worker(new URL('../../workers/fast-geometry.worker.ts', import.meta.url), { type: 'module' }), 'geometry'),
    standbyPool: {
      prepare: () => prewarmGeometryWorkers(4).then(() => undefined),
      has: hasWarmGeometryWorker,
      release: releaseWarmGeometryWorkers,
    },
    parser: { prepare: prepareSpareParser, has: hasSpareParserWorker, warming: isSpareParserWorkerWarming, release: releaseSpareParserWorker },
    settingsAtPick: (file) => {
      const { mergeLayers, geometryMode } = useViewerStore.getState();
      const gpuParametricClassMask = getGlobalRenderer()?.isGpuTessellationEnabled() === false ? false : getGpuTessellationAdmission();
      return {
        mergeLayers,
        enableInstancing: true,
        tessellationQuality: resolveLoadTessellationTier(file.size / (1024 * 1024), geometryMode) ?? null,
        skipSmallCuts: geometryMode === 'fast',
        skipVoids: false,
        geometryHashTolerance: DEFAULT_GEOM_HASH_TOLERANCE,
        gpuParametric: Boolean(gpuParametricClassMask),
        ...(gpuParametricClassMask ? { gpuParametricClassMask } : {}),
      };
    },
    workerCountOverride: getGeomWorkerOverride,
    registerPickStarter,
    setClaimer: setFastGeometryClaimer,
    log: (message) => console.log(message),
  });
  return runtime !== null;
}
