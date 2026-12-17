/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mouse controls orchestrator hook for the 3D viewport.
 * Handles orbit, pan, wheel, hover, and mouse-leave logic directly.
 * Delegates measurement interactions to measureHandlers.ts and
 * selection/context-menu interactions to selectionHandlers.ts.
 */

import { useEffect, useRef } from 'react';
import { orbitPivotStore } from './orbitPivotStore.js';
import { emitCameraInteracted } from '@/lib/tours/events';
import { capturePointer, releasePointer } from '@/lib/pointer-capture';
import { useViewerStore } from '@/store';
import { handleMeasureDrag, handleMeasureHover } from './measureHandlers.js';
import { beginMeasurePress, handleMeasureDown, handleMeasureUp, noteDistancePointerUp, pressOutlivedReset } from './distanceClick.js';
import { pressPastClickSlop, type PointerGesture } from './pointerGesture.js';
import { resolveNavigationPointerGesture } from '@/lib/navigation/presets.js';
import { endMeasurePointHover, hoverMeasurePointAt } from './measurePointMode.js';
import { invalidateSelectionPick } from './referenceSelection.js';
import { createHoverPicker } from './hoverPicker.js';
import { forgetCommandPointer } from '@/lib/commands/modeling/pointer-replay';
import { routeCommandPointer } from './commandPointer.js';
import { createCommandPressController } from './commandPress.js';
import { handleSelectionClick, handleContextMenu as handleContextMenuSelection } from './selectionHandlers.js';
import { setViewportInteractionCursor } from './useViewportCursor.js';
import { handleMeasureDoubleClick } from './measurementDoubleClick.js';
import { createZoomSurfacePicker } from './zoomSurface.js';
import { applyDragNavigation, dragNavigationFor } from './dragNavigation.js';
import { createDragPanAnchor, createWheelPanController } from './panSurface.js';
import { createSectionPickHoverController } from './sectionPickHover.js';
import {
  bindMouseControlListeners,
  buildMouseHandlerContext,
  createWheelAndFlyControllers,
  cursorForTool,
  finalizeRectSelection,
  resolveOrbitPivotOnDown,
  type PendingOrbitPivot,
} from './mouseControlHelpers.js';
import type { MouseState, UseMouseControlsParams } from './useMouseControls.types.js';

export type { MouseState, UseMouseControlsParams };

