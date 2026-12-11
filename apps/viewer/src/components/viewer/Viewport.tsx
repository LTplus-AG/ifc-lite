/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { loadedInstancedModelIndices } from '@/lib/visibility/model-hidden-entities.js';
import { releaseContextBudgetsAfterRendererDestroyed } from '@/lib/site-context/context-budget-session';
import { useAppearanceSourceGeometry } from './useAppearanceSourceGeometry.js';

/**
 * 3D viewport component
 */

import { useCallback, useEffect, useEffectEvent, useRef, useState, useMemo } from 'react';
import { Renderer, type VisualEnhancementOptions, type LightingEnvironment } from '@ifc-lite/renderer/core';
import type { MeshData, CoordinateInfo, PointCloudAsset } from '@ifc-lite/geometry';
import { studyShadowsEnabled } from '@/store/slices/solarSlice';
import { useViewerStore } from '@/store';
import { LIGHTING_PRESETS } from '@/lib/lighting-presets';
import { isGeometryLoadStreaming } from '@/lib/pick-gating';
import { isTextEntryElement } from '@/lib/keyboard-event';
import { effectiveIsolatedIds } from '@/lib/effective-isolation';
import { useDaylight } from './useDaylight.js';
import { useLiveRendering, useRasterLighting } from './useRasterLighting.js';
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
import { instancedPassDrawn } from '@/lib/visibility/visible-bounds';
import { forgetAppliedRenderPaths } from '../../utils/hugeGeometryConfig.js';
import { isGpuTessellationEnabled } from '../../utils/gpuTessellationConfig.js';
import { getThemeClearColor, hasPendingMeasurementState } from '../../utils/viewportUtils.js';
import { registerAgentViewportHost } from '@/lib/agent-bridge/viewport-host';
import { setGlobalCanvasRef, setGlobalRendererRef, clearGlobalRefs } from '@/lib/renderer-ref';
import { clearViewportDebugHooks } from '@/lib/viewport-debug-hooks';
import { currentLevelYForModels } from '@/lib/level-arrival';

