/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hook for loading and processing IFC files (single-model path)
 * Handles format detection, WASM geometry streaming, IFC parsing,
 * cache management, and server-side parsing delegation
 *
 */
import { gpuOnlyRequested, installGpuOnlyResidency } from '@/lib/geometry-backing/gpu-only-mode';
import { useCallback, useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useViewerStore } from '@/store';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { gpuParametricGeneration, gpuParametricModelGeneration } from '@/store/gpuParametricQueue';
import { createModelLoadActivity, installModelLoadCanceller, settleOwnedLoadUi } from './modelLoadCanceller.js';
import type { ModelLoadOptions } from './modelLoadOptions.js';
import { assertWorkflowOwner } from '@/lib/flow/run-session';
import { modelAppearanceAssets } from '../lib/appearance/model-assets.js';
import { createModelLoadCompletion } from './ingest/modelLoadCompletion.js';
import { finalizeInIdOrder, pendingPrimarySession, waitForPrimaryInitialization } from './ingest/pendingPrimarySession.js';
import { beginGeometryKernel, runPickStart } from './ingest/geometryEventSource.js';
import { beginEarlyGeometryScout } from './ingest/earlyScoutSlot.js';
import { createStreamingFileOocSession, type StreamingFileOocSession } from './ingest/streamingFileOoc.js';
import { loadTracer } from '../lib/perf/loadTrace.js';
import type { TessellationQuality, GeometryDiagnostics, SkippedHungElements } from '@ifc-lite/geometry';
import { publishLoadTrace } from '../lib/perf/activeLoadTrace.js';
import type { FiledProcessedModelRequest } from '../lib/processed-model.js';
import { serverUploadsEnabled } from '../lib/processing-server.js';
import { createModelFinalizer, type LiveLoadFacts } from './ingest/modelFinalize.js';
import { type FirstPaintMarks, type StreamFacts } from './ingest/geometryStreamState.js';
import { createResourceRetry } from './ingest/geometryStreamLoop.js';
import { createServerLoadCompletion, type LoadSourceIdentity } from './ingest/serverLoadComplete.js';
import { createModelInitializer, type LoadSessionState } from './ingest/modelInitialize.js';
import { loadLocalSource, settleLoadFailure, type LoadBindings, type LoadFormat, type LoadStage } from './ingest/localSourceLoad.js';
import { useIfcCache } from './useIfcCache.js';
import { useIfcServer } from './useIfcServer.js';
import { handleServerLoadAttempt } from './ingest/serverLoadAttempt.js';
import { normalizedProcessedModel, type ModelLoadSource } from './ingest/processedModel.js';
import { runProcessedModelLoad } from './ingest/processedModelLoad.js';
import { claimDrawnIds } from './ingest/drawnIdClaim.js';

import { isLandXmlFileName } from './ingest/landXmlSniff.js';
import { drapeIfGeoRaster } from './ingest/drapeIfGeoRaster.js';
import { createLocalIfcLoadAdmission } from './ingest/confirmLocalIfcAdmission.js';
import type { GeometryProcessorDisposer } from './ingest/geometryHandleDisposal.js';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { failedPlaceholderDiscard, loadFailureReporter, settleKernelRefusal } from './ingest/loadFailureReport.js';
import { revalidateServedCache, type ServedCacheHit } from './ingest/cacheRevalidation.js';
import { visibilityWitness } from '../utils/visibilityWitness.js';
import { classifyLoadError } from '../lib/load-errors.js';
import { formatLoadError } from '../lib/load-error-message.js';
import { beginResumableLoad, noteStaleDeploymentLoadFailure } from '@/lib/reload-resume'; import { planReplacedSceneRestore } from './ingest/primaryReplacement.js';
import { surfaceStaleDeployment } from '../lib/stale-deployment.js';
import { localStreamingMode } from './ingest/unboundedEligibility.js';
import { hasUnboundedStreamingModel, UNBOUNDED_FEDERATION_REFUSAL_MESSAGE } from '../store/unboundedStreaming.js';

