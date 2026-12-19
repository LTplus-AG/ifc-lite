/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, type RefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer/core';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { SectionPlane } from '@/store/types';
import { useLatestRef } from '../../../hooks/useLatestRef.js';
import type { BoundingBox3D } from '../../../utils/viewportUtils.js';
import { useHoverOutline } from '../useHoverOutline.js';
import type { MouseState } from '../useMouseControls.js';
import type { TouchState } from '../useTouchControls.js';
import type { MeasureCameraState } from '../measureCameraState';
import type { TypeHiddenIds } from '../type-hidden-index.js';
import { useViewportCursor } from '../useViewportCursor.js';

export interface UseViewportControllerRefsParams {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  rendererRef: RefObject<Renderer | null>;
  isInitialized: boolean;
  geometry: MeshData[] | null;
  typeHidden?: TypeHiddenIds;
  coordinateInfo?: CoordinateInfo;
  sectionCoordinateInfo?: CoordinateInfo;
  cesiumActive?: boolean;
  hiddenEntities: Set<number>;
  isolatedEntities: Set<number> | null;
  ghostExceptEntities: Set<number> | null;
  selectedEntityId: number | null;
  selectedEntityIds: Set<number>;
  selectedModelIndex: number | undefined;
  ifcDataStore: IfcDataStore | null;
  activeTool: string;
  sectionPlane: SectionPlane;
  sectionRange: { min: number; max: number } | null;
  sectionPickMode: boolean;
  setSectionPickMode: (enabled: boolean) => void;
}

export interface ViewportControllerRefs {
  animationFrameRef: RefObject<number | null>;
  lastFrameTimeRef: RefObject<number>;
  mouseStateRef: RefObject<MouseState>;
  touchStateRef: RefObject<TouchState>;
  lastClickTimeRef: RefObject<number>;
  lastClickPosRef: RefObject<{ x: number; y: number } | null>;
  keyboardHandlersRef: RefObject<{
    handleKeyDown: ((e: KeyboardEvent) => void) | null;
    handleKeyUp: ((e: KeyboardEvent) => void) | null;
  }>;
  firstPersonModeRef: RefObject<boolean>;
  geometryBoundsRef: RefObject<BoundingBox3D>;
  coordinateInfoRef: RefObject<CoordinateInfo | undefined>;
  hiddenEntitiesRef: RefObject<Set<number>>;
  isolatedEntitiesRef: RefObject<Set<number> | null>;
  ghostExceptEntitiesRef: RefObject<Set<number> | null>;
  selectedEntityIdRef: RefObject<number | null>;
  selectedEntityIdsRef: RefObject<Set<number>>;
  ifcDataStoreRef: RefObject<IfcDataStore | null>;
  selectedModelIndexRef: RefObject<number | undefined>;
  clashHighlightColorsRef: RefObject<Map<number, [number, number, number, number]> | null>;
  activeToolRef: RefObject<string>;
  sectionPlaneRef: RefObject<SectionPlane>;
  sectionRangeRef: RefObject<{ min: number; max: number } | null>;
  sectionBoundsRef: RefObject<BoundingBox3D | null>;
  sectionPickModeRef: RefObject<boolean>;
  modelBoundsRef: RefObject<BoundingBox3D | null>;
  fastZoomRef: RefObject<boolean>;
  terrainClipYRef: RefObject<number | null>;
  geometryRef: RefObject<MeshData[] | null>;
  typeHiddenRef: RefObject<TypeHiddenIds | undefined>;
  lastHoverCheckRef: RefObject<number>;
  hoverTooltipsEnabledRef: RefObject<boolean>;
  measureRaycastPendingRef: RefObject<boolean>;
  measureRaycastFrameRef: RefObject<number | null>;
  lastMeasureRaycastDurationRef: RefObject<number>;
  lastHoverSnapTimeRef: RefObject<number>;
  lastCameraStateRef: RefObject<MeasureCameraState | null>;
  mouseIsDraggingRef: RefObject<boolean>;
  isInteractingRef: RefObject<boolean>;
}

