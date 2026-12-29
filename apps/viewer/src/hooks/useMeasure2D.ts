/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hook for 2D measurement tool logic
 * Extracts pan/measure mouse handling, snapping, orthogonal constraints,
 * and keyboard/global-mouseup effects from the 2D drawing view.
 */

import { useCallback, useEffect, useRef } from 'react';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { DrawingViewMapping } from '@/lib/drawing2d-markup/drawing-view-mapping';
import { KEYBOARD_PRIORITY, registerKeyboardCommand, registerKeyboardKeyUp } from '@/lib/commands/dispatcher';
import { useViewerStore } from '@/store';
import { findSnapPoint as findDrawingSnapPoint } from './annotation2DSnap.js';

// ─── Public interfaces ──────────────────────────────────────────────────────

export interface UseMeasure2DParams {
  drawing: Drawing2D | null;
  /** Drawing metres to screen, sheet placement included: measurements are stored in drawing metres either way (#13212). */
  mapping: DrawingViewMapping;
  setViewTransform: React.Dispatch<React.SetStateAction<{ x: number; y: number; scale: number }>>;
  containerRef: React.RefObject<HTMLDivElement | null>;
  // Store state
  measure2DMode: boolean;
  measure2DStart: { x: number; y: number } | null;
  measure2DCurrent: { x: number; y: number } | null;
  measure2DShiftLocked: boolean;
  measure2DLockedAxis: 'x' | 'y' | null;
  setMeasure2DStart: (pt: { x: number; y: number }) => void;
  setMeasure2DCurrent: (pt: { x: number; y: number }) => void;
  setMeasure2DShiftLocked: (locked: boolean, axis?: 'x' | 'y') => void;
  setMeasure2DSnapPoint: (pt: { x: number; y: number } | null) => void;
  cancelMeasure2D: () => void;
  completeMeasure2D: () => void;
}

export interface UseMeasure2DResult {
  handleMouseDown: (e: React.MouseEvent) => void;
  handleMouseMove: (e: React.MouseEvent) => void;
  handleMouseUp: () => void;
  handleMouseLeave: () => void;
  handleMouseEnter: (e: React.MouseEvent) => void;
}

// ─── Hook implementation ────────────────────────────────────────────────────

