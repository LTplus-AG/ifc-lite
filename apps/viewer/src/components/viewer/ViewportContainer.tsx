/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { usePlacementCoordinateInfo } from '@/hooks/usePlacementCoordinateInfo';
import { useFederatedGeometry } from './useFederatedGeometry';
import { useFilteredGeometry } from './useFilteredGeometry';
import { withTypeHidden } from './type-hidden-index.js';
import { modelIndices, stampModelIndex } from '@/lib/model-placement/model-indices';
import { Suspense, useMemo, useRef, useState, useCallback, useEffect } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { createPortal } from 'react-dom';
import { useLevelDisplayEffect } from '@/hooks/useLevelDisplayEffect';
import { useAuthoredGridOverlay } from './useAuthoredGridOverlay';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { ViewportOverlays } from './ViewportOverlays';
import { useTranslation } from '@/i18n';
import { MergeLayersBanner } from './MergeLayersBanner';
import { GeometryModeBanner } from './GeometryModeBanner';
import { UnboundedStreamingBanner } from './UnboundedStreamingBanner';
import { retainedKernel } from '@ifc-lite/viewer-retained';
import { LandXmlAssumptionRefusalPromptSlot } from './LandXmlGeorefAssumptionsLazy';
import { HudChip } from '@/components/viewport-ui/hud/HudChip';
import { HudItem } from '@/components/viewport-ui/hud/HudItem';
import { Spinner } from '@/components/ui/spinner';
import { SelectionSwitchedOffChip } from '@/components/viewport-ui/hud/SelectionSwitchedOffChip';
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
import { useViewerStore, LiveViewerScope } from '@/store';
import { isMeshTypeVisible } from '@/store/typeVisibilityFilter';
import { useRetypedClasses } from '@/hooks/useViewerSelectors';
import { hasInstancedShards } from '@/store/instancedShardModels';
import { isVisibleResultEmpty } from '@/lib/visibility/effective-empty';
import { useVisibilityIsolation } from '@/hooks/useVisibilityIsolation';
import { EmptyVisibilityNotice } from './EmptyVisibilityNotice';
import { useIfc } from '@/hooks/useIfc';
import { useWebGpuOpenGuard } from '@/hooks/useWebGpuOpenGuard';
import { Toaster } from '@/components/ui/toast';
import { Plus } from 'lucide-react';
import type { PointCloudAsset } from '@ifc-lite/geometry';
import { useViewportGeoreference } from './useViewportGeoreference';
import { useViewportFileIngestion } from './useViewportFileIngestion';
import { ViewportEmptyState } from './ViewportEmptyState';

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

  const { loadFile, loading, loadFilesSequentially, loadFederatedIfcx, addModel } = useIfc();
  const releaseGeometryMemory = useViewerStore((s) => s.releaseGeometryMemory);
  const typeVisibility = useViewerStore((s) => s.typeVisibility);
  const structuralViewMode = useViewerStore((s) => s.structuralViewMode);
  const retypedClasses = useRetypedClasses();
  const typeViewMode = useViewerStore((s) => s.typeViewMode);
  const setHasTypeGeometry = useViewerStore((s) => s.setHasTypeGeometry);
  const hiddenEntities = useViewerStore((s) => s.hiddenEntities);
  const bcfOverlayVisible = useViewerStore((s) => s.bcfOverlayVisible);
  const cesiumEnabled = useViewerStore((s) => s.cesiumEnabled);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const [prewarmFailed, setPrewarmFailed] = useState(false);
  const [activeRendererFailed, setActiveRendererFailed] = useState(false);
  const onRendererHealthChange = useCallback((status: 'ready' | 'prewarm-failed' | 'active-failed') => {
    if (status === 'prewarm-failed') setPrewarmFailed(true);
    setActiveRendererFailed(status === 'active-failed');
  }, []);
  const webGpuGuard = useWebGpuOpenGuard();
  const { webgpu } = webGpuGuard;
  const { t } = useTranslation();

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

  const georef = useViewportGeoreference(storeModels, ifcDataStore, mergedGeometryResult?.coordinateInfo);

  const {
    fileInputRef,
    isDragging,
    loadWelcomeFile,
    handleFileSelect,
    handleOpenClick,
    handleStartBlank,
    handleGeometrySettingsReload,
  } = useViewportFileIngestion(
    { loadFile, loadFilesSequentially, loadFederatedIfcx, addModel },
    webGpuGuard,
  );
  // Check if any models are loaded (even if hidden) - used to show empty 3D vs starting UI
  const hasLoadedModels = storeModels.size > 0 || (geometryResult?.meshes && geometryResult.meshes.length > 0);

  const renderGeometry = useMemo(() => {
    if (!mergedGeometryResult) return null;
    const displayOnly = storeModels.size > 0
      ? [...storeModels.values()].flatMap(model => model.visible && model.geometryResult?.displayOnlyMeshes
        ? stampModelIndex(model.geometryResult.displayOnlyMeshes, modelIdToIndex.get(model.id) ?? 0)
        : [])
      : geometryResult?.displayOnlyMeshes ?? [];
    return displayOnly.length
      ? { ...mergedGeometryResult, meshes: [...mergedGeometryResult.meshes, ...displayOnly] }
      : mergedGeometryResult;
    // In-place mesh appends bump the version even when the geometry reference is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergedGeometryResult, storeModels, geometryResult, modelIdToIndex, geometryContentVersion]);
  const { hasTypeGeometry, sceneGeometry, geometryVersion, geometryReplacementVersion, typeHidden } = useFilteredGeometry(
    renderGeometry, geometryContentVersion, typeVisibility, typeViewMode, structuralViewMode, retypedClasses);

  // Publish to the store so the toolbar can hide the Model/Types switch when
  // there is no type geometry to reveal.
  useEffect(() => {
    setHasTypeGeometry(hasTypeGeometry);
  }, [hasTypeGeometry, setHasTypeGeometry]);

  // 3D-context (Cesium) geometry must honour the SAME type visibility as the
  // WebGPU viewport, or openings/spaces hidden in 2D/3D reappear in the world
  // view (issue #1337: a 900 m-tall IfcOpeningElement roof-cutter rendered as
  // a giant salmon column). The viewport hides them by id on the GPU; the
  // Cesium GLB builder gets the whole list and the same ids, because a reopened
  // model's stored shapes join the list only there (#14770).
  const cesiumGeometryResult = useMemo(() => {
    if (!cesiumEnabled || !mergedGeometryResult || !sceneGeometry) return null;
    return { ...mergedGeometryResult, meshes: sceneGeometry };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cesiumEnabled, mergedGeometryResult, sceneGeometry, geometryVersion]);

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
            geometryResult={cesiumGeometryResult} typeHidden={typeHidden}
            computedIsolatedIds={computedIsolatedIds}
            lengthUnitScale={georef.lengthUnitScale}
            storeyElevations={georef.storeyElevations}
          />
        </Suspense>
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
        <ViewportEmptyState
          webgpu={webgpu}
          isDragging={isDragging}
          fileInputRef={fileInputRef}
          onFileSelect={handleFileSelect}
          onOpenClick={() => { void handleOpenClick(); }}
          onStartBlank={() => { void handleStartBlank(); }}
          loadWelcomeFile={loadWelcomeFile}
        />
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
        {georef?.mapConversion && georef.baseMapConversion && (
          <CesiumPlacementGizmoHost
            typeHidden={typeHidden}
            computedIsolatedIds={computedIsolatedIds}
            modelId={georef.sourceModelId}
            mapConversion={georef.mapConversion}
            baseMapConversion={georef.baseMapConversion}
            projectedCRS={georef.projectedCRS}
            coordinateInfo={georef.coordinateInfo}
            lengthUnitScale={georef.lengthUnitScale}
            storeyElevations={georef.storeyElevations}
          />
        )}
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
      <SelectionSwitchedOffChip />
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
