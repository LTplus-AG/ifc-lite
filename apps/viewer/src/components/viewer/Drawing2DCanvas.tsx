/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 2D architectural drawing canvas orchestrator.
 *
 * Delegates domain rendering passes to cohesive sibling modules under `./drawing/`:
 *   • `drawModelContent2D.ts`      — unified cut polygon, line, symbol, scan & IFC annotation pass
 *   • `drawSheetChrome2D.ts`       — paper background, frame, title block, scale bar & north arrow
 *   • `drawMarkupAnnotations2D.ts` — polygon areas, text notes, revision clouds & selection handles
 *   • `drawMeasure2D.ts` / `drawDimensions2D.ts` — measurements & linear dimensions
 */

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
import { drawAnnotationSelection2D, drawMarkupAnnotations2D } from './drawing/drawMarkupAnnotations2D';

const CANVAS_STYLE = { imageRendering: 'crisp-edges' as const };
const EMPTY_MEASURE_RESULTS: Measure2DResultData[] = [];
const EMPTY_UNIT_DISPLAY_OVERRIDES: Record<string, string> = {};
const DEFAULT_PAPER_THEME: DrawingPaperTheme = resolveDrawingPaperTheme('light', false);
const SHEET_DIMENSION_INK = '#000000';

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
  measureMode?: boolean;
  measureStart?: { x: number; y: number } | null;
  measureCurrent?: { x: number; y: number } | null;
  measureResults?: Measure2DResultData[];
  measureSnapPoint?: { x: number; y: number } | null;
  sheetEnabled?: boolean;
  activeSheet?: DrawingSheet | null;
  sectionAxis: 'down' | 'front' | 'side';
  isPinned?: boolean;
  cachedSheetTransformRef?: React.MutableRefObject<CachedSheetTransform | null>;
  annotation2DActiveTool?: Annotation2DTool;
  annotation2DCursorPos?: Point2D | null;
  polygonAreaPoints?: Point2D[];
  polygonAreaResults?: PolygonArea2DResult[];
  textAnnotations?: TextAnnotation2D[];
  textAnnotationEditing?: string | null;
  cloudAnnotationPoints?: Point2D[];
  cloudAnnotations?: CloudAnnotation2D[];
  selectedAnnotation?: SelectedAnnotation2D | null;
  dimensionScene?: DimensionScene | null;
  ifcAnnotationLines?: readonly DrawingLine2D[];
  ifcAnnotationTexts?: readonly AnnotationText2D[];
  ifcAnnotationFills?: readonly AnnotationFill2D[];
  dxfUnderlays?: readonly DxfUnderlayRenderData[];
  scanPoints?: readonly ScanBandPoint[];
  scanOpacity?: number;
  scanOutline?: readonly (readonly Point2D[])[];
  unitDisplayOverrides?: Record<string, string>;
  paperTheme?: DrawingPaperTheme;
}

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
  const getElementProperties = useDrawingElementPropertiesLookup(drawing, overrideEngine, overridesEnabled);
  const printedSheet = usePrintedSheetState(sheetEnabled && activeSheet !== null);

  useEffect(
    () => (canvasRef.current ? registerActiveDrawingCanvas(canvasRef.current, snapshotSourceDrawing) : undefined),
    [snapshotSourceDrawing],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        setCanvasSize((prev) => (prev.width !== width || prev.height !== height ? { width, height } : prev));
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

    const dpr = window.devicePixelRatio || 1;
    canvas.width = canvasSize.width * dpr;
    canvas.height = canvasSize.height * dpr;
    ctx.scale(dpr, dpr);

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
    if (sheetEnabled && activeSheet) {
      const drawingBounds = sheetBoundsForDrawing(drawing);
      const resolved = resolveSheetTransform({
        sheet: activeSheet,
        drawingBounds,
        axis: sectionAxis,
        isPinned: Boolean(isPinned),
        cached: cachedSheetTransformRef?.current,
        levelMarkers: drawing.levelMarkers,
      });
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

    drawMeasurements2D(ctx, {
      measureMode,
      measureStart,
      measureCurrent,
      measureResults,
      measureSnapPoint,
      sectionAxis,
      transform,
      unitDisplayOverrides,
    });

    const annotScaleX = sectionAxis === 'side' ? -transform.scale : transform.scale;
    const annotScaleY = sectionAxis === 'down' ? transform.scale : -transform.scale;
    const markupCoords = {
      drawingToScreenX: (x: number) => x * annotScaleX + transform.x,
      drawingToScreenY: (y: number) => y * annotScaleY + transform.y,
      screenScale: Math.abs(transform.scale),
    };
    const markupInput = {
      annotation2DActiveTool,
      annotation2DCursorPos,
      polygonAreaPoints,
      polygonAreaResults,
      textAnnotations,
      textAnnotationEditing,
      cloudAnnotationPoints,
      cloudAnnotations,
      measureResults,
      selectedAnnotation,
      unitDisplayOverrides,
    };

    drawMarkupAnnotations2D(ctx, markupCoords, markupInput);
    if (dimensionScene) {
      drawDimensions2D(ctx, dimensionScene, sheetViewportClip, sheetEnabled && activeSheet ? SHEET_DIMENSION_INK : paperTheme.ink);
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