function hydrateMutations(): void {
  void ensureMutationAuthoringRuntime().catch((error: unknown) => console.warn('[useIfcLoader] mutation runtime:', error));
}
// Fast mode can skip small boolean cuts and lower tessellation (#1286).
// Measurements and exports use that mesh too. Reload in exact mode for
// full fidelity. Both flags belong in the cache key.

/**
 * A primary replaces the scene after admission. A federated addition uses its
 * allocated model ID and shared RTC. Ordinary loads share finalizeModel for
 * georeferencing and saved edits. Local streaming requires an exclusive scene.
 */
export type LoadTarget =
  | { kind: 'primary'; modelId?: string }
  | {
      kind: 'federated';
      modelId: string;
      name?: string;
      visible?: boolean;
      collapsed?: boolean;
      loadedAt?: number;
      /** Shared RTC offset from the earliest existing model (IFC Z-up). */
      sharedRtcOffset?: { x: number; y: number; z: number };
    };

/**
 * Hook providing file loading operations for single-model path
 * Includes binary cache support for fast subsequent loads
 */
export function useIfcLoader() {
  // Guard against stale async writes when user loads a new file before previous completes.
  // Committed model sessions and pending admission attempts have separate ownership.
  const loadSessionRef = useRef(0);
  const admissionSessionRef = useRef(0);
  const pendingPrimarySessionRef = useRef<ReturnType<typeof pendingPrimarySession> | null>(null);

  const {
    setLoading,
    setGeometryStreamingActive,
    setError,
    setProgress,
    setGeometryProgress,
    setMetadataProgress,
    setIfcDataStore,
    setGeometryResult,
    setBoundedGeometryMode,
    appendGeometryBatch,
    updateMeshColors,
    updateCoordinateInfo,
    upsertModel,
    updateModel,
    registerModelOffset,
  } = useViewerStore(useShallow((s) => ({
    setLoading: s.setLoading,
    setGeometryStreamingActive: s.setGeometryStreamingActive,
    setError: s.setError,
    setProgress: s.setProgress,
    setGeometryProgress: s.setGeometryProgress,
    setMetadataProgress: s.setMetadataProgress,
    setIfcDataStore: s.setIfcDataStore,
    setGeometryResult: s.setGeometryResult,
    setBoundedGeometryMode: s.setBoundedGeometryMode,
    appendGeometryBatch: s.appendGeometryBatch,
    updateMeshColors: s.updateMeshColors,
    updateCoordinateInfo: s.updateCoordinateInfo,
    upsertModel: s.upsertModel,
    updateModel: s.updateModel,
    registerModelOffset: s.registerModelOffset,
  })));

  // Cache operations from extracted hook
  const { loadFromCache, loadFederatedFromCache, saveToCache } = useIfcCache();

  // Server operations from extracted hook
  const { loadFromServer } = useIfcServer();

  // Break the dependency cycle between the file loader and cache revalidation.
  const loadFileRef = useRef<((file: File, target?: LoadTarget, options?: ModelLoadOptions) => Promise<void>) | null>(null);

  // Background revalidation of a SERVED cache hit (#4269): `ingest/cacheRevalidation.ts`.
  const revalidateServedCacheHit = useCallback((hit: ServedCacheHit) => revalidateServedCache(hit, {
    reload: (file, target) => loadFileRef.current?.(file, target),
  }), []);

  const loadModel = useCallback(async (
    source: ModelLoadSource,
    target: LoadTarget = { kind: 'primary' },
    options?: ModelLoadOptions,
  ): Promise<void> => {
    assertWorkflowOwner(options?.workflowOwner);
    const { file } = source;
    const fileName = source.file !== undefined ? source.file.name : source.name;
    const draping = file && drapeIfGeoRaster(file); if (draping) return draping; // #5942: imagery, never a model
    const geometryKernel = beginGeometryKernel(file, target, () => { if (file) void loadFileRef.current?.(file, target, options); }, { hasSourceBytes: file !== undefined, exact: options?.exactKernel }); if (geometryKernel.refused) return settleKernelRefusal(geometryKernel.refused, options?.onLoadError); // #7955 M2: out-of-scope retained requests stop before any work
    const { resetViewerState, clearAllModels } = useViewerStore.getState();
    // An unadmitted primary supersedes pending admissions, not the displayed model's hydration.
    const admissionSession = target.kind === 'primary' ? ++admissionSessionRef.current : admissionSessionRef.current;
    const primarySession = target.kind === 'primary' ? pendingPrimarySession(loadSessionRef.current, () => { if (isCurrent()) claimDrawnIds(modelId); }) : null;
    const joiningPrimary = primarySession ? null : pendingPrimarySessionRef.current;
    const sessionOwner = primarySession ?? joiningPrimary ?? { value: loadSessionRef.current };
    if (primarySession) pendingPrimarySessionRef.current = primarySession;
    let currentSession = sessionOwner.value;
    const modelId = target.modelId ?? crypto.randomUUID();
    const processedModel = source.processedModel && normalizedProcessedModel(source.processedModel); // one hash spelling for the record and the server
    let cancelled = false;
    const isCurrent = () => !cancelled && (target.kind === 'primary' && !primaryCommitted
      ? admissionSessionRef.current === admissionSession : loadSessionRef.current === sessionOwner.value);
    const isStale = () => !isCurrent();
    let abortGeometry: (() => void) | null = null; // set once the geometry pool starts
    let cancelOwnedStream: (() => void) | null = null;
    const metadataAbort = new AbortController();
    const activity = createModelLoadActivity(fileName);
    let modelCompletion: ReturnType<typeof createModelLoadCompletion> | undefined;
    let initialized = false, primaryCommitted = false;
    const releaseCanceller = installModelLoadCanceller(target.kind, () => {
      cancelled = true; primarySession?.settle(false);
      if (target.kind === 'primary' && primaryCommitted && loadSessionRef.current === currentSession) loadSessionRef.current += 1;
      metadataAbort.abort();
      abortGeometry?.();
    }, () => cancelOwnedStream, activity, () => initialized, target.kind === 'primary', options?.supersessionExempt); // #5849: federated cancellation preserves loaded models
    const settleLoadUi = (progress: Parameters<typeof settleOwnedLoadUi>[1] = null) => settleOwnedLoadUi(releaseCanceller, progress, modelId);

    const { retryOperation: retryThisLoad = () => { void loadModel(source, target, { ...options, replacedScene: undefined, supersessionExempt: undefined, freedBefore: undefined }); } } = options ?? {}; // a Retry records the scene open then, and is a load the user started
    const showLoadError = loadFailureReporter(file, activity, retryThisLoad, options?.onLoadError);
    const localAdmission = file && createLocalIfcLoadAdmission(file, { isCurrent, signal: metadataAbort.signal, onCancel: () => { activity.cancelled = true; if (initialized) updateModel(modelId, { loadState: 'error', loadError: 'declined' }); primarySession?.settle(false); settleLoadUi(); }, // a row begun before the prompt is discarded like a failed one
      onFailure: error => {
        const candidate = useViewerStore.getState().models.get(modelId);
        if (!initialized && candidate?.sourceFile === file && candidate.loadState === 'pending' && !candidate.geometryResult) updateModel(modelId, { sourceReadRefused: true });
        const message = formatLoadError(error, file.name, 'ifc_model_load');
        if (initialized) updateModel(modelId, { loadState: 'error', loadError: message });
        if (surfaceStaleDeployment(error) && !options?.ifcxOverlays) noteStaleDeploymentLoadFailure(file); // a composition is not resumed: it gets the card
        else showLoadError(message, classifyLoadError(error, 'ifc_model_load'));
        settleLoadUi();
      },
      finish: () => { primarySession?.settle(false); metadataAbort.abort(); releaseCanceller(); } });
    /** Nothing joins a streamed model, whose elements keep their own ids. An add refused late ends as a cancelled one does: its format takes back what it drew (#14656). */
    const refusedBesideStreamed = (): boolean => {
      if (target.kind !== 'federated' || !hasUnboundedStreamingModel(useViewerStore.getState().models)) return false;
      showLoadError(UNBOUNDED_FEDERATION_REFUSAL_MESSAGE, 'unbounded_federation_unsupported', null); settleLoadUi(); cancelled = true;
      return true;
    };
    if (refusedBesideStreamed()) return;
    setLoading(true);
    useViewerStore.getState().setLoadingFileName(fileName);
    setError(null);

    // Capture visibility before admission and the federated cold-tier drain.
    const wasHidden = visibilityWitness();
    const federatedHead = target.kind === 'federated' ? await localAdmission?.preflight() : undefined;
    if (federatedHead === null || isStale()) return;
    if (joiningPrimary && (!await waitForPrimaryInitialization(joiningPrimary.ready, metadataAbort.signal) || isStale())) { activity.cancelled = true; settleLoadUi(); return; }
    if (refusedBesideStreamed()) return;

    {
      const scene = target.kind === 'federated' ? getGlobalRenderer()?.getScene() : undefined;
      if (scene) {
        if (target.kind === 'federated') {
          await scene.drainColdTier().catch((err) =>
            console.warn('[useIfc] cold-tier drain before federated add failed:', err));
          if (isStale()) { releaseCanceller(); return; }
        }
        if (target.kind === 'federated') scene.setColdGeometryProvider(null);
      }
    }

    const totalStartTime = performance.now();
    const trace = loadTracer.startLoad(modelId, { journey: target.kind === 'federated' ? 'J4' : 'J1', modelKind: target.kind }, totalStartTime); // #6956
    publishLoadTrace(modelId, trace); // #6979: streaming upload, finalize, BVH and search spans land on this load
    const streamingMode = localStreamingMode({
      file, primary: target.kind === 'primary', exact: geometryKernel.kind === 'exact',
      merging: useViewerStore.getState().mergeLayers, overlays: !!options?.ifcxOverlays, allowOptional: !options?.disableOptionalStreaming,
    });
    const earlyScout = streamingMode !== 'off' ? null : beginEarlyGeometryScout(file, target.kind, geometryKernel.kind, options?.isResourceRetry === true);
    let firstAppendGeometryBatchMs: number | null = null, firstVisibleGeometryMs: number | null = null;

    // Records the tier the WASM tessellation path actually ran at, for the
    // resource-retry decision in the catch. Declared out here (not in the try)
    // so the catch can read it. Stays `null` until that path runs (a GLB /
    // point-cloud / server / cache load never sets it), so a lower IFC tier is
    // never pointlessly retried for a load it cannot help.
    let attemptedTessellationTier: TessellationQuality | null | undefined = null;
    // Geometry diagnostics from the stream's `complete` event, hoisted so the
    // `ifc_model_loaded` capture (ingest/wasmLoadTelemetry.ts) can attribute a triangle-count anomaly
    // to CSG fallbacks instead of guessing (#2388). `null` = no producer sent
    // any, which the capture reports as absent rather than as a zero.
    let loadDiagnostics: GeometryDiagnostics | null = null;
    let skippedHungElements: SkippedHungElements | undefined; // hung geometry calls (#4884)
    let omittedTypeRecords: number | undefined; // undecodable type records, unknown when absent (#8341)

    // #1903: a stable, file-name-free stage makes outer load failures attributable;
    // fetch TypeErrors otherwise share one context and have no useful stack.
    let loadStage: LoadStage = 'read-file';

    /**
     * Frees the geometry processor's WASM handle (#1959). Declared at function
     * scope so the outer `finally` reaches it from every exit — the cache,
     * server and error paths return before a processor exists, and it
     * stays unset for those (ingest/geometryEngineSetup.ts arms it).
     */
    let geometryHandle: GeometryProcessorDisposer | undefined;
    let appearanceLoad: ReturnType<typeof modelAppearanceAssets.begin> | undefined;

    // Resource-limit recovery, shared by BOTH failure paths (ingest/geometryStreamLoop.ts); true when a retry took over.
    const tryResourceRetry = createResourceRetry({ file, target, options, activity, setGeometryStreamingActive, attemptedTier: () => attemptedTessellationTier,
      loadStage: () => loadStage, replacedScene: () => replacedScene, geometryHandle: () => geometryHandle, retryLoad: () => loadFileRef.current });

    const settleResumable = file && !options?.ifcxOverlays ? beginResumableLoad(file) : undefined; const discardPhantom = failedPlaceholderDiscard(modelId); // a stack does not resume as its base alone; discard before this load's shards
    let replacedScene = options?.replacedScene, placeholderSourceFile = file; // what a failed primary reopens (ingest/primaryReplacement.ts) and the row sourceFile this load owns
    let oocSession: StreamingFileOocSession = createStreamingFileOocSession(false);
    try {
      const fileSize = processedModel?.bytes ?? file?.size ?? 0;
      if (target.kind === 'primary' && gpuOnlyRequested(fileSize)) {
        await installGpuOnlyResidency();
        if (isStale()) return;
      }
      const fileSizeMB = fileSize / (1024 * 1024);
      // LandXML finalizes before the full-buffer detector below; a processed model is IFC.
      let format: LoadFormat = processedModel ? 'ifc' : isLandXmlFileName(fileName) ? 'landxml' : 'unknown';
      let loadedBufferByteLength = fileSize;
      let modelSourceIdentity = ''; let finalizedSourceFile = file;
      let placementIdentity: Promise<string | undefined> = Promise.resolve(undefined); // #7022: one hash for publication/cache.
      let shardGeneration = instancedShardSupplyToken(modelId); let gpuParamGen = gpuParametricGeneration(); let gpuParamModelGen = gpuParametricModelGeneration(modelId);
      // Commits the load: session, scene reset, placeholder row (ingest/modelInitialize.ts).
      const session: LoadSessionState = {
        get initialized() { return initialized; }, set initialized(v) { initialized = v; },
        get primaryCommitted() { return primaryCommitted; }, set primaryCommitted(v) { primaryCommitted = v; },
        get currentSession() { return currentSession; }, set currentSession(v) { currentSession = v; },
        get replacedScene() { return replacedScene; }, set replacedScene(v) { replacedScene = v; },
        get shardGeneration() { return shardGeneration; }, set shardGeneration(v) { shardGeneration = v; },
        get gpuParamGen() { return gpuParamGen; }, set gpuParamGen(v) { gpuParamGen = v; },
        get gpuParamModelGen() { return gpuParamModelGen; }, set gpuParamModelGen(v) { gpuParamModelGen = v; },
      };
      const { commitPrimarySession, initializeModel } = createModelInitializer({ target, modelId, fileName, file, fileSize, processedModel, options, session, loadSessionRef,
        sessionOwner, primarySession, releaseCanceller, resetViewerState, clearAllModels, setLoading, setError, setProgress, setGeometryStreamingActive, setBoundedGeometryMode,
        setGeometryProgress, setMetadataProgress, upsertModel });

      const live: LiveLoadFacts = {
        get placementIdentity() { return placementIdentity; }, get modelSourceIdentity() { return modelSourceIdentity; },
        get loadedBufferByteLength() { return loadedBufferByteLength; }, get loadDiagnostics() { return loadDiagnostics; },
        get format() { return format; }, get omittedTypeRecords() { return omittedTypeRecords; },
        get shardGeneration() { return shardGeneration; }, get gpuParamGen() { return gpuParamGen; },
        get gpuParamModelGen() { return gpuParamModelGen; }, get modelCompletion() { return modelCompletion; },
      };
      // One finalizer owns publication and georeference alignment for every load (ingest/modelFinalize.ts).
      const finalizeModel = finalizeInIdOrder(createModelFinalizer({ modelId, fileName, target, get file() { return finalizedSourceFile; }, processedModel, options, trace, activity, isStale, isCurrent, refusedBesideStreamed, setProgress, registerModelOffset, updateModel, live }), primarySession, metadataAbort.signal);
      const isResourceRetryLoad = options?.isResourceRetry === true;
      const sourceIdentity: LoadSourceIdentity = {
        get modelSourceIdentity() { return modelSourceIdentity; }, set modelSourceIdentity(id) { modelSourceIdentity = id; },
        get placementIdentity() { return placementIdentity; }, set placementIdentity(id) { placementIdentity = id; },
      };
      // Ends every server load, upload or processed model (ingest/serverLoadComplete.ts).
      const completeServerLoad = createServerLoadCompletion({ file, modelId, target, processedModel, fileSizeMB, totalStartTime, wasHidden, isResourceRetryLoad, trace, isStale,
        metadataAbort, identity: sourceIdentity, format: () => format, oocSession: () => oocSession, updateModel, finalizeModel, settleLoadUi });
      if (processedModel) { // no source bytes here: nothing below (sniffing, local cache, WASM fallback) applies
        initializeModel(); loadStage = 'server-fetch';
        await runProcessedModelLoad({ federated: target.kind === 'federated' && { name: target.name ?? fileName, visible: target.visible, loadedAt: target.loadedAt },
          modelId, processedModel, isStale, load: sink => loadFromServer(processedModel, new ArrayBuffer(0), () => isStale(), metadataAbort.signal, modelId, undefined, sink),
          complete: completeServerLoad, showLoadError, settleLoadUi: () => settleLoadUi(), upsertModel, updateModel });
        return; // awaited above: the finally must not release this load while it runs
      }
      if (!file || !localAdmission) throw new Error('Local model loading requires a source file');
      let serverAttempted = false;
      const tryServer = async (source: Pick<ArrayBuffer, 'byteLength'>): Promise<boolean> => {
        if (isStale() || !localAdmission.allowsServer()) return false;
        earlyScout?.clearProvisionalIfActive(setGeometryResult);
        earlyScout?.supersede();
        serverAttempted = true;
        setLoading(true);
        useViewerStore.getState().setLoadingFileName(file.name);
        loadedBufferByteLength = source.byteLength;
        loadStage = 'server-fetch'; if (initialized) primarySession?.settle(true); // a withdrawn snapshot already reset the viewer
        return handleServerLoadAttempt(() => loadFromServer(file, source, () => isStale(), metadataAbort.signal, modelId, initialized ? undefined : initializeModel), isStale, completeServerLoad);
      };
      localAdmission.setServer(async parsedBytes => !serverAttempted && target.kind === 'primary' && !useViewerStore.getState().mergeLayers && serverUploadsEnabled() && geometryKernel.serverEnabled
        ? tryServer({ byteLength: parsedBytes }) : false);
      const beginLoad = (skipPickStart = false) => { // normal admission or a decoded snapshot may start the primary
        commitPrimarySession(); // supersede old work before the new pick starter installs its own watchers
        if (!skipPickStart) runPickStart({ file, target, kernel: geometryKernel, retry: options?.isResourceRetry === true || options?.tierOverride !== undefined, isCurrent });
        initializeModel(skipPickStart ? 'snapshot' : undefined);
      };
      // The hook's per-load bindings, for the local-file path (ingest/localSourceLoad.ts → ingest/wasmModelLoad.ts).
      const b: LoadBindings = {
        get format() { return format; }, set format(next) { format = next; },
        get loadedBufferByteLength() { return loadedBufferByteLength; }, set loadedBufferByteLength(n) { loadedBufferByteLength = n; },
        get loadStage() { return loadStage; }, set loadStage(stage) { loadStage = stage; },
        get attemptedTessellationTier() { return attemptedTessellationTier; }, set attemptedTessellationTier(tier) { attemptedTessellationTier = tier; },
        get oocSession() { return oocSession; }, set oocSession(next) { oocSession = next; },
        get appearanceLoad() { return appearanceLoad; }, set appearanceLoad(next) { appearanceLoad = next; },
        get geometryHandle() { return geometryHandle; }, set geometryHandle(handle) { geometryHandle = handle; },
        get abortGeometry() { return abortGeometry; }, set abortGeometry(abort) { abortGeometry = abort; },
        get cancelOwnedStream() { return cancelOwnedStream; }, set cancelOwnedStream(cancel) { cancelOwnedStream = cancel; },
        get modelCompletion() { return modelCompletion; }, set modelCompletion(next) { modelCompletion = next; },
        get serverAttempted() { return serverAttempted; },
      };
      // The scout may set the first-paint marks too.
      const firstPaint: FirstPaintMarks = {
        get appendMs() { return firstAppendGeometryBatchMs; }, set appendMs(ms) { firstAppendGeometryBatchMs = ms; },
        get visibleMs() { return firstVisibleGeometryMs; }, set visibleMs(ms) { firstVisibleGeometryMs = ms; },
      };
      const facts: StreamFacts = {
        get loadDiagnostics() { return loadDiagnostics; }, set loadDiagnostics(d) { loadDiagnostics = d; },
        get skippedHungElements() { return skippedHungElements; }, set skippedHungElements(s) { skippedHungElements = s; },
        get omittedTypeRecords() { return omittedTypeRecords; }, set omittedTypeRecords(n) { omittedTypeRecords = n; },
      };
      await loadLocalSource({
        file, modelId, target, options, fileSizeMB, totalStartTime, wasHidden, trace, isStale, isCurrent, refusedBesideStreamed, isResourceRetryLoad, metadataAbort, activity, b,
        describeSession: () => `mine=${currentSession}, current=${loadSessionRef.current}`, identity: sourceIdentity, session, firstPaint, facts, live, streamingMode,
        federatedHead, earlyScout, geometryKernel, localAdmission, loadFileRef,
        adoptPreparedSource: (prepared) => { finalizedSourceFile = prepared; placeholderSourceFile = prepared; }, initializeModel, beginLoad, tryServer, tryResourceRetry, finalizeModel, showLoadError,
        settleLoadUi, revalidateServedCacheHit, loadFromCache, loadFederatedFromCache, saveToCache, setProgress, setError, setGeometryResult, setIfcDataStore,
        updateModel, setGeometryStreamingActive, appendGeometryBatch, updateMeshColors, updateCoordinateInfo,
      });
    } catch (err) {
      console.error(`[useIfc] loadFile THREW (session=${currentSession}, current=${loadSessionRef.current}):`, err);
      await settleLoadFailure({ file, fileName, target, modelId, options, initialized, loadStage, isStale, activity, tryResourceRetry, updateModel, showLoadError,
        settleLoadUi: () => settleLoadUi() }, err);
    } finally {
      primarySession?.settle(false); // before the scout clears the slot: it claims the ids of what is drawn there or still queued (#14549)
      if (!activity.published && isCurrent()) earlyScout?.clearProvisionalIfActive(setGeometryResult);
      earlyScout?.cancel();
      settleResumable?.();
      if (target.kind === 'primary' && pendingPrimarySessionRef.current === sessionOwner) pendingPrimarySessionRef.current = null;
      metadataAbort.abort();
      releaseCanceller(); // #1959: every exit releases its ownership; freeing waits for the parser's raw handle (geometryHandleDisposal)
      try { appearanceLoad?.finishForModel(useViewerStore.getState().models.get(modelId)); }
      finally { oocSession.cleanup(() => geometryHandle?.parseSettled(), true); geometryHandle?.release(); const restore = target.kind === 'primary' ? planReplacedSceneRestore(replacedScene, { initialized, current: isCurrent(), cancelled, modelId, file, freed: Promise.all([options?.freedBefore, geometryHandle?.disposed]) }, (source, reopen, kept) => loadModel(source, reopen, { ...kept, workflowOwner: options?.workflowOwner })) : undefined;
        if (target.kind === 'primary') discardPhantom(file, placeholderSourceFile); if (restore) void restore(); } // decided before discardPhantom drops the failed row; the restore defers itself, so this load's caller reads the failure first
    }
  }, [setLoading, setGeometryStreamingActive, setGeometryProgress, setMetadataProgress, setBoundedGeometryMode, registerModelOffset, upsertModel, updateModel, loadFederatedFromCache, setError, setProgress, setIfcDataStore, setGeometryResult, appendGeometryBatch, updateMeshColors, updateCoordinateInfo, loadFromCache, saveToCache, loadFromServer, revalidateServedCacheHit]);

  const loadFile = useCallback((file: File, target?: LoadTarget, options?: ModelLoadOptions) => { hydrateMutations(); return loadModel({ file }, target, options); }, [loadModel]);
  const loadProcessedModel = useCallback(({ name, ...processedModel }: FiledProcessedModelRequest, target?: LoadTarget, options?: ModelLoadOptions) => {
    hydrateMutations();
    return loadModel({ name, processedModel }, target, options);
  }, [loadModel]);

  useEffect(() => { loadFileRef.current = loadFile; }, [loadFile]);
  return { loadFile, loadProcessedModel };
}

export default useIfcLoader;
