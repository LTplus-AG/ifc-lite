/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { usePlacementCoordinateInfo } from '@/hooks/usePlacementCoordinateInfo';
import { useFederatedGeometry } from './useFederatedGeometry';
import { useFilteredGeometry } from './useFilteredGeometry';
import { withTypeHidden } from './type-hidden-index.js';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { Suspense, useMemo, useRef, useState, useCallback, useEffect } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { createPortal } from 'react-dom';
import { useLevelDisplayEffect } from '@/hooks/useLevelDisplayEffect';
import { useAuthoredGridOverlay } from './useAuthoredGridOverlay';
import { ingestDxfFilesLazily, isDxfFileName, splitDxfFiles } from '@/hooks/ingest/dxfSniff';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { useWindowFileDrop } from './useWindowFileDrop';
import { ViewportOverlays } from './ViewportOverlays';
import { WebGpuTroubleshootingDetails, webGpuBannerBlurb } from './WebGpuTroubleshooting';
import { ViewportWelcome } from './welcome/ViewportWelcome';
import { useReloadResume } from '@/hooks/useReloadResume';
import { ViewportLoadErrorCard } from './ViewportLoadErrorCard';
import { useTranslation } from '@/i18n';
import { MergeLayersBanner } from './MergeLayersBanner';
import { GeometryModeBanner } from './GeometryModeBanner';
import { UnboundedStreamingBanner } from './UnboundedStreamingBanner';
import { retainedKernel } from '@ifc-lite/viewer-retained';
import { LandXmlAssumptionRefusalPromptSlot } from './LandXmlGeorefAssumptionsLazy';
import { HudChip } from '@/components/viewport-ui/hud/HudChip';
import { HudItem } from '@/components/viewport-ui/hud/HudItem';
import { Spinner } from '@/components/ui/spinner';
import { VisibilityChips } from '@/components/viewport-ui/hud/VisibilityChips';
import { ToolOverlays } from './ToolOverlays';
import { StructuralGlyphLayer } from './structural/StructuralGlyphLayer';
import { SceneOverlayRoot } from '@/components/viewport-ui/scene/SceneOverlayRoot';
import { DrawingRuntimeHost } from './drawing/DrawingRuntimeHost';
import {
  AnnotationLayerHost,
  BasepointOverlayHost,
  CesiumPlacementGizmoHost,
  CollabPresenceLayerHost,
  LandXmlUnitsRefusalPromptHost,
  MeasurementSceneLayerHost,
  ZoneAssignmentSyncHost,
  ZoneOverlayHost,
} from './ViewportLazyHosts';
import { SolarStudyHost } from './ViewportRendererLazyHosts';
import { getViewerStoreApi, useViewerStore, LiveViewerScope } from '@/store';
import { isMeshTypeVisible } from '@/store/typeVisibilityFilter';
import { useRetypedClasses } from '@/hooks/useViewerSelectors';
import { hasInstancedShards } from '@/store/instancedShardModels';
import { isVisibleResultEmpty } from '@/lib/visibility/effective-empty';
import { useVisibilityIsolation } from '@/hooks/useVisibilityIsolation';
import { EmptyVisibilityNotice } from './EmptyVisibilityNotice';
import { useIfc } from '@/hooks/useIfc';
import { useWebGpuOpenGuard } from '@/hooks/useWebGpuOpenGuard';
import {
  supportsFileSystemAccess,
  openIfcFilesWithHandles,
  handlesFromDataTransfer,
} from '@/services/file-system-access';
import { FILE_ACCEPT, isModelSidecarFile, isSupportedModelFile } from '@/services/supported-model-files';
import { usePreparedModelFileRoute } from '@/hooks/ingest/usePreparedModelFileRoute';
import {
  SOURCE_DOWNLOAD_EVENT,
  type SourceDownloadEvent,
  type SourceDownloadItem,
} from '@/services/sources/source-host';
import { ensureBuiltInSourceProviders, useOptionalSourceHost } from '@/services/sources/source-host-context';
import { recordDownloadedSourceFile } from '@/lib/sources/persistence';
import { sanitizeModelFilename } from '@/lib/export/download';
import { enqueueSourceLoad } from '@/lib/sources/loadQueue';
import { toast, Toaster } from '@/components/ui/toast';
import { refuseWhileWorkflowBusy } from '@/lib/flow/workflow-busy-refusal';
import { reloadActiveModelInPlace } from './reloadActiveModel';
import { reportFileOpenRejected } from '@/hooks/ingest/fileOpenRejected';
import { Upload, AlertTriangle, ChevronDown, ExternalLink, Plus } from 'lucide-react';
import { startBlankModel } from '@/hooks/startBlankModel';
import type { PointCloudAsset } from '@ifc-lite/geometry';
import { type IfcDataStore } from '@ifc-lite/parser';
import { getEffectiveGeoreference, hasDeclaredCrs, offersCesium } from '@/lib/geo/effective-georef';
import { placementDraftConversion } from '@/lib/geo/placement-rotation';
import { usePlacementProjectionKind } from '@/lib/geo/use-placement-projection-kind';
import { markLoadIntent } from '@/lib/load-intent';
import { isFeatureEnabled } from '@/lib/features';

/**
 * The primary container for the 3D viewport, managing IFC model loading,
 * geometry streaming, scene overlays, and interaction tools.
 */
