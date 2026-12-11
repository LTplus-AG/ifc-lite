/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { drawAnnotationTexts, drawDxfUnderlaysScreenSpace } from './drawing-underlays';
import { drawReferenceImages } from './drawing-reference-images';
import { useReferenceImagesForDrawing } from '@/hooks/useReferenceImagesForDrawing';
import { printedTitleBlock, usePrintedSheetState } from '@/lib/drawing/sheet-title-block';
import React, { useRef, useState, useEffect } from 'react';
import {
  GraphicOverrideEngine,
  type Drawing2D,
  type ElementData,
  type PlanSymbol,
  isPolygonCutLine,
  cutOutlineRuns,
  resolveDrawingPen,
} from '@ifc-lite/drawing-2d';
import type { DrawingLine2D } from '@ifc-lite/renderer';
import { formatDistance } from './tools/formatDistance';
import { formatArea, computePolygonCentroid } from './tools/computePolygonArea';
import { cloudArcRadius, drawCloudOnCanvas } from './tools/cloudPathGenerator';
import type { PolygonArea2DResult, TextAnnotation2D, CloudAnnotation2D, Annotation2DTool, Point2D, SelectedAnnotation2D } from '@/store/slices/drawing2DSlice';
import type { DxfUnderlayRenderData } from '@/hooks/useDxfUnderlay';
import type { AnnotationFill2D, AnnotationText2D } from '@/hooks/useSymbolicAnnotations';
import type { ScanBandPoint } from '@/hooks/scanSectionMath';
import { drawScanSectionScreenSpace } from './drawing/scanSectionCanvas';
import { drawGridSymbols } from './drawing/gridSymbolsCanvas';
import {
  drawSheetNorthArrow,
  drawSheetPaperAndFrame,
  drawSheetScaleBar,
  drawSheetTitleBlock,
} from './drawing/drawSheetChrome2D';
import { drawMeasurements2D } from './drawing/drawMeasure2D';
import { drawLevelMarkers2D } from './drawing/drawLevelMarkers2D';
import { drawDimensions2D, sheetViewportScreenRect, type DimensionScene, type ScreenClipRect } from './drawing/drawDimensions2D';
import { drawingViewMapping, type SheetPlacement } from '@/lib/drawing2d-markup/drawing-view-mapping';
import { lineCullBox, lineInCullBox } from '@/lib/drawing2d-markup/drawing-line-cull';
import { type CachedSheetTransform } from '@/lib/drawing/sheet-geometry-key';
import { resolveSheetTransform, sheetBoundsForDrawing } from '@/lib/drawing/sheet-transform';
import { sheetNorthArrow } from '@/lib/drawing/sheet-north-arrow';
import { useDrawingElementPropertiesLookup } from '@/hooks/useDrawingElementPropertiesLookup';
import { markActiveDrawingCanvasRendered, registerActiveDrawingCanvas } from '@/lib/drawing/active-canvas-snapshot';
import { getFillColorForType } from './drawing/ifc-fill-colors';
import { paintAnnotationFills } from './drawing/annotation-fill-canvas';
import { overrideLineWeight } from '@/lib/drawing/override-line-weight';
import { drawPlanSymbols2D } from './drawing/drawPlanSymbols2D';
import { resolveDrawingPaperTheme, type DrawingPaperTheme } from './drawing/paper-theme';

// ─── IFC annotation overlay helpers (issue #812) ─────────────────────────────

/**
 * Render IFC annotation fills, lines, and text into the canvas, in screen
 * pixels. The caller supplies:
 *   - `modelToScreen` – drawing-coord → screen-pixel conversion (accounts
 *     for axis flips and sheet-mode paper scale)
 *   - `mmLineToScreen` – mm line weight → screen px stroke width
 *   - `worldHeightToScreenPx` – world-units text height → screen px font size
 *
 * Called from both the sheet-mode and direct-mode render paths in
 * `Drawing2DCanvas`. Splitting it out keeps the two paths in sync without
 * duplicating ~80 lines of canvas calls.
 *
 * Text rendering uses identity transform (no canvas rotate-with-scale) so
 * `direct mode`'s y-flip doesn't mirror glyphs. The baseline direction is
 * recovered in screen space from `dirX/dirY` mapped through `modelToScreen`.
 */
