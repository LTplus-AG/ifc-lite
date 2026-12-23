/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hook for multi-model federation operations
 * Handles addModel, removeModel, ID offset management, RTC alignment,
 * IFCX federated layer composition, and legacy model migration
 *
 * Extracted from useIfc.ts for better separation of concerns
 */

import { resolve as translate } from '@/i18n/registry';
import { assertWorkflowOwner } from '@/lib/flow/run-session';
import type { ModelLoadOptions, FederationAddModelOptions, CompositionOutcome, CompositionReplacement, IfcxOverlayAddOptions } from './modelLoadOptions.js';
import { commitRealignmentFrame } from '@/lib/model-placement/realignment-frame';
import { loadingPlacementRefusal } from '@/lib/model-placement/loading-refusal';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { remeshAlignedGpuParametricModels } from '../components/viewer/gpu-parametric-fallback.js';
import { useCallback, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useViewerStore, type FederatedModel } from '../store/index.js';
import { IfcQuery } from '@ifc-lite/query';
import { extractModelSpatialPlacement, findReferenceSpatialModel } from './ingest/federationAlign.js';
import { realignFederationModels } from './ingest/federationRealign.js';
import { withModelRotationsUnbaked } from '../components/viewer/useModelRotationSync.js';
import { bringInStoredModelsToRealign, convergeAfterAdd, hideUntilConverged, showConverged } from './ingest/federationStoredModels.js';
import { toast } from '../components/ui/toast.js';
import { acquireFederationLoadSlot, releaseFederationLoadSlot } from './federationLoadGate.js';
import { watchLoadSupersession } from './modelLoadCanceller.js';
import { realignFederatedPointClouds } from './ingest/pointCloudFederationLifecycle.js';
import { removeFederatedModel } from './ingest/federationRemove.js';
import type { FiledProcessedModelRequest } from '@/lib/processed-model';
import type { ModelLoadSource } from './ingest/processedModel.js';
import {
  addIfcxOverlayFiles,
  loadFederatedIfcxFiles,
  reportFederationError,
} from './ingest/federatedIfcxActions.js';

const refuseProcessedModel = async (): Promise<void> => { throw new Error('This federation was given no processed-model loader'); };

/**
 * Hook providing multi-model federation operations
 * Includes addModel, removeModel, federated IFCX loading, overlay management,
 * and ID resolution helpers
 */
