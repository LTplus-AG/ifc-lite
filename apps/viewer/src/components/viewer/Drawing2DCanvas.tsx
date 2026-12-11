/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import React, { useRef, useState, useEffect } from 'react';
import type { Drawing2D, DrawingSheet, GraphicOverrideEngine } from '@ifc-lite/drawing-2d';
import type { DrawingLine2D } from '@ifc-lite/renderer';
import { useReferenceImagesForDrawing } from '@/hooks/useReferenceImagesForDrawing';
import { printedTitleBlock, usePrintedSheetState } from '@/lib/drawing/sheet-title-block';
import type {
  PolygonArea2DResult,
  TextAnnotation2D,
  CloudAnnotation2D,
  Annotation2DTool,
  Point2D,
  SelectedAnnotation2D,
} from '@/store/slices/drawing2DSlice';
import type { DxfUnderlayRenderData } from '@/hooks/useDxfUnderlay';
import type { AnnotationFill2D, AnnotationText2D } from '@/hooks/useSymbolicAnnotations';
import type { ScanBandPoint } from '@/hooks/scanSectionMath';
import { drawingViewMapping, type SheetPlacement } from '@/lib/drawing2d-markup/drawing-view-mapping';
import { drawMeasurements2D } from './drawing/drawMeasure2D';
import { drawDimensions2D, sheetViewportScreenRect, type DimensionScene, type ScreenClipRect } from './drawing/drawDimensions2D';
import { type CachedSheetTransform } from '@/lib/drawing/sheet-geometry-key';
import { resolveSheetTransform, sheetBoundsForDrawing } from '@/lib/drawing/sheet-transform';
import { sheetNorthArrow } from '@/lib/drawing/sheet-north-arrow';
import { useDrawingElementPropertiesLookup } from '@/hooks/useDrawingElementPropertiesLookup';
import { markActiveDrawingCanvasRendered, registerActiveDrawingCanvas } from '@/lib/drawing/active-canvas-snapshot';
import { resolveDrawingPaperTheme, type DrawingPaperTheme } from './drawing/paper-theme';
import { drawDirectModelContent2D, drawSheetModelContent2D, type DrawingModelContentParams } from './drawing/drawModelContent2D';
import {
  drawSheetNorthArrow,
  drawSheetPaperAndFrame,
  drawSheetScaleBar,
  drawSheetTitleBlock,
} from './drawing/drawSheetChrome2D';
import { drawAnnotationSelection2D, drawMarkupAnnotations2D, markupScreenCoordinates } from './drawing/drawMarkupAnnotations2D';

const CANVAS_STYLE = { imageRendering: 'crisp-edges' as const };
const EMPTY_MEASURE_RESULTS: Measure2DResultData[] = [];
const EMPTY_UNIT_DISPLAY_OVERRIDES: Record<string, string> = {};

export interface Measure2DResultData {
  id: string;
  start: { x: number; y: number };
  end: { x: number; y: number };
  distance: number;
}

interface Drawing2DCanvasProps {
  drawing: Drawing2D;
  snapshotSourceDrawing?: Drawing2D;
  transform: { x: number; y: number; scale: number };
  showHiddenLines: boolean;
  overrideEngine: GraphicOverrideEngine;
  overridesEnabled: boolean;
  entityColorMap: Map<number, [number, number, number, number]>;
  useIfcMaterials: boolean;
  // Measure tool props
  measureMode?: boolean;
  measureStart?: { x: number; y: number } | null;
  measureCurrent?: { x: number; y: number } | null;
  measureResults?: Measure2DResultData[];
  measureSnapPoint?: { x: number; y: number } | null;
  // Sheet mode props
  sheetEnabled?: boolean;
  activeSheet?: DrawingSheet | null;
  // Section plane info for axis-specific rendering
  sectionAxis: 'down' | 'front' | 'side';
  // Pinned mode - keep model fixed in place on sheet
  isPinned?: boolean;
  cachedSheetTransformRef?: React.MutableRefObject<CachedSheetTransform | null>;
  // Annotation props
  annotation2DActiveTool?: Annotation2DTool;
  annotation2DCursorPos?: Point2D | null;
  polygonAreaPoints?: Point2D[];
  polygonAreaResults?: PolygonArea2DResult[];
  textAnnotations?: TextAnnotation2D[];
  textAnnotationEditing?: string | null;
  cloudAnnotationPoints?: Point2D[];
  cloudAnnotations?: CloudAnnotation2D[];
  // Selection
  selectedAnnotation?: SelectedAnnotation2D | null;
  /** Linear dimensions, their tool preview and snap glyphs (`useDimension2D`). */
  dimensionScene?: DimensionScene | null;
  // IFC annotation overlay (issue #812)
  ifcAnnotationLines?: readonly DrawingLine2D[];
  ifcAnnotationTexts?: readonly AnnotationText2D[];
  ifcAnnotationFills?: readonly AnnotationFill2D[];
  // DXF reference underlays, pre-mapped to drawing space (issue #1782)
  dxfUnderlays?: readonly DxfUnderlayRenderData[];
  // Point-cloud scan overlay, already in drawing space (issue #1805)
  scanPoints?: readonly ScanBandPoint[];
  scanOpacity?: number;
  /** Traced scan outline rings in drawing space (#6871). */
  scanOutline?: readonly (readonly Point2D[])[];
  // LENGTHUNIT display override for the on-canvas measure distance/perimeter
  // labels (#2199 slice not covered by #2538, which wired every OTHER
  // measure-tool readout — MeasurePanel.tsx, MeasurementVisuals.tsx — through
  // `unitDisplayOverrides` but left this canvas's own `formatDistance()`
  // calls on the pre-#2199 no-argument (always-metric) form).
  unitDisplayOverrides?: Record<string, string>;
  // Paper/ink follow the app theme in direct mode; sheet mode's paper stays
  // white regardless (#5496). Defaults to the light-theme reading so every
  // existing caller (there is exactly one, `DrawingCanvasView`) that doesn't
  // pass it yet keeps today's white-paper look.
  paperTheme?: DrawingPaperTheme;
}

