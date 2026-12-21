/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import type { PickResult, Renderer } from '@ifc-lite/renderer/core';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { loadedInstancedModelIndices } from '@/lib/visibility/model-hidden-entities.js';
import { currentLevelYForModels } from '@/lib/level-arrival';
import { useViewerStore } from '@/store';
import type { FederatedModel, SectionPlane } from '@/store/types';
import {
  useColorUpdateState,
  useContextMenuState,
  useHoverState,
  useMeasurementState,
} from '../../../hooks/useViewerSelectors.js';
import { useLatestRef } from '../../../hooks/useLatestRef.js';
import { useAppearanceSourceGeometry } from '../useAppearanceSourceGeometry.js';
import { useMouseControls } from '../useMouseControls.js';
import { useTouchControls } from '../useTouchControls.js';
import { useKeyboardControls } from '../useKeyboardControls.js';
import { useAnimationLoop } from '../useAnimationLoop.js';
import { useGeometryStreaming } from '../useGeometryStreaming.js';
import { useRenderUpdates } from '../useRenderUpdates.js';
import { selectPickedGlobalId, toggleGlobalIdInSelection } from '../viewport-selection.js';
import type { RectSelectionRect } from '../RectSelectionOverlay.js';
import type { TypeHiddenIds } from '../type-hidden-index.js';
import type { ViewportControllerRefs } from './useViewportControllerRefs.js';
import type { ViewportLightingResult } from './useViewportLighting.js';

const HOVER_THROTTLE_MS = 50;
const HOVER_SNAP_THROTTLE_MS = 100;
const SLOW_RAYCAST_THRESHOLD_MS = 50;

export interface UseViewportRuntimeHooksParams {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  rendererRef: RefObject<Renderer | null>;
  isInitialized: boolean;
  prewarming: boolean;
  gpuRecoveryEpoch: number;
  geometry: MeshData[] | null;
  typeHidden?: TypeHiddenIds;
  geometryVersion?: number;
  geometryReplacementVersion?: number;
  geometryContentVersion?: number;
  coordinateInfo?: CoordinateInfo;
  models: Map<string, FederatedModel>;
  modelIdToIndex?: Map<string, number>;
  releaseGeometryAfterStream: boolean;
  onGeometryReleased?: () => void;
  hiddenEntities: Set<number>;
  isolatedEntities: Set<number> | null;
  ghostExceptEntities: Set<number> | null;
  selectedEntityId: number | null;
  selectedEntityIds: Set<number>;
  selectedModelIndex: number | undefined;
  activeTool: string;
  sectionPlane: SectionPlane;
  sectionRange: { min: number; max: number } | null;
  setSectionPlaneFromFace: ReturnType<typeof useViewerStore.getState>['setSectionPlaneFromFace'];
  setSectionPickMode: (enabled: boolean) => void;
  setSectionPickPreview: ReturnType<typeof useViewerStore.getState>['setSectionPickPreview'];
  updateCameraRotationRealtime: (rotation: { azimuth: number; elevation: number }) => void;
  setRectSelection: (rect: RectSelectionRect | null) => void;
  calculateScale: () => void;
  getPickOptions: () => { isStreaming: boolean; hiddenIds: Set<number>; isolatedIds: Set<number> | null };
  hasPendingMeasurements: () => boolean;
  refs: ViewportControllerRefs;
  lighting: ViewportLightingResult;
}