function drawIfcAnnotationsScreenSpace(
  ctx: CanvasRenderingContext2D,
  lines: readonly DrawingLine2D[] | undefined,
  texts: readonly AnnotationText2D[] | undefined,
  fills: readonly AnnotationFill2D[] | undefined,
  modelToScreen: (x: number, y: number) => { x: number; y: number },
  mmLineToScreen: (mmWeight: number) => number,
  worldHeightToScreenPx: (worldHeight: number) => number,
): void {
  // Fills first so lines/text composite cleanly on top.
  if (fills && fills.length > 0) paintAnnotationFills(ctx, fills, modelToScreen, mmLineToScreen(0.2));

  if (lines && lines.length > 0) {
    // Slightly heavier than the drawing-2d 'annotation' category (0.13 mm)
    // so coplanar overlays read clearly against the cut polygons beneath.
    // This is the 2D equivalent of the 3D thicker-lines suggestion in #812.
    const lineWidthMm = 0.2;
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = mmLineToScreen(lineWidthMm);
    ctx.setLineDash([]);
    ctx.beginPath();
    for (const ln of lines) {
      const a = modelToScreen(ln.line.start.x, ln.line.start.y);
      const b = modelToScreen(ln.line.end.x, ln.line.end.y);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  }

  drawAnnotationTexts(ctx, texts, modelToScreen, worldHeightToScreenPx);
}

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
  activeSheet?: import('@ifc-lite/drawing-2d').DrawingSheet | null;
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

    const planSymbolWeight = 0.25;
    const planSymbolStyle = (
      fallback: string,
      widthForWeight: (weight: number) => number,
    ): string | ((symbol: PlanSymbol) => { color: string; lineWidth: number }) =>
      overridesEnabled
        ? (symbol) => {
            const { style } = overrideEngine.applyOverrides(
              { expressId: symbol.entityId, ifcType: symbol.ifcType, properties: getElementProperties(symbol.entityId) },
              { strokeColor: fallback, lineWeight: planSymbolWeight },
            );
            return { color: style.strokeColor, lineWidth: widthForWeight(overrideLineWeight(style.lineWeight, planSymbolWeight)) };
          }
        : fallback;

    // ═══════════════════════════════════════════════════════════════════════
    // SHEET MODE: Render paper, frame, title block, then drawing in viewport
    // ═══════════════════════════════════════════════════════════════════════
    let sheetViewportClip: ScreenClipRect | null = null; // dimensions are clipped with the drawing (sheet mode)
    let sheetPlacement: SheetPlacement | null = null; // markup goes through the cut's own placement (#13212)
    if (sheetEnabled && activeSheet) {
      const viewport = activeSheet.viewportBounds;
      const northArrow = sheetNorthArrow(snapshotSourceDrawing, activeSheet.northArrow, { axis: sectionAxis }, printedSheet); // same resolver as the SVG export
      const drawingBounds = sheetBoundsForDrawing(drawing);

      // Flips, cache read and the axis-corrected transform all come from the
      // ONE resolver the print/export path also calls (`resolveSheetTransform`)
      // — so preview and print cannot derive any of the three separately.
      // The cached entry is validated against the CURRENT sheet's own
      // geometry key AND the current section axis inside the resolver (the
      // transform carries the axis's flips), not trusted because it's present:
      // `useViewControls`'s effect that nulls this ref on a geometry change
      // runs in the SAME commit as this drawing effect, but as the PARENT
      // hook its effect commits AFTER this (child) effect — so on the very
      // render the sheet's geometry changes, a stale (still non-null) cached
      // entry would otherwise be reused for one frame, and nothing forces a
      // second draw to correct it (PR #2853 review).
      const resolved = resolveSheetTransform({
        sheet: activeSheet,
        drawingBounds,
        axis: sectionAxis,
        isPinned: Boolean(isPinned),
        cached: cachedSheetTransformRef?.current,
        levelMarkers: drawing.levelMarkers,
      });
      const { flipX, flipY } = resolved;
      const drawingTransform = resolved.transform;
      sheetPlacement = drawingTransform;

      // The PREVIEW owns the cache: it is the only path that writes. Export reads through
      // the same resolver but never writes, so printing can never perturb the placement on screen.
      if (!resolved.fromCache && cachedSheetTransformRef) {
        cachedSheetTransformRef.current = { ...drawingTransform, key: resolved.key };
      }
      // The title block states the placed scale, as the export prints it (#11581).
      const titleBlock = printedTitleBlock(activeSheet.titleBlock, activeSheet.scale.factor, drawingTransform.scaleFactor, { axis: sectionAxis }, printedSheet); // the export's resolver (#12572)

      const mmToScreen = (mm: number) => mm * transform.scale;
      const mmToScreenX = (x: number) => x * transform.scale + transform.x;
      const mmToScreenY = (y: number) => y * transform.scale + transform.y;
      const mapper = { mmToScreen, mmToScreenX, mmToScreenY, viewScale: transform.scale };

      const innerFrame = drawSheetPaperAndFrame(ctx, activeSheet, mapper);
      const titleBlockRect = drawSheetTitleBlock(ctx, titleBlock, innerFrame, mapper);

      // ─────────────────────────────────────────────────────────────────────
      // 4. Clip to viewport and draw model content
      // ─────────────────────────────────────────────────────────────────────
      ctx.save();

      // Create clip region for viewport
      ctx.beginPath();
      sheetViewportClip = sheetViewportScreenRect(viewport, transform);
      ctx.rect(...sheetViewportClip);
      ctx.clip();

      // Apply combined transform: sheet mm -> screen, then drawing coords -> sheet mm
      // Drawing coord (meters) * scaleFactor = sheet mm, + translateX/Y
      // Then sheet mm -> screen via mmToScreenX/Y
      const drawModelContent = () => {
        // Determine flip behavior based on section axis
        // - 'down' (plan view): DON'T flip Y so north (Z+) is up
        // - 'front' and 'side': flip Y so height (Y+) is up
        // - 'side': also flip X to look from conventional direction

        // For each polygon/line, transform from model coords to screen coords
        const modelToScreen = (x: number, y: number) => {
          // Apply axis-specific flipping
          const adjustedX = flipX ? -x : x;
          const adjustedY = flipY ? -y : y;
          // Model to sheet mm
          const sheetX = adjustedX * drawingTransform.scaleFactor + drawingTransform.translateX;
          const sheetY = adjustedY * drawingTransform.scaleFactor + drawingTransform.translateY;
          // Sheet mm to screen
          return { x: mmToScreenX(sheetX), y: mmToScreenY(sheetY) };
        };

        drawReferenceImages(ctx, referenceImages, modelToScreen);

        // DXF reference underlays render first, beneath the cut geometry
        // (issue #1782). Data is pre-mapped drawing space and exists only
        // for plan ('down') sections, where the sheet mapping has no
        // axis flips — so the plain drawing→paper transform applies.
        drawDxfUnderlaysScreenSpace(
          ctx,
          dxfUnderlays,
          (x, y) => {
            const sheetX = x * drawingTransform.scaleFactor + drawingTransform.translateX;
            const sheetY = y * drawingTransform.scaleFactor + drawingTransform.translateY;
            return { x: mmToScreenX(sheetX), y: mmToScreenY(sheetY) };
          },
          (mm) => Math.max(0.5, mmToScreen(mm)),
          (worldHeight) => worldHeight * drawingTransform.scaleFactor * transform.scale,
        );

        // Fill cut polygons
        for (const polygon of drawing.cutPolygons) {
          let fillColor = getFillColorForType(polygon.ifcType), opacity = 1;

          if (useIfcMaterials) {
            // Per-layer fill (material-layer wall/slab) wins over the per-entity
          // colour, so each sliced layer paints with its own IfcMaterial colour
          // instead of one colour for the whole element. Falls back to the
          // per-entity map for ordinary single-material elements.
          const materialColor = polygon.color ?? entityColorMap.get(polygon.entityId);
            if (materialColor) {
              const r = Math.round(materialColor[0] * 255);
              const g = Math.round(materialColor[1] * 255);
              const b = Math.round(materialColor[2] * 255);
              fillColor = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
              opacity = materialColor[3];
            }
          } else if (overridesEnabled) {
            const elementData: ElementData = {
              expressId: polygon.entityId,
              ifcType: polygon.ifcType, properties: getElementProperties(polygon.entityId),
            };
            const result = overrideEngine.applyOverrides(elementData);
            fillColor = result.style.fillColor;
            opacity = result.style.opacity;
          }

          ctx.globalAlpha = opacity;
          ctx.fillStyle = fillColor;
          ctx.beginPath();

          if (polygon.polygon.outer.length > 0) {
            const first = modelToScreen(polygon.polygon.outer[0].x, polygon.polygon.outer[0].y);
            ctx.moveTo(first.x, first.y);
            for (let i = 1; i < polygon.polygon.outer.length; i++) {
              const pt = modelToScreen(polygon.polygon.outer[i].x, polygon.polygon.outer[i].y);
              ctx.lineTo(pt.x, pt.y);
            }
            ctx.closePath();

            for (const hole of polygon.polygon.holes) {
              if (hole.length > 0) {
                const holeFirst = modelToScreen(hole[0].x, hole[0].y);
                ctx.moveTo(holeFirst.x, holeFirst.y);
                for (let i = 1; i < hole.length; i++) {
                  const pt = modelToScreen(hole[i].x, hole[i].y);
                  ctx.lineTo(pt.x, pt.y);
                }
                ctx.closePath();
              }
            }
          }
          ctx.fill('evenodd');
          ctx.globalAlpha = 1;
        }

        // Stroke polygon outlines using the shared cut pen (#12697). Round caps close the
        // corners where a joined outline's open runs meet (`cutOutlineRuns`).
        const screenLineCap = ctx.lineCap;
        ctx.lineCap = 'round';
        for (const polygon of drawing.cutPolygons) {
          const pen = resolveDrawingPen('cut', 'visible', polygon.ifcType);
          let strokeColor = pen.color;
          let lineWeight = pen.widthMm;

          if (overridesEnabled) {
            const elementData: ElementData = {
              expressId: polygon.entityId,
              ifcType: polygon.ifcType, properties: getElementProperties(polygon.entityId),
            };
            const result = overrideEngine.applyOverrides(elementData, { strokeColor, lineWeight });
            strokeColor = result.style.strokeColor;
            lineWeight = overrideLineWeight(result.style.lineWeight, pen.widthMm);
          }

          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = Math.max(0.5, mmToScreen(lineWeight));
          ctx.beginPath();
          // Joined with a like cut, a polygon strokes only the joined region's outline (`cutOutlineRuns`).
          for (const { points, closed } of cutOutlineRuns(polygon)) {
            points.forEach((p, i) => {
              const pt = modelToScreen(p.x, p.y);
              if (i === 0) ctx.moveTo(pt.x, pt.y); else ctx.lineTo(pt.x, pt.y);
            });
            if (closed) ctx.closePath();
          }
          ctx.stroke();
        }
        ctx.lineCap = screenLineCap;

        // Draw lines (projection, silhouette, etc.)
        const lineBox = lineCullBox(drawing.bounds);

        for (const line of drawing.lines) {
          if (isPolygonCutLine(line)) continue;
          if (!showHiddenLines && line.visibility === 'hidden') continue;

          const { start, end } = line.line;
          if (!isFinite(start.x) || !isFinite(start.y) || !isFinite(end.x) || !isFinite(end.y)) continue;
          if (!lineInCullBox(lineBox, start, end)) continue;

          // Pen from the shared drawing-2d table (#12697); the dash is print mm,
          // converted to screen px so it scales with the sheet like the export.
          const pen = resolveDrawingPen(line.category, line.visibility, line.ifcType);
          ctx.strokeStyle = pen.color;
          ctx.lineWidth = Math.max(0.5, mmToScreen(pen.widthMm));
          ctx.setLineDash(pen.dashMm.map((d) => mmToScreen(d)));

          const screenStart = modelToScreen(start.x, start.y);
          const screenEnd = modelToScreen(end.x, end.y);

          ctx.beginPath();
          ctx.moveTo(screenStart.x, screenStart.y);
          ctx.lineTo(screenEnd.x, screenEnd.y);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        drawPlanSymbols2D(
          ctx, drawing.planSymbols, modelToScreen, Math.max(0.5, mmToScreen(0.25)),
          planSymbolStyle(resolveDrawingPaperTheme('light', true).ink, (w) => Math.max(0.5, mmToScreen(w))),
        );

        drawGridSymbols(ctx, drawing.gridSymbols, modelToScreen, '#000000', (mm) => Math.max(0.5, mmToScreen(mm))); // design grid (#12776): paper mm, like the sheet's own lines

        // IFC annotation overlay (issue #812)
        drawIfcAnnotationsScreenSpace(
          ctx,
          ifcAnnotationLines,
          ifcAnnotationTexts,
          ifcAnnotationFills,
          modelToScreen,
          (mm) => Math.max(0.5, mmToScreen(mm)),
          (worldHeight) => Math.max(8, worldHeight * drawingTransform.scaleFactor * transform.scale),
        );
        // Point-cloud scan overlay (issue #1805) — on top of the
        // cut geometry. `scanPoints` are already in the same drawing space
        // as `cutPolygons`/`lines`, so the same `modelToScreen` applies.
        drawScanSectionScreenSpace(ctx, scanPoints, modelToScreen, scanOpacity, scanOutline);
        // Level markers over the scan, as the sheet SVG layers them.
        drawLevelMarkers2D(ctx, drawing.levelMarkers, modelToScreen, (mm) => Math.max(0.5, mmToScreen(mm)), undefined, mmToScreen); // default black ink: sheets stay on white paper
      };

      drawModelContent();
      ctx.restore();

      drawSheetScaleBar(ctx, activeSheet.scaleBar, drawingTransform.scaleFactor, titleBlockRect, mapper);
      drawSheetNorthArrow(ctx, northArrow, titleBlockRect, mapper);
    } else {
      // ═══════════════════════════════════════════════════════════════════════
      // NON-SHEET MODE: Original rendering (drawing coords -> screen)
      // ═══════════════════════════════════════════════════════════════════════

      // Apply transform with axis-specific flipping
      // - 'down' (plan view): DON'T flip Y so north (Z+) is up
      // - 'front' and 'side': flip Y so height (Y+) is up
      // - 'side': also flip X to look from conventional direction
      const scaleX = sectionAxis === 'side' ? -transform.scale : transform.scale;
      const scaleY = sectionAxis === 'down' ? transform.scale : -transform.scale;
      drawReferenceImages(ctx, referenceImages, (x, y) => ({ x: x * scaleX + transform.x, y: y * scaleY + transform.y }));

      // DXF reference underlays render first, beneath the cut geometry
      // (issue #1782). Data is pre-mapped drawing space and exists only
      // for plan ('down') sections, where the direct mapping has no axis
      // flips — so the plain drawing→screen transform applies. Drawn in
      // screen space (like the IFC annotation overlay) so stroke widths
      // and text stay in pixels.
      drawDxfUnderlaysScreenSpace(
        ctx,
        dxfUnderlays,
        (x, y) => ({ x: x * transform.scale + transform.x, y: y * transform.scale + transform.y }),
        (mm) => Math.max(0.5, mm * transform.scale * 0.3),
        (worldHeight) => worldHeight * transform.scale,
      );

      ctx.save();
      ctx.translate(transform.x, transform.y);
      ctx.scale(scaleX, scaleY);

      // ═══════════════════════════════════════════════════════════════════════
      // 1. FILL CUT POLYGONS (with color from IFC materials, override engine, or type fallback)
      // ═══════════════════════════════════════════════════════════════════════
      for (const polygon of drawing.cutPolygons) {
        // Get fill color - priority: IFC materials > override engine > IFC type fallback.
        // Direct mode only (#5496): the dark-paper analogue applies here, never
        // in sheet mode above, which stays on white paper.
        let fillColor = getFillColorForType(polygon.ifcType, paperTheme.isDark), opacity = 1;

        // Use actual IFC material colors from the mesh data
        if (useIfcMaterials) {
          // Per-layer fill (material-layer wall/slab) wins over the per-entity
          // colour, so each sliced layer paints with its own IfcMaterial colour
          // instead of one colour for the whole element. Falls back to the
          // per-entity map for ordinary single-material elements.
          const materialColor = polygon.color ?? entityColorMap.get(polygon.entityId);
          if (materialColor) {
            // Convert RGBA [0-1] to hex color
            const r = Math.round(materialColor[0] * 255);
            const g = Math.round(materialColor[1] * 255);
            const b = Math.round(materialColor[2] * 255);
            fillColor = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
            opacity = materialColor[3];
          }
        } else if (overridesEnabled) {
          const elementData: ElementData = {
            expressId: polygon.entityId,
            ifcType: polygon.ifcType, properties: getElementProperties(polygon.entityId),
          };
          const result = overrideEngine.applyOverrides(elementData);
          fillColor = result.style.fillColor;
          opacity = result.style.opacity;
        }

        ctx.globalAlpha = opacity;
        ctx.fillStyle = fillColor;
        ctx.beginPath();
        if (polygon.polygon.outer.length > 0) {
          ctx.moveTo(polygon.polygon.outer[0].x, polygon.polygon.outer[0].y);
          for (let i = 1; i < polygon.polygon.outer.length; i++) {
            ctx.lineTo(polygon.polygon.outer[i].x, polygon.polygon.outer[i].y);
          }
          ctx.closePath();

          // Draw holes (inner boundaries)
          for (const hole of polygon.polygon.holes) {
            if (hole.length > 0) {
              ctx.moveTo(hole[0].x, hole[0].y);
              for (let i = 1; i < hole.length; i++) {
                ctx.lineTo(hole[i].x, hole[i].y);
              }
              ctx.closePath();
            }
          }
        }
        ctx.fill('evenodd');
        ctx.globalAlpha = 1;
      }

      // ═══════════════════════════════════════════════════════════════════════
      // 2. STROKE CUT POLYGON OUTLINES (with color from override engine)
      // ═══════════════════════════════════════════════════════════════════════
      // Round caps close the corners where a joined outline's open runs meet (`cutOutlineRuns`).
      const sheetLineCap = ctx.lineCap;
      ctx.lineCap = 'round';
      for (const polygon of drawing.cutPolygons) {
        const pen = resolveDrawingPen('cut', 'visible', polygon.ifcType);
        let strokeColor = paperTheme.ink;
        let lineWeight = pen.widthMm;

        if (overridesEnabled) {
          const elementData: ElementData = {
            expressId: polygon.entityId,
            ifcType: polygon.ifcType, properties: getElementProperties(polygon.entityId),
          };
          const result = overrideEngine.applyOverrides(elementData, { strokeColor, lineWeight });
          strokeColor = result.style.strokeColor;
          lineWeight = overrideLineWeight(result.style.lineWeight, pen.widthMm);
        }

        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = lineWeight / transform.scale;
        ctx.beginPath();
        // Rings and holes, or only the joined region's outline for a polygon joined with a like cut.
        for (const { points, closed } of cutOutlineRuns(polygon)) {
          points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
          if (closed) ctx.closePath();
        }
        ctx.stroke();
      }
      ctx.lineCap = sheetLineCap;

      // ═══════════════════════════════════════════════════════════════════════
      // 3. DRAW PROJECTION/SILHOUETTE LINES (skip 'cut' - already in polygons)
      // ═══════════════════════════════════════════════════════════════════════
      // Pre-compute bounds for line validation
      const lineBox = lineCullBox(drawing.bounds);

      for (const line of drawing.lines) {
        // Skip 'cut' lines - they're triangulation edges, already handled by polygons
        if (isPolygonCutLine(line)) continue;

        // Skip hidden lines if not showing
        if (!showHiddenLines && line.visibility === 'hidden') continue;

        // Skip lines with invalid coordinates (NaN, Infinity, or far outside bounds)
        const { start, end } = line.line;
        if (!isFinite(start.x) || !isFinite(start.y) || !isFinite(end.x) || !isFinite(end.y)) {
          continue;
        }
        if (!lineInCullBox(lineBox, start, end)) continue;

        // Set line style based on category. Ink follows the paper (#5496):
        // direct mode only, sheet mode above stays black-on-white.
        const pen = resolveDrawingPen(line.category, line.visibility, line.ifcType);
        ctx.strokeStyle = line.category === 'hidden' || line.visibility === 'hidden' ? pen.color : paperTheme.ink;
        ctx.lineWidth = pen.widthMm / transform.scale;
        ctx.setLineDash(pen.dashMm.map((d) => d / transform.scale));

        ctx.beginPath();
        ctx.moveTo(line.line.start.x, line.line.start.y);
        ctx.lineTo(line.line.end.x, line.line.end.y);
        ctx.stroke();

        ctx.setLineDash([]);
      }
      drawPlanSymbols2D(ctx, drawing.planSymbols, (x, y) => ({ x, y }), 0.25 / transform.scale, planSymbolStyle(paperTheme.ink, (w) => w / transform.scale));

      ctx.restore();

      // IFC annotation overlay (issue #812). Rendered after ctx.restore so we
      // can size lines and text in screen pixels rather than fighting the
      // ctx.scale applied above (which would inverse-scale everything).
      const directScaleX = sectionAxis === 'side' ? -transform.scale : transform.scale;
      const directScaleY = sectionAxis === 'down' ? transform.scale : -transform.scale;
      drawGridSymbols(ctx, drawing.gridSymbols, (x, y) => ({ x: x * directScaleX + transform.x, y: y * directScaleY + transform.y }), paperTheme.ink, () => 1); // design grid (#12776): constant on screen like the lines above, at a 1 px floor so the chain dots stay legible
      drawIfcAnnotationsScreenSpace(
        ctx,
        ifcAnnotationLines,
        ifcAnnotationTexts,
        ifcAnnotationFills,
        (x, y) => ({ x: x * directScaleX + transform.x, y: y * directScaleY + transform.y }),
        // No paper scale here: take a baseline 0.3 px per "default mm" so
        // weights match the heavier projection lines visually. Annotation
        // strokes in IFC are intentionally lighter than projection lines,
        // but a hair too thin on a 1× screen disappears entirely.
        (mmWeight) => Math.max(0.5, mmWeight * transform.scale * 0.3),
        // World height directly to screen pixels through the active zoom.
        // 8 px floor so labels stay legible when zoomed way out.
        (worldHeight) => Math.max(8, worldHeight * transform.scale),
      );
      // Point-cloud scan overlay (issue #1805) — same drawing-space content
      // as `cutPolygons`/`lines`, so it uses the identical direct scale/
      // translate the main content used before `ctx.restore()`.
      drawScanSectionScreenSpace(
        ctx,
        scanPoints,
        (x, y) => ({ x: x * directScaleX + transform.x, y: y * directScaleY + transform.y }),
        scanOpacity,
        scanOutline,
      );
      // Level markers over the scan, as the SVG export layers them.
      drawLevelMarkers2D(ctx, drawing.levelMarkers, (x, y) => ({ x: x * directScaleX + transform.x, y: y * directScaleY + transform.y }), (mm) => Math.max(0.5, mm * transform.scale * 0.3), paperTheme.ink);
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
