/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Extracted interaction helpers for `useMouseControls`:
 * - shared `MouseHandlerContext` construction
 * - orbit pivot resolution + async depth-probe adoption
 * - rectangle-selection finalization (`pickRect`)
 * - wheel zoom / wheel pan / right-drag fly controllers
 * - tool-to-cursor mapping
 */

import type { Renderer } from '@ifc-lite/renderer';
import type { MouseHandlerContext } from './mouseHandlerTypes.js';
import type { MouseState, UseMouseControlsParams } from './useMouseControls.types.js';
import { getEntityCenter } from '../../utils/viewportUtils.js';
import { storedShapeOutOfPlace } from '@/lib/geometry-backing/stored-flat-evidence';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import { createPlacedEntityBoundsLookup } from '@/lib/model-placement/selection-bounds';
import { focusedClashOrbitPivot, sceneAnchorOrbitPivot } from './orbitPivot.js';
import type { orbitPivotStore } from './orbitPivotStore.js';
import { emitCameraInteracted } from '@/lib/tours/events';
import { useViewerStore } from '@/store';
import { syncMeasureScreenCoords } from './measureHandlers.js';
import { resolveWheelNavigation } from '@/lib/navigation/presets.js';
import { wheelZoomSensitivityFactor } from '@/lib/navigation/wheel-input.js';
import { noteMouseSideInput, routeMousePointers, setMeasureContext } from './touchRouting.js';
import { refuseCaptureHeldPick } from '@/lib/viewport-capture';
import { createViewportWheelZoom } from './wheelZoom.js';
import { cameraPoseKey, type ZoomSurfacePicker } from './zoomSurface.js';
import { createFlyController, type FlyController } from './flyControls.js';
import type { WheelPanController } from './panSurface.js';

export type PendingOrbitPivot = Parameters<typeof orbitPivotStore.begin>[0];

export function cursorForTool(tool: string): 'grab' | 'crosshair' | 'default' {
  if (tool === 'pan') return 'grab';
  if (tool === 'walk' || tool === 'measure' || tool === 'appearance-face') return 'crosshair';
  return 'default';
}

export function buildMouseHandlerContext(
  canvas: HTMLCanvasElement,
  renderer: Renderer,
  camera: ReturnType<Renderer['getCamera']>,
  mouseState: MouseState,
  p: UseMouseControlsParams,
): MouseHandlerContext {
  return {
    canvas,
    renderer,
    camera,
    mouseState,
    activeToolRef: p.activeToolRef,
    activeMeasurementRef: p.activeMeasurementRef,
    snapEnabledRef: p.snapEnabledRef,
    edgeLockStateRef: p.edgeLockStateRef,
    measurementConstraintEdgeRef: p.measurementConstraintEdgeRef,
    sectionPickModeRef: p.sectionPickModeRef,
    modelBoundsRef: p.modelBoundsRef,
    hiddenEntitiesRef: p.hiddenEntitiesRef,
    isolatedEntitiesRef: p.isolatedEntitiesRef,
    geometryRef: p.geometryRef,
    measureRaycastPendingRef: p.measureRaycastPendingRef,
    measureRaycastFrameRef: p.measureRaycastFrameRef,
    lastMeasureRaycastDurationRef: p.lastMeasureRaycastDurationRef,
    lastHoverSnapTimeRef: p.lastHoverSnapTimeRef,
    lastCameraStateRef: p.lastCameraStateRef,
    lastClickTimeRef: p.lastClickTimeRef,
    lastClickPosRef: p.lastClickPosRef,
    startMeasurement: p.startMeasurement,
    updateMeasurement: p.updateMeasurement,
    finalizeMeasurement: p.finalizeMeasurement,
    setSnapTarget: p.setSnapTarget,
    setSnapVisualization: p.setSnapVisualization,
    setEdgeLock: p.setEdgeLock,
    updateEdgeLockPosition: p.updateEdgeLockPosition,
    clearEdgeLock: p.clearEdgeLock,
    incrementEdgeLockStrength: p.incrementEdgeLockStrength,
    setMeasurementConstraintEdge: p.setMeasurementConstraintEdge,
    updateConstraintActiveAxis: p.updateConstraintActiveAxis,
    updateMeasurementScreenCoords: p.updateMeasurementScreenCoords,
    handlePickForSelection: p.handlePickForSelection,
    toggleSelection: p.toggleSelection,
    openContextMenu: p.openContextMenu,
    hasPendingMeasurements: p.hasPendingMeasurements,
    getPickOptions: p.getPickOptions,
    setSectionPlaneFromFace: p.setSectionPlaneFromFace,
    setSectionPickMode: p.setSectionPickMode,
    setSectionPickPreview: p.setSectionPickPreview,
    HOVER_SNAP_THROTTLE_MS: p.HOVER_SNAP_THROTTLE_MS,
    SLOW_RAYCAST_THRESHOLD_MS: p.SLOW_RAYCAST_THRESHOLD_MS,
  };
}