// Lazy: the scan-to-BIM overlay (#6894) and its mesh builder stay out of the entry chunk.
const ScanDetectionOverlay = lazyChunk(() => import('./useScanDetectionOverlay')
  .then((m) => ({ default: m.ScanDetectionOverlay }))
  .catch((error: unknown) => {
    console.warn('[scan-to-bim] the detection overlay could not load', error);
    return { default: () => null };
  }));

const Viewport = lazyChunk(() => import('./Viewport').then(({ Viewport }) => ({ default: Viewport })));
const BCFOverlay = lazyChunk(() => import('./bcf/BCFOverlay').then(({ BCFOverlay }) => ({ default: BCFOverlay })));
const CesiumOverlay = lazyChunk(() => import('./CesiumOverlay').then(({ CesiumOverlay }) => ({ default: CesiumOverlay })));

/** The viewport takes an edit's geometry in the edit's own task, so it reads live state (#10535). */
export function ViewportContainer() {
  return <LiveViewerScope><ViewportContainerLive /></LiveViewerScope>;
}

function ViewportContainerLive() {
  // Drive Stacked / Solo / Exploded level display from the slice.
  // Mount-once hook — it self-gates on mode + gap + model changes.
  useLevelDisplayEffect();
  // Grids authored this session are lines the mesher does not draw (#6232 D3).
  useAuthoredGridOverlay();
  // Scan-to-BIM detections under review (#6894): a lazy host, mounted only while a run exists.
  const scanRunActive = useViewerStore((s) => s.scanDetectionRun !== null);

  const { loadFile, loading, clearAllModels, loadFilesSequentially, addModel } = useIfc();
  // Resolves a source provider's display title for toasts; null outside the
  // SourceHostProvider tree (tests), in which case the machine name is shown.
  const sourceHost = useOptionalSourceHost();
  const releaseGeometryMemory = useViewerStore((s) => s.releaseGeometryMemory);
  const typeVisibility = useViewerStore((s) => s.typeVisibility);
  const structuralViewMode = useViewerStore((s) => s.structuralViewMode);
  const retypedClasses = useRetypedClasses();
  const typeViewMode = useViewerStore((s) => s.typeViewMode);
  const setHasTypeGeometry = useViewerStore((s) => s.setHasTypeGeometry);
  const hiddenEntities = useViewerStore((s) => s.hiddenEntities);
  const resetViewerState = useViewerStore((s) => s.resetViewerState);
  const bcfOverlayVisible = useViewerStore((s) => s.bcfOverlayVisible);
  const cesiumEnabled = useViewerStore((s) => s.cesiumEnabled);
  const cesiumPlacementDraft = useViewerStore((s) => s.cesiumPlacementDraft);
  const cesiumPlacementDraftModelId = useViewerStore((s) => s.cesiumPlacementDraftModelId);
  const anchorModelIdOverride = useViewerStore((s) => s.anchorModelIdOverride);
  const georefMutations = useViewerStore((s) => s.georefMutations);
  const setCesiumSourceModelId = useViewerStore((s) => s.setCesiumSourceModelId);
  const setCesiumAvailable = useViewerStore((s) => s.setCesiumAvailable);
  // Subscribe to mutationVersion so Cesium reacts to georef edits
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showTroubleshooting, setShowTroubleshooting] = useState(false);
  const [prewarmFailed, setPrewarmFailed] = useState(false);
  const [activeRendererFailed, setActiveRendererFailed] = useState(false);
  const onRendererHealthChange = useCallback((status: 'ready' | 'prewarm-failed' | 'active-failed') => {
    if (status === 'prewarm-failed') setPrewarmFailed(true);
    setActiveRendererFailed(status === 'active-failed');
  }, []);
  const { webgpu, guard: guardWebGpu } = useWebGpuOpenGuard();
  // `webGpuBannerBlurb` is a plain function, not a component — pass this
  // component's own `t` so the banner headline re-renders on a live locale
  // switch instead of reading the registry's non-reactive `resolve` default
  // (review on #5086).
  const { t } = useTranslation();

  const viewerStoreApi = getViewerStoreApi();
  const geometryResult = useViewerStore((s) => s.geometryResult);
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  const models = useViewerStore((s) => s.models);
  const geometryContentVersion = useViewerStore((s) => s.geometryContentVersion);
  const storeModels = models;

  // Multi-model: create mapping from modelId to modelIndex (stable order)
  const modelIdToIndex = useMemo(() => modelIndices(storeModels), [storeModels]);

  const mergedGeometryResult = useFederatedGeometry(storeModels, geometryResult, modelIdToIndex, geometryContentVersion);

  const placedCoordinateInfo = usePlacementCoordinateInfo(mergedGeometryResult?.coordinateInfo);

  /**
   * Aggregate point clouds across visible models.
   *
   * Phase 0: identity-stamping with modelIndex. A type toggle over models
   * without point clouds keeps the previous empty array, so it does not
   * re-sync them: that recomputes the renderer's model bounds and refits the
   * sun shadows although nothing changed (#10264).
   */
  const pointCloudSourceRef = useRef<{ sources: readonly unknown[]; list: PointCloudAsset[] } | null>(null);
  const mergedPointClouds = useMemo(() => {
    const collected: PointCloudAsset[] = [];
    if (storeModels.size > 0) {
      for (const [modelId, model] of storeModels) {
        if (!model.visible) continue;
        const assets = model.geometryResult?.pointClouds;
        if (!assets || assets.length === 0) continue;
        const modelIndex = modelIdToIndex.get(modelId) ?? 0;
        for (const asset of assets) {
          // Scan-based terrain is stamped `IfcGeographicElement`; honour the
          // same type-visibility gate as the mesh path so the Site toggle hides
          // it too (issue #1480).
          if (!isMeshTypeVisible(asset, typeVisibility, structuralViewMode, retypedClasses)) continue;
          collected.push(asset.modelIndex === modelIndex ? asset : { ...asset, modelIndex });
        }
      }
    } else if (geometryResult?.pointClouds) {
      for (const asset of geometryResult.pointClouds) {
        if (!isMeshTypeVisible(asset, typeVisibility, structuralViewMode, retypedClasses)) continue;
        collected.push(asset);
      }
    }
    const sources = [storeModels, geometryResult, modelIdToIndex];
    const previous = pointCloudSourceRef.current;
    if (collected.length === 0 && previous?.list.length === 0 && previous.sources.every((source, i) => source === sources[i])) return previous.list;
    pointCloudSourceRef.current = { sources, list: collected };
    return collected;
  }, [storeModels, geometryResult, modelIdToIndex, typeVisibility, structuralViewMode, retypedClasses]);

  // Placement, Cesium and solar share the effective georeference regardless of toggles.
  const sourceGeoref = useMemo(() => {
    // Check federated models, preferring the user-pinned anchor when present.
    // Matches findReferenceGeorefModel() in useIfcFederation so the Cesium bridge
    // and the parse-time alignment agree on which model drives the world frame.
    //
    // The ungated `selectAnchorGeoref` (lib/geo/useAnchorGeoreference) shares this
    // "pinned anchor, else first model with a usable map-conversion georef"
    // selection for the basepoint overlay and the measure-tool XYZ readout. This
    // memo stays bespoke on purpose: it iterates in the store's insertion order
    // (not loadedAt), and includes the storey elevations that the Cesium
    // bridge consumes. Draft preview is layered after CRS classification.
    const orderedModels = (() => {
      if (!anchorModelIdOverride) return Array.from(storeModels);
      const entries = Array.from(storeModels);
      const anchorIdx = entries.findIndex(([id]) => id === anchorModelIdOverride);
      if (anchorIdx <= 0) return entries;
      const reordered = [entries[anchorIdx], ...entries.slice(0, anchorIdx), ...entries.slice(anchorIdx + 1)];
      return reordered;
    })();
    for (const [modelId, model] of orderedModels) {
      const ds = model.ifcDataStore;
      if (!ds) continue;
      const effective = getEffectiveGeoreference(
        ds as IfcDataStore,
        model.geometryResult?.coordinateInfo,
        georefMutations.get(modelId),
      );
      if (
        hasDeclaredCrs(effective?.projectedCRS)
        && effective?.mapConversion
        && effective.source !== 'siteLocation'
      ) {
        return {
          ...effective,
          mapConversion: effective.mapConversion,
          sourceModelId: modelId,
          storeyElevations: ds.spatialHierarchy?.storeyElevations,
        };
      }
    }

    // Fallback to legacy single-model
    if (ifcDataStore) {
      const effective = getEffectiveGeoreference(
        ifcDataStore as IfcDataStore,
        mergedGeometryResult?.coordinateInfo,
        georefMutations.get('__legacy__'),
      );
      if (
        hasDeclaredCrs(effective?.projectedCRS)
        && effective?.mapConversion
        && effective.source !== 'siteLocation'
      ) {
        return {
          ...effective,
          mapConversion: effective.mapConversion,
          sourceModelId: '__legacy__',
          storeyElevations: ifcDataStore.spatialHierarchy?.storeyElevations,
        };
      }
    }

    return null;
    // Georeference edits can change the underlying data without replacing its store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    storeModels,
    ifcDataStore,
    georefMutations,
    mutationVersion,
    // Only the (stable) coordinateInfo is read here, not the whole result —
    // depending on `mergedGeometryResult` re-runs this on every streamed
    // geometry batch, re-triggering the property-set georef scan each time.
    mergedGeometryResult?.coordinateInfo,
    anchorModelIdOverride,
  ]);
  const projectionKind = usePlacementProjectionKind(sourceGeoref?.projectedCRS);
  const georef = useMemo(() => {
    if (!sourceGeoref) return null;
    // Pending classification must expose the authored anchor, while retaining
    // a valid projected draft for its eventual preview (#7060).
    const preview = projectionKind === 'projected'
      && cesiumPlacementDraftModelId === sourceGeoref.sourceModelId ? cesiumPlacementDraft : null;
    return { ...sourceGeoref, baseMapConversion: sourceGeoref.mapConversion,
      mapConversion: preview ? placementDraftConversion(sourceGeoref.mapConversion, preview) : sourceGeoref.mapConversion };
  }, [sourceGeoref, projectionKind, cesiumPlacementDraft, cesiumPlacementDraftModelId]);

  // Solar study environment + sweep run inside SolarStudyHost once solarEnabled turns on.

  // Determine whether Cesium button should be visible (model has georef or user added it via mutations).
  // Runs independently of cesiumEnabled so the button appears/disappears reactively.
  useEffect(() => {
    function hasGeoref(): boolean {
      // Check federated models
      for (const [modelId, model] of storeModels) {
        const ds = model.ifcDataStore;
        if (!ds) continue;
        const effective = getEffectiveGeoreference(
          ds as IfcDataStore,
          model.geometryResult?.coordinateInfo,
          georefMutations.get(modelId),
        );
        if (offersCesium(effective)) return true;
      }
      // Fallback to legacy single-model
      if (ifcDataStore) {
        const effective = getEffectiveGeoreference(
          ifcDataStore as IfcDataStore,
          mergedGeometryResult?.coordinateInfo,
          georefMutations.get('__legacy__'),
        );
        if (offersCesium(effective)) return true;
      }
      return false;
    }
    setCesiumAvailable(hasGeoref());
    // Depend on the stable coordinateInfo, not the whole mergedGeometryResult:
    // the latter gets a new reference each streamed batch, which would re-run
    // this georef property-set scan ~once per batch on large models.
  }, [storeModels, ifcDataStore, georefMutations, mutationVersion, setCesiumAvailable, mergedGeometryResult?.coordinateInfo]);

  // Sync the active Cesium source model ID so terrain actions are scoped correctly
  useEffect(() => {
    setCesiumSourceModelId(georef?.sourceModelId ?? null);
  }, [georef?.sourceModelId, setCesiumSourceModelId]);

  const isSupportedFile = isSupportedModelFile;

  // Single routing point for every ingestion path (picker / drop / input). The
  // optional `handles` array is positionally aligned with `files` and carries a
  // live FS Access handle per file when one was captured (Chromium) so the model
  // stays refreshable; entries are `undefined` otherwise.
  const routeLoad = useCallback((
    files: File[],
    handles?: (FileSystemFileHandle | undefined)[],
  ) => {
    // Read the loaded state now, not at render: bundle preparation awaits
    // before routing, and a model that arrived meanwhile must be added to,
    // not replaced (#4476 review).
    // Every branch's load is refused under a workflow lease; say so before any clear.
    if (refuseWhileWorkflowBusy(t)) return;
    const current = viewerStoreApi.getState();
    const hasModelsLoaded = current.models.size > 0 || (current.geometryResult?.meshes?.length ?? 0) > 0;
    if (hasModelsLoaded) {
      // Models already loaded - add new files sequentially (federate).
      void loadFilesSequentially(files, handles);
    } else if (files.length === 1) {
      // Single file, no models loaded - primary single-model load.
      void loadFile(files[0], { kind: 'primary' }, { sourceHandle: handles?.[0] });
    } else {
      // Multiple files, no models loaded - start a fresh federation.
      resetViewerState();
      clearAllModels();
      void loadFilesSequentially(files, handles);
    }
  }, [loadFile, loadFilesSequentially, resetViewerState, clearAllModels, viewerStoreApi, t]);

  const prepareAndRoute = usePreparedModelFileRoute(routeLoad);
  // The welcome card's recent files and demo load straight through loadFile.
  const loadWelcomeFile = useCallback(async (file: File) => {
    if (!refuseWhileWorkflowBusy(t)) await loadFile(file);
  }, [loadFile, t]);

  // Cloud source providers (Dalux Build, etc.) download bytes outside the
  // viewer and hand them off via this event rather than calling addModel()
  // directly — keeps the sources UI decoupled from viewer internals.
  //
  // Batches are SERIALIZED through the shared source-load queue: a second
  // batch arriving while the first is still loading must not run
  // `resetViewerState()` / `clearAllModels()` mid-finalize, and two
  // `addModel` loops must never interleave (the WASM parser is not
  // thread-safe). Per-model syncs (syncSourceModel) route through the same
  // queue, so a Sync clicked mid-batch waits its turn too. "Are models
  // loaded?" is read from the store at run time, not from a closure captured
  // at dispatch time. Each item's buffer reference is dropped as soon as its
  // model has loaded so a large batch is not held in memory wholesale.
  useEffect(() => {
    const handleSourceDownload = (event: Event) => {
      const detail = (event as SourceDownloadEvent).detail;
      if (detail.items.length === 0) return;
      markLoadIntent();
      // Take ownership of the items and drop the event's own reference so
      // consumed buffers become collectable as the queue works through them.
      const batch: Array<SourceDownloadItem | null> = [...detail.items];
      detail.items.length = 0;

      void enqueueSourceLoad(async () => {
        // An unexpected throw must never escape this task unreported: the
        // queue itself survives rejections, but the user still needs to hear
        // that their batch died rather than watching nothing happen.
        try {
          const store = useViewerStore.getState();
          // Refuse on every branch: with models loaded each add would be refused one by one.
          if (refuseWhileWorkflowBusy(t)) return;
          const anyLoaded =
            store.models.size > 0 || (store.geometryResult?.meshes?.length ?? 0) > 0;
          if (!anyLoaded) {
            resetViewerState();
            clearAllModels();
          }

          if (sourceHost) {
            await ensureBuiltInSourceProviders(sourceHost).catch((error: unknown) => {
              console.warn('[sources] Failed to load built-in cloud providers for download batch:', error);
            });
          }
          for (let i = 0; i < batch.length; i++) {
            const item = batch[i];
            if (!item) continue;
            if (refuseWhileWorkflowBusy(t)) break; // a workflow took the lease between items
            batch[i] = null; // release the buffer once this iteration owns it
            // `item.name` comes from a remote provider's file listing — it is
            // untrusted input reaching a filename position (the File
            // constructor, the model name, and every toast below). Sanitize
            // once and use the sanitized value everywhere downstream.
            const safeName = sanitizeModelFilename(item.name);
            const file = new File([item.buffer], safeName);
            const providerTitle =
              sourceHost?.get(item.tag.provider)?.manifest.title ?? item.tag.provider;
            // Isolate each item: a single corrupt or unparseable file must not
            // abandon the rest of the batch. Without this, one bad IFC out of
            // ten throws to the outer catch and the other nine silently never
            // load — with one generic toast for the whole batch.
            try {
              const modelId = await addModel(file, { name: safeName });
              if (modelId) {
                useViewerStore.getState().setSourceTag(modelId, item.tag);
                recordDownloadedSourceFile(item.tag, item.sourceFile);
                toast.success(`Loaded ${safeName} from ${providerTitle}`);
              } else {
                toast.error(`Failed to load ${safeName} from ${providerTitle}`);
              }
            } catch (itemError) {
              console.error(`[sources] Failed to load ${safeName}:`, itemError);
              toast.error(`Failed to load ${safeName} from ${providerTitle}`);
            }
          }
        } catch (error) {
          console.error('[sources] Failed to load a source download batch:', error);
          toast.error(
            error instanceof Error
              ? `Failed to load models from cloud source: ${error.message}`
              : 'Failed to load models from cloud source',
          );
        }
      });
    };

    window.addEventListener(SOURCE_DOWNLOAD_EVENT, handleSourceDownload);
    return () =>
      window.removeEventListener(SOURCE_DOWNLOAD_EVENT, handleSourceDownload);
  }, [addModel, resetViewerState, clearAllModels, sourceHost, t]);

  // Window drops on any viewer chrome route through the same guarded loader.
  // Unsupported WebGPU reports through the shared load-error card (#5851).
  const handleDrop = useCallback((dataTransfer: DataTransfer) => {
    markLoadIntent(); // before any await: start-screen idle work stands down (load-intent.ts)
    // Capture live handles synchronously — the DataTransferItemList is neutered
    // once the drop event returns, so this must run before any await.
    const handlesPromise = handlesFromDataTransfer(dataTransfer);
    const droppedFiles = Array.from(dataTransfer.files);
    const attempt = () => {
      if (!guardWebGpu(attempt, { replay: 'free' })) return;
      const { dxfFiles, modelFiles: allDropped } = splitDxfFiles(droppedFiles);
      if (dxfFiles.length > 0) ingestDxfFilesLazily(dxfFiles);
      if (allDropped.length === 0) return;

      // Keep glTF sidecars beside the document until they are packed into GLB.
      const supportedFiles = allDropped.filter(file => isSupportedFile(file) || isModelSidecarFile(file));

      if (supportedFiles.length === 0) {
        reportFileOpenRejected(allDropped);
        return;
      }

      void handlesPromise.then((opened) => {
        // Prefer the handle-paired files (Chromium): each file + handle comes from
        // the same dropped item, so no filename matching is needed. Fall back to
        // the plain dropped files when no handles were captured (Firefox/Safari).
        const supportedOpened = (opened ?? []).filter((o) => isSupportedFile(o.file) || isModelSidecarFile(o.file));
        const useHandles = supportedOpened.length > 0;
        const files = useHandles ? supportedOpened.map((o) => o.file) : supportedFiles;
        const handles = useHandles ? supportedOpened.map((o) => o.handle) : undefined;

        void prepareAndRoute(files, handles);
      });
    };
    attempt();
  }, [prepareAndRoute, isSupportedFile, guardWebGpu]);
  // `accept` only steers the drop cursor/overlay; handleDrop's own guard (not
  // this flag) is what shows the load-error card when unsupported (#5851).
  const isDragging = useWindowFileDrop(handleDrop, webgpu.supported);

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    markLoadIntent();
    // Reset while the event still owns this input; Retry uses the captured Files.
    e.target.value = '';
    const attempt = () => {
      if (!guardWebGpu(attempt, { replay: 'free' })) return;

      // DXF reference underlays split off before model routing (issue #1782).
      const { dxfFiles, modelFiles } = splitDxfFiles(files);
      if (dxfFiles.length > 0) ingestDxfFilesLazily(dxfFiles);

      // Filter to supported files (IFC, IFCX, GLB). The <input> path yields no
      // live handle, so these models are not refreshable.
      const supportedFiles = modelFiles.filter(file => isSupportedFile(file) || isModelSidecarFile(file));

      if (supportedFiles.length > 0) void prepareAndRoute(supportedFiles);
      else reportFileOpenRejected(modelFiles);
    };
    attempt();
  }, [prepareAndRoute, isSupportedFile, guardWebGpu]);

  // Preferred open path: the File System Access picker (Chromium) captures a
  // live handle per file so the model can be refreshed from disk. Falls back to
  // the hidden <input type="file"> on browsers without the API.
  const handleOpenClick = useCallback(async () => {
    markLoadIntent(); // the picker may stay open for seconds
    if (!guardWebGpu(() => { void handleOpenClick(); })) return;
    if (!supportsFileSystemAccess()) {
      fileInputRef.current?.click();
      return;
    }
    const opened = await openIfcFilesWithHandles();
    if (!opened) return;
    // DXF reference underlays split off before model routing (issue #1782).
    const dxfPicked = opened.filter((o) => isDxfFileName(o.file.name));
    if (dxfPicked.length > 0) ingestDxfFilesLazily(dxfPicked.map((o) => o.file));
    const supported = opened.filter((o) => isSupportedFile(o.file) || isModelSidecarFile(o.file));
    if (supported.length === 0) {
      reportFileOpenRejected(opened.map((o) => o.file));
      return;
    }

    const files = supported.map((o) => o.file);
    prepareAndRoute(files, supported.map((o) => o.handle));
  }, [prepareAndRoute, isSupportedFile, guardWebGpu]);

  // After a stale-deployment reload, reopen what was open (or ask for it).
  useReloadResume(webgpu.supported && !webgpu.checking, routeLoad, () => { void handleOpenClick(); });

  const handleStartBlank = useCallback(async () => {
    markLoadIntent();
    if (!guardWebGpu(() => { void handleStartBlank(); }, { replay: 'on-retry' })) return;
    try { await startBlankModel(loadFile); }
    catch (error) {
      console.error('[ViewportContainer] Start blank failed', error);
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }, [guardWebGpu, loadFile]);

  // Issue #540 "Merge Multilayer Walls" and the Fast/Exact mode take effect on a re-load of the
  // active model in place; one reload applies every load-time geometry setting. The earlier
  // recent-files-blob-cache source was unreliable (its 150 MB cap skips real models + a
  // fire-and-forget write races the reload), so it fell to window.location.reload() which
  // DROPPED the model — the "nothing loads" blank.
  const serverProcessedNotice = useCallback(() => toast.info(t('mergeLayersBanner.serverProcessed')), [t]);
  const handleGeometrySettingsReload = useCallback(
    () => reloadActiveModelInPlace(loadFile, serverProcessedNotice),
    [loadFile, serverProcessedNotice],
  );
  // Check if any models are loaded (even if hidden) - used to show empty 3D vs starting UI
  const hasLoadedModels = storeModels.size > 0 || (geometryResult?.meshes && geometryResult.meshes.length > 0);

  const { hasTypeGeometry, sceneGeometry, geometryVersion, geometryReplacementVersion, typeHidden } = useFilteredGeometry(
    mergedGeometryResult, geometryContentVersion, typeVisibility, typeViewMode, structuralViewMode, retypedClasses);

  // Publish to the store so the toolbar can hide the Model/Types switch when
  // there is no type geometry to reveal.
  useEffect(() => {
    setHasTypeGeometry(hasTypeGeometry);
  }, [hasTypeGeometry, setHasTypeGeometry]);

  // 3D-context (Cesium) geometry must honour the SAME type visibility as the
  // WebGPU viewport, or openings/spaces hidden in 2D/3D reappear in the world
  // view (issue #1337: a 900 m-tall IfcOpeningElement roof-cutter rendered as
  // a giant salmon column). The viewport hides them by id on the GPU; the
  // Cesium GLB builder reads `geometryResult.meshes`, so it gets the list
  // without them. A list of references, built only while the world view is on.
  const cesiumGeometryResult = useMemo(() => {
    if (!cesiumEnabled || !mergedGeometryResult || !sceneGeometry) return null;
    const hidden = typeHidden.ids;
    return { ...mergedGeometryResult, meshes: hidden.size ? sceneGeometry.filter((mesh) => !hidden.has(mesh.expressId)) : sceneGeometry };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cesiumEnabled, mergedGeometryResult, sceneGeometry, geometryVersion, typeHidden]);

  const computedIsolatedIds = useVisibilityIsolation();

  const visibleResultEmpty = useMemo(() => isVisibleResultEmpty({
    ...useViewerStore.getState(), models: storeModels, geometryResult, hiddenEntities: withTypeHidden(hiddenEntities, typeHidden),
  }, {
    meshes: sceneGeometry,
    pointClouds: mergedPointClouds,
    isolatedIds: computedIsolatedIds,
    hasUnenumeratedInstances: [...storeModels].some(([id, model]) => model.visible
      && hasInstancedShards(id) && !model.geometryResult?.instancedGeometryHashes?.size),
    // Recheck the store snapshot on in-place geometry edits and structural view changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [storeModels, geometryResult, sceneGeometry, geometryVersion, mergedPointClouds,
    computedIsolatedIds, hiddenEntities, typeHidden, structuralViewMode, mutationVersion]);

  const showEmptyState = !hasLoadedModels && !loading;
  // Pre-warm WebGPU device, quantized pipelines, and LanePickPass behind the welcome
  // overlay on confirmed WebGPU browsers so reopening a model never stalls on init.
  const prewarmViewport = typeof GPUDevice === 'function' && webgpu.supported;

  return (
    <div
      className={`relative h-full w-full overflow-hidden ${showEmptyState ? 'bg-background text-foreground' : 'bg-canvas'}`}
      data-viewport
    >
      {/* Cesium 3D world context overlay — rendered behind the WebGPU canvas (web only) */}
      {!showEmptyState && cesiumEnabled && georef && (
        <Suspense fallback={
          <HudItem region="top-left" order={2}>
            <HudChip icon={<Spinner size="sm" className="text-muted-foreground" />}>
              <output>{t('cesiumGeo.overlay.loadingLabel')}</output>
            </HudChip>
          </HudItem>
        }>
          <CesiumOverlay
            mapConversion={georef.mapConversion}
            cameraMapConversion={georef.baseMapConversion}
            projectedCRS={georef.projectedCRS}
            coordinateInfo={georef.coordinateInfo}
            geometryResult={cesiumGeometryResult}
            computedIsolatedIds={computedIsolatedIds}
            lengthUnitScale={georef.lengthUnitScale}
            storeyElevations={georef.storeyElevations}
          />
        </Suspense>
      )}
      {!showEmptyState && georef?.mapConversion && georef.baseMapConversion && (
        <CesiumPlacementGizmoHost
          modelId={georef.sourceModelId}
          mapConversion={georef.mapConversion}
          baseMapConversion={georef.baseMapConversion}
          projectedCRS={georef.projectedCRS}
          coordinateInfo={georef.coordinateInfo}
          lengthUnitScale={georef.lengthUnitScale}
          storeyElevations={georef.storeyElevations}
          typeHidden={typeHidden}
          computedIsolatedIds={computedIsolatedIds}
        />
      )}
      {(!showEmptyState || (prewarmViewport && !prewarmFailed && !activeRendererFailed)) && (
        <div className={showEmptyState ? 'absolute inset-0 invisible pointer-events-none' : 'h-full w-full'}>
          <ChunkErrorBoundary label="3D view"><Suspense fallback={null}>
            <Viewport
              key={prewarmFailed ? 'retry-after-prewarm' : 'viewport'}
              prewarming={showEmptyState}
              onRendererHealthChange={onRendererHealthChange}
              geometry={sceneGeometry}
              typeHidden={typeHidden}
              geometryVersion={geometryVersion}
              geometryReplacementVersion={geometryReplacementVersion}
              geometryContentVersion={geometryContentVersion}
              pointClouds={mergedPointClouds}
              coordinateInfo={mergedGeometryResult?.coordinateInfo}
              sectionCoordinateInfo={placedCoordinateInfo}
              computedIsolatedIds={computedIsolatedIds}
              modelIdToIndex={modelIdToIndex}
              cesiumActive={cesiumEnabled && georef !== null}
              releaseGeometryAfterStream={false}
              onGeometryReleased={releaseGeometryMemory}
            />
          </Suspense></ChunkErrorBoundary>
        </div>
      )}
      {showEmptyState ? (
        <>

        {isFeatureEnabled('files.local') && <input
          ref={fileInputRef}
          type="file"
          accept={FILE_ACCEPT}
          multiple
          onChange={handleFileSelect}
          className="hidden"
        />}

        {/* Drop overlay — full window, since the whole window is the drop target (#5845) */}
        {isDragging && createPortal(
          <div className="pointer-events-none fixed inset-0 z-(--z-modal) bg-primary/10 backdrop-blur-[2px] flex items-center justify-center p-8">
            <div className="border-4 border-dashed border-primary bg-popover/90 p-12 max-w-2xl w-full text-center shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] dark:shadow-[8px_8px_0px_0px_rgba(255,255,255,1)] transition-all">
              <Upload className="h-20 w-20 mx-auto text-primary mb-6" />
              <p className="text-3xl font-black uppercase tracking-tight text-primary">{t('viewportLighting.container.emptyState.dropOverlay.title')}</p>
            </div>
          </div>,
          document.body,
        )}

        {/* WebGPU Not Supported Banner — compact on mobile; tokens, not the hard-coded Tokyo Night hex (#5504). */}
        {!webgpu.checking && !webgpu.supported && (
          <div className="absolute top-0 left-0 right-0 z-(--z-float) max-h-[40vh] overflow-auto">
            {/* Hazard stripes background */}
            <div
              className="absolute inset-0 opacity-10"
              style={{ backgroundImage: 'repeating-linear-gradient(-45deg, transparent, transparent 10px, var(--color-destructive) 10px, var(--color-destructive) 20px)' }}
            />
            <div className="relative border-b-4 border-destructive bg-background px-4 py-5">
              <div className="max-w-3xl mx-auto flex items-start gap-4">
                {/* Icon container with brutalist frame */}
                <div className="flex-shrink-0 border-2 border-destructive p-2 bg-destructive/10">
                  <AlertTriangle className="h-6 w-6 text-destructive" />
                </div>

                <div className="flex-1 min-w-0">
                  <h2 className="font-black text-lg uppercase tracking-wider text-destructive mb-1">
                    {t('viewportLighting.container.emptyState.webgpuBanner.heading')}
                  </h2>
                  <p className="font-mono text-sm text-foreground/80 leading-relaxed">
                    {webGpuBannerBlurb(webgpu.category, t)}
                    {webgpu.reason && (
                      <span className="block mt-1 text-muted-foreground">
                        {webgpu.reason}
                      </span>
                    )}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <a
                      href="https://caniuse.com/webgpu"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-mono uppercase tracking-wide border border-border text-primary hover:border-primary hover:bg-primary/10 transition-colors"
                    >
                      {t('viewportLighting.container.emptyState.webgpuBanner.checkBrowserSupport')}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                    <span className="inline-flex items-center px-3 py-1 text-xs font-mono text-muted-foreground border border-border">
                      {t('viewportLighting.container.emptyState.webgpuBanner.supportedBrowsers')}
                    </span>
                  </div>

                  {/* Troubleshooting Section */}
                  <button
                    onClick={() => setShowTroubleshooting(!showTroubleshooting)}
                    className="mt-4 flex items-center gap-2 text-xs font-mono uppercase tracking-wide text-foreground hover:text-foreground transition-colors"
                  >
                    <ChevronDown className={`h-4 w-4 transition-transform ${showTroubleshooting ? 'rotate-180' : ''}`} />
                    {showTroubleshooting
                      ? t('viewportLighting.container.emptyState.webgpuBanner.hideTroubleshooting')
                      : t('viewportLighting.container.emptyState.webgpuBanner.showTroubleshooting')}
                  </button>

                  {showTroubleshooting && (
                    <WebGpuTroubleshootingDetails category={webgpu.category} />
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* One load-error card for every failed open attempt (#5851) —
            picker, drop, ?model= autoload — shown here too since a failure
            with nothing loaded yet renders THIS branch, not ViewportOverlays'. */}
        <ViewportLoadErrorCard />

        {/* Empty state content — mobile-optimized padding and scrollable.
            The scroll container must NOT center via justify-center: a flex
            child taller than an overflow-auto parent gets its top clipped
            beyond scroll reach (the logo used to vanish under the toolbar
            on short viewports). Instead an inner min-h-full column centers
            when there is room and grows scrollably from the top when not. */}
        <div className={`absolute inset-0 z-(--z-scene) overflow-auto px-4 pb-4 pt-16 md:p-8 ${!webgpu.checking && !webgpu.supported ? 'pt-[min(40vh,14rem)] md:pt-[min(40vh,14rem)]' : ''}`}>
          <div className="min-h-full w-full flex flex-col items-center justify-center">

          {/* The start screen — its own modules (#5119) so this file's
              frozen size budget never has to grow for it. */}
          <ViewportWelcome
            webgpu={webgpu}
            onOpenClick={() => { void handleOpenClick(); }}
            onStartBlank={() => { void handleStartBlank(); }}
            loadFile={loadWelcomeFile}
          />

          </div>
        </div>
        </>
      ) : (
        <>
      {scanRunActive && <Suspense fallback={null}><ScanDetectionOverlay /></Suspense>}
      {/* Drop overlay for a loaded file - "Add Model"; `status-ok` (tokens, #5504) sets it apart from the plain overlay above. */}
      {isDragging && createPortal(
        <div className="pointer-events-none fixed inset-0 z-(--z-modal) bg-status-ok/10 backdrop-blur-[2px] flex items-center justify-center">
          <div className="bg-background border-4 border-dashed border-status-ok p-8 shadow-2xl">
            <div className="text-center">
              <Plus className="h-12 w-12 mx-auto text-status-ok mb-4" />
              <p className="text-xl font-black uppercase text-status-ok">{t('viewportLighting.container.dropOverlay.addModelTitle')}</p>
              <p className="text-sm font-mono text-muted-foreground mt-2">
                {t('viewportLighting.container.dropOverlay.addModelSubtitle', { count: models.size })}
              </p>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* ONE scene-overlay kernel per viewport (#5486, #5511, #5512, was
          two roots until `ToolOverlays` (#5502) consolidated here). */}
      <SceneOverlayRoot>
        <AnnotationLayerHost />
        <CollabPresenceLayerHost />
        {bcfOverlayVisible && <Suspense fallback={null}><BCFOverlay /></Suspense>}
        <BasepointOverlayHost />
        <StructuralGlyphLayer isolatedIds={computedIsolatedIds} />
        <ZoneOverlayHost />
        <MeasurementSceneLayerHost />
        <ToolOverlays />
      </SceneOverlayRoot>
      <ViewportOverlays />
      {/* Issue #540: non-modal "reload to apply" banner anchored to the
          top of the canvas. Only renders when the user has flipped the
          merge-layers toggle while a model is in scope. `onReload` re-loads the
          model in place (full page reload would drop it — no boot auto-restore). */}
      <MergeLayersBanner onReload={handleGeometrySettingsReload} />
      <GeometryModeBanner onReload={handleGeometrySettingsReload} />
      <UnboundedStreamingBanner />
      {/* #7955 M2: the retained chip + panel; `null` (nothing) in a default build. */}
      {retainedKernel && <retainedKernel.Chip reload={loadFile} />}
      {/* #5175: offers a retry with a user-chosen linear unit when a LandXML
          load refuses because the source declares no <Units>. */}
      <LandXmlUnitsRefusalPromptHost />
      {/* A federated LandXML that would align under an assumption the user can choose. */}
      <LandXmlAssumptionRefusalPromptSlot />
      <VisibilityChips />
      <EmptyVisibilityNotice visible={visibleResultEmpty} />
      <ZoneAssignmentSyncHost />
      <DrawingRuntimeHost mergedGeometry={mergedGeometryResult} computedIsolatedIds={computedIsolatedIds} />
      <SolarStudyHost georef={georef} />
        </>
      )}
      <Toaster variant="absolute" />
    </div>
  );
}