/** Wires input controls, animation loop, geometry streaming, and render-update hooks. */
export function useViewportRuntimeHooks(p: UseViewportRuntimeHooksParams): void {
  const { refs, lighting, models, modelIdToIndex } = p;
  const { setHoverState, clearHover } = useHoverState();
  const { openContextMenu } = useContextMenuState();
  const {
    activeMeasurement, startMeasurement, updateMeasurement, finalizeMeasurement,
    updateMeasurementScreenCoords, snapEnabled, setSnapTarget, setSnapVisualization,
    edgeLockState, setEdgeLock, updateEdgeLockPosition, clearEdgeLock,
    incrementEdgeLockStrength, measurementConstraintEdge, setMeasurementConstraintEdge,
    updateConstraintActiveAxis,
  } = useMeasurementState();
  const {
    pendingColorUpdates, pendingMeshColorUpdates, pendingMeshRemovals,
    pendingMeshTranslations, pendingMeshRotations,
    clearPendingColorUpdates, clearPendingMeshColorUpdates, clearPendingMeshRemovals,
    pruneGeometryMeshes, clearPendingMeshTranslations, clearPendingMeshRotations,
  } = useColorUpdateState();

  const appliedEntityLevelOffsets = useViewerStore((s) => s.appliedEntityLevelOffsets);
  // modelId → express-id offset, for re-homing a federated model's instanced shard occurrences (#1912).
  const modelIdToOffset = useMemo(() => {
    const map = new Map<string, number>();
    for (const [modelId, model] of models) map.set(modelId, model.idOffset ?? 0);
    return map;
  }, [models]);
  const currentLevelY = useMemo(() => currentLevelYForModels(models, appliedEntityLevelOffsets), [appliedEntityLevelOffsets, models]);
  // Hidden models retain their one-time instance uploads; useVisibilityState masks them without changing user hides or isolation (#4428).
  const presentInstancedModelIndices = useMemo(() => loadedInstancedModelIndices(models, modelIdToIndex), [modelIdToIndex, models]);
  const appearanceSourceGeometry = useAppearanceSourceGeometry(models, modelIdToIndex, p.geometryContentVersion);

  const drawing2D = useViewerStore((s) => s.drawing2D);
  const show3DOverlay = useViewerStore((s) => s.drawing2DDisplayOptions.show3DOverlay);
  const showHiddenLines = useViewerStore((s) => s.drawing2DDisplayOptions.showHiddenLines);
  const isStreaming = useViewerStore((state) => state.geometryStreamingActive);
  const geometryKernel = useViewerStore((s) => s.models.get(s.activeModelId ?? '')?.retainedGeometry?.kernel ?? 'exact');

  const handlePickForSelection = useCallback((pickResult: PickResult | null) => {
    selectPickedGlobalId(pickResult?.expressId ?? null);
  }, []);
  const handlePickForSelectionRef = useRef(handlePickForSelection);
  useEffect(() => { handlePickForSelectionRef.current = handlePickForSelection; }, [handlePickForSelection]);

  const handleMultiSelect = useCallback((globalId: number) => toggleGlobalIdInSelection(globalId), []);
  const handleMultiSelectRef = useRef(handleMultiSelect);
  useEffect(() => { handleMultiSelectRef.current = handleMultiSelect; }, [handleMultiSelect]);

  const activeMeasurementRef = useLatestRef(activeMeasurement);
  const snapEnabledRef = useLatestRef(snapEnabled);
  const edgeLockStateRef = useLatestRef(edgeLockState);
  const measurementConstraintEdgeRef = useLatestRef(measurementConstraintEdge);

  useMouseControls({
    canvasRef: p.canvasRef, rendererRef: p.rendererRef, isInitialized: p.isInitialized,
    mouseStateRef: refs.mouseStateRef, activeToolRef: refs.activeToolRef,
    activeMeasurementRef, snapEnabledRef, edgeLockStateRef, measurementConstraintEdgeRef,
    sectionPickModeRef: refs.sectionPickModeRef, modelBoundsRef: refs.modelBoundsRef,
    hiddenEntitiesRef: refs.hiddenEntitiesRef, isolatedEntitiesRef: refs.isolatedEntitiesRef,
    selectedEntityIdRef: refs.selectedEntityIdRef, selectedModelIndexRef: refs.selectedModelIndexRef,
    clearColorRef: lighting.clearColorRef, sectionPlaneRef: refs.sectionPlaneRef,
    sectionRangeRef: refs.sectionRangeRef, geometryRef: refs.geometryRef,
    measureRaycastPendingRef: refs.measureRaycastPendingRef,
    measureRaycastFrameRef: refs.measureRaycastFrameRef,
    lastMeasureRaycastDurationRef: refs.lastMeasureRaycastDurationRef,
    lastHoverSnapTimeRef: refs.lastHoverSnapTimeRef, lastHoverCheckRef: refs.lastHoverCheckRef,
    hoverTooltipsEnabledRef: refs.hoverTooltipsEnabledRef, isInteractingRef: refs.isInteractingRef,
    lastClickTimeRef: refs.lastClickTimeRef, lastClickPosRef: refs.lastClickPosRef,
    lastCameraStateRef: refs.lastCameraStateRef,
    handlePickForSelection: (pickResult) => handlePickForSelectionRef.current(pickResult),
    setHoverState, clearHover, setRectSelection: p.setRectSelection, openContextMenu,
    startMeasurement, updateMeasurement, finalizeMeasurement,
    setSnapTarget, setSnapVisualization, setEdgeLock, updateEdgeLockPosition, clearEdgeLock,
    incrementEdgeLockStrength, setMeasurementConstraintEdge, updateConstraintActiveAxis,
    updateMeasurementScreenCoords, updateCameraRotationRealtime: p.updateCameraRotationRealtime,
    toggleSelection: (entityId: number) => handleMultiSelectRef.current(entityId),
    calculateScale: p.calculateScale, getPickOptions: p.getPickOptions,
    hasPendingMeasurements: p.hasPendingMeasurements,
    setSectionPlaneFromFace: p.setSectionPlaneFromFace, setSectionPickMode: p.setSectionPickMode,
    setSectionPickPreview: p.setSectionPickPreview,
    HOVER_SNAP_THROTTLE_MS, SLOW_RAYCAST_THRESHOLD_MS, hoverThrottleMs: HOVER_THROTTLE_MS,
    fastZoomRef: refs.fastZoomRef,
  });

  useTouchControls({
    canvasRef: p.canvasRef, rendererRef: p.rendererRef, isInitialized: p.isInitialized,
    touchStateRef: refs.touchStateRef, activeToolRef: refs.activeToolRef,
    hiddenEntitiesRef: refs.hiddenEntitiesRef, isolatedEntitiesRef: refs.isolatedEntitiesRef,
    selectedEntityIdRef: refs.selectedEntityIdRef, selectedModelIndexRef: refs.selectedModelIndexRef,
    clearColorRef: lighting.clearColorRef, sectionPlaneRef: refs.sectionPlaneRef,
    sectionRangeRef: refs.sectionRangeRef, geometryRef: refs.geometryRef,
    isInteractingRef: refs.isInteractingRef,
    handlePickForSelection: (pickResult) => handlePickForSelectionRef.current(pickResult),
    openContextMenu, getPickOptions: p.getPickOptions,
  });

  useKeyboardControls({
    rendererRef: p.rendererRef, isInitialized: p.isInitialized && !p.prewarming,
    keyboardHandlersRef: refs.keyboardHandlersRef, firstPersonModeRef: refs.firstPersonModeRef,
    geometryBoundsRef: refs.geometryBoundsRef, coordinateInfoRef: refs.coordinateInfoRef,
    geometryRef: refs.geometryRef, selectedEntityIdRef: refs.selectedEntityIdRef,
    hiddenEntitiesRef: refs.hiddenEntitiesRef, isolatedEntitiesRef: refs.isolatedEntitiesRef,
    selectedModelIndexRef: refs.selectedModelIndexRef, clearColorRef: lighting.clearColorRef,
    activeToolRef: refs.activeToolRef, sectionPlaneRef: refs.sectionPlaneRef,
    sectionRangeRef: refs.sectionRangeRef,
    updateCameraRotationRealtime: p.updateCameraRotationRealtime, calculateScale: p.calculateScale,
  });

  useAnimationLoop({
    canvasRef: p.canvasRef, rendererRef: p.rendererRef, isInitialized: p.isInitialized,
    sectionBoundsRef: refs.sectionBoundsRef, animationFrameRef: refs.animationFrameRef,
    lastFrameTimeRef: refs.lastFrameTimeRef, mouseIsDraggingRef: refs.mouseIsDraggingRef,
    activeToolRef: refs.activeToolRef, snapEnabledRef, terrainClipYRef: refs.terrainClipYRef,
    hiddenEntitiesRef: refs.hiddenEntitiesRef, isolatedEntitiesRef: refs.isolatedEntitiesRef,
    ghostExceptEntitiesRef: refs.ghostExceptEntitiesRef, selectedEntityIdRef: refs.selectedEntityIdRef,
    selectedModelIndexRef: refs.selectedModelIndexRef, clearColorRef: lighting.clearColorRef,
    sectionPlaneRef: refs.sectionPlaneRef, sectionRangeRef: refs.sectionRangeRef,
    modelBoundsRef: refs.modelBoundsRef, visualEnhancementRef: lighting.visualEnhancementRef,
    environmentRef: lighting.environmentRef, sunShadowsRef: lighting.sunShadowsRef,
    selectedEntityIdsRef: refs.selectedEntityIdsRef, clashHighlightColorsRef: refs.clashHighlightColorsRef,
    coordinateInfoRef: refs.coordinateInfoRef, isInteractingRef: refs.isInteractingRef,
    lastCameraStateRef: refs.lastCameraStateRef,
    updateCameraRotationRealtime: p.updateCameraRotationRealtime, calculateScale: p.calculateScale,
    updateMeasurementScreenCoords, hasPendingMeasurements: p.hasPendingMeasurements,
  });

  useGeometryStreaming({
    rendererRef: p.rendererRef, geometryKernel, isInitialized: p.isInitialized, geometry: p.geometry,
    geometryVersion: p.geometryVersion, geometryReplacementVersion: p.geometryReplacementVersion,
    geometryContentVersion: p.geometryContentVersion, gpuRecoveryEpoch: p.gpuRecoveryEpoch,
    appearanceSourceGeometry, fitExcludedIds: p.typeHidden?.ids,
    coordinateInfo: p.coordinateInfo, isStreaming, modelCount: modelIdToIndex?.size ?? 0,
    geometryBoundsRef: refs.geometryBoundsRef,
    pendingColorUpdates, pendingMeshColorUpdates, pendingMeshRemovals,
    pendingMeshTranslations, pendingMeshRotations, currentLevelY,
    modelIdToIndex, modelIdToOffset, presentInstancedModelIndices,
    clearPendingColorUpdates, clearPendingMeshColorUpdates, clearPendingMeshRemovals,
    pruneGeometryMeshes, clearPendingMeshTranslations, clearPendingMeshRotations,
    clearColorRef: lighting.clearColorRef,
    releaseGeometryAfterFinalize: p.releaseGeometryAfterStream, onGeometryReleased: p.onGeometryReleased,
  });

  useRenderUpdates({
    rendererRef: p.rendererRef, isInitialized: p.isInitialized, theme: lighting.theme,
    clearColorRef: lighting.clearColorRef, visualEnhancementRef: lighting.visualEnhancementRef,
    hiddenEntities: p.hiddenEntities, isolatedEntities: p.isolatedEntities,
    ghostExceptEntities: p.ghostExceptEntities, selectedEntityId: p.selectedEntityId,
    selectedEntityIds: p.selectedEntityIds, selectedModelIndex: p.selectedModelIndex,
    activeTool: p.activeTool, sectionPlane: p.sectionPlane, sectionRange: p.sectionRange,
    coordinateInfo: p.coordinateInfo,
    hiddenEntitiesRef: refs.hiddenEntitiesRef, isolatedEntitiesRef: refs.isolatedEntitiesRef,
    selectedEntityIdRef: refs.selectedEntityIdRef, selectedModelIndexRef: refs.selectedModelIndexRef,
    selectedEntityIdsRef: refs.selectedEntityIdsRef, sectionPlaneRef: refs.sectionPlaneRef,
    sectionRangeRef: refs.sectionRangeRef, sectionBoundsRef: refs.sectionBoundsRef,
    activeToolRef: refs.activeToolRef, drawing2D, show3DOverlay, showHiddenLines,
  });
}