import { useMouseControls, type MouseState } from './useMouseControls.js';
import { RectSelectionOverlay, type RectSelectionRect } from './RectSelectionOverlay.js';
import { SceneOverlayRoot } from '@/components/viewport-ui/scene/SceneOverlayRoot';
import { useTouchControls, type TouchState } from './useTouchControls.js';
import { useKeyboardControls } from './useKeyboardControls.js';
import { SpaceMouseControlsHost } from './SpaceMouseControlsHost.js';
import { useAnimationLoop, type SunShadowSettings } from './useAnimationLoop.js';
import { useGeometryStreaming } from './useGeometryStreaming.js';
import { useRenderUpdates } from './useRenderUpdates.js';
import { selectPickedGlobalId, toggleGlobalIdInSelection } from './viewport-selection.js';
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
import { useTranslation } from '@/i18n';
import type { MeasureCameraState } from './measureCameraState';
import type { TypeHiddenIds } from './type-hidden-index.js';
import { observeViewportCanvas } from './viewportCanvasObserver';
import { useViewportCursor } from './useViewportCursor.js';
import { configureInitializedRenderer } from './viewport/configure-viewport-renderer.js';
import { createViewportCameraCallbacks } from './viewport/viewport-camera-callbacks.js';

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
  const { realTime, draft } = useLiveRendering(rendererRef, isInitialized, !!cesiumActive || isMobile || !!pointClouds?.some(asset => asset.chunk.pointCount > 0), gpuRecoveryEpoch);
  const visualEnhancement = useMemo<VisualEnhancementOptions>(() => ({
    enabled: !isMobile && (realTime || visualEnhancementsEnabled),
    contactShading: {
      quality: isMobile ? 'off' : realTime ? (draft ? 'low' : 'high') : contactShadingQuality,
      intensity: contactShadingIntensity,
      radius: contactShadingRadius,
    },
    separationLines: {
      enabled: !isMobile && !realTime && separationLinesEnabled,
      quality: isMobile ? 'low' : separationLinesQuality,
      intensity: isMobile ? Math.min(0.4, separationLinesIntensity) : separationLinesIntensity,
      radius: isMobile ? 1.0 : separationLinesRadius,
    },
  }), [
    realTime, draft, visualEnhancementsEnabled,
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

  const baseEnvironment = useMemo<LightingEnvironment>(() => {
    const preset: LightingEnvironment = realTime && envPreset === 'default' ? {
      skyEnabled: true, sunDirection: [-0.65, 0.58, 0.49], sunColor: [1, 0.89, 0.73],
      sunIntensity: 1.65, skyColor: [0.48, 0.68, 1], groundColor: [0.44, 0.37, 0.28],
      ambientIntensity: 0.38, fillIntensity: 0, rimIntensity: 0, sunSoftness: 0,
      sky: { zenith: [0.15, 0.42, 0.9], horizon: [1.45, 1.65, 1.9], ground: [0.65, 0.68, 0.71] },
    } : LIGHTING_PRESETS[envPreset].environment;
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
    realTime, envPreset,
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
  const lighting = useRasterLighting(rendererRef, realTime, baseEnvironment, gpuRecoveryEpoch);
  const volume = useDaylight(rendererRef, realTime && isInitialized && !cesiumActive && !sectionPlane.enabled,
    hiddenEntities, isolatedEntities);
  const environment = useMemo(() => volume ? { ...lighting, daylightVolume: volume } : lighting, [lighting, volume]);
  const environmentRef = useLatestRef(environment);
  useEffect(() => { rendererRef.current?.requestRender(); }, [environment]);

  // Sun cast shadows (#2670) — driven by the Environment panel. Standalone
  // WebGPU only: in world-context Cesium casts its own shadows, so pass null
  const shadowsEnabled = useViewerStore((s) => studyShadowsEnabled(s, realTime || s.envShadowsEnabled));
  const shadowSunAngle = useViewerStore((s) => s.envSunAngle);
  const shadowResolution = useViewerStore((s) => s.envShadowResolution);
  const sunShadows = useMemo<SunShadowSettings | null>(() => {
    if (cesiumActive || !shadowsEnabled) return null;
    return { enabled: true, resolution: realTime && !shadowResolution ? (draft ? 1024 : 2048) : shadowResolution, sunAngleDeg: shadowSunAngle };
  }, [realTime, draft, cesiumActive, shadowsEnabled, shadowResolution, shadowSunAngle]);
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
  const captureRendererFailure = useEffectEvent(() => {
    const status = prewarming ? 'prewarm-failed' : 'active-failed';
    return () => onRendererHealthChange?.(status);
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

    // The renderer owns the drawing-buffer size: `init()` and every frame size
    // it to the element's device pixels (#5383), so nothing here sizes it.
    const renderer = new Renderer(canvas, { gpuTessellation: isGpuTessellationEnabled() });
    rendererRef.current = renderer;

    // Register refs for BCF hook access (snapshot capture, camera control)
    setGlobalCanvasRef(canvasRef);
    setGlobalRendererRef(rendererRef, { awaitingConfiguration: true });
    const unregisterAgentViewport = registerAgentViewportHost({ canvas, renderer, getPickOptions });

    renderer.init().then(() => {
      if (aborted) return;
      configureInitializedRenderer(renderer, {
        hiddenEntitiesRef,
        isolatedEntitiesRef,
        annotationLineVertexCountRef,
      });
      setIsInitialized(true);
      reportRendererReady();

      const renderCurrent = () => {
        renderer.requestRender();
      };
      // Register camera callbacks for ViewCube and other controls
      setCameraCallbacks(createViewportCameraCallbacks({
        canvas,
        canvasRef,
        renderer,
        rendererRef,
        geometryRef,
        typeHiddenRef,
        geometryBoundsRef,
        hiddenEntitiesRef,
        isolatedEntitiesRef,
        ifcDataStoreRef,
        coordinateInfoRef,
        selectedEntityIdRef,
        selectedEntityIdsRef,
        clashHighlightColorsRef,
        authoringOverlay,
        updateCameraRotationRealtime,
        calculateScale,
        getPickOptions,
      }));

      // Without this subscriber, device loss (#2229) and render degradation
      // (#2417) leave a viewer that silently stopped drawing.
      unsubscribeViewportHealth = subscribeViewportHealth(renderer, undefined, () => {
        if (aborted) return;
        reportRendererReady();
        setGpuRecoveryEpoch((epoch) => epoch + 1);
      }, () => aborted ? undefined : captureRendererFailure(), () => !aborted && retirePrewarm());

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
      rendererFailed();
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
      const disposedScene = renderer.getScene();
      renderer.destroy();
      releaseContextBudgetsAfterRendererDestroyed(disposedScene, new Set(useViewerStore.getState().models.keys()));
      forgetAppliedRenderPaths(); // telemetry stops reporting this renderer's paths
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
  // Symbolic annotations, alignment lines, LandXML lines, DXF 3D underlay lines,
  // and selected-source centrelines mount lazily via ViewportRendererLazyHosts below.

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
      <ViewportAppearanceHost
        rendererRef={rendererRef}
        isInitialized={isInitialized}
      />
      <ViewportClashOverlaysHost
        rendererRef={rendererRef}
        isInitialized={isInitialized}
        gpuRecoveryEpoch={gpuRecoveryEpoch}
      />
      <DxfUnderlay3DHost
        rendererRef={rendererRef}
        coordinateInfo={coordinateInfo}
        isInitialized={isInitialized}
        recoveryEpoch={gpuRecoveryEpoch}
      />
      <CentrelineOverlayHost
        rendererRef={rendererRef}
        isInitialized={isInitialized}
        recoveryEpoch={gpuRecoveryEpoch}
      />
      <SpaceMouseControlsHost
        rendererRef={rendererRef}
        isInitialized={isInitialized}
        geometryRef={geometryRef}
        selectedEntityIdRef={selectedEntityIdRef}
        calculateScale={calculateScale}
        getPickOptions={getPickOptions}
      />
    </div>
  );
}