export function useIfcFederation(
  // The ONE canonical loader. Federated adds route through it (target
  // 'federated') so model #1 and model #N share an identical pipeline.
  loadFile: (
    file: File,
    target?: import('./useIfcLoader.js').LoadTarget,
    options?: ModelLoadOptions,
  ) => Promise<void>,
  // The same loader's entry for a model the processing server already holds; only `addProcessedModel` needs it.
  loadProcessedModel?: (request: FiledProcessedModelRequest, target?: import('./useIfcLoader.js').LoadTarget, options?: ModelLoadOptions) => Promise<void>,
) {
  const {
    setLoading,
    setError,
    setProgress,
    // Multi-model state and actions
    getModel,
    // Federation Registry helpers
    fromGlobalId,
    findModelForGlobalId,
    resolveGlobalIdFromModels,
  } = useViewerStore(useShallow((s) => ({
    setLoading: s.setLoading,
    setError: s.setError,
    setProgress: s.setProgress,
    getModel: s.getModel,
    fromGlobalId: s.fromGlobalId,
    findModelForGlobalId: s.findModelForGlobalId,
    resolveGlobalIdFromModels: s.resolveGlobalIdFromModels,
  })));

  // Per-call ownership token. Each addModel() bumps this; state writes
  // (loading/error/progress) in the catch block must compare back to
  // their captured value before mutating, so a cancelled load A doesn't
  // overwrite progress for a newer load B that started after A's abort.
  // Mirrors the same pattern in useIfcLoader.ts.
  const loadSessionRef = useRef(0), realignSessionRef = useRef(0);

  /**
   * Add a model to the federation (multi-model support)
   * Uses FederationRegistry to assign unique ID offsets - BULLETPROOF against ID collisions
   *
   * Resolves to the model id exactly when THIS add's model is registered,
   * whether or not a newer add overlapped it; `null` when it is not (failed,
   * cancelled, or dropped since, e.g. by a primary load clearing the
   * federation). `options.onError` receives this add's own failure reason.
   */
  const addSource = useCallback(async (
    source: ModelLoadSource,
    options?: FederationAddModelOptions
  ): Promise<string | null> => {
    assertWorkflowOwner(options?.workflowOwner);
    const [sourceName, sourceBytes] = source.file ? [source.file.name, source.file.size] : [source.name, source.processedModel.bytes]; // the stored model's source size
    const modelId = options?.modelId ?? crypto.randomUUID();
    // Request order, not completion order, decides the RTC anchor of overlapping loads (#4897).
    const loadedAt = options?.loadedAt ?? Date.now();
    const addStart = performance.now();
    // Bump the per-call ownership token first so that any error path
    // (including the load gate) can compare against this captured value
    // before mutating shared loading/error/progress state. It guards shared
    // state only; the result below reports this add's own outcome.
    const currentSession = ++loadSessionRef.current;
    const thisAdd = { registered: false }; // set by loadFile when THIS load registers the model
    // Memory-aware load gate: if a previous federation load is still in
    // flight on this tab and admitting this one would exceed the device
    // memory budget, wait until headroom frees. Single-file loads never
    // wait. See `federationLoadGate.ts` for the budget formula. (#600)
    const fileSizeForGateMB = (typeof sourceBytes === 'number' ? sourceBytes : 0) / (1024 * 1024);
    // A primary that starts while this add waits replaces the scene it was
    // asked for: the add leaves the queue and touches nothing (L6).
    const supersession = watchLoadSupersession('primary');
    let gateSlot: number;
    try {
      gateSlot = await acquireFederationLoadSlot(fileSizeForGateMB, supersession.signal);
    } catch (error) {
      if (supersession.signal.aborted) return null;
      throw error;
    } finally {
      supersession.stop(); // from here this add's own load is what a primary supersedes
    }
    // Admitted, but a primary may have started before this add resumed.
    if (supersession.signal.aborted) {
      releaseFederationLoadSlot(gateSlot);
      return null;
    }
    try {
      // (Removed the legacy→Map migration: every model — including model #1 —
      // now registers in the FederationRegistry + models Map via loadFile's
      // upsertModel/finalizeModel, so a top-level-only "legacy" model can no
      // longer exist. See PR description for the audit.)
      setLoading(true);
      setError(null);
      setProgress({ phase: 'Loading file', percent: 0 });

      // THE canonical load path. loadFile acquires bytes, detects format
      // (IFC / IFCX / GLB / point cloud), produces geometry through the single
      // GeometryProcessor pipeline, parses the data store, and — because the
      // target is federated — finalizeModel aligns to the anchor, offsets ids,
      // builds the spatial index, and registers the model via addModel. loadFile
      // awaits that finalize, so on return the model is already in the map.
      const target = { kind: 'federated', modelId, name: options?.name, visible: options?.visible, collapsed: options?.collapsed, loadedAt } as const;
      const loadOptions: ModelLoadOptions = { siteContextArrival: options?.siteContextArrival, sourceHandle: options?.sourceHandle, retryOperation: options?.retryOperation, workflowOwner: options?.workflowOwner, gaussianPlacement: options?.gaussianPlacement, gaussianUpAxis: options?.gaussianUpAxis, gaussianAttribution: options?.gaussianAttribution, gaussianReplacingModelId: options?.gaussianReplacingModelId, onGaussianBudgetReserved: options?.onGaussianBudgetReserved, onGaussianLoadSettled: options?.onGaussianLoadSettled, onLoadError: options?.onError, onModelRegistered: () => { thisAdd.registered = true; hideUntilConverged(modelId); } };
      if (source.file) await loadFile(source.file, target, loadOptions);
      else await (loadProcessedModel ?? refuseProcessedModel)({ name: source.name, ...source.processedModel }, target, loadOptions);

      // Registration is the outcome, also when a newer add overlapped this one:
      // a superseded load still settled a model (#4897, `federationRtcRebase.ts`).
      // THIS load must have registered it (overlapping reloads can share an
      // explicit id), and it must still be there (a primary load clears it).
      if (!thisAdd.registered || !useViewerStore.getState().models.has(modelId)) return null;
      if (!await convergeAfterAdd(modelId, options?.onError)) return null;
      if (options?.failIfSuperseded && loadSessionRef.current !== currentSession) return null; // its caller cleans up (#8566)
      console.log(`[ifc-lite] Added model ${sourceName} (${fileSizeForGateMB.toFixed(1)}MB) in ${(performance.now() - addStart).toFixed(0)}ms`);
      return modelId;

    } catch (err) {
      // Only mutate shared loading/error/progress state if our session
      // is still the active one. A second addModel() that started after
      // we were cancelled has already taken over the spinner — we must
      // not overwrite it with our "Cancelled" state.
      const isCurrent = loadSessionRef.current === currentSession;
      // User-initiated cancel surfaces as an AbortError. Map it to a
      // benign "Cancelled" state so the federated path matches the
      // single-model loader rather than reporting a parse failure.
      if (err instanceof DOMException && err.name === 'AbortError') {
        console.log('[useIfc] addModel cancelled by user');
        if (isCurrent) {
          setError(null);
          setProgress({ phase: 'Cancelled', percent: 0 });
          setLoading(false);
        }
        return null;
      }
      console.error('[useIfc] addModel failed:', err);
      const message = err instanceof Error ? err.message : 'Unknown error';
      // The caller learns why THIS add failed even when a newer add owns the shared error state.
      options?.onError?.(message);
      if (isCurrent) {
        // Surroundings say so in their own panel; the card would say the open model failed (#14702).
        if (!options?.siteContextArrival) reportFederationError(message, 'federated_add_failed',
          options?.retryOperation === undefined ? () => { void addSource(source, options); } : options.retryOperation);
        setLoading(false);
      }
      return null;
    } finally {
      showConverged(modelId); // also when the load failed after registering the model
      releaseFederationLoadSlot(gateSlot);
    }
  }, [loadFile, loadProcessedModel, setLoading, setError, setProgress]);
  const addModel = useCallback((file: File, options?: FederationAddModelOptions) => addSource({ file }, options), [addSource]);
  /** Add a model the processing server already holds; the same add as {@link addModel}, by hash. */
  const addProcessedModel = useCallback(({ name, ...processedModel }: FiledProcessedModelRequest, options?: FederationAddModelOptions) => addSource({ name, processedModel }, options), [addSource]);

  /**
   * Re-apply federation alignment using the currently selected anchor
   * (`anchorModelIdOverride` from the store, falling back to earliest-loaded).
   *
   * Restores every model's geometry from its pre-alignment snapshot — the
   * anchor included, because it may have been aligned under a previous anchor
   * (#2007) — then re-runs alignment on the non-anchors. Models with no
   * geometry or no georeference are left in their own frame and counted as
   * skipped. Updates `federationAlignmentStatus` on every touched model so the
   * UI badges reflect the new state.
   *
   * The mechanics live in `ingest/federationRealign.ts`; what stays here is the
   * store and toast wiring.
   *
   * Per user preference: this is an explicit operation, not auto-triggered by
   * remove/reorder/anchor-change. Wire it to a "Re-align federation" button.
   */
  const realignFederation = useCallback(async (): Promise<void> => {
    const realignSession = ++realignSessionRef.current;
    const reading = bringInStoredModelsToRealign(findReferenceSpatialModel()?.modelId); // no meshes to align until they are read (#14787)
    if (reading && (!await reading || realignSession !== realignSessionRef.current)) return;
    const state = useViewerStore.getState();
    if (state.models.size === 0) { toast.info(translate('notices.federation.noModels')); return; }
    const refusal = loadingPlacementRefusal(state.modelPlacement, state.models.keys());
    if (refusal) { toast.info(refusal); return; }

    const referenceSelection = findReferenceSpatialModel();
    if (!referenceSelection) {
      realignFederatedPointClouds(null);
      toast.error(translate('notices.federation.noGeoreference'));
      return;
    }
    // Snapshot edits: an awaited cross-CRS pass must never mix old and new frames.
    const georefMutations = state.georefMutations;
    const selectedAnchor = state.models.get(referenceSelection.modelId);
    if (!selectedAnchor) return;
    state.closeReposition();
    // Keep rotations outside preAlignment; useModelRotationSync reapplies headings once.
    const { counts, anchorGeoref, movedModelIds, stale } = await withModelRotationsUnbaked(() => realignFederationModels({
      models: () => Array.from(useViewerStore.getState().models.entries()) as Array<[string, FederatedModel]>,
      getModel: (modelId) => useViewerStore.getState().models.get(modelId),
      anchorModelId: referenceSelection.modelId,
      anchorModel: selectedAnchor,
      anchorGeoref: referenceSelection.placement,
      assumeIfcSharedVerticalDatum: state.ifcSharedVerticalDatum,
      resolveGeoref: (modelId, model) => (
        model.geometryResult && model.spatialReference
          ? { spatialReference: model.spatialReference, coordinateInfo: model.geometryResult.coordinateInfo }
          : model.ifcDataStore && model.geometryResult
            ? extractModelSpatialPlacement(
            model.ifcDataStore,
            model.geometryResult.coordinateInfo,
            georefMutations.get(modelId),
          )
          : null
      ),
      updateModel: state.updateModel,
      isCurrent: () => realignSession === realignSessionRef.current,
    }));
    if (stale || realignSession !== realignSessionRef.current) return; // Stale rollback must not publish frame/index/scan work.
    // Manual offsets remain explicit workspace vectors after re-alignment.
    // Picked anchors were cancelled above; exchange files must name the new frame.
    const frameCommitted = commitRealignmentFrame(state.models, anchorGeoref);
    remeshAlignedGpuParametricModels(getGlobalRenderer());

    // Everything keyed on "whose geometry actually moved", not on the align
    // count — a restored anchor (#2007) and a restored-then-skipped model both
    // move without being aligned.
    if (movedModelIds.length > 0) {
      // Signal that mesh content was mutated in place — forces the merged-mesh
      // cache in ViewportContainer to rebuild AND the streaming hook to clear
      // the WebGPU scene and re-upload buffers. Without this, the success toast
      // fires but the visible model doesn't move because the GPU still has the
      // old vertex positions cached.
      useViewerStore.getState().bumpGeometryContentVersion();

      // The placement index sync observes the content revision and rebuilds
      // from placed flat meshes plus any uploaded instances.
      const models = useViewerStore.getState().models;
      for (const modelId of movedModelIds) {
        const moved = models.get(modelId) as FederatedModel | undefined;
        if (moved?.ifcDataStore && moved.geometryResult) {
          useViewerStore.getState().updateModel(modelId, {});
        }
      }
    }

    realignFederatedPointClouds(findReferenceSpatialModel()?.placement ?? null);

    if (!frameCommitted) return; // Surviving geometry still needed the invalidation above.
    const messageParts: string[] = [];
    if (counts.aligned > 0) messageParts.push(translate('notices.federation.count.aligned', { number: counts.aligned }));
    if (counts.reprojected > 0) messageParts.push(translate('notices.federation.count.reprojected', { number: counts.reprojected }));
    if (counts.skipped > 0) messageParts.push(translate('notices.federation.count.skipped', { number: counts.skipped }));
    if (counts.failed > 0) messageParts.push(translate('notices.federation.count.failed', { number: counts.failed }));
    const summary = messageParts.length > 0 ? messageParts.join(', ') : translate('notices.federation.count.none');
    const crs = anchorGeoref.spatialReference.horizontal?.id ?? translate('notices.federation.unknownCrs');
    const message = translate('notices.federation.realigned', { crs, summary });
    if (counts.failed > 0) {
      toast.error(message);
    } else {
      toast.success(message);
    }
  }, []);

  /**
   * Remove a model from the federation
   */
  const removeModel = useCallback((modelId: string) => removeFederatedModel(modelId), []);

  /**
   * Get query instance for a specific model
   */
  const getQueryForModel = useCallback((modelId: string): IfcQuery | null => {
    const model = getModel(modelId);
    if (!model || !model.ifcDataStore) return null;
    return new IfcQuery(model.ifcDataStore);
  }, [getModel]);

  /**
   * Load multiple files sequentially (WASM parser isn't thread-safe)
   * Each file fully loads before the next one starts
   */
  const loadFilesSequentially = useCallback(async (
    files: File[],
    handles?: (FileSystemFileHandle | undefined)[],
  ): Promise<void> => {
    for (let i = 0; i < files.length; i++) {
      await addModel(files[i], { sourceHandle: handles?.[i] });
    }
  }, [addModel]);

  /**
   * Load multiple IFCX files as federated layers
   * Uses IFC5's layer composition system where later files override earlier ones.
   * Properties from overlay files are merged with the base file(s).
   *
   * The stack is one model loaded by the canonical `loadFile` (#12217): the
   * base file is the loaded file and the rest ride along as `ifcxOverlays`.
   * It replaces the scene like any primary load, which also resets viewer
   * state: composed expressIds are synthetic and reassigned by iteration order
   * over the composed node map, so a selection taken before a recomposition
   * could point at a different entity afterwards.
   *
   * @param files - Array of IFCX files (first = base/weakest, last = strongest overlay)
   * @returns `loaded` once this stack is the scene, else `failed` (#12335); a refusal rejects.
   */
  const loadFederatedIfcx = useCallback(
    (files: File[], beforePrimaryReset?: () => void, onLoadError?: (message: string) => void, offerRetry = true, replacement: CompositionReplacement = {}): Promise<CompositionOutcome> =>
      loadFederatedIfcxFiles(loadFile, files, beforePrimaryReset, onLoadError, offerRetry, replacement),
    [loadFile],
  );

  /**
   * Add IFCX overlay files to existing federated model
   * Re-composes all layers including new overlays
   * Also handles adding overlays to a single IFCX file that wasn't loaded via federated loading
   */
  const addIfcxOverlays = useCallback(
    (files: File[], options: IfcxOverlayAddOptions = {}): Promise<CompositionOutcome> =>
      addIfcxOverlayFiles(loadFile, files, options),
    [loadFile],
  );

  // Both resolvers below go through the store's canonical
  // `resolveGlobalIdFromModels` first, falling back to the `federationRegistry`
  // singleton only for a model that has left `state.models` but is still
  // registered. Consulting the registry alone missed every model seeded
  // without `registerModelOffset`: the federated-IFCX composition until
  // #12217 and the collab room until #4444, when each started registering
  // like any added file. See `useZoneSelection.ts` for
  // the same delegation, and PR #2697 for the clash path.

  /**
   * Find which model contains a given globalId.
   * Returns the modelId, or null if no loaded or registered model owns it.
   */
  const findModelForEntity = useCallback((globalId: number): string | null => {
    return resolveGlobalIdFromModels(globalId)?.modelId ?? findModelForGlobalId(globalId);
  }, [resolveGlobalIdFromModels, findModelForGlobalId]);

  /**
   * Convert a globalId back to the original (modelId, expressId) pair
   * Use this when you need to look up properties in the IfcDataStore
   */
  const resolveGlobalId = useCallback((globalId: number): { modelId: string; expressId: number } | null => {
    return resolveGlobalIdFromModels(globalId) ?? fromGlobalId(globalId);
  }, [resolveGlobalIdFromModels, fromGlobalId]);

  return {
    addModel, addProcessedModel,
    removeModel,
    getQueryForModel,
    loadFilesSequentially,
    loadFederatedIfcx,
    addIfcxOverlays,
    findModelForEntity,
    resolveGlobalId,
    realignFederation,
  };
}