export function useMeasure2D({
  drawing,
  mapping,
  setViewTransform,
  containerRef,
  measure2DMode,
  measure2DStart,
  measure2DCurrent,
  measure2DShiftLocked,
  measure2DLockedAxis,
  setMeasure2DStart,
  setMeasure2DCurrent,
  setMeasure2DShiftLocked,
  setMeasure2DSnapPoint,
  cancelMeasure2D,
  completeMeasure2D,
}: UseMeasure2DParams): UseMeasure2DResult {
  // ── Internal refs ───────────────────────────────────────────────────────
  const isPanning = useRef(false);
  const lastPanPoint = useRef({ x: 0, y: 0 });
  const isMouseButtonDown = useRef(false);
  const isMouseInsidePanel = useRef(true);

  // ═══════════════════════════════════════════════════════════════════════
  // 2D MEASURE TOOL HELPER FUNCTIONS
  // ═══════════════════════════════════════════════════════════════════════

  // Screen to drawing coordinates, through the same mapping the canvas paints markup with
  const screenToDrawing = useCallback((x: number, y: number) => mapping.toDrawing({ x, y }), [mapping]);

  // Find snap point near cursor via the shared 2D snap helper (guarded against non-positive/non-finite pxPerMetre)
  const findSnapPoint = useCallback(
    (drawingCoord: { x: number; y: number }): { x: number; y: number } | null =>
      findDrawingSnapPoint(drawing, drawingCoord, mapping.pxPerMetre),
    [drawing, mapping.pxPerMetre],
  );

  // Apply orthogonal constraint if shift is held
  const applyOrthogonalConstraint = useCallback((start: { x: number; y: number }, current: { x: number; y: number }, lockedAxis: 'x' | 'y' | null): { x: number; y: number } => {
    if (!lockedAxis) return current;

    if (lockedAxis === 'x') {
      return { x: current.x, y: start.y };
    } else {
      return { x: start.x, y: current.y };
    }
  }, []);

  // ═══════════════════════════════════════════════════════════════════════
  // EFFECTS
  // ═══════════════════════════════════════════════════════════════════════

  // Keyboard handlers for shift key (orthogonal constraint)
  useEffect(() => {
    if (!measure2DMode) return;
    const removeOrthogonal = registerKeyboardCommand('drawing2d.orthogonal', () => {
      if (measure2DStart && measure2DCurrent && !measure2DShiftLocked) {
        const dx = Math.abs(measure2DCurrent.x - measure2DStart.x);
        const dy = Math.abs(measure2DCurrent.y - measure2DStart.y);
        setMeasure2DShiftLocked(true, dx > dy ? 'x' : 'y');
      }
      return false; // Both 2D tools observe Shift without consuming it.
    }, { ignoreModifiers: true, allowInTextEntry: true });
    const removeCancel = registerKeyboardCommand('drawing2d.cancel', () => {
      cancelMeasure2D();
      // Measurement and markup share Escape. Clear the active markup tool here
      // so cancellation is independent of hook registration order.
      if (useViewerStore.getState().annotation2DActiveTool === 'measure') {
        useViewerStore.getState().setAnnotation2DActiveTool('none');
      }
    }, { allowInTextEntry: true, ignoreModifiers: true, priority: KEYBOARD_PRIORITY.drawingMeasure });
    const removeKeyUp = registerKeyboardKeyUp((event) => {
      if (event.key === 'Shift') setMeasure2DShiftLocked(false);
    });
    return () => {
      removeOrthogonal(); removeCancel(); removeKeyUp();
    };
  }, [measure2DMode, measure2DStart, measure2DCurrent, measure2DShiftLocked, setMeasure2DShiftLocked, cancelMeasure2D]);

  // Global mouseup handler to cancel measurement if released outside panel
  useEffect(() => {
    if (!measure2DMode) return;

    const handleGlobalMouseUp = (e: MouseEvent) => {
      // If mouse button is released and we're outside the panel with a measurement started, cancel it
      if (!isMouseInsidePanel.current && measure2DStart && e.button === 0) {
        cancelMeasure2D();
      }
      isMouseButtonDown.current = false;
    };

    window.addEventListener('mouseup', handleGlobalMouseUp);
    return () => {
      window.removeEventListener('mouseup', handleGlobalMouseUp);
    };
  }, [measure2DMode, measure2DStart, cancelMeasure2D]);

  // ═══════════════════════════════════════════════════════════════════════
  // PAN / MEASURE HANDLERS
  // ═══════════════════════════════════════════════════════════════════════

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;

    isMouseButtonDown.current = true;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    const screenX = e.clientX - rect.left;
    const screenY = e.clientY - rect.top;

    if (measure2DMode) {
      // Measure mode: set start point
      const drawingCoord = screenToDrawing(screenX, screenY);
      const snapPoint = findSnapPoint(drawingCoord);
      const startPoint = snapPoint || drawingCoord;
      setMeasure2DStart(startPoint);
      setMeasure2DCurrent(startPoint);
    } else {
      // Pan mode
      isPanning.current = true;
      lastPanPoint.current = { x: e.clientX, y: e.clientY };
    }
  }, [containerRef, measure2DMode, screenToDrawing, findSnapPoint, setMeasure2DStart, setMeasure2DCurrent]);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    const screenX = e.clientX - rect.left;
    const screenY = e.clientY - rect.top;

    if (measure2DMode) {
      const drawingCoord = screenToDrawing(screenX, screenY);

      // Find snap point and update
      const snapPoint = findSnapPoint(drawingCoord);
      setMeasure2DSnapPoint(snapPoint);

      if (measure2DStart) {
        // If measuring, update current point
        let currentPoint = snapPoint || drawingCoord;

        // Apply orthogonal constraint if shift is held
        if (measure2DShiftLocked && measure2DLockedAxis) {
          currentPoint = applyOrthogonalConstraint(measure2DStart, currentPoint, measure2DLockedAxis);
        }

        setMeasure2DCurrent(currentPoint);
      }
    } else if (isPanning.current) {
      // Pan mode
      const dx = e.clientX - lastPanPoint.current.x;
      const dy = e.clientY - lastPanPoint.current.y;
      lastPanPoint.current = { x: e.clientX, y: e.clientY };
      setViewTransform((prev) => ({
        ...prev,
        x: prev.x + dx,
        y: prev.y + dy,
      }));
    }
  }, [containerRef, setViewTransform, measure2DMode, measure2DStart, measure2DShiftLocked, measure2DLockedAxis, screenToDrawing, findSnapPoint, setMeasure2DSnapPoint, setMeasure2DCurrent, applyOrthogonalConstraint]);

  const handleMouseUp = useCallback(() => {
    isMouseButtonDown.current = false;
    if (measure2DMode && measure2DStart && measure2DCurrent) {
      // Complete the measurement
      completeMeasure2D();
    }
    isPanning.current = false;
  }, [measure2DMode, measure2DStart, measure2DCurrent, completeMeasure2D]);

  const handleMouseLeave = useCallback(() => {
    isMouseInsidePanel.current = false;
    // Don't cancel if button is still down - user might re-enter
    // Cancel will happen on global mouseup if released outside
    isPanning.current = false;
  }, []);

  const handleMouseEnter = useCallback((e: React.MouseEvent) => {
    isMouseInsidePanel.current = true;
    // If re-entering with button down and measurement started, resume tracking
    if (isMouseButtonDown.current && measure2DMode && measure2DStart) {
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect) {
        const screenX = e.clientX - rect.left;
        const screenY = e.clientY - rect.top;
        const drawingCoord = screenToDrawing(screenX, screenY);
        const snapPoint = findSnapPoint(drawingCoord);
        const currentPoint = snapPoint || drawingCoord;
        setMeasure2DCurrent(currentPoint);
      }
    }
  }, [containerRef, measure2DMode, measure2DStart, screenToDrawing, findSnapPoint, setMeasure2DCurrent]);

  return {
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleMouseLeave,
    handleMouseEnter,
  };
}