export function useMouseControls(params: UseMouseControlsParams): void {
  const { isInitialized } = params;
  const paramsRef = useRef(params);
  paramsRef.current = params;

  useEffect(() => {
    const p = paramsRef.current;
    const {
      canvasRef, rendererRef, mouseStateRef, activeToolRef, activeMeasurementRef,
      snapEnabledRef, sectionPickModeRef, lastHoverCheckRef, hoverTooltipsEnabledRef,
      isInteractingRef, setHoverState, clearHover, setRectSelection,
      updateCameraRotationRealtime, calculateScale, getPickOptions, hoverThrottleMs,
    } = p;
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    if (!canvas || !renderer || !isInitialized) return;

    const camera = renderer.getCamera();
    const mouseState = mouseStateRef.current;
    let pointerGesture: PointerGesture = 'orbit';
    // The pressed orbit's pivot, shown only once the press becomes a drag.
    let pendingOrbitPivot: PendingOrbitPivot | null = null;
    // The surface under the cursor for zoom (#5393) and the orbit pivot: the
    // CPU raycast where affordable, else the depth probe (#8769, zoomSurface.ts).
    const pickSurface = createZoomSurfacePicker(renderer, camera, getPickOptions);
    const panAnchor = createDragPanAnchor(camera, canvas, pickSurface);
    const wheelPan = createWheelPanController(camera, canvas, pickSurface);
    let disposed = false; // a probe landing after unmount must not touch the camera
    const hoverPicker = createHoverPicker({
      owner: { canvas, renderer, getTool: () => activeToolRef.current, getPickOptions,
        isOwnerCurrent: () => rendererRef.current === renderer && hoverTooltipsEnabledRef.current && !mouseState.isDragging },
      lastCheck: lastHoverCheckRef, throttleMs: hoverThrottleMs, clear: clearHover,
      commit: (result, position) => setHoverState({ entityId: result.expressId,
        screenX: position.clientX, screenY: position.clientY, worldXYZ: result.worldXYZ, modelIndex: result.modelIndex }),
    });

    // Build shared context and section face-pick dwell hover controller
    const ctx = buildMouseHandlerContext(canvas, renderer, camera, mouseState, p);
    const sectionPickHover = createSectionPickHoverController({
      renderer,
      hiddenEntitiesRef: p.hiddenEntitiesRef,
      isolatedEntitiesRef: p.isolatedEntitiesRef,
      setSectionPickPreview: p.setSectionPickPreview,
    });

    const commandPress = createCommandPressController(ctx);
    // Mouse controls - respect active tool
    // Uses pointer events + setPointerCapture so pointerup always fires,
    // even when the pointer leaves the canvas (e.g. dragging across panels).
    const handleMouseDown = async (e: PointerEvent) => {
      hoverPicker.cancel();
      commandPress.cancel();
      orbitPivotStore.end(); panAnchor.end();
      pendingOrbitPivot = null;
      invalidateSelectionPick(canvas);
      e.preventDefault();
      // Capture the pointer so move/up events fire even outside the canvas
      capturePointer(canvas, e.pointerId);
      mouseState.isDragging = true; mouseState.button = e.button;
      mouseState.lastX = e.clientX; mouseState.lastY = e.clientY;
      mouseState.startX = e.clientX; mouseState.startY = e.clientY;
      mouseState.didDrag = false; mouseState.isRectSelecting = false; mouseState.isPanning = false;

      const tool = activeToolRef.current;
      const gesture = resolveNavigationPointerGesture(useViewerStore.getState().navigationPreset, {
        tool, button: e.button, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey,
        metaKey: e.metaKey, altKey: e.altKey,
        measureMode: useViewerStore.getState().measureMode,
        flyEnabled: useViewerStore.getState().interactionMode === 'all',
        distancePending: activeMeasurementRef.current !== null,
      });
      pointerGesture = gesture;
      beginMeasurePress(mouseState, tool === 'measure' && gesture === 'tool'); // #8786; any other press breaks the dblclick chain
      if (tool === 'command' && gesture === 'tool' && commandPress.begin(e)) {
        setViewportInteractionCursor(canvas, 'crosshair');
        return;
      }
      // Right-button fly (#4868) takes priority over ordinary pan. A frozen
      // view refuses fly and falls back to the right-button pan path below.
      if (gesture === 'fly' && fly.begin(canvas)) { clearHover(); setViewportInteractionCursor(canvas, 'crosshair'); return; }

      // Rectangle-select gesture: Ctrl/⌘ + LMB drag while in the
      // select tool. Suppresses orbit/pan; the rect is finalised
      // and pick happens on mouseup.
      if (tool === 'select' && gesture === 'tool' && e.button === 0) {
        mouseState.isRectSelecting = true;
        const rect = canvas.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        setRectSelection?.({ x0: cx, y0: cy, x1: cx, y1: cy });
        return;
      }

      if (gesture === 'orbit') {
        resolveOrbitPivotOnDown({
          e, canvas, camera, pickSurface, p,
          isDisposed: () => disposed,
          setPending: (pending) => { pendingOrbitPivot = pending; },
          isPendingCurrent: (pending) => pendingOrbitPivot === pending,
        });
      }

      if (gesture === 'pan' || gesture === 'fly') {
        mouseState.isPanning = true;
        panAnchor.beginClient(e.clientX, e.clientY);
        setViewportInteractionCursor(canvas, 'move');
      } else if (tool === 'measure' && gesture === 'tool') {
        if (handleMeasureDown(ctx, e)) return;
      }
    };
    const handleMouseMove = async (e: PointerEvent) => {
      // New input retires the old position even when this event is throttled.
      hoverPicker.cancel();
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const tool = activeToolRef.current;
      if (commandPress.move(e)) return;
      if (!mouseState.isDragging) pickSurface.prime?.(x, y); // #8769: the next wheel or orbit finds the depth waiting

      // Rectangle-select drag: just update the visual; no orbit / pan
      // / pick / hover work happens in this branch.
      if (mouseState.isRectSelecting) {
        setRectSelection?.({
          x0: mouseState.startX - rect.left,
          y0: mouseState.startY - rect.top,
          x1: x,
          y1: y,
        });
        return;
      }

      // The distance rubber band, pressed or waiting for its second click (#8771); a navigation press keeps navigating
      if (tool === 'measure' && activeMeasurementRef.current && (!mouseState.isDragging || pointerGesture === 'tool') && !fly.isActive()) {
        if (handleMeasureDrag(ctx, e, x, y)) return;
      }

      // Handle measure tool hover preview (BEFORE dragging starts)
      // Show snap indicators to help user see where they can snap (Point mode previews with Snap off too, #8770)
      if (tool === 'measure' && !mouseState.isDragging) {
        if (useViewerStore.getState().measureMode === 'point') { hoverMeasurePointAt(ctx, x, y); return; }
        if (snapEnabledRef.current && handleMeasureHover(ctx, x, y)) return;
      }

      // A running modeling command owns the hover (#6232, commandPointer.ts).
      if (tool === 'command' && !mouseState.isDragging && routeCommandPointer(ctx, 'move', x, y, e)) return;

      // Section tool face-pick: dwell-aware hover preview (issue #243
      // follow-up). Runs INSTEAD of the generic tooltip path while
      // pick mode is armed so the overlay stays the only signal under
      // the cursor — the tooltip would just compete visually with the
      // accent quad. See `handleSectionPickHover` for the full
      // anti-jitter rules.
      if (tool === 'section' && !mouseState.isDragging && sectionPickModeRef.current) {
        sectionPickHover.handleHover(e, x, y);
        return;
      }

      // A measure tool drag navigates only when the resolver assigned navigation.
      if (mouseState.isDragging && (fly.isActive() || pointerGesture !== 'tool')) {
        // A press is a click until it moves >3px: nudging the camera (and its interaction frame)
        // would discard the click's pick as stale. Crossing applies the whole movement since the press.
        const totalDx = Math.abs(e.clientX - mouseState.startX);
        const totalDy = Math.abs(e.clientY - mouseState.startY);
        if (!mouseState.didDrag) {
          if (fly.isActive()) {
            mouseState.didDrag = totalDx > 5 || totalDy > 5; // fly's own click slop: the menu replay needs both to agree
          } else {
            if (!pressPastClickSlop(mouseState, e)) return;
            mouseState.didDrag = true;
            if (pendingOrbitPivot) orbitPivotStore.begin(pendingOrbitPivot); pendingOrbitPivot = null;
            if (!mouseState.isPanning) setViewportInteractionCursor(canvas, 'grabbing');
          }
        }
        const dx = e.clientX - mouseState.lastX;
        const dy = e.clientY - mouseState.lastY;

        if (fly.isActive()) {
          fly.look(dx, dy, e.movementX, e.movementY); // pointer-locked: the cursor is pinned, so movement deltas lead
          mouseState.lastX = e.clientX; mouseState.lastY = e.clientY;
          return; // fly's onChange signals the render only when the look actually turned the view
        }

        // Always update camera state immediately (feels responsive); the touch controls share this (#9042)
        applyDragNavigation(camera, dragNavigationFor(activeToolRef.current, mouseState.isPanning), dx, dy, (mouseState.isPanning || activeToolRef.current === 'pan') ? panAnchor.options() : undefined);

        mouseState.lastX = e.clientX;
        mouseState.lastY = e.clientY;

        // Signal the animation loop to render.
        // No throttle needed — the loop runs at display refresh rate and
        // coalesces multiple requestRender() calls into one frame.
        isInteractingRef.current = true;
        renderer.requestRender();
        updateCameraRotationRealtime(camera.getRotation());
        calculateScale();

        // Clear hover while dragging
        clearHover();
      } else if (hoverTooltipsEnabledRef.current) {
        hoverPicker.schedule({ x, y, clientX: e.clientX, clientY: e.clientY });
      }
    };

    const handleMouseUp = (e: PointerEvent) => {
      orbitPivotStore.end(); panAnchor.end();
      pendingOrbitPivot = null;
      const commandOwned = commandPress.end(e);
      releasePointer(canvas, e.pointerId);

      // Clear interaction flag so the animation loop restores post-processing
      if (isInteractingRef.current) {
        isInteractingRef.current = false;
        renderer.requestRender();
      }

      const tool = activeToolRef.current;
      if (commandOwned) {
        mouseState.isDragging = false;
        mouseState.isPanning = false;
        setViewportInteractionCursor(canvas, 'default');
        return;
      }
      const flyEnd = e.button === 2 ? fly.end() : 'none';
      if (flyEnd === 'flew') mouseState.didDrag = true; else if (flyEnd === 'menu' && !mouseState.didDrag) void handleContextMenuSelection(ctx, e);

      if (mouseState.isRectSelecting) {
        finalizeRectSelection(e, canvas, renderer, mouseState, getPickOptions, setRectSelection);
        return;
      }

      const pendingPress = tool === 'measure' && pointerGesture === 'tool' && e.button !== 2 && noteDistancePointerUp(mouseState); // measure completion: a press still reading its start back is handed its release too
      if (tool === 'measure' && pointerGesture === 'tool' && (activeMeasurementRef.current || pendingPress) && e.button !== 2 && !pressOutlivedReset(mouseState)) {
        if (handleMeasureUp(ctx, e)) return;
      }

      // Genuine completed camera gesture - the tour engine (and anything
      // else) listens for this; the callback-based realtime rotation path
      // deliberately never writes the store, so this is the only signal.
      if (mouseState.isDragging && mouseState.didDrag) {
        emitCameraInteracted(mouseState.isPanning ? 'pan' : 'orbit');
      }

      mouseState.isDragging = false;
      mouseState.isPanning = false;
      setViewportInteractionCursor(canvas, cursorForTool(tool));
    };

    const handleMouseLeave = () => {
      hoverPicker.cancel();
      if (commandPress.captured()) return; // Captured command presses may finish outside the canvas.
      forgetCommandPointer();
      commandPress.cancel(); // Capture can be refused; leaving must then abandon the press.
      orbitPivotStore.end(); panAnchor.end();
      const tool = activeToolRef.current;
      mouseState.isDragging = false;
      mouseState.isPanning = false;
      camera.stopInertia();
      sectionPickHover.cancel(true);
      if (tool === 'measure') endMeasurePointHover(ctx);
      // Restore cursor based on active tool (same mapping as pointerup)
      setViewportInteractionCursor(canvas, cursorForTool(tool));
      clearHover();
    };
    const handlePointerCancel = (e: PointerEvent) => {
      if (!commandPress.hasPress() || commandPress.cancel(e)) handleMouseLeave();
    };
    const handleLostPointerCapture = (e: PointerEvent) => { if (commandPress.cancel(e)) handleMouseLeave(); };
    const handleWindowBlur = () => {
      hoverPicker.cancel();
      clearHover();
      if (commandPress.cancel()) handleMouseLeave();
    };

    const handleContextMenu = async (e: MouseEvent) => {
      // macOS/Linux fire this on PRESS, mid-fly; hold it until release (pointerup replays a plain click).
      if (fly.isActive() || fly.consumeMenuSuppression()) { e.preventDefault(); fly.deferContextMenu(); return; }
      await handleContextMenuSelection(ctx, e);
    };

    const wheelAndFly = createWheelAndFlyControllers({
      canvas, renderer, camera, ctx, pickSurface, wheelPan, p,
      onFlyCancel: () => { handleMouseLeave(); isInteractingRef.current = false; renderer.requestRender(); },
    });
    const { fly, handleWheel } = wheelAndFly;

    const handleClick = (e: MouseEvent) => { void handleSelectionClick(ctx, e); };
    const handleDoubleClick = (e: MouseEvent) => handleMeasureDoubleClick(ctx, e);

    return bindMouseControlListeners(canvas, ctx, {
      down: handleMouseDown,
      move: handleMouseMove,
      up: handleMouseUp,
      cancel: handlePointerCancel,
      lostPointerCapture: handleLostPointerCapture,
      windowBlur: handleWindowBlur,
      leave: handleMouseLeave,
      contextMenu: handleContextMenu,
      wheel: handleWheel,
      click: handleClick,
      doubleClick: handleDoubleClick,
    }, () => {
      disposed = true;
      orbitPivotStore.end();
      panAnchor.end();
      wheelPan.reset();
      invalidateSelectionPick(canvas);
      hoverPicker.dispose();
      commandPress.dispose();
      wheelAndFly.dispose();
      endMeasurePointHover(ctx);
      sectionPickHover.dispose();
    });
  }, [isInitialized]);
}
