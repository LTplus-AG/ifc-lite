/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unified 2D drawing model-content renderer shared by both sheet-mode and
 * direct-mode canvas painting in `Drawing2DCanvas`.
 *
 * Eliminates the previously duplicated ~160-line polygon fill, cut outline,
 * projection line, plan symbol, grid symbol, IFC annotation, scan section,
 * and level marker loops between the two canvas modes.
 */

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
import { drawAnnotationTexts, drawDxfUnderlaysScreenSpace } from '../drawing-underlays';
import { drawReferenceImages } from '../drawing-reference-images';
import type { DrawingReferenceImage } from '@/lib/appearance/references/drawing';
import type { DxfUnderlayRenderData } from '@/hooks/useDxfUnderlay';
import type { AnnotationFill2D, AnnotationText2D } from '@/hooks/useSymbolicAnnotations';
import type { ScanBandPoint } from '@/hooks/scanSectionMath';
import type { Point2D } from '@/store/slices/drawing2DSlice';
import { drawScanSectionScreenSpace } from './scanSectionCanvas';
import { drawGridSymbols } from './gridSymbolsCanvas';
import { drawLevelMarkers2D } from './drawLevelMarkers2D';
import { lineCullBox, lineInCullBox } from '@/lib/drawing2d-markup/drawing-line-cull';
import { getFillColorForType } from './ifc-fill-colors';
import { paintAnnotationFills } from './annotation-fill-canvas';
import { overrideLineWeight } from '@/lib/drawing/override-line-weight';
import { drawPlanSymbols2D } from './drawPlanSymbols2D';
import { resolveDrawingPaperTheme, type DrawingPaperTheme } from './paper-theme';

const PLAN_SYMBOL_WEIGHT = 0.25;
const PRINT_INK = '#000000';

export interface DrawingModelContentParams {
  drawing: Drawing2D;
  showHiddenLines: boolean;
  overrideEngine: GraphicOverrideEngine;
  overridesEnabled: boolean;
  getElementProperties: (entityId: number) => ElementData['properties'];
  entityColorMap: Map<number, [number, number, number, number]>;
  useIfcMaterials: boolean;
  referenceImages: readonly DrawingReferenceImage[];
  dxfUnderlays?: readonly DxfUnderlayRenderData[];
  ifcAnnotationLines?: readonly DrawingLine2D[];
  ifcAnnotationTexts?: readonly AnnotationText2D[];
  ifcAnnotationFills?: readonly AnnotationFill2D[];
  scanPoints?: readonly ScanBandPoint[];
  scanOpacity: number;
  scanOutline?: readonly (readonly Point2D[])[];
}

interface CutPolygonStyleInputs {
  isDarkPaper: boolean;
  useIfcMaterials: boolean;
  entityColorMap: Map<number, [number, number, number, number]>;
  overridesEnabled: boolean;
  overrideEngine: GraphicOverrideEngine;
  getElementProperties: (entityId: number) => ElementData['properties'];
}

