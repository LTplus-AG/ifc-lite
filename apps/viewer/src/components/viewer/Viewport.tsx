/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { loadedInstancedModelIndices } from '@/lib/visibility/model-hidden-entities.js';
import { useAppearanceReferences } from './useAppearanceReferences.js';
import { useAppearanceSourceGeometry } from './useAppearanceSourceGeometry.js';
import { createPlacedEntityBoundsLookup, placedBoundsExcludingTypes } from '@/lib/model-placement/selection-bounds';

/**
 * 3D viewport component
 */

import { useCallback, useEffect, useEffectEvent, useRef, useState, useMemo } from 'react';
import { Renderer, type VisualEnhancementOptions, type LightingEnvironment } from '@ifc-lite/renderer/core';
import type { MeshData, CoordinateInfo, PointCloudAsset } from '@ifc-lite/geometry';
import { applyViewpointToCamera } from '@/lib/presentation/apply-viewpoint';
import { useViewerStore, resolveEntityRef, type CameraViewpoint } from '@/store';
import { LIGHTING_PRESETS } from '@/lib/lighting-presets';
import { presetViewRotation } from '@/lib/preset-view-orientation';
import { rotateAboutVertical } from '@/lib/viewpoint-rotate-vertical';
import { isGeometryLoadStreaming } from '@/lib/pick-gating';
import { isTextEntryElement } from '@/lib/keyboard-event';
import { effectiveIsolatedIds } from '@/lib/effective-isolation';
import { composeLightingEnvironment } from '@/lib/compose-environment';
import { sunDirectionForTimeOfDay } from '@/lib/sun-time-of-day';
import {
  useSelectionState,
  useVisibilityState,
  useToolState,
  useMeasurementState,
  useCameraState,
  useHoverState,
  useThemeState,
  useContextMenuState,
  useColorUpdateState,
  useIfcDataState,
} from '../../hooks/useViewerSelectors.js';
import { useModelSelection } from '../../hooks/useModelSelection.js';
import { useLatestRef } from '../../hooks/useLatestRef.js';
import { useHoverOutline } from './useHoverOutline.js';
import { frameSelectionBounds } from '@/lib/clash/capture-framing';
import { fitAllBounds, hiddenModelIds, instancedPassDrawn, noModelShown } from '@/lib/visibility/visible-bounds';
import { gaussianFitBox } from '@/hooks/ingest/gaussianAssets';
import { typeNameOfGlobalId } from '@/store/globalId';
import { projectToCssScreen } from '../../utils/projectScreen.js';
import { getSpatialChunkingConfig } from '../../utils/spatialChunkConfig.js';
import { getGpuResidencyBudgetBytes, getHostResidencyBudgetBytes } from '../../utils/gpuBudgetConfig.js';
import { getLodScreenPx } from '../../utils/lodConfig.js';
import { isQuantizedEnabled } from '../../utils/quantizedConfig.js';
import { configureDrawStream } from '../../utils/drawStreamConfig.js';
import { configureGpuInstancing, configureKeyedInstancing } from '../../utils/gpuInstancingConfig.js';
import { forgetAppliedRenderPaths, recordAppliedRendererOptions, viewportRendererOptions } from '../../utils/hugeGeometryConfig.js';
import { unionEntityBounds, getThemeClearColor, hasPendingMeasurementState, type BoundingBox3D } from '../../utils/viewportUtils.js';
import { registerAgentViewportHost } from '@/lib/agent-bridge/viewport-host';
import { markGlobalRendererConfigured, setGlobalCanvasRef, setGlobalRendererRef, clearGlobalRefs } from '../../hooks/useBCF.js';
import { installViewportDebugHooks, clearViewportDebugHooks } from '@/lib/viewport-debug-hooks';
import { expandToGeometryBearingIds } from '../../utils/aggregation.js';
import { hasNoRenderableTarget } from '@/lib/presentation/resolvePresentationIds';
import { toGlobalIdFromModels } from '@/store/globalId';
import { currentLevelYForModels } from '@/lib/level-arrival';