export interface OrbitPivotDownArgs {
  e: PointerEvent;
  canvas: HTMLCanvasElement;
  camera: ReturnType<Renderer['getCamera']>;
  pickSurface: ZoomSurfacePicker;
  p: UseMouseControlsParams;
  isDisposed: () => boolean;
  setPending: (pending: PendingOrbitPivot) => void;
  isPendingCurrent: (pending: PendingOrbitPivot) => boolean;
}

/** The centre of an element whose shape is only in the stored copy of a reopened model, unless that model was moved since (#14770). */
function storedEntityCenter(id: number): { x: number; y: number; z: number } | null {
  if (storedShapeOutOfPlace(useViewerStore.getState(), resolveEntityRef(id).modelId, id)) return null;
  const box = createPlacedEntityBoundsLookup(null)(id);
  return box && { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 };
}

/**
 * Set orbit pivot to the 3D point under the cursor (clash pair → surface hit /
 * depth probe → selected entity center → scene anchor) and register async
 * depth-probe adoption when live probe is pending.
 */
export function resolveOrbitPivotOnDown(args: OrbitPivotDownArgs): void {
  const { e, canvas, camera, pickSurface, p, isDisposed, setPending, isPendingCurrent } = args;
  // A focused clash with nothing selected orbits around the clashing pair (#4806).
  const clashPivot = focusedClashOrbitPivot(useViewerStore.getState(), p.selectedEntityIdRef.current);
  let orbitPivot = clashPivot;
  let awaitProbe: { x: number; y: number } | null = null;
  if (!clashPivot) {
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;

    // Large models, outlier models (#1394) and streaming skip the CPU raycast;
    // the picker answers them from the depth probe (#8769), primed by hover,
    // else the fallbacks below.
    const hit = pickSurface(cx, cy);
    if (!hit && pickSurface.live?.()) awaitProbe = { x: cx, y: cy };
    if (hit) {
      orbitPivot = hit;
    } else if (p.selectedEntityIdRef.current) {
      // No geometry under cursor but object selected — use its center
      orbitPivot = getEntityCenter(p.geometryRef.current, p.selectedEntityIdRef.current) ?? storedEntityCenter(p.selectedEntityIdRef.current);
    } else {
      // No geometry hit or large model — anchor the pivot to the scene centre.
      orbitPivot = sceneAnchorOrbitPivot(camera, cx, cy, rect.width, rect.height);
    }
  }
  camera.setOrbitCenter(orbitPivot);
  const pending: PendingOrbitPivot = { point: orbitPivot ?? camera.getTarget(), camera, canvas };
  setPending(pending);
  if (awaitProbe) {
    // No probe answer yet: adopt it when it lands, if this press is
    // still a click (its pivot not yet shown) and nothing moved the camera.
    const pose = cameraPoseKey(camera);
    void pickSurface.probed?.(awaitProbe.x, awaitProbe.y).then((point) => {
      if (!point || isDisposed() || !isPendingCurrent(pending) || cameraPoseKey(camera) !== pose) return;
      camera.setOrbitCenter(point);
      pending.point = point;
    });
  }
}

/**
 * Finalise a Ctrl/⌘ + LMB rectangle-selection drag via `pickRect`, preserving
 * selection on tiny clicks (< 4 px), capture-held frames (#9137), or pick errors.
 */
