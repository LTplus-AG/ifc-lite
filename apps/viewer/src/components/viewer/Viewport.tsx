/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { releaseContextBudgetsAfterRendererDestroyed } from '@/lib/site-context/context-budget-session';

/**
 * 3D viewport component
 */

import { useCallback, useEffect, useEffectEvent, useRef, useState, useMemo } from 'react';
import { Renderer } from '@ifc-lite/renderer/core';
import type { MeshData, CoordinateInfo, PointCloudAsset } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { isGeometryLoadStreaming } from '@/lib/pick-gating';
import { isTextEntryElement } from '@/lib/keyboard-event';
import { effectiveIsolatedIds } from '@/lib/effective-isolation';
import {
  useSelectionState,
  useVisibilityState,
  useToolState,
  useCameraState,
  useIfcDataState,
} from '../../hooks/useViewerSelectors.js';
import { useModelSelection } from '../../hooks/useModelSelection.js';
import { forgetAppliedRenderPaths } from '../../utils/hugeGeometryConfig.js';
import { isGpuTessellationEnabled } from '../../utils/gpuTessellationConfig.js';
import { hasPendingMeasurementState } from '../../utils/viewportUtils.js';
import { registerAgentViewportHost } from '@/lib/agent-bridge/viewport-host';
import { setGlobalCanvasRef, setGlobalRendererRef, markGlobalRendererConfigured, markGlobalRendererFailed, clearGlobalRefs } from '@/lib/renderer-ref';
import { clearViewportDebugHooks } from '@/lib/viewport-debug-hooks';
import { useTranslation } from '@/i18n';
import { SceneOverlayRoot } from '@/components/viewport-ui/scene/SceneOverlayRoot';
import { RectSelectionOverlay, type RectSelectionRect } from './RectSelectionOverlay.js';
import { SpaceMouseControlsHost } from './SpaceMouseControlsHost.js';
import {
  CentrelineOverlayHost,
  DxfUnderlay3DHost,
  ViewportAppearanceHost,
  ViewportClashOverlaysHost,
  ViewportModelAssetsHost,
  ViewportModelOverlaysHost,
} from './ViewportRendererLazyHosts.js';
import { subscribeViewportHealth } from './device-loss-report.js';
import { useAuthoringOverlay } from './useAuthoringOverlay.js';
import type { TypeHiddenIds } from './type-hidden-index.js';
import { observeViewportCanvas } from './viewportCanvasObserver';
import { configureInitializedRenderer } from './viewport/configure-viewport-renderer.js';
import { createViewportCameraCallbacks } from './viewport/viewport-camera-callbacks.js';
import { useViewportLighting } from './viewport/useViewportLighting.js';
import { useViewportControllerRefs } from './viewport/useViewportControllerRefs.js';
import { useViewportRuntimeHooks } from './viewport/useViewportRuntimeHooks.js';
import { startupRefusal } from '@/lib/startup-refusals';
import { refusalFrom, shownRefusal, type Refusal } from '@/lib/refusal';

interface ViewportProps {
  geometry: MeshData[] | null;
  /** Ids type visibility hides; every mesh is uploaded whatever they say (#10264). */
  typeHidden?: TypeHiddenIds;
  /** Reused-array updates and changes to existing mesh uploads (#7047). */
  geometryVersion?: number;
  geometryReplacementVersion?: number;
  /** Bumps when mesh data was mutated in place (realignFederation): the streaming hook re-uploads. */
  geometryContentVersion?: number;
  /** Point cloud assets aggregated across visible federated models. */
  pointClouds?: ReadonlyArray<PointCloudAsset> | null;
  coordinateInfo?: CoordinateInfo;
  sectionCoordinateInfo?: CoordinateInfo;
  computedIsolatedIds?: Set<number> | null;
  modelIdToIndex?: Map<string, number>;
  /** When true, the WebGPU canvas clears transparent so the CesiumJS globe behind it is visible. */
  cesiumActive?: boolean;
  prewarming?: boolean;
  onRendererHealthChange?: (status: 'ready' | 'prewarm-failed' | 'active-failed') => void;
  releaseGeometryAfterStream?: boolean;
  onGeometryReleased?: () => void;
}

