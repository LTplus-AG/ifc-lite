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
import { formatDistance } from './tools/formatDistance';
import { formatArea, computePolygonCentroid } from './tools/computePolygonArea';
import { cloudArcRadius, drawCloudOnCanvas } from './tools/cloudPathGenerator';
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

    // ═══════════════════════════════════════════════════════════════════════
    // 4. RENDER MEASUREMENTS (in screen space)
    // ═══════════════════════════════════════════════════════════════════════
    // Markup is stored in drawing metres; in sheet mode it is placed on paper exactly as the cut is.
    const markup = drawingViewMapping(transform, sectionAxis, sheetPlacement);
    drawMeasurements2D(ctx, { measureMode, measureStart, measureCurrent, measureResults, measureSnapPoint, toScreen: markup.toScreen, unitDisplayOverrides });

    // ═══════════════════════════════════════════════════════════════════════
    // 5. RENDER POLYGON AREA MEASUREMENTS (in screen space)
    // ═══════════════════════════════════════════════════════════════════════
    const drawingToScreenX = (x: number) => markup.toScreen({ x, y: 0 }).x;
    const drawingToScreenY = (y: number) => markup.toScreen({ x: 0, y }).y;

    // Draw completed polygon areas
    for (const result of polygonAreaResults) {
      if (result.points.length < 3) continue;

      // Draw filled polygon
      ctx.globalAlpha = 0.1;
      ctx.fillStyle = '#2196F3';
      ctx.beginPath();
      const first = result.points[0];
      ctx.moveTo(drawingToScreenX(first.x), drawingToScreenY(first.y));
      for (let i = 1; i < result.points.length; i++) {
        ctx.lineTo(drawingToScreenX(result.points[i].x), drawingToScreenY(result.points[i].y));
      }
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;

      // Draw outline
      ctx.strokeStyle = '#2196F3';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 3]);
      ctx.beginPath();
      ctx.moveTo(drawingToScreenX(first.x), drawingToScreenY(first.y));
      for (let i = 1; i < result.points.length; i++) {
        ctx.lineTo(drawingToScreenX(result.points[i].x), drawingToScreenY(result.points[i].y));
      }
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw vertex dots
      ctx.fillStyle = '#2196F3';
      for (const pt of result.points) {
        ctx.beginPath();
        ctx.arc(drawingToScreenX(pt.x), drawingToScreenY(pt.y), 3, 0, Math.PI * 2);
        ctx.fill();
      }

      // Draw area label at centroid
      const centroid = computePolygonCentroid(result.points);
      const cx = drawingToScreenX(centroid.x);
      const cy = drawingToScreenY(centroid.y);
      const areaText = formatArea(result.area);
      const perimText = `P: ${formatDistance(result.perimeter, unitDisplayOverrides)}`;

      ctx.font = 'bold 12px system-ui, sans-serif';
      const areaMetrics = ctx.measureText(areaText);
      ctx.font = '10px system-ui, sans-serif';
      const perimMetrics = ctx.measureText(perimText);
      const labelW = Math.max(areaMetrics.width, perimMetrics.width) + 12;
      const labelH = 32;

      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.fillRect(cx - labelW / 2, cy - labelH / 2, labelW, labelH);
      ctx.strokeStyle = '#2196F3';
      ctx.lineWidth = 1;
      ctx.strokeRect(cx - labelW / 2, cy - labelH / 2, labelW, labelH);

      ctx.fillStyle = '#000000';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.fillText(areaText, cx, cy - 6);
      ctx.font = '10px system-ui, sans-serif';
      ctx.fillStyle = '#666666';
      ctx.fillText(perimText, cx, cy + 8);
    }

    // Draw in-progress polygon
    if (polygonAreaPoints.length > 0 && annotation2DActiveTool === 'polygon-area') {
      // Draw lines between placed vertices
      ctx.strokeStyle = '#FF5722';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 3]);
      ctx.beginPath();
      const first = polygonAreaPoints[0];
      ctx.moveTo(drawingToScreenX(first.x), drawingToScreenY(first.y));
      for (let i = 1; i < polygonAreaPoints.length; i++) {
        ctx.lineTo(drawingToScreenX(polygonAreaPoints[i].x), drawingToScreenY(polygonAreaPoints[i].y));
      }

      // Draw preview line from last vertex to cursor
      if (annotation2DCursorPos) {
        ctx.lineTo(drawingToScreenX(annotation2DCursorPos.x), drawingToScreenY(annotation2DCursorPos.y));
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // If 3+ points and cursor is near first vertex, show closing preview
      if (polygonAreaPoints.length >= 3 && annotation2DCursorPos) {
        ctx.globalAlpha = 0.08;
        ctx.fillStyle = '#FF5722';
        ctx.beginPath();
        ctx.moveTo(drawingToScreenX(first.x), drawingToScreenY(first.y));
        for (let i = 1; i < polygonAreaPoints.length; i++) {
          ctx.lineTo(drawingToScreenX(polygonAreaPoints[i].x), drawingToScreenY(polygonAreaPoints[i].y));
        }
        ctx.lineTo(drawingToScreenX(annotation2DCursorPos.x), drawingToScreenY(annotation2DCursorPos.y));
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // Draw vertex dots
      ctx.fillStyle = '#FF5722';
      for (const pt of polygonAreaPoints) {
        ctx.beginPath();
        ctx.arc(drawingToScreenX(pt.x), drawingToScreenY(pt.y), 4, 0, Math.PI * 2);
        ctx.fill();
      }

      // First vertex indicator (larger, shows it can be clicked to close)
      if (polygonAreaPoints.length >= 3) {
        ctx.strokeStyle = '#FF5722';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(drawingToScreenX(first.x), drawingToScreenY(first.y), 8, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 6. RENDER TEXT ANNOTATIONS (in screen space)
    // ═══════════════════════════════════════════════════════════════════════
    for (const textAnnotation of textAnnotations) {
      // Don't render text that is currently being edited (the editor overlay handles it)
      if (textAnnotation.id === textAnnotationEditing) continue;
      if (!textAnnotation.text.trim()) continue;

      const sx = drawingToScreenX(textAnnotation.position.x);
      const sy = drawingToScreenY(textAnnotation.position.y);

      ctx.font = `${textAnnotation.fontSize}px system-ui, sans-serif`;
      const lines = textAnnotation.text.split('\n');
      const lineHeight = textAnnotation.fontSize * 1.3;
      let maxWidth = 0;
      for (const line of lines) {
        const m = ctx.measureText(line);
        if (m.width > maxWidth) maxWidth = m.width;
      }

      const padding = 6;
      const bgW = maxWidth + padding * 2;
      const bgH = lines.length * lineHeight + padding * 2;

      // Background
      ctx.fillStyle = textAnnotation.backgroundColor;
      ctx.fillRect(sx, sy, bgW, bgH);

      // Border
      ctx.strokeStyle = textAnnotation.borderColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(sx, sy, bgW, bgH);

      // Text
      ctx.fillStyle = textAnnotation.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      for (let i = 0; i < lines.length; i++) {
        ctx.fillText(lines[i], sx + padding, sy + padding + i * lineHeight);
      }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 7. RENDER CLOUD ANNOTATIONS (in screen space)
    // ═══════════════════════════════════════════════════════════════════════
    const screenScale = markup.pxPerMetre;

    // Draw completed clouds
    for (const cloud of cloudAnnotations) {
      if (cloud.points.length < 2) continue;
      const p1 = cloud.points[0];
      const p2 = cloud.points[1];

      const arcRadius = cloudArcRadius(p1, p2);

      // Draw cloud fill
      ctx.globalAlpha = 0.05;
      ctx.fillStyle = cloud.color;
      drawCloudOnCanvas(ctx, p1, p2, arcRadius, drawingToScreenX, drawingToScreenY, screenScale);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Draw cloud stroke
      ctx.strokeStyle = cloud.color;
      ctx.lineWidth = 2;
      drawCloudOnCanvas(ctx, p1, p2, arcRadius, drawingToScreenX, drawingToScreenY, screenScale);
      ctx.stroke();

      // Draw label at center
      if (cloud.label) {
        const labelX = drawingToScreenX((p1.x + p2.x) / 2);
        const labelY = drawingToScreenY((p1.y + p2.y) / 2);

        ctx.font = 'bold 12px system-ui, sans-serif';
        const labelMetrics = ctx.measureText(cloud.label);
        const lW = labelMetrics.width + 10;
        const lH = 20;

        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.fillRect(labelX - lW / 2, labelY - lH / 2, lW, lH);
        ctx.strokeStyle = cloud.color;
        ctx.lineWidth = 1;
        ctx.strokeRect(labelX - lW / 2, labelY - lH / 2, lW, lH);

        ctx.fillStyle = cloud.color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(cloud.label, labelX, labelY);
      }
    }

    // Draw in-progress cloud (rectangle preview from first corner to cursor)
    if (cloudAnnotationPoints.length === 1 && annotation2DCursorPos && annotation2DActiveTool === 'cloud') {
      const p1 = cloudAnnotationPoints[0];
      const p2 = annotation2DCursorPos;

      const sx1 = drawingToScreenX(p1.x);
      const sy1 = drawingToScreenY(p1.y);
      const sx2 = drawingToScreenX(p2.x);
      const sy2 = drawingToScreenY(p2.y);

      ctx.strokeStyle = '#E53935';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 3]);
      ctx.strokeRect(
        Math.min(sx1, sx2), Math.min(sy1, sy2),
        Math.abs(sx2 - sx1), Math.abs(sy2 - sy1)
      );
      ctx.setLineDash([]);
    }

    if (dimensionScene) drawDimensions2D(ctx, dimensionScene, sheetViewportClip, sheetEnabled && activeSheet ? '#000000' : paperTheme.ink); // a sheet stays white
    // 8. RENDER SELECTION HIGHLIGHT
    // ═══════════════════════════════════════════════════════════════════════
    if (selectedAnnotation) {
      const SEL_COLOR = '#1976D2';
      const SEL_HANDLE_SIZE = 5;

      const drawSelectionRect = (x: number, y: number, w: number, h: number) => {
        const margin = 4;
        ctx.strokeStyle = SEL_COLOR;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(x - margin, y - margin, w + margin * 2, h + margin * 2);
        ctx.setLineDash([]);

        // Corner handles
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = SEL_COLOR;
        ctx.lineWidth = 1.5;
        const corners = [
          [x - margin, y - margin],
          [x + w + margin, y - margin],
          [x - margin, y + h + margin],
          [x + w + margin, y + h + margin],
        ];
        for (const [cx, cy] of corners) {
          ctx.fillRect(cx - SEL_HANDLE_SIZE, cy - SEL_HANDLE_SIZE, SEL_HANDLE_SIZE * 2, SEL_HANDLE_SIZE * 2);
          ctx.strokeRect(cx - SEL_HANDLE_SIZE, cy - SEL_HANDLE_SIZE, SEL_HANDLE_SIZE * 2, SEL_HANDLE_SIZE * 2);
        }
      };

      switch (selectedAnnotation.type) {
        case 'measure': {
          const result = measureResults.find((r) => r.id === selectedAnnotation.id);
          if (result) {
            const sa = { x: drawingToScreenX(result.start.x), y: drawingToScreenY(result.start.y) };
            const sb = { x: drawingToScreenX(result.end.x), y: drawingToScreenY(result.end.y) };
            const minX = Math.min(sa.x, sb.x);
            const minY = Math.min(sa.y, sb.y);
            const w = Math.abs(sb.x - sa.x);
            const h = Math.abs(sb.y - sa.y);
            drawSelectionRect(minX, minY, w, h);
          }
          break;
        }
        case 'polygon': {
          const result = polygonAreaResults.find((r) => r.id === selectedAnnotation.id);
          if (result && result.points.length >= 3) {
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const pt of result.points) {
              const sx = drawingToScreenX(pt.x);
              const sy = drawingToScreenY(pt.y);
              if (sx < minX) minX = sx;
              if (sy < minY) minY = sy;
              if (sx > maxX) maxX = sx;
              if (sy > maxY) maxY = sy;
            }
            drawSelectionRect(minX, minY, maxX - minX, maxY - minY);
          }
          break;
        }
        case 'text': {
          const annotation = textAnnotations.find((a) => a.id === selectedAnnotation.id);
          if (annotation && annotation.text.trim()) {
            const sx = drawingToScreenX(annotation.position.x);
            const sy = drawingToScreenY(annotation.position.y);
            ctx.font = `${annotation.fontSize}px system-ui, sans-serif`;
            const lines = annotation.text.split('\n');
            const lineHeight = annotation.fontSize * 1.3;
            const padding = 6;
            let maxWidth = 0;
            for (const line of lines) {
              const m = ctx.measureText(line);
              if (m.width > maxWidth) maxWidth = m.width;
            }
            const bgW = maxWidth + padding * 2;
            const bgH = lines.length * lineHeight + padding * 2;
            drawSelectionRect(sx, sy, bgW, bgH);
          }
          break;
        }
        case 'cloud': {
          const cloud = cloudAnnotations.find((a) => a.id === selectedAnnotation.id);
          if (cloud && cloud.points.length >= 2) {
            const sp1x = drawingToScreenX(cloud.points[0].x);
            const sp1y = drawingToScreenY(cloud.points[0].y);
            const sp2x = drawingToScreenX(cloud.points[1].x);
            const sp2y = drawingToScreenY(cloud.points[1].y);
            const minX = Math.min(sp1x, sp2x);
            const minY = Math.min(sp1y, sp2y);
            drawSelectionRect(minX, minY, Math.abs(sp2x - sp1x), Math.abs(sp2y - sp1y));
          }
          break;
        }
      }
    }
    markActiveDrawingCanvasRendered(canvas, snapshotSourceDrawing, textAnnotationEditing === null);
  }, [referenceImages, drawing, snapshotSourceDrawing, transform, showHiddenLines, canvasSize, overrideEngine, overridesEnabled, getElementProperties, entityColorMap, useIfcMaterials, measureMode, measureStart, measureCurrent, measureResults, measureSnapPoint, sheetEnabled, activeSheet, printedSheet, sectionAxis, isPinned, cachedSheetTransformRef, annotation2DActiveTool, annotation2DCursorPos, polygonAreaPoints, polygonAreaResults, textAnnotations, textAnnotationEditing, cloudAnnotationPoints, cloudAnnotations, selectedAnnotation, dimensionScene, ifcAnnotationLines, ifcAnnotationTexts, ifcAnnotationFills, dxfUnderlays, scanPoints, scanOpacity, scanOutline, unitDisplayOverrides, paperTheme]);

  return (
    <canvas
      ref={canvasRef}
      className="w-full h-full"
      style={CANVAS_STYLE}
    />
  );
}