export function finalizeRectSelection(
  e: PointerEvent,
  canvas: HTMLCanvasElement,
  renderer: Renderer,
  mouseState: MouseState,
  getPickOptions: UseMouseControlsParams['getPickOptions'],
  setRectSelection: UseMouseControlsParams['setRectSelection'],
): void {
  const canvasRect = canvas.getBoundingClientRect();
  const x0 = mouseState.startX - canvasRect.left;
  const y0 = mouseState.startY - canvasRect.top;
  const x1 = e.clientX - canvasRect.left;
  const y1 = e.clientY - canvasRect.top;
  // Tiny rect (just a click + tiny twitch) → no-op so we don't
  // accidentally clear selection on a missed Ctrl-click.
  const rectSize = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  // Nor ids through a capture's frame (#9137): the selection stays as it is.
  if (rectSize >= 4 && !refuseCaptureHeldPick(renderer)) {
    // pickRect can reject on WebGPU validation / device-loss paths — swallow
    // the error so the pointer event doesn't surface an unhandled rejection.
    void renderer
      .pickRect(x0, y0, x1, y1, getPickOptions())
      .then((ids) => {
        useViewerStore.getState().setSelectedEntityIds(Array.from(ids));
      })
      .catch((error) => {
        console.warn('[useMouseControls] Rectangle selection failed:', error);
      });
  }
  setRectSelection?.(null);
  mouseState.isRectSelecting = false;
  mouseState.isDragging = false;
  mouseState.isPanning = false;
}

export interface WheelAndFlyArgs {
  canvas: HTMLCanvasElement;
  renderer: Renderer;
  camera: ReturnType<Renderer['getCamera']>;
  ctx: MouseHandlerContext;
  pickSurface: ZoomSurfacePicker;
  wheelPan: WheelPanController;
  p: UseMouseControlsParams;
  onFlyCancel: () => void;
}

export interface WheelAndFlyControllers {
  fly: FlyController;
  handleWheel(e: WheelEvent): void;
  dispose(): void;
}

export function createWheelAndFlyControllers(args: WheelAndFlyArgs): WheelAndFlyControllers {
  const { canvas, renderer, camera, ctx, pickSurface, wheelPan, p, onFlyCancel } = args;

  // One camera-interaction signal per wheel gesture: 150 ms after the last pan or settled zoom.
  let wheelIdleTimer: ReturnType<typeof setTimeout> | null = null;
  const endWheelGesture = (kind: 'zoom' | 'pan') => {
    if (wheelIdleTimer) clearTimeout(wheelIdleTimer);
    wheelIdleTimer = setTimeout(() => {
      p.isInteractingRef.current = false;
      renderer.requestRender();
      emitCameraInteracted(kind);
    }, 150);
  };
  const afterWheelMove = () => {
    // Still moving: a gesture end armed by an earlier settled zoom must not land mid-zoom.
    if (wheelIdleTimer) { clearTimeout(wheelIdleTimer); wheelIdleTimer = null; }
    p.isInteractingRef.current = true;
    renderer.requestRender();
    // Only when the camera moved: a clamped or refused wheel step must not end a Live reading (#8828).
    if (p.activeToolRef.current === 'measure' && p.hasPendingMeasurements()) syncMeasureScreenCoords(ctx);
  };
  // Eased, cursor-anchored, surface-aware wheel zoom; Ctrl/Cmd held = finer step (#2683, #5393, #9507).
  const wheelZoom = createViewportWheelZoom({
    camera,
    canvas,
    pickSurface, // #5393, #8769
    sensitivity: () => wheelZoomSensitivityFactor(useViewerStore.getState().wheelZoomSensitivity),
    onStep: afterWheelMove,
    onSettle: () => endWheelGesture('zoom'),
  });
  const fly = createFlyController({
    camera,
    // Fly moves the camera through setters the embed `?controls=` freeze does not gate, so gate it here (#4868).
    canFly: () => useViewerStore.getState().interactionMode === 'all',
    onChange: () => {
      p.isInteractingRef.current = true;
      renderer.requestRender();
      p.updateCameraRotationRealtime(camera.getRotation());
      p.calculateScale();
      p.clearHover(); // a keys-only flight never reaches the mousemove path that clears it
    },
    // Focus or pointer lock lost mid-flight: no pointerup is coming, so end the drag as leaving the canvas does.
    onCancel: onFlyCancel,
  });

  const handleWheel = (e: WheelEvent) => {
    noteMouseSideInput('mouse'); // the Measure hint follows the last input, and a wheel or pinch is a mouse's (#8999)
    if (fly.isActive()) return fly.wheel(e); // while flying the wheel sets fly speed, not zoom
    const wheel = resolveWheelNavigation(useViewerStore.getState().navigationPreset, e);
    // Cancels the browser's own Ctrl+wheel page zoom as well as scrolling;
    // works only because the listener below is registered `passive: false`.
    e.preventDefault();
    if (wheel.panX || wheel.panY) {
      wheelPan.pan(wheel.panX, wheel.panY, e);
      afterWheelMove();
      endWheelGesture('pan');
    }
    if (wheel.zoom) wheelZoom.zoom(e, e.shiftKey || p.fastZoomRef.current);
  };

  return {
    fly,
    handleWheel,
    dispose: () => {
      wheelZoom.dispose();
      fly.dispose();
      if (wheelIdleTimer) clearTimeout(wheelIdleTimer);
    },
  };
}