export function Viewport({
  geometry, typeHidden,
  geometryVersion, geometryReplacementVersion, geometryContentVersion,
  pointClouds,
  coordinateInfo, sectionCoordinateInfo,
  computedIsolatedIds,
  modelIdToIndex,
  cesiumActive, prewarming = false, onRendererHealthChange,
  releaseGeometryAfterStream = false, onGeometryReleased,
}: ViewportProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const annotationLineVertexCountRef = useRef(0);
  const gridLineVertexCountRef = useRef(0);
  const [isInitialized, setIsInitialized] = useState(false);
  const [gpuRecoveryEpoch, setGpuRecoveryEpoch] = useState(0);
  const [initError, setInitError] = useState<Refusal | null>(null);
  const [rectSelection, setRectSelection] = useState<RectSelectionRect | null>(null);
  const { t } = useTranslation();

  const focusViewportForKeyboardShortcuts = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement && activeElement !== canvas && isTextEntryElement(activeElement)) {
      activeElement.blur();
    }

    if (document.activeElement !== canvas) {
      canvas.focus({ preventScroll: true });
    }
  }, []);

  const { selectedEntityId, selectedEntityIds, setSelectedEntityId, models } = useSelectionState();
  const selectedEntity = useViewerStore((s) => s.selectedEntity);
  useModelSelection();

  const selectedModelIndex = models.size > 1 && selectedEntity && modelIdToIndex
    ? modelIdToIndex.get(selectedEntity.modelId) ?? undefined
    : undefined;

  const { hiddenEntities, isolatedEntities: storeIsolatedEntities, ghostExceptEntities } = useVisibilityState(typeHidden);
  const isolatedEntities = effectiveIsolatedIds(computedIsolatedIds, storeIsolatedEntities);

  const {
    activeTool,
    sectionPlane,
    sectionPickMode,
    setSectionPlaneFromFace,
    setSectionPickMode,
    setSectionPickPreview,
  } = useToolState();

  const { updateCameraRotationRealtime, updateScaleRealtime, setCameraCallbacks } = useCameraState();
  const { ifcDataStore } = useIfcDataState();

  const sectionRange = useMemo(() => {
    const bounds = (sectionCoordinateInfo ?? coordinateInfo)?.shiftedBounds;
    if (!bounds) return null;
    const axisKey = sectionPlane.axis === 'side' ? 'x' : sectionPlane.axis === 'down' ? 'y' : 'z';
    const min = bounds.min[axisKey];
    const max = bounds.max[axisKey];
    return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
  }, [coordinateInfo, sectionCoordinateInfo, sectionPlane.axis]);

  const lighting = useViewportLighting({
    rendererRef, isInitialized, gpuRecoveryEpoch, cesiumActive, pointClouds,
    sectionPlaneEnabled: sectionPlane.enabled, hiddenEntities, isolatedEntities,
  });

  const refs = useViewportControllerRefs({
    canvasRef, rendererRef, isInitialized, geometry, typeHidden,
    coordinateInfo, sectionCoordinateInfo, cesiumActive,
    hiddenEntities, isolatedEntities, ghostExceptEntities,
    selectedEntityId, selectedEntityIds, selectedModelIndex, ifcDataStore,
    activeTool, sectionPlane, sectionRange, sectionPickMode, setSectionPickMode,
  });

  const authoringOverlay = useAuthoringOverlay(rendererRef); // command ghosts (#6232)

  // Helper: calculate scale bar value (world-space size for 96px scale bar)
  const calculateScale = () => {
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    if (!canvas || !renderer) return;

    const camera = renderer.getCamera();
    const viewportHeight = canvas.clientHeight; // CSS px, like the 96px bar (#5383)
    if (viewportHeight <= 0) return;
    const scaleBarPixels = 96; // w-24 = 6rem = 96px

    const worldSize = camera.getProjectionMode() === 'orthographic'
      ? (scaleBarPixels / viewportHeight) * (camera.getOrthoSize() * 2)
      : (scaleBarPixels / viewportHeight) * (camera.getDistance() * Math.tan(camera.getFOV() / 2) * 2);
    updateScaleRealtime(worldSize);
  };

  // Helper: get pick options with visibility filtering
  const getPickOptions = () => ({
    // `isStreaming` gates picking off during an active load. It must stay
    // false once a load has finished — a federated georef model leaves
    // `progress` stuck at 90%, which would otherwise disable picking forever
    // for every loaded model (#1570). See isGeometryLoadStreaming.
    isStreaming: isGeometryLoadStreaming(useViewerStore.getState()),
    hiddenIds: refs.hiddenEntitiesRef.current,
    isolatedIds: refs.isolatedEntitiesRef.current,
  });

  const hasPendingMeasurements = () => hasPendingMeasurementState(useViewerStore.getState());

  // Capture whether this initialization was speculative, even if the file
  // opens before the asynchronous device initialization fails.
  const captureRendererFailure = useEffectEvent(() => {
    const status = prewarming ? 'prewarm-failed' : 'active-failed';
    return () => { onRendererHealthChange?.(status); return status; };
  });
  const reportRendererReady = useEffectEvent(() => onRendererHealthChange?.('ready'));
  const retirePrewarm = useEffectEvent(() => {
    if (!prewarming || !onRendererHealthChange) return false;
    onRendererHealthChange('prewarm-failed');
    return true;
  });

  // ===== Renderer initialization =====
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    setIsInitialized(false);
    setInitError(null);
    const rendererFailed = captureRendererFailure();

    let aborted = false;
    let resizeObserver: ResizeObserver | null = null;
    let unsubscribeViewportHealth: (() => void) | null = null;

    const renderer = new Renderer(canvas, { gpuTessellation: isGpuTessellationEnabled() });
    rendererRef.current = renderer;

    setGlobalCanvasRef(canvasRef);
    setGlobalRendererRef(rendererRef, { awaitingConfiguration: true });
    const unregisterAgentViewport = registerAgentViewportHost({ canvas, renderer, getPickOptions });

    renderer.init().then(() => {
      if (aborted) return;
      configureInitializedRenderer(renderer, {
        hiddenEntitiesRef: refs.hiddenEntitiesRef,
        isolatedEntitiesRef: refs.isolatedEntitiesRef,
        annotationLineVertexCountRef,
        gridLineVertexCountRef,
      });
      setIsInitialized(true);
      reportRendererReady();

      const renderCurrent = () => {
        renderer.requestRender();
      };
      setCameraCallbacks(createViewportCameraCallbacks({
        canvas,
        canvasRef,
        renderer,
        rendererRef,
        geometryRef: refs.geometryRef,
        typeHiddenRef: refs.typeHiddenRef,
        geometryBoundsRef: refs.geometryBoundsRef,
        hiddenEntitiesRef: refs.hiddenEntitiesRef,
        isolatedEntitiesRef: refs.isolatedEntitiesRef,
        ifcDataStoreRef: refs.ifcDataStoreRef,
        coordinateInfoRef: refs.coordinateInfoRef,
        selectedEntityIdRef: refs.selectedEntityIdRef,
        selectedEntityIdsRef: refs.selectedEntityIdsRef,
        clashHighlightColorsRef: refs.clashHighlightColorsRef,
        authoringOverlay,
        updateCameraRotationRealtime,
        calculateScale,
        getPickOptions,
      }));

      // Without this subscriber, device loss (#2229) and render degradation
      // (#2417) leave a viewer that silently stopped drawing.
      unsubscribeViewportHealth = subscribeViewportHealth(renderer, undefined, () => {
        if (aborted) return;
        markGlobalRendererConfigured(renderer);
        reportRendererReady();
        setGpuRecoveryEpoch((epoch) => epoch + 1);
      }, () => (aborted ? undefined : captureRendererFailure()), () => !aborted && retirePrewarm());

      // Re-render on resize; a resize also ends Point mode's Live (#8886).
      resizeObserver = observeViewportCanvas(canvas, refs.lastCameraStateRef, () => {
        if (!aborted) renderCurrent();
      });

      renderCurrent();
    }).catch((err) => {
      if (aborted) return;
      const refusal = err instanceof Error ? refusalFrom(err) : startupRefusal('start.renderer');
      console.error('[Viewport] Renderer init failed:', refusal.reason);
      setInitError(refusal);
      // A speculative viewport is replaced by a fresh one, so a load that waits keeps waiting.
      if (rendererFailed() === 'active-failed') markGlobalRendererFailed(renderer, refusal.reason);
    });

    return () => {
      aborted = true;
      unregisterAgentViewport();
      // eslint-disable-next-line react-hooks/exhaustive-deps -- The frame to cancel is the latest one, not the one at setup.
      if (refs.animationFrameRef.current !== null) {
        // eslint-disable-next-line react-hooks/exhaustive-deps -- As above: the latest frame.
        cancelAnimationFrame(refs.animationFrameRef.current);
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      unsubscribeViewportHealth?.();
      setIsInitialized(false);
      rendererRef.current = null;
      const disposedScene = renderer.getScene();
      renderer.destroy();
      releaseContextBudgetsAfterRendererDestroyed(disposedScene, new Set(useViewerStore.getState().models.keys()));
      forgetAppliedRenderPaths();
      clearGlobalRefs();
      clearViewportDebugHooks();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- One renderer per canvas: a re-run destroys it and drops the model. The callbacks read refs.
  }, [setSelectedEntityId]);

  useViewportRuntimeHooks({
    canvasRef, rendererRef, isInitialized, prewarming, gpuRecoveryEpoch,
    geometry, typeHidden, geometryVersion, geometryReplacementVersion, geometryContentVersion,
    coordinateInfo, models, modelIdToIndex, releaseGeometryAfterStream, onGeometryReleased,
    hiddenEntities, isolatedEntities, ghostExceptEntities,
    selectedEntityId, selectedEntityIds, selectedModelIndex,
    activeTool, sectionPlane, sectionRange,
    setSectionPlaneFromFace, setSectionPickMode, setSectionPickPreview,
    updateCameraRotationRealtime, setRectSelection,
    calculateScale, getPickOptions, hasPendingMeasurements,
    refs, lighting,
  });

  const canvasStyle = cesiumActive ? { opacity: 0 } : undefined;

  return (
    <div className="relative w-full h-full">
      <canvas
        ref={canvasRef}
        data-viewport="main"
        tabIndex={-1}
        className={`w-full h-full block ${cesiumActive ? 'relative z-1' : ''}`}
        style={{ touchAction: 'none', ...canvasStyle }}
        onPointerDown={focusViewportForKeyboardShortcuts}
      />
      {initError && (
        <div className="absolute inset-0 flex items-center justify-center bg-background/90 z-50 p-4">
          <div className="text-center max-w-sm space-y-3">
            <div className="mx-auto w-12 h-12 rounded-full bg-destructive/10 flex items-center justify-center">
              <svg className="h-6 w-6 text-destructive" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
              </svg>
            </div>
            <p className="font-semibold text-sm">{t('viewportLighting.viewport.renderFailed.title')}</p>
            <p className="text-xs text-muted-foreground">{shownRefusal(initError, t)}</p>
            <p className="text-xs text-muted-foreground">{t('viewportLighting.viewport.renderFailed.browserHint')}</p>
          </div>
        </div>
      )}
      <SceneOverlayRoot>
        <RectSelectionOverlay rect={rectSelection} />
      </SceneOverlayRoot>
      <ViewportModelOverlaysHost
        rendererRef={rendererRef}
        isInitialized={isInitialized}
        gpuRecoveryEpoch={gpuRecoveryEpoch}
        coordinateInfo={coordinateInfo}
        sectionPlane={sectionPlane}
        sectionRange={sectionRange}
        hiddenEntities={hiddenEntities}
        isolatedEntities={isolatedEntities}
        annotationLineVertexCountRef={annotationLineVertexCountRef}
        gridLineVertexCountRef={gridLineVertexCountRef}
      />
      <ViewportModelAssetsHost
        rendererRef={rendererRef}
        isInitialized={isInitialized}
        gpuRecoveryEpoch={gpuRecoveryEpoch}
        pointClouds={pointClouds}
        geometry={geometry}
        modelIdToIndex={modelIdToIndex}
        hasMeshes={(geometry?.length ?? 0) > 0}
      />
      <ViewportAppearanceHost rendererRef={rendererRef} isInitialized={isInitialized} />
      <ViewportClashOverlaysHost rendererRef={rendererRef} isInitialized={isInitialized} gpuRecoveryEpoch={gpuRecoveryEpoch} />
      <DxfUnderlay3DHost rendererRef={rendererRef} coordinateInfo={coordinateInfo} isInitialized={isInitialized} recoveryEpoch={gpuRecoveryEpoch} />
      <CentrelineOverlayHost rendererRef={rendererRef} isInitialized={isInitialized} recoveryEpoch={gpuRecoveryEpoch} />
      <SpaceMouseControlsHost
        rendererRef={rendererRef}
        isInitialized={isInitialized}
        geometryRef={refs.geometryRef}
        selectedEntityIdRef={refs.selectedEntityIdRef}
        calculateScale={calculateScale}
        getPickOptions={getPickOptions}
      />
    </div>
  );
}