function rgbaTupleToHex(color: readonly [number, number, number, number]): string {
  const r = Math.round(color[0] * 255);
  const g = Math.round(color[1] * 255);
  const b = Math.round(color[2] * 255);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function resolveCutPolygonFill(
  polygon: Drawing2D['cutPolygons'][number],
  inputs: CutPolygonStyleInputs,
): { fillColor: string; opacity: number } {
  let fillColor = getFillColorForType(polygon.ifcType, inputs.isDarkPaper);
  let opacity = 1;
  if (inputs.useIfcMaterials) {
    const materialColor = polygon.color ?? inputs.entityColorMap.get(polygon.entityId);
    if (materialColor) {
      fillColor = rgbaTupleToHex(materialColor);
      opacity = materialColor[3];
    }
  } else if (inputs.overridesEnabled) {
    const elementData: ElementData = {
      expressId: polygon.entityId,
      ifcType: polygon.ifcType,
      properties: inputs.getElementProperties(polygon.entityId),
    };
    const result = inputs.overrideEngine.applyOverrides(elementData);
    fillColor = result.style.fillColor;
    opacity = result.style.opacity;
  }
  return { fillColor, opacity };
}

function buildPlanSymbolStyle(
  overridesEnabled: boolean,
  overrideEngine: GraphicOverrideEngine,
  getElementProperties: (entityId: number) => ElementData['properties'],
  fallback: string,
  widthForWeight: (weight: number) => number,
): string | ((symbol: PlanSymbol) => { color: string; lineWidth: number }) {
  if (!overridesEnabled) return fallback;
  return (symbol) => {
    const { style } = overrideEngine.applyOverrides(
      { expressId: symbol.entityId, ifcType: symbol.ifcType, properties: getElementProperties(symbol.entityId) },
      { strokeColor: fallback, lineWeight: PLAN_SYMBOL_WEIGHT },
    );
    return { color: style.strokeColor, lineWidth: widthForWeight(overrideLineWeight(style.lineWeight, PLAN_SYMBOL_WEIGHT)) };
  };
}

/**
 * Render IFC annotation fills, lines, and text into the canvas in screen pixels.
 */
export function drawIfcAnnotationsScreenSpace(
  ctx: CanvasRenderingContext2D,
  lines: readonly DrawingLine2D[] | undefined,
  texts: readonly AnnotationText2D[] | undefined,
  fills: readonly AnnotationFill2D[] | undefined,
  modelToScreen: (x: number, y: number) => { x: number; y: number },
  mmLineToScreen: (mmWeight: number) => number,
  worldHeightToScreenPx: (worldHeight: number) => number,
): void {
  if (fills && fills.length > 0) paintAnnotationFills(ctx, fills, modelToScreen, mmLineToScreen(0.2));

  if (lines && lines.length > 0) {
    ctx.strokeStyle = PRINT_INK;
    ctx.lineWidth = mmLineToScreen(0.2);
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

function drawCutPolygonsAndProjectionLines(
  ctx: CanvasRenderingContext2D,
  params: DrawingModelContentParams,
  opts: {
    mapPoint: (x: number, y: number) => { x: number; y: number };
    isDarkPaper: boolean;
    defaultCutStrokeColor: (penColor: string) => string;
    defaultLineStrokeColor: (line: Drawing2D['lines'][number], penColor: string) => string;
    lineWidthFromMm: (mm: number) => number;
    dashFromMm: (mm: number) => number;
  },
): void {
  const { drawing, showHiddenLines, overrideEngine, overridesEnabled, getElementProperties, entityColorMap, useIfcMaterials } = params;
  const styleInputs: CutPolygonStyleInputs = {
    isDarkPaper: opts.isDarkPaper,
    useIfcMaterials,
    entityColorMap,
    overridesEnabled,
    overrideEngine,
    getElementProperties,
  };

  for (const polygon of drawing.cutPolygons) {
    const { fillColor, opacity } = resolveCutPolygonFill(polygon, styleInputs);
    ctx.globalAlpha = opacity;
    ctx.fillStyle = fillColor;
    ctx.beginPath();
    if (polygon.polygon.outer.length > 0) {
      const first = opts.mapPoint(polygon.polygon.outer[0].x, polygon.polygon.outer[0].y);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < polygon.polygon.outer.length; i++) {
        const pt = opts.mapPoint(polygon.polygon.outer[i].x, polygon.polygon.outer[i].y);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.closePath();
      for (const hole of polygon.polygon.holes) {
        if (hole.length > 0) {
          const holeFirst = opts.mapPoint(hole[0].x, hole[0].y);
          ctx.moveTo(holeFirst.x, holeFirst.y);
          for (let i = 1; i < hole.length; i++) {
            const pt = opts.mapPoint(hole[i].x, hole[i].y);
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.closePath();
        }
      }
    }
    ctx.fill('evenodd');
    ctx.globalAlpha = 1;
  }

  const prevLineCap = ctx.lineCap;
  ctx.lineCap = 'round';
  for (const polygon of drawing.cutPolygons) {
    const pen = resolveDrawingPen('cut', 'visible', polygon.ifcType);
    let strokeColor = opts.defaultCutStrokeColor(pen.color);
    let lineWeight = pen.widthMm;
    if (overridesEnabled) {
      const elementData: ElementData = {
        expressId: polygon.entityId,
        ifcType: polygon.ifcType,
        properties: getElementProperties(polygon.entityId),
      };
      const result = overrideEngine.applyOverrides(elementData, { strokeColor, lineWeight });
      strokeColor = result.style.strokeColor;
      lineWeight = overrideLineWeight(result.style.lineWeight, pen.widthMm);
    }
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = opts.lineWidthFromMm(lineWeight);
    ctx.beginPath();
    for (const { points, closed } of cutOutlineRuns(polygon)) {
      points.forEach((p, i) => {
        const pt = opts.mapPoint(p.x, p.y);
        if (i === 0) ctx.moveTo(pt.x, pt.y); else ctx.lineTo(pt.x, pt.y);
      });
      if (closed) ctx.closePath();
    }
    ctx.stroke();
  }
  ctx.lineCap = prevLineCap;

  const lineBox = lineCullBox(drawing.bounds);
  for (const line of drawing.lines) {
    if (isPolygonCutLine(line)) continue;
    if (!showHiddenLines && line.visibility === 'hidden') continue;
    const { start, end } = line.line;
    if (!isFinite(start.x) || !isFinite(start.y) || !isFinite(end.x) || !isFinite(end.y)) continue;
    if (!lineInCullBox(lineBox, start, end)) continue;

    const pen = resolveDrawingPen(line.category, line.visibility, line.ifcType);
    ctx.strokeStyle = opts.defaultLineStrokeColor(line, pen.color);
    ctx.lineWidth = opts.lineWidthFromMm(pen.widthMm);
    ctx.setLineDash(pen.dashMm.map(opts.dashFromMm));
    const a = opts.mapPoint(start.x, start.y);
    const b = opts.mapPoint(end.x, end.y);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

export function drawSheetModelContent2D(
  ctx: CanvasRenderingContext2D,
  params: DrawingModelContentParams,
  sheetGeom: {
    flipX: boolean;
    flipY: boolean;
    scaleFactor: number;
    translateX: number;
    translateY: number;
    viewScale: number;
    mmToScreen: (mm: number) => number;
    mmToScreenX: (x: number) => number;
    mmToScreenY: (y: number) => number;
  },
): void {
  const { flipX, flipY, scaleFactor, translateX, translateY, viewScale, mmToScreen, mmToScreenX, mmToScreenY } = sheetGeom;
  const modelToScreen = (x: number, y: number) => {
    const adjustedX = flipX ? -x : x;
    const adjustedY = flipY ? -y : y;
    return {
      x: mmToScreenX(adjustedX * scaleFactor + translateX),
      y: mmToScreenY(adjustedY * scaleFactor + translateY),
    };
  };
  const mmLine = (mm: number) => Math.max(0.5, mmToScreen(mm));

  drawReferenceImages(ctx, params.referenceImages, modelToScreen);
  drawDxfUnderlaysScreenSpace(
    ctx,
    params.dxfUnderlays,
    (x, y) => ({ x: mmToScreenX(x * scaleFactor + translateX), y: mmToScreenY(y * scaleFactor + translateY) }),
    mmLine,
    (worldHeight) => worldHeight * scaleFactor * viewScale,
  );
  drawCutPolygonsAndProjectionLines(ctx, params, {
    mapPoint: modelToScreen,
    isDarkPaper: false,
    defaultCutStrokeColor: (penColor) => penColor,
    defaultLineStrokeColor: (_line, penColor) => penColor,
    lineWidthFromMm: mmLine,
    dashFromMm: mmToScreen,
  });
  drawPlanSymbols2D(
    ctx,
    params.drawing.planSymbols,
    modelToScreen,
    mmLine(PLAN_SYMBOL_WEIGHT),
    buildPlanSymbolStyle(
      params.overridesEnabled,
      params.overrideEngine,
      params.getElementProperties,
      resolveDrawingPaperTheme('light', true).ink,
      mmLine,
    ),
  );
  drawGridSymbols(ctx, params.drawing.gridSymbols, modelToScreen, PRINT_INK, mmLine);
  drawIfcAnnotationsScreenSpace(
    ctx,
    params.ifcAnnotationLines,
    params.ifcAnnotationTexts,
    params.ifcAnnotationFills,
    modelToScreen,
    mmLine,
    (worldHeight) => Math.max(8, worldHeight * scaleFactor * viewScale),
  );
  drawScanSectionScreenSpace(ctx, params.scanPoints, modelToScreen, params.scanOpacity, params.scanOutline);
  drawLevelMarkers2D(ctx, params.drawing.levelMarkers, modelToScreen, mmLine, undefined, mmToScreen);
}

export function drawDirectModelContent2D(
  ctx: CanvasRenderingContext2D,
  params: DrawingModelContentParams,
  directGeom: {
    transform: { x: number; y: number; scale: number };
    sectionAxis: 'down' | 'front' | 'side';
    paperTheme: DrawingPaperTheme;
  },
): void {
  const { transform, sectionAxis, paperTheme } = directGeom;
  const scaleX = sectionAxis === 'side' ? -transform.scale : transform.scale;
  const scaleY = sectionAxis === 'down' ? transform.scale : -transform.scale;
  const modelToScreen = (x: number, y: number) => ({ x: x * scaleX + transform.x, y: y * scaleY + transform.y });

  drawReferenceImages(ctx, params.referenceImages, modelToScreen);
  drawDxfUnderlaysScreenSpace(
    ctx,
    params.dxfUnderlays,
    (x, y) => ({ x: x * transform.scale + transform.x, y: y * transform.scale + transform.y }),
    (mm) => Math.max(0.5, mm * transform.scale * 0.3),
    (worldHeight) => worldHeight * transform.scale,
  );

  ctx.save();
  ctx.translate(transform.x, transform.y);
  ctx.scale(scaleX, scaleY);
  drawCutPolygonsAndProjectionLines(ctx, params, {
    mapPoint: (x, y) => ({ x, y }),
    isDarkPaper: paperTheme.isDark,
    defaultCutStrokeColor: () => paperTheme.ink,
    defaultLineStrokeColor: (line, penColor) =>
      line.category === 'hidden' || line.visibility === 'hidden' ? penColor : paperTheme.ink,
    lineWidthFromMm: (mm) => mm / transform.scale,
    dashFromMm: (mm) => mm / transform.scale,
  });
  drawPlanSymbols2D(
    ctx,
    params.drawing.planSymbols,
    (x, y) => ({ x, y }),
    PLAN_SYMBOL_WEIGHT / transform.scale,
    buildPlanSymbolStyle(
      params.overridesEnabled,
      params.overrideEngine,
      params.getElementProperties,
      paperTheme.ink,
      (w) => w / transform.scale,
    ),
  );
  ctx.restore();

  drawGridSymbols(ctx, params.drawing.gridSymbols, modelToScreen, paperTheme.ink, () => 1);
  drawIfcAnnotationsScreenSpace(
    ctx,
    params.ifcAnnotationLines,
    params.ifcAnnotationTexts,
    params.ifcAnnotationFills,
    modelToScreen,
    (mmWeight) => Math.max(0.5, mmWeight * transform.scale * 0.3),
    (worldHeight) => Math.max(8, worldHeight * transform.scale),
  );
  drawScanSectionScreenSpace(ctx, params.scanPoints, modelToScreen, params.scanOpacity, params.scanOutline);
  drawLevelMarkers2D(
    ctx,
    params.drawing.levelMarkers,
    modelToScreen,
    (mm) => Math.max(0.5, mm * transform.scale * 0.3),
    paperTheme.ink,
  );
}