export interface MouseControlListenerMap {
  down: (e: PointerEvent) => void;
  move: (e: PointerEvent) => void;
  up: (e: PointerEvent) => void;
  cancel: (e: PointerEvent) => void;
  lostPointerCapture: (e: PointerEvent) => void;
  windowBlur: () => void;
  leave: () => void;
  contextMenu: (e: MouseEvent) => void;
  wheel: (e: WheelEvent) => void;
  click: (e: MouseEvent) => void;
  doubleClick: (e: MouseEvent) => void;
}

/**
 * Bind mouse/pointer/wheel/window listeners through `routeMousePointers` and
 * return a deterministic teardown that removes every listener and runs `onDispose`.
 */
export function bindMouseControlListeners(
  canvas: HTMLCanvasElement,
  ctx: MouseHandlerContext,
  listeners: MouseControlListenerMap,
  onDispose: () => void,
): () => void {
  // Touch, and a pen press that also arrives as touch, belong to useTouchControls (#5856, #9000).
  const pointers = routeMousePointers(canvas, {
    down: listeners.down,
    move: listeners.move,
    up: listeners.up,
    cancel: listeners.cancel,
  });
  const onContextMenu = pointers.after(listeners.contextMenu);
  const onClick = pointers.after(listeners.click);
  const onDoubleClick = pointers.after(listeners.doubleClick);
  setMeasureContext(canvas, ctx);
  canvas.addEventListener('pointerdown', pointers.down);
  canvas.addEventListener('pointermove', pointers.move);
  canvas.addEventListener('pointerup', pointers.up);
  canvas.addEventListener('pointercancel', pointers.cancel);
  canvas.addEventListener('lostpointercapture', listeners.lostPointerCapture);
  window.addEventListener('blur', listeners.windowBlur);
  canvas.addEventListener('mouseleave', listeners.leave);
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('wheel', listeners.wheel, { passive: false });
  canvas.addEventListener('click', onClick);
  canvas.addEventListener('dblclick', onDoubleClick);

  return () => {
    setMeasureContext(canvas, null);
    canvas.removeEventListener('pointerdown', pointers.down);
    canvas.removeEventListener('pointermove', pointers.move);
    canvas.removeEventListener('pointerup', pointers.up);
    canvas.removeEventListener('pointercancel', pointers.cancel);
    pointers.dispose();
    canvas.removeEventListener('lostpointercapture', listeners.lostPointerCapture);
    window.removeEventListener('blur', listeners.windowBlur);
    canvas.removeEventListener('mouseleave', listeners.leave);
    canvas.removeEventListener('contextmenu', onContextMenu);
    canvas.removeEventListener('wheel', listeners.wheel);
    canvas.removeEventListener('click', onClick);
    canvas.removeEventListener('dblclick', onDoubleClick);
    onDispose();
  };
}