/** Owns mutable interaction, throttling, and latest-value refs plus walk-mode camera sync and cursor styling. */
export function useViewportControllerRefs(p: UseViewportControllerRefsParams): ViewportControllerRefs {
  const animationFrameRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);
  const mouseStateRef = useRef<MouseState>({
    isDragging: false, isPanning: false, lastX: 0, lastY: 0, button: 0, startX: 0, startY: 0, didDrag: false,
  });
  const touchStateRef = useRef<TouchState>({
    touches: [] as Touch[], lastDistance: 0, lastCenter: { x: 0, y: 0 },
    tapStartTime: 0, tapStartPos: { x: 0, y: 0 }, didMove: false, multiTouch: false,
    twoFingerGesture: 'none', gestureDistanceAccum: 0, gesturePanAccum: 0,
  });
  const lastClickTimeRef = useRef<number>(0);
  const lastClickPosRef = useRef<{ x: number; y: number } | null>(null);
  const keyboardHandlersRef = useRef<{ handleKeyDown: ((e: KeyboardEvent) => void) | null; handleKeyUp: ((e: KeyboardEvent) => void) | null }>({ handleKeyDown: null, handleKeyUp: null });
  const firstPersonModeRef = useRef<boolean>(false);
  const geometryBoundsRef = useRef<BoundingBox3D>({ min: { x: -100, y: -100, z: -100 }, max: { x: 100, y: 100, z: 100 } });
  const coordinateInfoRef = useLatestRef(p.coordinateInfo);
  const hiddenEntitiesRef = useLatestRef(p.hiddenEntities);
  const isolatedEntitiesRef = useLatestRef(p.isolatedEntities);
  const ghostExceptEntitiesRef = useLatestRef(p.ghostExceptEntities);
  const selectedEntityIdRef = useLatestRef(p.selectedEntityId);
  const selectedEntityIdsRef = useLatestRef(p.selectedEntityIds);
  const ifcDataStoreRef = useLatestRef(p.ifcDataStore);
  const selectedModelIndexRef = useLatestRef(p.selectedModelIndex);
  const clashHighlightColors = useViewerStore((s) => s.clashHighlightColors);
  const clashHighlightColorsRef = useLatestRef(clashHighlightColors);
  const activeToolRef = useRef<string>(p.activeTool);
  const sectionPlaneRef = useLatestRef(p.sectionPlane);
  const sectionRangeRef = useLatestRef(p.sectionRange);
  const sectionBoundsRef = useLatestRef<BoundingBox3D | null>((p.sectionCoordinateInfo ?? p.coordinateInfo)?.shiftedBounds ?? null);
  const sectionPickModeRef = useLatestRef(p.sectionPickMode);
  const modelBoundsRef = useRef<BoundingBox3D | null>(null);

  const cesiumTerrainClipY = useViewerStore((s) => s.cesiumTerrainClipY);
  const fastZoomRef = useLatestRef(!!p.cesiumActive);
  const terrainClipYRef = useLatestRef(p.cesiumActive ? cesiumTerrainClipY : null);
  const geometryRef = useLatestRef(p.geometry);
  const typeHiddenRef = useLatestRef(p.typeHidden);

  const lastHoverCheckRef = useRef<number>(0);
  const { hoverPickEnabledRef: hoverTooltipsEnabledRef } = useHoverOutline(p.rendererRef);
  const measureRaycastPendingRef = useRef(false);
  const measureRaycastFrameRef = useRef<number | null>(null);
  const lastMeasureRaycastDurationRef = useRef<number>(0);
  const lastHoverSnapTimeRef = useRef<number>(0);
  const lastCameraStateRef = useRef<MeasureCameraState | null>(null);
  const mouseIsDraggingRef = useRef(false);
  mouseIsDraggingRef.current = mouseStateRef.current.isDragging;
  const isInteractingRef = useRef(false);

  const { activeTool, isInitialized, rendererRef } = p;
  // activeTool has a side effect (first-person mode), so keep as useEffect.
  // isInitialized is a dependency, not decoration: the camera now *refuses* to
  // walk while first-person mode is off, so this is the only thing that turns
  // walking on. Without the dep, selecting the walk tool before the renderer
  // mounts would leave the flag unset with no later effect run to correct it,
  // and walk mode would be silently dead for the session.
  useEffect(() => {
    activeToolRef.current = activeTool;
    const renderer = rendererRef.current;
    if (renderer) {
      const isWalk = activeTool === 'walk';
      firstPersonModeRef.current = isWalk;
      renderer.getCamera().enableFirstPersonMode(isWalk);
    }
  }, [activeTool, isInitialized, rendererRef]);

  useViewportCursor(p.canvasRef, p.activeTool, p.sectionPickMode, p.setSectionPickMode);

  return {
    animationFrameRef, lastFrameTimeRef, mouseStateRef, touchStateRef,
    lastClickTimeRef, lastClickPosRef, keyboardHandlersRef, firstPersonModeRef,
    geometryBoundsRef, coordinateInfoRef, hiddenEntitiesRef, isolatedEntitiesRef,
    ghostExceptEntitiesRef, selectedEntityIdRef, selectedEntityIdsRef, ifcDataStoreRef,
    selectedModelIndexRef, clashHighlightColorsRef, activeToolRef, sectionPlaneRef,
    sectionRangeRef, sectionBoundsRef, sectionPickModeRef, modelBoundsRef,
    fastZoomRef, terrainClipYRef, geometryRef, typeHiddenRef, lastHoverCheckRef,
    hoverTooltipsEnabledRef, measureRaycastPendingRef, measureRaycastFrameRef,
    lastMeasureRaycastDurationRef, lastHoverSnapTimeRef, lastCameraStateRef,
    mouseIsDraggingRef, isInteractingRef,
  };
}
