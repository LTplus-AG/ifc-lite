/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The point where `loadFile` commits to a load: a primary takes its session
 * and resets the scene, every load resets its per-load accounting, and a
 * primary gets its placeholder row. Moved out of `useIfcLoader.ts`
 * (module-size budget).
 */

import { clearDirectSnapshotOwner } from '../../components/viewer/sceneSnapshotOwnership.js';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import type { ProcessedModelRecord } from '@/lib/processed-model';
import { type ViewerState, useViewerStore } from '@/store';
import { instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { gpuParametricGeneration, gpuParametricModelGeneration, resetGpuParametricForPrimaryLoad } from '@/store/gpuParametricQueue';
import { memoryAccounting } from '../../lib/perf/memoryAccounting.js';
import { clearModelLoadedSnapshot } from '../../utils/loadTelemetry.js';
import { resetOutOfCoreArm } from '../../utils/outOfCoreConfig.js';
import { resetGlobalInstancingArm } from '../../utils/gpuInstancingConfig.js';
import type { installModelLoadCanceller } from '../modelLoadCanceller.js';
import type { ModelLoadOptions } from '../modelLoadOptions.js';
import type { LoadTarget } from '../useIfcLoader.js';
import { notifyPrimaryLoadReset } from './earlyScoutSlot.js';
import { clearLandXmlRefusalPrompts } from './landXmlRefusalPrompts.js';
import type { pendingPrimarySession } from './pendingPrimarySession.js';
import { captureReplacedScene, type ReplacedScene } from './primaryReplacement.js';
import { loadPhase } from '@/lib/file-opening-text';

/** The load's session state the initializer moves forward; the hook owns the bindings. */
export interface LoadSessionState {
  initialized: boolean;
  primaryCommitted: boolean;
  currentSession: number;
  replacedScene: ReplacedScene | undefined;
  shardGeneration: ReturnType<typeof instancedShardSupplyToken>;
  gpuParamGen: number;
  gpuParamModelGen: number;
}

export interface ModelInitializerContext {
  target: LoadTarget;
  modelId: string;
  fileName: string;
  file: File | undefined;
  fileSize: number;
  processedModel: ProcessedModelRecord | undefined;
  options: ModelLoadOptions | undefined;
  session: LoadSessionState;
  loadSessionRef: { current: number };
  sessionOwner: { value: number };
  primarySession: ReturnType<typeof pendingPrimarySession> | null;
  releaseCanceller: ReturnType<typeof installModelLoadCanceller>;
  resetViewerState: ViewerState['resetViewerState'];
  clearAllModels: ViewerState['clearAllModels'];
  setLoading: ViewerState['setLoading'];
  setError: ViewerState['setError'];
  setProgress: ViewerState['setProgress'];
  setGeometryStreamingActive: ViewerState['setGeometryStreamingActive'];
  setBoundedGeometryMode: ViewerState['setBoundedGeometryMode'];
  setGeometryProgress: ViewerState['setGeometryProgress'];
  setMetadataProgress: ViewerState['setMetadataProgress'];
  upsertModel: ViewerState['upsertModel'];
}

export function createModelInitializer(ctx: ModelInitializerContext) {
  const {
    target, modelId, fileName, file, fileSize, processedModel, options, session, loadSessionRef, sessionOwner, primarySession, releaseCanceller,
    resetViewerState, clearAllModels, setLoading, setError, setProgress, setGeometryStreamingActive, setBoundedGeometryMode, setGeometryProgress,
    setMetadataProgress, upsertModel,
  } = ctx;
  const commitPrimarySession = () => {
    if (target.kind !== 'primary' || session.primaryCommitted) return;
    options?.beforePrimaryReset?.();
    releaseCanceller.commit(); session.currentSession = ++loadSessionRef.current; sessionOwner.value = session.currentSession; session.primaryCommitted = true;
    primarySession?.claimIds();
    clearDirectSnapshotOwner(); // release the old GPU scene only after admitting the replacement
  };
  const initializeModel = (mode?: 'unbounded' | 'snapshot') => {
    if (session.initialized) { if (mode !== 'snapshot') primarySession?.settle(true); return; }
    commitPrimarySession();
    session.initialized = true;
    // Reset all viewer state before loading new file — PRIMARY ONLY. A
    // federated add must never wipe model #1; it joins the existing map.
    if (target.kind === 'primary') {
      const st = useViewerStore.getState();
      session.replacedScene ??= captureReplacedScene(st.models); clearModelLoadedSnapshot(); resetGlobalInstancingArm(); // the plan's telemetry arm starts at the default
      getGlobalRenderer()?.getScene()?.setColdGeometryProvider(null);
      resetViewerState({ preserveLoading: true });
      clearAllModels(); resetOutOfCoreArm(); notifyPrimaryLoadReset(); // out-of-core telemetry + scout reset
      options?.onPrimaryReset?.();
      const prevScene = getGlobalRenderer()?.isReady() ? getGlobalRenderer()!.getScene() : null;
      if (prevScene) for (const idx of prevScene.getInstancedModelIndices()) prevScene.removeInstancedTemplatesForModel(idx);
      resetGpuParametricForPrimaryLoad(prevScene);
      if (useViewerStore.getState().layerStack.length > 0) useViewerStore.getState().clearLayerStack();
    }
    if (mode !== 'snapshot') primarySession?.settle(true); // a snapshot's adds wait until its ids are registered, or its load falls back
    session.shardGeneration = instancedShardSupplyToken(modelId); session.gpuParamGen = gpuParametricGeneration(); session.gpuParamModelGen = gpuParametricModelGeneration(modelId);

    // Reset memory accounting so per-load summaries don't accumulate across files.
    memoryAccounting.reset();
    memoryAccounting.recordPhase({ phase: 'load-start' });
    {
      const st = useViewerStore.getState();
      if (!st.loading) setLoading(true);
      if (st.loadingFileName !== fileName) st.setLoadingFileName(fileName); // #5849: the loading card's title
      if (st.error !== null) setError(null);
    }
    // #5175: a fresh load attempt (including the retry a refusal prompt
    // triggers) always supersedes whatever refusal prompted it.
    clearLandXmlRefusalPrompts();
    setProgress({ ...loadPhase('loadingFile'), percent: 0 });

    // Primary creates its placeholder; federation registers atomically at finalize
    // so existing active-model/UI slots and collapsed defaults remain untouched.
    if (target.kind === 'primary') {
      const st = useViewerStore.getState();
      if (st.geometryStreamingActive) setGeometryStreamingActive(false);
      if (st.boundedGeometryMode) setBoundedGeometryMode(false);
      if (st.geometryProgress !== null) setGeometryProgress(null);
      if (st.metadataProgress !== null) setMetadataProgress(null);

      upsertModel({
        id: modelId,
        name: fileName,
        ifcDataStore: null,
        geometryResult: null,
        visible: true,
        collapsed: false,
        schemaVersion: 'IFC4',
        loadedAt: Date.now(),
        fileSize,
        // Never expose the streaming File to whole-buffer subscribers, even during insertion.
        ...(mode === 'unbounded' ? { isUnboundedStreaming: true }
          : processedModel ? { processedModel } : options?.ifcxOverlays ? {} : { sourceFile: file }), // a composition's source is its whole stack, not the base file (#12217)
        sourceHandle: options?.sourceHandle,
        idOffset: 0,
        maxExpressId: 0,
        loadState: 'streaming-geometry',
        geometryLoadState: 'opening',
        metadataLoadState: 'idle',
        interactiveReady: false,
        cacheState: 'none',
        loadError: null,
      });
    }

  };
  return { commitPrimarySession, initializeModel };
}