import { useMouseControls, type MouseState } from './useMouseControls.js';
import { RectSelectionOverlay, type RectSelectionRect } from './RectSelectionOverlay.js';
import { SceneOverlayRoot } from '@/components/viewport-ui/scene';
import { useTouchControls, type TouchState } from './useTouchControls.js';
import { useKeyboardControls } from './useKeyboardControls.js';
import { useSpaceMouseControls } from './useSpaceMouseControls.js';
import { useAnimationLoop, type SunShadowSettings } from './useAnimationLoop.js';
import { visibleDirectSnapshotFit } from './sceneSnapshotOwnership.js';
import { useGeometryStreaming } from './useGeometryStreaming.js';
import { useModelAssetsSync } from './useModelAssetsSync.js';
import { useRenderUpdates } from './useRenderUpdates.js';
import {
  useSymbolicAnnotations,
  useSymbolicAnnotationsRichData,
  type SectionClipForGrid,
} from '../../hooks/useSymbolicAnnotations.js';
import { useAlignmentLines3D } from '../../hooks/useAlignmentLines3D.js';
import { useDxfUnderlays3DLines } from '../../hooks/useDxfUnderlay.js';
import { useLandXmlRendererOverlay } from '../../hooks/useLandXmlOverlayLines.js';
import { useCentrelineRendererOverlay } from '../../hooks/useCentrelineRendererOverlay.js';
import { selectPickedGlobalId, toggleGlobalIdInSelection } from './viewport-selection.js';
import { useDxfRendererOverlay } from './dxf-lines-3d-upload.js';
import { useViewportSymbolicUploads } from './useViewportSymbolicUploads.js';
import { subscribeViewportHealth } from './device-loss-report.js';
import { useAuthoringOverlay } from './useAuthoringOverlay.js';
import { useClashRendererOverlays } from './useClashRendererOverlays';
import { useTranslation } from '@/i18n';
import { createCentreSurfaceZoom } from './zoomSurface.js';
import type { MeasureCameraState } from './measureCameraState';
import type { TypeHiddenIds } from './type-hidden-index.js';
import { observeViewportCanvas } from './viewportCanvasObserver';
import { useViewportCursor } from './useViewportCursor.js';
import { deferSelectionFrameWhileHeld } from './heldSelection.js';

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
  onPrewarmFailure?: () => void;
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
  cesiumActive, prewarming = false, onPrewarmFailure,
  releaseGeometryAfterStream = false, onGeometryReleased,
}: ViewportProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const annotationLineVertexCountRef = useRef(0);
  const [isInitialized, setIsInitialized] = useState(false);
  const [gpuRecoveryEpoch, setGpuRecoveryEpoch] = useState(0);
  const [initError, setInitError] = useState<string | null>(null);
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

  // Selection state
  const { selectedEntityId, selectedEntityIds, setSelectedEntityId, models } = useSelectionState();
  const selectedEntity = useViewerStore((s) => s.selectedEntity);
  const appliedEntityLevelOffsets = useViewerStore((s) => s.appliedEntityLevelOffsets);

  // Sync selectedEntityId with model-aware selectedEntity for PropertiesPanel
  useModelSelection();

  // Compute selectedModelIndex for renderer (multi-model selection highlighting)
  const selectedModelIndex = models.size > 1 && selectedEntity && modelIdToIndex
    ? modelIdToIndex.get(selectedEntity.modelId) ?? undefined
    : undefined;

  // modelId → express-id offset, for re-homing a federated model's instanced
  // shard occurrences onto the ids `finalizeModel` assigned its flat meshes
  // (#1912). Derived from the same `models` map ViewportContainer's
  // `modelIdToIndex` comes from, so the two agree on every model in scope.
  const modelIdToOffset = useMemo(() => {
    const map = new Map<string, number>();
    for (const [modelId, model] of models) {
      map.set(modelId, model.idOffset ?? 0);
    }
    return map;
  }, [models]);

  // Geometry arriving after Exploded mode was applied must inherit the current
  // per-entity lift before its first renderer upload. Keep only offsets whose
  // source store still belongs to the current model instance (a replacement
  // model starts with native geometry).
  const currentLevelY = useMemo(
    () => currentLevelYForModels(models, appliedEntityLevelOffsets),
    [appliedEntityLevelOffsets, models],
  );

  // Hidden models retain their one-time instance uploads; useVisibilityState
  // masks them without changing user hides or isolation (#4428).
  const presentInstancedModelIndices = useMemo(
    () => loadedInstancedModelIndices(models, modelIdToIndex),
    [modelIdToIndex, models],
  );

  const appearanceSourceGeometry = useAppearanceSourceGeometry(models, modelIdToIndex, geometryContentVersion);

  // pickResult.expressId is a globalId (transformed at load time); the shared
  // click selection writes both selection channels (viewport-selection.ts).
  const handlePickForSelection = useCallback((pickResult: import('@ifc-lite/renderer/core').PickResult | null) => {
    selectPickedGlobalId(pickResult?.expressId ?? null);
  }, []);

  // Ref to always access latest handlePickForSelection from event handlers
  // (useMouseControls/useTouchControls capture this at effect setup time)
  const handlePickForSelectionRef = useRef(handlePickForSelection);
  useEffect(() => { handlePickForSelectionRef.current = handlePickForSelection; }, [handlePickForSelection]);

  // Orbit pivot is now set dynamically at the start of each orbit drag by
  // raycasting under the cursor (see useMouseControls/useTouchControls).
  // No need for selection-based orbit center — cursor-based is always better.

  // Multi-select handler: Ctrl+Click adds/removes from multi-selection (both channels).
  const handleMultiSelect = useCallback((globalId: number) => toggleGlobalIdInSelection(globalId), []);

  const handleMultiSelectRef = useRef(handleMultiSelect);
  useEffect(() => { handleMultiSelectRef.current = handleMultiSelect; }, [handleMultiSelect]);

  // Visibility state - use computedIsolatedIds from parent (includes storey selection)
  // Fall back to store isolation if computedIsolatedIds is not provided
  const { hiddenEntities, isolatedEntities: storeIsolatedEntities, ghostExceptEntities } = useVisibilityState(typeHidden);
  const isolatedEntities = effectiveIsolatedIds(computedIsolatedIds, storeIsolatedEntities);

  // Tool state — `sectionPickMode` arms a face-pick on the next click for
  // the section tool (issue #243); the action setters are forwarded into
  // the mouse-controls context.
  const {
    activeTool,
    sectionPlane,
    sectionPickMode,
    setSectionPlaneFromFace,
    setSectionPickMode,
    setSectionPickPreview,
  } = useToolState();

  // Camera state
  const { updateCameraRotationRealtime, updateScaleRealtime, setCameraCallbacks } = useCameraState();

  // Theme state
  const {
    theme,
    isMobile,
    visualEnhancementsEnabled,
    contactShadingQuality,
    contactShadingIntensity,
    contactShadingRadius,
    separationLinesEnabled,
    separationLinesQuality,
    separationLinesIntensity,
    separationLinesRadius,
  } = useThemeState();

  // Hover state
  const { setHoverState, clearHover } = useHoverState();

  // Context menu state
  const { openContextMenu } = useContextMenuState();

  // Measurement state
  const {
    activeMeasurement,
    startMeasurement,
    updateMeasurement,
    finalizeMeasurement,
    updateMeasurementScreenCoords,
    snapEnabled,
    setSnapTarget,
    setSnapVisualization,
    edgeLockState,
    setEdgeLock,
    updateEdgeLockPosition,
    clearEdgeLock,
    incrementEdgeLockStrength,
    measurementConstraintEdge,
    setMeasurementConstraintEdge,
    updateConstraintActiveAxis,
  } = useMeasurementState();

  // Color update state
  const {
    pendingColorUpdates,
    pendingMeshColorUpdates,
    pendingMeshRemovals,
    pendingMeshTranslations,
    pendingMeshRotations,
    clearPendingColorUpdates,
    clearPendingMeshColorUpdates,
    clearPendingMeshRemovals, pruneGeometryMeshes,
    clearPendingMeshTranslations,
    clearPendingMeshRotations,
  } = useColorUpdateState();

  // IFC data state
  const { ifcDataStore } = useIfcDataState();

  // Calculate section plane range based on actual geometry bounds for current axis
  const sectionRange = useMemo(() => {
    const bounds = (sectionCoordinateInfo ?? coordinateInfo)?.shiftedBounds;
    if (!bounds) return null;

    // Map semantic axis to coordinate axis
    const axisKey = sectionPlane.axis === 'side' ? 'x' : sectionPlane.axis === 'down' ? 'y' : 'z';

    const min = bounds.min[axisKey];
    const max = bounds.max[axisKey];

    return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
  }, [coordinateInfo, sectionCoordinateInfo, sectionPlane.axis]);

  // Theme-aware clear color ref (updated when theme changes); starts on the
  // dark canvas shell token until the theme effect runs.
  const clearColorRef = useRef<[number, number, number, number]>(getThemeClearColor('dark'));
  const visualEnhancement = useMemo<VisualEnhancementOptions>(() => ({
    enabled: isMobile ? false : visualEnhancementsEnabled,
    contactShading: {
      quality: isMobile ? 'off' : contactShadingQuality,
      intensity: contactShadingIntensity,
      radius: contactShadingRadius,
    },
    separationLines: {
      enabled: isMobile ? false : separationLinesEnabled,
      quality: isMobile ? 'low' : separationLinesQuality,
      intensity: isMobile ? Math.min(0.4, separationLinesIntensity) : separationLinesIntensity,
      radius: isMobile ? 1.0 : separationLinesRadius,
    },
  }), [
    visualEnhancementsEnabled,
    isMobile,
    contactShadingQuality,
    contactShadingIntensity,
    contactShadingRadius,
    separationLinesEnabled,
    separationLinesQuality,
    separationLinesIntensity,
    separationLinesRadius,
  ]);

  // Override clear color when Cesium overlay is active (transparent background)
  useEffect(() => {
    if (cesiumActive) {
      clearColorRef.current = [0, 0, 0, 0]; // fully transparent
    } else {
      clearColorRef.current = getThemeClearColor(theme);
    }
    rendererRef.current?.requestRender();
  }, [cesiumActive, theme]);

  // ── Lighting environment ───────────────────────────────────────────────
  // Compose the renderer's lighting from the active preset (which brings
  // its own sky — picking "Day" means day lighting AND a day sky), the
  // user's exposure trim, and (when the solar study runs) the true sun
  // position at the site. The sky pass must stay OFF while Cesium is
  // active — the WebGPU canvas composites over Cesium with a transparent
  // clear, and Cesium draws its own atmosphere.
  const envPreset = useViewerStore((s) => s.envPreset);
  const envExposure = useViewerStore((s) => s.envExposure);
  const envHardness = useViewerStore((s) => s.envHardness);
  const envSoftness = useViewerStore((s) => s.envSoftness);
  const solarEnabledForEnv = useViewerStore((s) => s.solarEnabled);
  const solarSunDirection = useViewerStore((s) => s.solarSunDirection);
  const solarSunAltitude = useViewerStore((s) => s.solarSunInfo?.altitude);
  const sunTimeEnabled = useViewerStore((s) => s.envSunTimeEnabled);
  const sunTime = useViewerStore((s) => s.envSunTime);

  const environment = useMemo<LightingEnvironment>(() => {
    const preset = LIGHTING_PRESETS[envPreset].environment;
    // Sun override precedence: a real georeferenced solar study wins; else the
    // manual "time of day" arc (#2670) for models without a site; else the
    // preset's own fixed sun.
    let solar: { sunDirection: [number, number, number]; altitudeDeg: number } | null = null;
    if (solarEnabledForEnv && solarSunDirection) {
      solar = {
        sunDirection: solarSunDirection,
        altitudeDeg: solarSunAltitude
          ?? Math.asin(Math.max(-1, Math.min(1, solarSunDirection[1]))) * (180 / Math.PI),
      };
    } else if (sunTimeEnabled) {
      solar = sunDirectionForTimeOfDay(sunTime);
    }
    return composeLightingEnvironment(
      preset,
      { exposure: envExposure, hardness: envHardness, softness: envSoftness },
      { cesiumActive: !!cesiumActive, solar },
    );
  }, [
    envPreset,
    envExposure,
    envHardness,
    envSoftness,
    cesiumActive,
    solarEnabledForEnv,
    solarSunDirection,
    solarSunAltitude,
    sunTimeEnabled,
    sunTime,
  ]);
  const environmentRef = useLatestRef(environment);
  useEffect(() => { rendererRef.current?.requestRender(); }, [environment]);

  // Sun cast shadows (#2670) — driven by the Environment panel. Standalone
  // WebGPU only: in world-context Cesium casts its own shadows, so pass null
  // (the renderer then skips the depth pre-pass entirely).
  const shadowsEnabled = useViewerStore((s) => s.envShadowsEnabled);
  const shadowSunAngle = useViewerStore((s) => s.envSunAngle);
  const shadowResolution = useViewerStore((s) => s.envShadowResolution);
  const sunShadows = useMemo<SunShadowSettings | null>(() => {
    if (cesiumActive || !shadowsEnabled) return null;
    return { enabled: true, resolution: shadowResolution, sunAngleDeg: shadowSunAngle };
  }, [cesiumActive, shadowsEnabled, shadowResolution, shadowSunAngle]);
  const sunShadowsRef = useLatestRef(sunShadows);
  useEffect(() => { rendererRef.current?.requestRender(); }, [sunShadows]);

  // GPU-instancing is class-0 occurrence geometry (the Model view). Hide the
  // instanced pass in the Types view mode, where the flat path renders the
  // class-1/2 type library instead — mirrors the flat path's geometry_class gate
  // (ViewportContainer) so the two views never both render. effectiveViewMode
  // falls back to 'model' when the model carries no type library.
  const typeViewMode = useViewerStore((s) => s.typeViewMode);
  const hasTypeGeometry = useViewerStore((s) => s.hasTypeGeometry);
  useEffect(() => {
    if (!isInitialized) return;
    const scene = rendererRef.current?.getScene();
    if (!scene) return;
    scene.setInstancedVisible(instancedPassDrawn({ hasTypeGeometry, typeViewMode }));
    rendererRef.current?.requestRender();
    // Depend on isInitialized so the instanced-visibility state is applied once
    // the renderer is ready, even if the view-mode inputs never change after the
    // first (pre-init) run that bailed. Mirrors the annotation/grid effects.
    // (#1238 review)
  }, [typeViewMode, hasTypeGeometry, isInitialized]);

  // Animation frame ref
  const animationFrameRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);

  // Mouse state
  const mouseStateRef = useRef<MouseState>({
    isDragging: false,
    isPanning: false,
    lastX: 0,
    lastY: 0,
    button: 0,
    startX: 0,  // Track start position for drag detection
    startY: 0,
    didDrag: false,  // True if mouse moved significantly during drag
  });

  // Touch state
  const touchStateRef = useRef<TouchState>({
    touches: [] as Touch[],
    lastDistance: 0,
    lastCenter: { x: 0, y: 0 },
    // Tap detection for mobile selection
    tapStartTime: 0,
    tapStartPos: { x: 0, y: 0 },
    didMove: false,
    // Track if multi-touch occurred (prevents false tap-select after pinch/zoom)
    multiTouch: false,
    // 2-finger gesture detection
    twoFingerGesture: 'none',
    gestureDistanceAccum: 0,
    gesturePanAccum: 0,
  });

  // Double-click detection
  const lastClickTimeRef = useRef<number>(0);
  const lastClickPosRef = useRef<{ x: number; y: number } | null>(null);

  // Keyboard handlers refs
  const keyboardHandlersRef = useRef<{
    handleKeyDown: ((e: KeyboardEvent) => void) | null;
    handleKeyUp: ((e: KeyboardEvent) => void) | null;
  }>({ handleKeyDown: null, handleKeyUp: null });

  // First-person mode state
  const firstPersonModeRef = useRef<boolean>(false);

  // Geometry bounds for camera controls
  const geometryBoundsRef = useRef<{ min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }>({
    min: { x: -100, y: -100, z: -100 },
    max: { x: 100, y: 100, z: 100 },
  });

  // Refs that stay in sync with props/state automatically (no useEffect needed).
  // Event handlers and the animation loop read .current to get the latest value.
  const coordinateInfoRef = useLatestRef(coordinateInfo);
  const hiddenEntitiesRef = useLatestRef(hiddenEntities);
  const isolatedEntitiesRef = useLatestRef(isolatedEntities);
  const ghostExceptEntitiesRef = useLatestRef(ghostExceptEntities);
  const selectedEntityIdRef = useLatestRef(selectedEntityId);
  const selectedEntityIdsRef = useLatestRef(selectedEntityIds);
  const ifcDataStoreRef = useLatestRef(ifcDataStore);
  const authoringOverlay = useAuthoringOverlay(rendererRef); // command ghosts (#6232)

  const selectedModelIndexRef = useLatestRef(selectedModelIndex);
  // Per-element clash A/B highlight tints (#1277/#1339) — kept in a ref so the
  // animation loop reads the latest without re-subscribing.
  const clashHighlightColors = useViewerStore((s) => s.clashHighlightColors);
  const clashHighlightColorsRef = useLatestRef(clashHighlightColors);
  useClashRendererOverlays(rendererRef, isInitialized, gpuRecoveryEpoch);
  const activeToolRef = useRef<string>(activeTool);
  const activeMeasurementRef = useLatestRef(activeMeasurement);
  const snapEnabledRef = useLatestRef(snapEnabled);
  const edgeLockStateRef = useLatestRef(edgeLockState);
  const measurementConstraintEdgeRef = useLatestRef(measurementConstraintEdge);
  const sectionPlaneRef = useLatestRef(sectionPlane);
  const sectionRangeRef = useLatestRef(sectionRange);
  const sectionBoundsRef = useLatestRef((sectionCoordinateInfo ?? coordinateInfo)?.shiftedBounds ?? null);
  const sectionPickModeRef = useLatestRef(sectionPickMode);
  const visualEnhancementRef = useLatestRef(visualEnhancement);
  // Renderer model bounds, kept fresh per-render. The face-pick handler
  // forwards these to the slice so the cardinal-fallback `position` % is
  // computed against the actual model extents at click time.
  const modelBoundsRef = useRef<{ min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null>(null);

  // Terrain clip Y from Cesium store (read as ref for animation loop)
  const cesiumTerrainClipY = useViewerStore((s) => s.cesiumTerrainClipY);
  const fastZoomRef = useLatestRef(!!cesiumActive);
  const terrainClipYRef = useLatestRef(cesiumActive ? cesiumTerrainClipY : null);
  const geometryRef = useLatestRef(geometry);
  const typeHiddenRef = useLatestRef(typeHidden);

  // Hover throttling
  const lastHoverCheckRef = useRef<number>(0);
  const hoverThrottleMs = 50; // Check hover every 50ms
  const { hoverPickEnabledRef: hoverTooltipsEnabledRef } = useHoverOutline(rendererRef); // #5390

  // Measure tool throttling (adaptive based on raycast performance)
  const measureRaycastPendingRef = useRef(false);
  const measureRaycastFrameRef = useRef<number | null>(null);
  const lastMeasureRaycastDurationRef = useRef<number>(0);
  // Hover-only snap detection throttling (100ms = 10fps max for hover, 60fps for active measurement)
  const lastHoverSnapTimeRef = useRef<number>(0);
  const HOVER_SNAP_THROTTLE_MS = 100;
  // Skip visualization updates if raycast was slow (prevents UI freezes)
  const SLOW_RAYCAST_THRESHOLD_MS = 50;

  // Camera state tracking for measurement updates (only update when camera actually moved)
  const lastCameraStateRef = useRef<MeasureCameraState | null>(null);

  // activeTool has a side effect (first-person mode), so keep as useEffect.
  //
  // isInitialized is a dependency, not decoration: the camera now *refuses* to
  // walk while first-person mode is off, so this is the only thing that turns
  // walking on. Without the dep, selecting the walk tool before the renderer
  // mounts would leave the flag unset with no later effect run to correct it,
  // and walk mode would be silently dead for the session. Same reasoning as
  // the clash-focus effect above.
  useEffect(() => {
    activeToolRef.current = activeTool;
    const renderer = rendererRef.current;
    if (renderer) {
      const isWalk = activeTool === 'walk';
      firstPersonModeRef.current = isWalk;
      renderer.getCamera().enableFirstPersonMode(isWalk);
    }
  }, [activeTool, isInitialized]);

  useViewportCursor(canvasRef, activeTool, sectionPickMode, setSectionPickMode);

  // Helper: calculate scale bar value (world-space size for 96px scale bar)
  const calculateScale = () => {
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    if (!canvas || !renderer) return;

    const camera = renderer.getCamera();
    const viewportHeight = canvas.clientHeight; // CSS px, like the 96px bar (#5383)
    if (viewportHeight <= 0) return;
    const scaleBarPixels = 96; // w-24 = 6rem = 96px

    let worldSize: number;
    if (camera.getProjectionMode() === 'orthographic') {
      // Orthographic: orthoSize is half-height in world units, so full height = orthoSize * 2
      worldSize = (scaleBarPixels / viewportHeight) * (camera.getOrthoSize() * 2);
    } else {
      const distance = camera.getDistance();
      const fov = camera.getFOV();
      // Calculate world-space size: (screen pixels / viewport height) * (distance * tan(FOV/2) * 2)
      worldSize = (scaleBarPixels / viewportHeight) * (distance * Math.tan(fov / 2) * 2);
    }
    updateScaleRealtime(worldSize);
  };

  // Helper: get pick options with visibility filtering
  const getPickOptions = () => {
    const currentState = useViewerStore.getState();
    return {
      // `isStreaming` gates picking off during an active load. It must stay
      // false once a load has finished — a federated georef model leaves
      // `progress` stuck at 90%, which would otherwise disable picking forever
      // for every loaded model (#1570). See isGeometryLoadStreaming.
      isStreaming: isGeometryLoadStreaming(currentState),
      hiddenIds: hiddenEntitiesRef.current,
      isolatedIds: isolatedEntitiesRef.current,
    };
  };

  // Helper: check if there are pending measurements
  const hasPendingMeasurements = () => hasPendingMeasurementState(useViewerStore.getState());

  // Capture whether this initialization was speculative, even if the file
  // opens before the asynchronous device initialization fails.
  const getPrewarmFailureHandler = useEffectEvent(() => onPrewarmFailure);

  // ===== Renderer initialization =====
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    setIsInitialized(false);
    setInitError(null);
    const prewarmFailed = getPrewarmFailureHandler();

    let aborted = false;
    let resizeObserver: ResizeObserver | null = null;
    let unsubscribeViewportHealth: (() => void) | null = null;

    // The renderer owns the drawing-buffer size: `init()` and every frame size
    // it to the element's device pixels (#5383), so nothing here sizes it.
    const rendererOptions = viewportRendererOptions();
    const renderer = new Renderer(canvas, rendererOptions);
    rendererRef.current = renderer;

    // Register refs for BCF hook access (snapshot capture, camera control)
    setGlobalCanvasRef(canvasRef);
    setGlobalRendererRef(rendererRef, { awaitingConfiguration: true });
    const unregisterAgentViewport = registerAgentViewportHost({ canvas, renderer, getPickOptions });

    renderer.init().then(() => {
      if (aborted) return;
      recordAppliedRendererOptions(rendererOptions); // the HDR arm counts only once init has succeeded
      configureDrawStream(renderer); // draw stream tuning (m6.* debug params, perf.huge); the stream itself is always on
      configureGpuInstancing(renderer); configureKeyedInstancing(renderer.getScene()); // GPU-driven instancing OFF by default; keyed joins ON
      // Spatial chunk bucketing (issue #1682 phase 2) — must be configured
      // before any geometry streams into the scene. ON by default since the
      // flip sweep; kill switch __IFC_LITE_CHUNKS = 0.
      const chunking = getSpatialChunkingConfig();
      if (chunking) {
        renderer.getScene().setSpatialChunking(chunking);
        console.log(`[Viewport] spatial chunk bucketing on (cellSize=${chunking.cellSize}m)`);
      }
      // GPU residency budget (issue #1682 phase 3a) — ON by default (2048MB
      // target; kill switch = 0). Evicts least-recently-drawn chunk batches
      // over the budget; the animation loop pumps the on-demand rebuilds.
      const gpuBudget = getGpuResidencyBudgetBytes();
      if (gpuBudget !== null) {
        renderer.getScene().setGpuResidencyBudget(gpuBudget);
        console.log(`[Viewport] GPU residency budget on (${(gpuBudget / 1048576).toFixed(0)}MB)`);
      }
      const hostBudget = getHostResidencyBudgetBytes();
      if (hostBudget !== null) {
        renderer.getScene().setHostResidencyBudget(hostBudget);
        console.log(`[Viewport] host residency budget on (${(hostBudget / 1048576).toFixed(0)}MB)`);
      }
      const lodPx = getLodScreenPx();
      if (lodPx !== null) {
        renderer.getScene().setLodBuildsEnabled(true);
        console.log(`[Viewport] LOD1 on (below ${lodPx}px projected)`);
      }
      // 12-byte quantized batch vertices (issue #1682 phase 6): hold compact pages from
      // tick 0 while deferring shader compilation until right after the first frame paints.
      if (isQuantizedEnabled()) {
        void renderer.enableQuantizedBatches({ deferUntilFirstFrame: true }).then((on) => {
          console.log(`[Viewport] quantized vertices ${on ? 'on (12B lattice)' : 'UNAVAILABLE (pipeline probe failed)'}`);
        }, (err: unknown) => {
          console.warn('[Viewport] quantized pipeline probe failed:', err);
        });
      }
      // A snapshot may need to start the quantized probe before it can draw its first frame.
      markGlobalRendererConfigured(renderer);
      // Read-only debug/e2e hooks, cleared on viewport teardown below.
      installViewportDebugHooks(renderer, () => ({ hiddenIds: hiddenEntitiesRef.current, isolatedIds: isolatedEntitiesRef.current }), () => annotationLineVertexCountRef.current);
      setIsInitialized(true);

      const camera = renderer.getCamera();
      const renderCurrent = () => {
        renderer.requestRender();
      };
      const applyViewpoint = (viewpoint: CameraViewpoint, animate = true, durationMs = 300) => {
        applyViewpointToCamera(camera, viewpoint, animate, durationMs);
        // Unchanged mode: skip the store write, which notifies every subscriber.
        if (useViewerStore.getState().projectionMode !== viewpoint.projectionMode) useViewerStore.setState({ projectionMode: viewpoint.projectionMode });

        renderCurrent();
        updateCameraRotationRealtime(camera.getRotation());
        calculateScale();
      };
      const orbitCamera = (deltaX: number, deltaY: number) => {
        camera.orbit(deltaX, deltaY, false);
        renderCurrent();
        updateCameraRotationRealtime(camera.getRotation());
        calculateScale();
      };
      const animateHorizontalRotation = (angle: number) => {
        const projectionMode = camera.getProjectionMode();
        // Keep CameraControls' spherical-orbit convention, then use the
        // shared viewpoint path so the ViewCube's animator interpolates it.
        applyViewpoint(
          {
            ...rotateAboutVertical({ position: camera.getPosition(), target: camera.getTarget(), up: camera.getUp() }, angle),
            fov: camera.getFOV(),
            projectionMode,
            orthoSize: projectionMode === 'orthographic' ? camera.getOrthoSize() : undefined,
          },
          true,
          300,
        );
      };

      // Federation-safe relationship-graph lookup for aggregation resolution
      // (frameSelection, resolveHighlightIds): a federated model's
      // `ifcDataStore` is `IfcDataStore | null` (server-backed, mid-load), and
      // silently falling back to `state.ifcDataStore` in that case walks a
      // DIFFERENT model's aggregation graph and maps the result back through
      // the requested model's id offset — cross-wiring the two. The fallback
      // is only correct in true legacy single-model mode, where there is no
      // federation map to be wrong about.
      const relationshipsForModel = (modelId: string) => {
        const state = useViewerStore.getState();
        if (state.models.size === 0) return state.ifcDataStore?.relationships;
        return state.models.get(modelId)?.ifcDataStore?.relationships;
      };

      // World AABB of an id, from the flat mesh list first and the renderer's
      // per-occurrence AABB second — GPU-instanced occurrences are not in
      // `geometryResult.meshes` at all, so dropping that fallback would make
      // every instanced entity read as geometry-less.
      //
      // The mesh reader indexes itself by expressId once it is asked about
      // more than a handful of ids (`createEntityBoundsLookup`), so resolving
      // a large id set — or one assembly with hundreds of aggregated parts —
      // is O(meshes + N) rather than one full mesh-array scan per id. The Map
      // on top memoises the COMBINED answer, so a repeated id costs nothing
      // and the instanced fallback is queried at most once per id.
      const createRenderableBoundsLookup = () => {
        const meshBounds = createPlacedEntityBoundsLookup(geometryRef.current ?? null);
        const scene = rendererRef.current?.getScene();
        const cache = new Map<number, BoundingBox3D | null>();
        return (id: number): BoundingBox3D | null => {
          const hit = cache.get(id);
          if (hit !== undefined) return hit;
          const b = (typeHiddenRef.current?.ids.has(id) ? null : meshBounds(id)) ?? scene?.getInstancedEntityBounds(id) ?? null; // type-hidden reads as absent
          cache.set(id, b);
          return b;
        };
      };

      // Shared by frameSelection and resolveHighlightIds: replace ids with no
      // renderable geometry by their nearest aggregated parts that DO render,
      // so a geometry-less assembly (IfcElementAssembly, an IfcStair used as a
      // container, …) can still be framed and highlighted. One bounds lookup
      // per call unless the caller passes its own — callers don't share
      // cadence with each other, and the common case (ids that already render)
      // never touches aggregation.
      const resolveRenderableIds = (
        ids: readonly number[],
        // Named so the warning below points at the entry point the user
        // pressed: Frame and a highlight isolate share this one resolution.
        caller: 'resolveHighlightIds' | 'frameSelection',
        boundsOf: (id: number) => BoundingBox3D | null = createRenderableBoundsLookup(),
      ): number[] => {
        const geom = geometryRef.current;
        if (!geom) return [];
        const hasGeometry = (id: number) => boundsOf(id) !== null;
        const resolved = expandToGeometryBearingIds(ids, hasGeometry, {
          resolve: resolveEntityRef,
          relationshipsFor: relationshipsForModel,
          toGlobalId: (modelId, expressId) =>
            toGlobalIdFromModels(useViewerStore.getState().models, modelId, expressId),
        });
        // Nothing in the RESOLVED set renders + streaming finished = a blank
        // isolate. Counting `resolved` misses it: the #3426 fallback carries
        // every aggregated part forward, so the set is non-empty and mesh-less.
        // The streaming gate keeps the ordinary "hasn't arrived yet" silent.
        const streaming = isGeometryLoadStreaming(useViewerStore.getState());
        if (hasNoRenderableTarget(ids, resolved, hasGeometry) && !streaming) {
          console.warn(`[Viewport] ${caller}: nothing renderable for`, ids);
        }
        return resolved;
      };

      // The toolbar zoom-in stops short of the surface at the viewport centre (#5924).
      const centreZoom = createCentreSurfaceZoom(renderer, camera, canvas, getPickOptions);
      const zoomStep = (delta: number) => { centreZoom(delta); renderCurrent(); calculateScale(); };
      // Fit All: visible elements of shown models. Home (`elementVisibility` false): every element of shown models, untrimmed; hidden models never, flat or instanced.
      const sceneFit = (elementVisibility: boolean) => {
        const directFit = visibleDirectSnapshotFit(renderer.getScene());
        return fitAllBounds({ directSnapshotBounds: elementVisibility ? directFit?.fitBounds : directFit?.sceneBounds, meshes: geometryRef.current ?? [], wholeScene: geometryBoundsRef.current,
          typeOf: (id) => typeNameOfGlobalId(useViewerStore.getState(), id, ifcDataStoreRef.current),
          instancedIds: rendererRef.current?.getScene().getInstancedEntityIds() ?? [], instancedDrawn: instancedPassDrawn(useViewerStore.getState()),
          boundsOf: createRenderableBoundsLookup(), visibility: elementVisibility ? { hidden: hiddenEntitiesRef.current, isolated: isolatedEntitiesRef.current } : { hidden: new Set(), isolated: null },
          captures: gaussianFitBox(rendererRef.current?.gaussianSplats.getBounds() ?? null),
          inHiddenModel: hiddenModelIds(useViewerStore.getState().models.values()), untrimmed: !elementVisibility, noModelShown: noModelShown(useViewerStore.getState().models.values()) });
      };
      // Register camera callbacks for ViewCube and other controls
      setCameraCallbacks({
        setPresetView: (view) => {
          // Pass actual geometry bounds to avoid distance drift. When the Cesium
          // world-context basemap is actually rendering, TOP/BOTTOM read as a map
          // (north up) instead of the building's IfcSite axes; elsewhere they stay
          // building-aligned (#1532). cesiumAvailable gates out a stale
          // cesiumEnabled after georef disappears (no basemap = no north-up).
          const { cesiumEnabled, cesiumAvailable } = useViewerStore.getState();
          const rotation = presetViewRotation(
            view,
            coordinateInfoRef.current?.buildingRotation,
            cesiumEnabled && cesiumAvailable,
          );
          camera.setPresetView(view, geometryBoundsRef.current, rotation);
          // Initial render - animation loop will continue rendering during animation
          renderCurrent();
          calculateScale();
        },
        setPresetDirection: (direction) => {
          // Diagonals are never north-up: the Cesium top remap only concerns the pole views.
          camera.setPresetDirection(
            direction,
            geometryBoundsRef.current,
            coordinateInfoRef.current?.buildingRotation,
          );
          renderCurrent();
          calculateScale();
        },
        fitAll: () => { // Zoom to fit without changing view direction, framing what is VISIBLE (#5884)
          const target = sceneFit(true); if (target) camera.zoomExtent(target.min, target.max, 300); calculateScale(); // null: only hidden models
        },
        home: () => {
          // Adaptive home: compact buildings get the historical SE isometric pose, linear infrastructure a
          // side-on view where signals / referents stay visible (packages/renderer/src/camera-fit-policy.ts).
          // A federation is framed whole, hidden elements included but hidden models never (all hidden: the camera stays).
          // The load-time box is fitted once, to the first model only; a single model keeps it, so its Home is unchanged.
          const models = useViewerStore.getState().models, box = noModelShown(models.values()) ? null : models.size > 1 ? sceneFit(false) : geometryBoundsRef.current; if (!box) return; // all hidden: stay
          const canvas = rendererRef.current?.getCanvas();
          const canvasShort = Math.min(canvas?.clientHeight ?? 0, canvas?.clientWidth ?? 0); // CSS px (#5383)
          camera.fitBoundsAdaptive(
            { min: box.min, max: box.max },
            { animate: true, duration: 500, viewportShortPx: canvasShort > 0 ? canvasShort : undefined },
          );
          calculateScale();
        },
        zoomIn: () => zoomStep(-50),
        zoomOut: () => zoomStep(50),
        setInteractionMode: (mode) => {
          camera.setInteractionMode(mode);
        },
        setCameraRotation: ({ azimuth, elevation }) => {
          // Absolute counterpart to rotateLeft/rotateRight below (which step by
          // 90° from wherever the camera already is). Snaps rather than
          // animates: the caller is a host command that may arrive at slider
          // rate, and a tween per message would queue up behind itself.
          camera.setRotation(azimuth, elevation);
          renderCurrent();
          calculateScale();
        },
        rotateLeft: () => {
          animateHorizontalRotation(-Math.PI / 2);
        },
        rotateRight: () => {
          animateHorizontalRotation(Math.PI / 2);
        },
        // The world AABB of the current selection — what `frameSelection`
        // frames and what the section box fits to (#5513). Prefer the full
        // multi-selection set (Ctrl-click, box-select, a clash pair) so it
        // encloses EVERY selected element; fall back to the single primary id.
        // The set is kept in sync with selection (cleared on a plain click),
        // so the union is always an accurate frame of what's highlighted.
        selectionBounds: () => {
          const geom = geometryRef.current;
          const set = selectedEntityIdsRef.current;
          const single = selectedEntityIdRef.current;
          // A focused clash glows its pair via the clash-highlight channel WITHOUT
          // selecting it, so frame those ids too when there's no selection (#1277).
          const hl = clashHighlightColorsRef.current;
          const ids = set && set.size > 0
            ? Array.from(set)
            : hl && hl.size > 0
              ? Array.from(hl.keys())
              : single !== null ? [single] : [];
          if (!geom || ids.length === 0) {
            console.warn('[Viewport] frameSelection: No selection or geometry');
            return null;
          }
          // One indexed, memoised lookup shared with the resolution pass below:
          // every id is asked twice — once to decide whether it needs expanding,
          // once to union its box — and the mesh reader behind it indexes the
          // mesh array instead of rescanning it per id.
          const boundsOf = createRenderableBoundsLookup();
          // An IfcElementAssembly carries no representation of its own — its
          // meshes hang off its IfcRelAggregates parts — so asking it for bounds
          // yields null and Frame used to do nothing at all (#1133). Resolve
          // those ids to the parts that DO have geometry before giving up.
          // Shared with `resolveHighlightIds` below so the SAME resolution
          // drives both what the camera frames and what the renderer
          // highlights — a search/select entry point that only called
          // frameSelection moved the camera to an assembly that stayed
          // unhighlighted, because the renderer highlights `selectedEntityIds`
          // directly and that set still held the geometry-less assembly id.
          const framedIds = resolveRenderableIds(ids, 'frameSelection', boundsOf);
          const bounds = unionEntityBounds(null, framedIds, boundsOf);
          if (!bounds) console.warn('[Viewport] frameSelection: Could not get bounds for selected element');
          return bounds;
        },
        frameSelection: (durationMs = 300) => {
          if (deferSelectionFrameWhileHeld(durationMs)) return false;
          const bounds = useViewerStore.getState().cameraCallbacks.selectionBounds?.();
          if (!bounds) return false;
          return frameSelectionBounds(camera, renderer, bounds.min, bounds.max, durationMs, calculateScale);
        },
        // A caller's NaN duration must not reach the camera animation, which would never finish.
        frameBounds: (min, max, options) => frameSelectionBounds(camera, renderer, min, max, Number.isFinite(options?.durationMs) ? options!.durationMs! : 300, calculateScale, options?.padding),
        // Resolve ids to what the renderer can actually highlight (the SAME
        // aggregation resolution frameSelection uses to decide what to frame),
        // for selection entry points that assign `selectedEntityId`/
        // `selectedEntityIds` directly instead of a 3D pick — a 3D pick can
        // never land on a geometry-less assembly (it has no mesh to click),
        // but the search modal does: it sets the assembly's own id and calls
        // frameSelection, and the renderer highlights `selectedEntityIds`
        // directly (it doesn't itself expand assemblies), so the camera moved
        // to the right place while nothing lit up. Returns `[]`, not the
        // input, for an id with neither geometry nor renderable parts, so a
        // caller can fall back to its own default.
        resolveHighlightIds: (ids) => resolveRenderableIds(ids, 'resolveHighlightIds'),
        frameEntities: (ids: number[]) => {
          // Frame an explicit id set. Ids are federated GLOBAL ids — the same
          // id space the scene meshes carry (single model: global === express).
          // Same aggregation as frameSelection: flat-mesh AABB with an
          // instanced-occurrence fallback.
          //
          // Deliberately NOT gated on `geometryRef.current`: once streaming has
          // released the mesh arrays, the renderer scene is the only source of
          // bounds left, and returning early here would have made the instanced
          // fallback below unreachable in exactly that case.
          if (ids.length === 0) return;
          const bounds = unionEntityBounds(null, ids, createRenderableBoundsLookup());
          const min = bounds?.min ?? null;
          const max = bounds?.max ?? null;
          if (min && max) {
            // Guard against a degenerate / corrupted bound flinging the camera
            // off-model: every component must be finite and the span sane.
            const finite = [min.x, min.y, min.z, max.x, max.y, max.z].every(Number.isFinite);
            const span = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
            if (finite && span >= 0 && span < 1e5) {
              camera.frameBounds(min, max, 300);
              calculateScale();
            }
          }
        },
        frameBuildingExtent: () => {
          // Frame the building shell: bounds of all rendered geometry EXCEPT
          // IfcSite/terrain and IfcSpace, so a georeferenced model frames the
          // building rather than the much larger site extent. Combines flat
          // meshes with instanced occurrences; falls back to the full extent
          // when nothing else is available.
          const geom = geometryRef.current;
          const scene = rendererRef.current?.getScene();
          const EXCLUDE = new Set(['IfcSite', 'IfcSpace']);
          let bounds = geom ? placedBoundsExcludingTypes(geom, EXCLUDE, typeHiddenRef.current?.ids) : null;
          // Merge in instanced occurrences (not present in flat meshes), skipping
          // excluded types via each id's OWN model store — instanced ids are
          // federated global ids, so resolve them through the registry instead
          // of assuming the active model (fromGlobalId is null pre-federation,
          // where global === express and the active store is the right one).
          if (scene) {
            const state = useViewerStore.getState();
            for (const id of scene.getInstancedEntityIds()) {
              const type = typeNameOfGlobalId(state, id, ifcDataStoreRef.current);
              if (type && EXCLUDE.has(type)) continue;
              const b = scene.getInstancedEntityBounds(id);
              if (!b) continue;
              if (!bounds) {
                bounds = { min: { x: b.min.x, y: b.min.y, z: b.min.z }, max: { x: b.max.x, y: b.max.y, z: b.max.z } };
              } else {
                bounds.min.x = Math.min(bounds.min.x, b.min.x); bounds.min.y = Math.min(bounds.min.y, b.min.y); bounds.min.z = Math.min(bounds.min.z, b.min.z);
                bounds.max.x = Math.max(bounds.max.x, b.max.x); bounds.max.y = Math.max(bounds.max.y, b.max.y); bounds.max.z = Math.max(bounds.max.z, b.max.z);
              }
            }
          }
          const target = bounds ?? rendererRef.current?.getModelBounds() ?? geometryBoundsRef.current;
          // Same sanity gate `frameEntities` applies: a degenerate or corrupted
          // bound here would fling the camera off-model with no way back. The
          // instanced-occurrence merge above unions bounds from the scene, so a
          // single bad entry can poison the whole extent.
          const finite = [target.min.x, target.min.y, target.min.z, target.max.x, target.max.y, target.max.z]
            .every(Number.isFinite);
          const span = Math.max(target.max.x - target.min.x, target.max.y - target.min.y, target.max.z - target.min.z);
          if (finite && span >= 0 && span < 1e5) {
            camera.frameBounds(target.min, target.max, 300);
            calculateScale();
          }
        },
        ...authoringOverlay,
        frameClashRegion: (min, max) => {
          // Frame the clash's (already context-padded) contact box from the
          // canonical isometric pose so the penetration is read at a 3/4 angle,
          // never top-down or edge-on (#1466). `fitBoundsAdaptive` is the same
          // fit the Home view / post-load auto-fit use, so a clash-sized box
          // gets the compact SE-isometric pose and handles orthographic zoom.
          // Pass the real viewport short side (as the Home handler does) so the
          // fit is viewport-accurate for any policy.
          const canvas = rendererRef.current?.getCanvas();
          const canvasShort = Math.min(canvas?.clientHeight ?? 0, canvas?.clientWidth ?? 0); // CSS px (#5383)
          camera.fitBoundsAdaptive(
            { min, max },
            { animate: true, duration: 300, viewportShortPx: canvasShort > 0 ? canvasShort : undefined },
          );
          calculateScale();
        },
        orbit: orbitCamera,
        projectToScreen: (worldPos: { x: number; y: number; z: number }) => {
          // Project 3D world position to 2D CSS-pixel screen coordinates.
          // projectToCssScreen rescales the drawing-buffer result (device px)
          // to CSS px so DOM overlays — gizmos, section visuals, the
          // measure/snap indicator — sit under the cursor (#1107, #5383).
          const c = canvasRef.current;
          if (!c) return null;
          return projectToCssScreen(camera, c, worldPos);
        },
        unprojectToFloor: (clientX, clientY, worldY) => {
          // Inverse of projectToScreen, but only against a horizontal
          // plane at the given world Y. `unprojectToRay` expects
          // drawing-buffer coords (c.width / c.height) — same space
          // `projectToScreen` uses above — so we scale the CSS-space
          // cursor delta by DPR before handing it over. This matches
          // what raycastStoreyFloor does for the mouse handlers
          // (after #723 — see the matching fix there).
          const c = canvasRef.current;
          if (!c) return null;
          const rect = c.getBoundingClientRect();
          const cssX = clientX - rect.left;
          const cssY = clientY - rect.top;
          // `rect.width > 0` before dividing, matching the five sibling
          // scalers (selectionHandlers, picking-manager, raycast-engine,
          // CesiumPlacementEditor, projectScreen). This was the one that did
          // not: a collapsed viewport gives `cssX / 0` = ±Infinity, or NaN
          // when the cursor sits exactly on the left edge, and a pointer drag
          // under `setPointerCapture` keeps delivering events after the
          // layout collapses (#2473).
          const x = rect.width > 0 ? (cssX / rect.width) * c.width : cssX;
          const y = rect.height > 0 ? (cssY / rect.height) * c.height : cssY;
          const ray = camera.unprojectToRay(x, y, c.width, c.height);
          if (!ray) return null;
          const dy = ray.direction.y;
          if (Math.abs(dy) < 1e-6) return null;
          const t = (worldY - ray.origin.y) / dy;
          if (!Number.isFinite(t) || t <= 0) return null;
          return {
            x: ray.origin.x + ray.direction.x * t,
            y: worldY,
            z: ray.origin.z + ray.direction.z * t,
          };
        },
        setProjectionMode: (mode) => {
          camera.setProjectionMode(mode);
          renderCurrent();
          calculateScale();
        },
        toggleProjectionMode: () => {
          camera.toggleProjectionMode();
          renderCurrent();
          calculateScale();
        },
        getProjectionMode: () => camera.getProjectionMode(),
        getViewpoint: () => ({
          position: camera.getPosition(),
          target: camera.getTarget(),
          up: camera.getUp(),
          fov: camera.getFOV(),
          projectionMode: camera.getProjectionMode(),
          orthoSize: camera.getProjectionMode() === 'orthographic' ? camera.getOrthoSize() : undefined,
        }),
        isCameraTweening: () => camera.isTweening(),
        applyViewpoint,
      });

      // Device loss (#2229) and persistent render degradation (#2417). The
      // renderer contains both on its own — every later frame and pick becomes
      // a quiet no-op — so without a subscriber they reach the user as a viewer
      // that silently stopped, and reach us not at all. This is the subscriber:
      // one toast, one tagged capture, per failure.
      unsubscribeViewportHealth = subscribeViewportHealth(renderer, undefined, () => {
        if (!aborted) setGpuRecoveryEpoch((epoch) => epoch + 1);
      }, () => {
        if (!aborted) getPrewarmFailureHandler()?.();
      });

      // Re-render on resize; a resize also ends Point mode's Live (#8886).
      resizeObserver = observeViewportCanvas(canvas, lastCameraStateRef, () => {
        if (!aborted) renderCurrent();
      });

      // Initial render
      renderCurrent();
    }).catch((err) => {
      if (aborted) return;
      const message = err instanceof Error ? err.message : 'Failed to initialize 3D renderer';
      console.error('[Viewport] Renderer init failed:', message);
      setInitError(message);
      prewarmFailed?.();
    });

    return () => {
      aborted = true;
      unregisterAgentViewport();
      if (animationFrameRef.current !== null) {
        cancelAnimationFrame(animationFrameRef.current);
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      unsubscribeViewportHealth?.();
      setIsInitialized(false);
      rendererRef.current = null;
      // Free all WebGPU resources held by this renderer instance.
      // destroy() is idempotent, so this is safe even if init() rejected.
      renderer.destroy(); forgetAppliedRenderPaths(); // telemetry stops reporting this renderer's paths
      // Clear BCF global refs to prevent memory leaks
      clearGlobalRefs();
      clearViewportDebugHooks();
    };
    // Note: selectedEntityId is intentionally NOT in dependencies
    // The click handler captures setSelectedEntityId via closure
    // Adding selectedEntityId would destroy/recreate the renderer on every selection change
  }, [setSelectedEntityId]);

  // ===== Drawing 2D state for render updates =====
  const drawing2D = useViewerStore((s) => s.drawing2D);
  const show3DOverlay = useViewerStore((s) => s.drawing2DDisplayOptions.show3DOverlay);
  const showHiddenLines = useViewerStore((s) => s.drawing2DDisplayOptions.showHiddenLines);

  // ===== IfcAnnotation symbolic overlay =====
  // Renders IfcAnnotation 2D drawing curves as a standalone 3D line overlay
  // that's visible regardless of whether a section cut is active. Each
  // segment is lifted to its containing storey's elevation, so a multi-
  // storey model shows all storeys' annotations layered correctly in 3D
  // (issue #653). Parsing is lazy and only runs while the toggle is on.
  const ifcAnnotationsVisible = useViewerStore((s) => s.typeVisibility.ifcAnnotations);
  // Issue #862: IfcGrid is a separate toggle from IfcAnnotation. Default
  // is on so existing users see no change; when the user disables it the
  // grid axes + bubble tags drop out without affecting dimension/leader
  // annotation rendering.
  const ifcGridVisible = useViewerStore((s) => s.typeVisibility.ifcGrid);
  // For annotations whose storey can't be resolved (or whose authored
  // elevation is 0 because the storey Z lives on the placement instead),
  // lift to the middle of the model's vertical span so they don't end up
  // buried inside ground-floor geometry.
  const annotationFallbackY = useMemo(() => {
    const bounds = coordinateInfo?.shiftedBounds;
    if (!bounds) return 0;
    const min = bounds.min.y;
    const max = bounds.max.y;
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0;
    return (min + max) * 0.5;
  }, [coordinateInfo]);

  // Issue #862: section-clip grid lines so dense-grid models stay
  // readable when a horizontal cut is active. Use a 1.5 m band on each
  // side of the cut so the cut storey's grids are visible but storeys
  // 1.5 m+ away are hidden (matches typical residential floor heights).
  // Only applies to the floor-plan axis (`'down'`) — vertical cuts
  // don't clip grids since grid lines are inherently vertical.
  const gridSectionClip = useMemo<SectionClipForGrid | undefined>(() => {
    if (!sectionPlane.enabled || sectionPlane.axis !== 'down' || !sectionRange) {
      return undefined;
    }
    const posWorld = sectionRange.min + (sectionPlane.position / 100) * (sectionRange.max - sectionRange.min);
    const GRID_CLIP_HALF_BAND_M = 1.5;
    return {
      enabled: true,
      posWorld,
      viewDepth: GRID_CLIP_HALF_BAND_M,
      axis: sectionPlane.axis,
    };
  }, [sectionPlane.enabled, sectionPlane.axis, sectionPlane.position, sectionRange]);

  const symbolicVisibility = useMemo(() => ({ hidden: hiddenEntities, isolated: isolatedEntities }), [hiddenEntities, isolatedEntities]);
  const symbolicLineChannels = useSymbolicAnnotations({ // two buffers, not one (issue #3359)
    enabled: ifcAnnotationsVisible,
    gridEnabled: ifcGridVisible,
    gridSectionClip,
    fallbackY: annotationFallbackY,
    visibility: symbolicVisibility,
  });
  const { texts: annotationTexts3D, fills: annotationFills3D } = useSymbolicAnnotationsRichData({
    enabled: ifcAnnotationsVisible,
    gridEnabled: ifcGridVisible,
    gridSectionClip,
    fallbackY: annotationFallbackY,
    visibility: symbolicVisibility,
  });
  // Each independent symbolic upload is contained and replayed on device recovery.
  const alignmentVertices3D = useAlignmentLines3D();
  useViewportSymbolicUploads({
    rendererRef, isInitialized, gpuRecoveryEpoch,
    annotation: symbolicLineChannels.annotation, alignment: alignmentVertices3D,
    grid: symbolicLineChannels.grid, gridVisible: ifcGridVisible,
    annotationCountRef: annotationLineVertexCountRef,
    fills: annotationFills3D, texts: annotationTexts3D,
  });

  // DXF reference-layer line paths in the 3D viewport (issue #2043,
  // follow-up to #1782/#1929's 2D-only DXF underlay). Gated by each
  // underlay's own `visible3D` toggle (visibility-layers-panel control, not
  // a load-time choice — see DxfUnderlayPanel.tsx), independent of the 2D
  // drawing panel's underlay. Only line paths are lifted to 3D; fills/text
  // are not (see dxfUnderlayToWorldLines3D's doc).
  const dxfLines3D = useDxfUnderlays3DLines(coordinateInfo);
  useDxfRendererOverlay(rendererRef, dxfLines3D, isInitialized, gpuRecoveryEpoch);
  useLandXmlRendererOverlay(rendererRef, isInitialized, gpuRecoveryEpoch);
  useCentrelineRendererOverlay(rendererRef, isInitialized, gpuRecoveryEpoch);

  // ===== Streaming progress =====
  const isStreaming = useViewerStore((state) => state.geometryStreamingActive);

  // Mouse isDragging proxy ref for animation loop
  // The animation loop reads this to decide whether to update rotation
  // We wrap mouseStateRef to provide a { current: boolean } interface
  const mouseIsDraggingRef = useRef(false);
  // Sync on every render since mouseState is mutated directly by event handlers
  mouseIsDraggingRef.current = mouseStateRef.current.isDragging;

  // isInteracting: set by mouse/touch controls during drag, cleared on mouseup/touchend.
  // The animation loop reads this to skip post-processing during rapid camera movement.
  const isInteractingRef = useRef(false);

  // Rectangle-select drag state — populated by useMouseControls during
  // a Ctrl/⌘ + LMB drag, consumed by RectSelectionOverlay below.
  const [rectSelection, setRectSelection] = useState<RectSelectionRect | null>(null);

  // ===== Extracted hooks =====
  useMouseControls({
    canvasRef,
    rendererRef,
    isInitialized,
    mouseStateRef,
    activeToolRef,
    activeMeasurementRef,
    snapEnabledRef,
    edgeLockStateRef,
    measurementConstraintEdgeRef,
    sectionPickModeRef,
    modelBoundsRef,
    hiddenEntitiesRef,
    isolatedEntitiesRef,
    selectedEntityIdRef,
    selectedModelIndexRef,
    clearColorRef,
    sectionPlaneRef,
    sectionRangeRef,
    geometryRef,
    measureRaycastPendingRef,
    measureRaycastFrameRef,
    lastMeasureRaycastDurationRef,
    lastHoverSnapTimeRef,
    lastHoverCheckRef,
    hoverTooltipsEnabledRef,
    isInteractingRef,
    lastClickTimeRef,
    lastClickPosRef,
    lastCameraStateRef,
    handlePickForSelection: (pickResult) => handlePickForSelectionRef.current(pickResult),
    setHoverState,
    clearHover,
    setRectSelection,
    openContextMenu,
    startMeasurement,
    updateMeasurement,
    finalizeMeasurement,
    setSnapTarget,
    setSnapVisualization,
    setEdgeLock,
    updateEdgeLockPosition,
    clearEdgeLock,
    incrementEdgeLockStrength,
    setMeasurementConstraintEdge,
    updateConstraintActiveAxis,
    updateMeasurementScreenCoords,
    updateCameraRotationRealtime,
    toggleSelection: (entityId: number) => handleMultiSelectRef.current(entityId),
    calculateScale,
    getPickOptions,
    hasPendingMeasurements,
    setSectionPlaneFromFace,
    setSectionPickMode,
    setSectionPickPreview,
    HOVER_SNAP_THROTTLE_MS,
    SLOW_RAYCAST_THRESHOLD_MS,
    hoverThrottleMs,
    fastZoomRef,
  });

  useTouchControls({
    canvasRef,
    rendererRef,
    isInitialized,
    touchStateRef,
    activeToolRef,
    hiddenEntitiesRef,
    isolatedEntitiesRef,
    selectedEntityIdRef,
    selectedModelIndexRef,
    clearColorRef,
    sectionPlaneRef,
    sectionRangeRef,
    geometryRef,
    isInteractingRef,
    handlePickForSelection: (pickResult) => handlePickForSelectionRef.current(pickResult),
    openContextMenu,
    getPickOptions,
  });

  useKeyboardControls({
    rendererRef,
    isInitialized: isInitialized && !prewarming,
    keyboardHandlersRef,
    firstPersonModeRef,
    geometryBoundsRef,
    coordinateInfoRef,
    geometryRef,
    selectedEntityIdRef,
    hiddenEntitiesRef,
    isolatedEntitiesRef,
    selectedModelIndexRef,
    clearColorRef,
    activeToolRef,
    sectionPlaneRef,
    sectionRangeRef,
    updateCameraRotationRealtime,
    calculateScale,
  });

  useSpaceMouseControls({ rendererRef, isInitialized, geometryRef, selectedEntityIdRef, calculateScale, getPickOptions });

  useAnimationLoop({
    canvasRef,
    rendererRef,
    isInitialized,
    sectionBoundsRef,
    animationFrameRef,
    lastFrameTimeRef,
    mouseIsDraggingRef,
    activeToolRef,
    snapEnabledRef,
    terrainClipYRef,
    hiddenEntitiesRef,
    isolatedEntitiesRef,
    ghostExceptEntitiesRef,
    selectedEntityIdRef,
    selectedModelIndexRef,
    clearColorRef,
    sectionPlaneRef,
    sectionRangeRef,
    modelBoundsRef,
    visualEnhancementRef,
    environmentRef,
    sunShadowsRef,
    selectedEntityIdsRef,
    clashHighlightColorsRef,
    coordinateInfoRef,
    isInteractingRef,
    lastCameraStateRef,
    updateCameraRotationRealtime,
    calculateScale,
    updateMeasurementScreenCoords,
    hasPendingMeasurements,
  });

  const geometryKernel = useViewerStore(s => s.models.get(s.activeModelId ?? '')?.retainedGeometry?.kernel ?? 'exact');
  useGeometryStreaming({
    rendererRef, geometryKernel,
    isInitialized,
    geometry,
    geometryVersion, geometryReplacementVersion, geometryContentVersion, gpuRecoveryEpoch,
    appearanceSourceGeometry, fitExcludedIds: typeHidden?.ids,
    coordinateInfo,
    isStreaming,
    modelCount: modelIdToIndex?.size ?? 0,
    geometryBoundsRef,
    pendingColorUpdates,
    pendingMeshColorUpdates,
    pendingMeshRemovals,
    pendingMeshTranslations,
    pendingMeshRotations,
    currentLevelY,
    modelIdToIndex,
    modelIdToOffset,
    presentInstancedModelIndices,
    clearPendingColorUpdates,
    clearPendingMeshColorUpdates,
    clearPendingMeshRemovals, pruneGeometryMeshes,
    clearPendingMeshTranslations,
    clearPendingMeshRotations,
    clearColorRef,
    releaseGeometryAfterFinalize: releaseGeometryAfterStream,
    onGeometryReleased,
  });

  useAppearanceReferences(rendererRef, isInitialized);

  useModelAssetsSync({
    rendererRef, isInitialized, gpuRecoveryEpoch, pointClouds, geometry, modelIdToIndex,
    hasMeshes: (geometry?.length ?? 0) > 0,
  });

  useRenderUpdates({
    rendererRef,
    isInitialized,
    theme,
    clearColorRef,
    visualEnhancementRef,
    hiddenEntities,
    isolatedEntities,
    ghostExceptEntities,
    selectedEntityId,
    selectedEntityIds,
    selectedModelIndex,
    activeTool,
    sectionPlane,
    sectionRange,
    coordinateInfo,
    hiddenEntitiesRef,
    isolatedEntitiesRef,
    selectedEntityIdRef,
    selectedModelIndexRef,
    selectedEntityIdsRef,
    sectionPlaneRef,
    sectionRangeRef,
    sectionBoundsRef,
    activeToolRef,
    drawing2D,
    show3DOverlay,
    showHiddenLines,
  });

  // Hide WebGPU canvas immediately when Cesium is active.
  // The model will be rendered by Cesium (as GLB) for correct positioning.
  // Canvas stays in the DOM for picking/interaction.

  const canvasStyle = cesiumActive ? { opacity: 0 } : undefined;

  return (
    <div className="relative w-full h-full">
      <canvas
        ref={canvasRef}
        data-viewport="main"
        tabIndex={-1}
        className={`w-full h-full block ${cesiumActive ? 'relative z-[1]' : ''}`}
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
            <p className="text-xs text-muted-foreground">{initError}</p>
            <p className="text-xs text-muted-foreground">{t('viewportLighting.viewport.renderFailed.browserHint')}</p>
          </div>
        </div>
      )}
      {/* Rectangle-select drag visual. Pointer-events:none so the
          canvas keeps receiving pointer events during the drag. Its own
          scene-overlay kernel instance (#5512): a stub-select drag has no
          natural ancestor `SceneOverlayRoot` this close to the canvas, and
          the rect is already screen-space so it needs only the shared SVG
          layer/portal, not the projector. */}
      <SceneOverlayRoot>
        <RectSelectionOverlay rect={rectSelection} />
      </SceneOverlayRoot>
    </div>
  );
}