const DEFAULT_PAPER_THEME: DrawingPaperTheme = resolveDrawingPaperTheme('light', false);

export function Drawing2DCanvas({
  drawing,
  snapshotSourceDrawing = drawing,
  transform,
  showHiddenLines,
  overrideEngine,
  overridesEnabled,
  entityColorMap,
  useIfcMaterials,
  measureMode = false,
  measureStart = null,
  measureCurrent = null,
  measureResults = EMPTY_MEASURE_RESULTS,
  measureSnapPoint = null,
  sheetEnabled = false,
  activeSheet = null,
  sectionAxis,
  isPinned = false,
  cachedSheetTransformRef,
  annotation2DActiveTool = 'none',
  annotation2DCursorPos = null,
  polygonAreaPoints = [],
  polygonAreaResults = [],
  textAnnotations = [],
  textAnnotationEditing = null,
  cloudAnnotationPoints = [],
  cloudAnnotations = [],
  selectedAnnotation = null,
  dimensionScene = null,
  ifcAnnotationLines,
  ifcAnnotationTexts,
  ifcAnnotationFills,
  dxfUnderlays,
  scanPoints,
  scanOpacity = 1,
  scanOutline,
  unitDisplayOverrides = EMPTY_UNIT_DISPLAY_OVERRIDES,
  paperTheme = DEFAULT_PAPER_THEME,
}: Drawing2DCanvasProps): React.ReactElement {
  const referenceImages = useReferenceImagesForDrawing(drawing.config.plane);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  // Resolved once per (model set, polygon set) change, never per draw frame.
  const getElementProperties = useDrawingElementPropertiesLookup(drawing, overrideEngine, overridesEnabled);
  const printedSheet = usePrintedSheetState(sheetEnabled && activeSheet !== null); // what the sheet's north arrow and title block read
  useEffect(() => canvasRef.current ? registerActiveDrawingCanvas(canvasRef.current, snapshotSourceDrawing) : undefined, [snapshotSourceDrawing]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        setCanvasSize((prev) => {
          // Only update if size actually changed to avoid render loops
          if (prev.width !== width || prev.height !== height) {
            return { width, height };
          }
          return prev;
        });
      }
    });

    resizeObserver.observe(canvas);
    return () => resizeObserver.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || canvasSize.width === 0 || canvasSize.height === 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Set canvas size using tracked dimensions
    const dpr = window.devicePixelRatio || 1;
    canvas.width = canvasSize.width * dpr;
    canvas.height = canvasSize.height * dpr;
    ctx.scale(dpr, dpr);

    // Clear with the desk (shows the paper edge when in sheet mode) or the
    // theme's paper colour in direct mode (#5496: dark paper in dark theme,
    // print preview always white).
    ctx.fillStyle = sheetEnabled && activeSheet ? paperTheme.desk : paperTheme.paper;
    ctx.fillRect(0, 0, canvasSize.width, canvasSize.height);

    const modelParams: DrawingModelContentParams = {
      drawing,
      showHiddenLines,
      overrideEngine,
      overridesEnabled,
      getElementProperties,
      entityColorMap,
      useIfcMaterials,
      referenceImages,
      dxfUnderlays,
      ifcAnnotationLines,
      ifcAnnotationTexts,
      ifcAnnotationFills,
      scanPoints,
      scanOpacity,
      scanOutline,
    };

    let sheetViewportClip: ScreenClipRect | null = null;
    let sheetPlacement: SheetPlacement | null = null;
    if (sheetEnabled && activeSheet) {
      const drawingBounds = sheetBoundsForDrawing(drawing);
      // Resolve against the current sheet geometry and axis before the parent effect clears stale entries.
      const resolved = resolveSheetTransform({
        sheet: activeSheet,
        drawingBounds,
        axis: sectionAxis,
        isPinned: Boolean(isPinned),
        cached: cachedSheetTransformRef?.current,
        levelMarkers: drawing.levelMarkers,
      });
      sheetPlacement = resolved.transform;
      // The preview owns cache writes. Export reads the placement without updating it.
      if (!resolved.fromCache && cachedSheetTransformRef) {
        cachedSheetTransformRef.current = { ...resolved.transform, key: resolved.key };
      }

      const titleBlock = printedTitleBlock(
        activeSheet.titleBlock,
        activeSheet.scale.factor,
        resolved.transform.scaleFactor,
        { axis: sectionAxis },
        printedSheet,
      );
      const northArrow = sheetNorthArrow(snapshotSourceDrawing, activeSheet.northArrow, { axis: sectionAxis }, printedSheet);
      const mapper = {
        mmToScreen: (mm: number) => mm * transform.scale,
        mmToScreenX: (x: number) => x * transform.scale + transform.x,
        mmToScreenY: (y: number) => y * transform.scale + transform.y,
        viewScale: transform.scale,
      };

      const innerFrame = drawSheetPaperAndFrame(ctx, activeSheet, mapper);
      const tbRect = drawSheetTitleBlock(ctx, titleBlock, innerFrame, mapper);

      ctx.save();
      ctx.beginPath();
      sheetViewportClip = sheetViewportScreenRect(activeSheet.viewportBounds, transform);
      ctx.rect(...sheetViewportClip);
      ctx.clip();
      drawSheetModelContent2D(ctx, modelParams, {
        flipX: resolved.flipX,
        flipY: resolved.flipY,
        scaleFactor: resolved.transform.scaleFactor,
        translateX: resolved.transform.translateX,
        translateY: resolved.transform.translateY,
        ...mapper,
      });
      ctx.restore();

      drawSheetScaleBar(ctx, activeSheet.scaleBar, resolved.transform.scaleFactor, tbRect, mapper);
      drawSheetNorthArrow(ctx, northArrow, tbRect, mapper);
    } else {
      drawDirectModelContent2D(ctx, modelParams, { transform, sectionAxis, paperTheme });
    }

    // Use the cut's own placement so markup stored in drawing metres follows it on paper (#13212).
    const markup = drawingViewMapping(transform, sectionAxis, sheetPlacement);
    drawMeasurements2D(ctx, {
      measureMode, measureStart, measureCurrent, measureResults, measureSnapPoint,
      toScreen: markup.toScreen, unitDisplayOverrides,
    });
    const markupCoords = markupScreenCoordinates(markup);
    const markupInput = {
      annotation2DActiveTool, annotation2DCursorPos, polygonAreaPoints, polygonAreaResults,
      textAnnotations, textAnnotationEditing, cloudAnnotationPoints, cloudAnnotations,
      measureResults, selectedAnnotation, unitDisplayOverrides,
    };

    drawMarkupAnnotations2D(ctx, markupCoords, markupInput);
    if (dimensionScene) {
      drawDimensions2D(ctx, dimensionScene, sheetViewportClip, sheetEnabled && activeSheet ? '#000000' : paperTheme.ink);
    }
    drawAnnotationSelection2D(ctx, markupCoords, markupInput);

    markActiveDrawingCanvasRendered(canvas, snapshotSourceDrawing, textAnnotationEditing === null);
  }, [
    referenceImages, drawing, snapshotSourceDrawing, transform, showHiddenLines, canvasSize,
    overrideEngine, overridesEnabled, getElementProperties, entityColorMap, useIfcMaterials,
    measureMode, measureStart, measureCurrent, measureResults, measureSnapPoint,
    sheetEnabled, activeSheet, printedSheet, sectionAxis, isPinned, cachedSheetTransformRef,
    annotation2DActiveTool, annotation2DCursorPos, polygonAreaPoints, polygonAreaResults,
    textAnnotations, textAnnotationEditing, cloudAnnotationPoints, cloudAnnotations,
    selectedAnnotation, dimensionScene, ifcAnnotationLines, ifcAnnotationTexts,
    ifcAnnotationFills, dxfUnderlays, scanPoints, scanOpacity, scanOutline,
    unitDisplayOverrides, paperTheme,
  ]);

  return (
    <canvas
      ref={canvasRef}
      className="w-full h-full"
      style={CANVAS_STYLE}
    />
  );
}
