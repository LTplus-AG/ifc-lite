/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolvedElementTags, elementTagsSvg } from '@/lib/drawing/element-tags';
import type { DrawingMarkups } from '@/lib/export/drawing-markups-dxf';
import { markupsSvg } from '@/lib/export/drawing-markups-svg';
import { buildDxfUnderlaySvg } from '@/lib/export/drawing-vector-underlays';
import { drawingReferenceSvg } from '@/lib/export/drawing-raster-references';
import { planSymbolStyleFor, planSymbolsSvg } from '@/lib/drawing/plan-symbol-export';
import {
  renderFrame,
  renderTitleBlock,
  createAnnotationTextLayer,
  createAnnotationFillLayer,
  gridSymbolLayerSvg,
  resolveDrawingPen,
  isPolygonCutLine,
  entityIdAttr,
  escapeXml,
  svgNum,
  withoutSymbolizedBodies,
  type Drawing2D,
  type DrawingSheet,
  type TitleBlockExtras,
} from '@ifc-lite/drawing-2d';
import { resolveSheetTransform, sheetBoundsForDrawing } from '@/lib/drawing/sheet-transform';
import { sheetNorthArrow } from '@/lib/drawing/sheet-north-arrow';
import { printedTitleBlock } from '@/lib/drawing/sheet-title-block';
import type { DxfUnderlayRenderData } from '@/hooks/useDxfUnderlay';
import { useViewerStore } from '@/store';
import { DEFAULT_SCAN_SVG_CAP, type ScanBandPoint } from '@/hooks/scanSectionMath';
import {
  assertValidSvgDrawingBounds,
  computeSvgExportViewport,
  svgExportMmToWorld,
  svgExportScale,
  svgStrokeWidth,
} from '@/hooks/svgExportViewport';
import { polygonOutlinePathData, polygonPathData } from '@/hooks/svgPolygonPath';
import { styleCutPolygons, type CutPolygonStyleContext } from '@/components/viewer/drawing/cut-polygon-style';
import { boundsWithDimensions, dimensionsToSvg } from '@/lib/export/dimension-export';
import { boundsWithLevelMarkers, levelMarkersToSvg, sheetLevelMarkersSvg } from '@/lib/export/level-marker-export';
import type { ExportDimensionGraphics } from '@/hooks/useExportDimensions';
import type { UseDrawingExportParams } from './useDrawingExport.js';

export type DrawingSvg = { svg: string; warnings: string[] };

export interface DrawingSvgContext {
  drawing: Drawing2D;
  sourceDrawing: Drawing2D | null;
  placementDrawing?: Pick<Drawing2D, 'bounds' | 'geometryBounds'> | null;
  displayOptions: UseDrawingExportParams['displayOptions'];
  sectionPlane: UseDrawingExportParams['sectionPlane'];
  activeSheet: DrawingSheet | null;
  dxfUnderlays: readonly DxfUnderlayRenderData[];
  scanSection: UseDrawingExportParams['scanSection'];
  isPinned: boolean;
  cachedSheetTransformRef?: UseDrawingExportParams['cachedSheetTransformRef'];
  userMarkups: DrawingMarkups;
  writerDimensionGraphicsAt: ExportDimensionGraphics;
  cutPolygonStyleContext: () => CutPolygonStyleContext;
}

/**
 * Render the point-cloud scan overlay as SVG circles (issue #1805), capped
 * hard at `DEFAULT_SCAN_SVG_CAP` (independent of, and typically tighter
 * than, the on-screen render cap) so an exported file stays a sane size —
 * a deterministic stride, same technique `selectScanBand` uses for the
 * render cap, keeps the exported subset reproducible.
 */
export function buildScanSectionSvg(
  points: readonly ScanBandPoint[],
  mapPoint: (x: number, y: number) => { x: number; y: number },
  radiusModelUnits: number,
  opacity: number,
  cap: number = DEFAULT_SCAN_SVG_CAP,
): string {
  if (points.length === 0 || opacity <= 0) return '';
  const stride = points.length > cap ? Math.ceil(points.length / cap) : 1;
  let svg = `  <g id="scan-section" opacity="${svgNum(opacity, 2)}">\n`;
  for (let i = 0; i < points.length; i += stride) {
    const p = mapPoint(points[i].point.x, points[i].point.y);
    const color = points[i].color;
    const fill = color
      ? `#${color.map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')}`
      : '#8a8a8a';
    svg += `    <circle cx="${svgNum(p.x, 4)}" cy="${svgNum(p.y, 4)}" r="${svgNum(radiusModelUnits, 4)}" fill="${fill}" stroke="none"/>\n`;
  }
  svg += '  </g>\n';
  return svg;
}

// A nonempty outer ring produces no path when a mapped vertex is non-finite.
export function cutPolygonWarnings(
  styled: ReadonlyArray<{ polygon: { polygon: { outer: readonly unknown[] } }; geometry: string }>,
): string[] {
  const count = styled.filter((p) => !p.geometry && p.polygon.polygon.outer.length > 0).length;
  if (count === 0) return [];
  const one = count === 1;
  return [`${count} cut polygon${one ? '' : 's'} with invalid coordinates ${one ? 'was' : 'were'} left out of the drawing.`];
}

interface SvgBodyOptions {
  indent: string;
  mapPoint: (x: number, y: number) => { x: number; y: number };
  mmToUnit: (mm: number) => number;
  dxfTextScale: number;
  gridScale: number;
  formatStrokeWidth: (mm: number) => string;
  levelMarkersSvg: string;
  dims: ReturnType<ExportDimensionGraphics>;
}

function renderDrawingSvgBody(
  ctx: DrawingSvgContext,
  opts: SvgBodyOptions,
): { bodySvg: string; warnings: string[] } {
  const { drawing, displayOptions, dxfUnderlays, scanSection, userMarkups, cutPolygonStyleContext } = ctx;
  const { indent, mapPoint, mmToUnit, dxfTextScale, gridScale, formatStrokeWidth, levelMarkersSvg, dims } = opts;
  const shown = withoutSymbolizedBodies(drawing); // door swings stand in for their bodies (#12672)
  const styleContext = cutPolygonStyleContext();
  const polygonToPath = (polygon: { outer: { x: number; y: number }[]; holes: { x: number; y: number }[][] }): string =>
    polygonPathData(polygon, mapPoint);

  let svg = drawingReferenceSvg(useViewerStore.getState(), drawing.config.plane, mapPoint);
  // Shared drawing-space geometry; apply the same final axis mapping as IFC.
  svg += buildDxfUnderlaySvg(dxfUnderlays, mapPoint, mmToUnit, dxfTextScale, escapeXml);

  // Fill cut polygons (with color from IFC materials or override engine).
  const styledPolygons = styleCutPolygons(shown.cutPolygons, styleContext, (p) => polygonToPath(p.polygon));
  svg += `${indent}<g id="polygon-fills">\n`;
  for (const { polygon, style: { fillColor, fillOpacity }, geometry: pathData } of styledPolygons) {
    if (!pathData) continue;
    svg += `${indent}  <path d="${pathData}" fill="${escapeXml(fillColor)}" fill-opacity="${svgNum(fillOpacity, 2)}" fill-rule="evenodd" ${entityIdAttr(polygon.entityId)} data-ifc-type="${escapeXml(polygon.ifcType)}"/>\n`;
  }
  svg += `${indent}</g>\n`;

  // Authored fill areas (IfcAnnotationFillArea), above cut fills and under cut outlines.
  svg += createAnnotationFillLayer(drawing.annotationFills ?? [], (p) => mapPoint(p.x, p.y), mmToUnit(0.2));

  // Stroke cut polygon outlines (with color from override engine).
  svg += `${indent}<g id="polygon-outlines">\n`;
  for (const { polygon, style: { strokeColor, lineWeight }, geometry } of styledPolygons) {
    const pathData = geometry && polygonOutlinePathData(polygon, mapPoint);
    if (!pathData) continue;
    svg += `${indent}  <path d="${pathData}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="${formatStrokeWidth(lineWeight)}" stroke-linecap="round" ${entityIdAttr(polygon.entityId)}/>\n`;
  }
  svg += `${indent}</g>\n`;

  // Draw projection/silhouette lines after validating bounds.
  const lineBounds = drawing.bounds;
  const lineMargin = Math.max(lineBounds.max.x - lineBounds.min.x, lineBounds.max.y - lineBounds.min.y) * 0.5;
  const lineMinX = lineBounds.min.x - lineMargin;
  const lineMaxX = lineBounds.max.x + lineMargin;
  const lineMinY = lineBounds.min.y - lineMargin;
  const lineMaxY = lineBounds.max.y + lineMargin;

  svg += `${indent}<g id="drawing-lines">\n`;
  for (const line of shown.lines) {
    if (isPolygonCutLine(line)) continue;
    if (!displayOptions.showHiddenLines && line.visibility === 'hidden') continue;

    const { start, end } = line.line;
    if (!isFinite(start.x) || !isFinite(start.y) || !isFinite(end.x) || !isFinite(end.y)) continue;
    if (start.x < lineMinX || start.x > lineMaxX || start.y < lineMinY || start.y > lineMaxY ||
      end.x < lineMinX || end.x > lineMaxX || end.y < lineMinY || end.y > lineMaxY) continue;

    // Pen (width + dash + colour, mm on paper) from the shared drawing-2d table (#12697).
    const pen = resolveDrawingPen(line.category, line.visibility, line.ifcType);
    const dashAttr = pen.dashMm.length > 0
      ? ` stroke-dasharray="${pen.dashMm.map(d => svgNum(mmToUnit(d), 4)).join(' ')}"`
      : '';
    const startT = mapPoint(start.x, start.y);
    const endT = mapPoint(end.x, end.y);
    svg += `${indent}  <line x1="${svgNum(startT.x, 4)}" y1="${svgNum(startT.y, 4)}" x2="${svgNum(endT.x, 4)}" y2="${svgNum(endT.y, 4)}" stroke="${pen.color}" stroke-width="${formatStrokeWidth(pen.widthMm)}"${dashAttr}/>\n`;
  }
  svg += `${indent}</g>\n`;
  svg += planSymbolsSvg(drawing, mapPoint, mmToUnit(0.25), planSymbolStyleFor(styleContext));
  svg += markupsSvg(userMarkups, mapPoint, mmToUnit);

  // Point-cloud scan overlay (issue #1805), inside the same coordinate transform.
  if (displayOptions.showScanSection && displayOptions.scanSectionIncludeInExport) {
    svg += buildScanSectionSvg(
      scanSection.points,
      mapPoint,
      mmToUnit(0.3),
      displayOptions.scanSectionOpacity,
    );
  }

  svg += createAnnotationTextLayer(drawing.annotationTexts ?? [], (p) => mapPoint(p.x, p.y));
  svg += gridSymbolLayerSvg(drawing.gridSymbols ?? [], (p) => mapPoint(p.x, p.y), gridScale, mmToUnit(0.25)); // design grid (#12776)
  svg += levelMarkersSvg;
  svg += elementTagsSvg(resolvedElementTags(drawing), mapPoint, mmToUnit(3.5));
  svg += dimensionsToSvg(dims, mapPoint, mmToUnit);
  return { bodySvg: svg, warnings: cutPolygonWarnings(styledPolygons) };
}

// Generate SVG that matches the canvas rendering exactly.
export function generateExportDrawingSvg(ctx: DrawingSvgContext): DrawingSvg {
  const { drawing, displayOptions, sectionPlane, writerDimensionGraphicsAt } = ctx;
  const { bounds } = drawing;
  assertValidSvgDrawingBounds(bounds);

  // Same scale as the viewport below, so a negative or NaN scale cannot size the dimensions differently.
  const exportScale = svgExportScale(displayOptions.scale);
  const dims = writerDimensionGraphicsAt(exportScale, sectionPlane.axis); // the viewBox must hold them too
  const viewportBounds = boundsWithLevelMarkers(boundsWithDimensions(drawing.geometryBounds ?? bounds, dims), drawing.levelMarkers, exportScale);
  const viewport = computeSvgExportViewport(viewportBounds, displayOptions.scale, sectionPlane.axis);
  const { widthMm: svgWidthMm, heightMm: svgHeightMm, viewBoxMinX, viewBoxMinY, viewBoxWidth: viewWidth, viewBoxHeight: viewHeight, flipX, flipY, effectiveScale } = viewport;

  // Convert mm on paper to model units (meters): modelUnits = paperMm * scale / 1000.
  const mmToModel = (mm: number) => svgExportMmToWorld(mm, effectiveScale);
  const header = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
     width="${svgNum(svgWidthMm, 2)}mm"
     height="${svgNum(svgHeightMm, 2)}mm"
     viewBox="${svgNum(viewBoxMinX, 4)} ${svgNum(viewBoxMinY, 4)} ${svgNum(viewWidth, 4)} ${svgNum(viewHeight, 4)}">
  <rect x="${svgNum(viewBoxMinX, 4)}" y="${svgNum(viewBoxMinY, 4)}" width="${svgNum(viewWidth, 4)}" height="${svgNum(viewHeight, 4)}" fill="#FFFFFF"/>
`;
  const { bodySvg, warnings } = renderDrawingSvgBody(ctx, {
    indent: '  ',
    mapPoint: (x, y) => ({ x: flipX ? -x : x, y: flipY ? -y : y }),
    mmToUnit: mmToModel,
    dxfTextScale: 1,
    gridScale: 1,
    formatStrokeWidth: (mm) => svgStrokeWidth(mmToModel(mm)),
    levelMarkersSvg: levelMarkersToSvg(drawing.levelMarkers, flipX, flipY, mmToModel),
    dims,
  });
  return { svg: `${header}${bodySvg}</svg>`, warnings };
}

// Generate SVG with drawing sheet (frame, title block, scale bar) in paper mm space.
export function generateSheetDrawingSvg(ctx: DrawingSvgContext & { activeSheet: DrawingSheet }): DrawingSvg {
  const { drawing, sourceDrawing, placementDrawing, sectionPlane, activeSheet, isPinned, cachedSheetTransformRef, writerDimensionGraphicsAt } = ctx;
  const paperWidth = activeSheet.paper.widthMm;
  const paperHeight = activeSheet.paper.heightMm;
  const viewport = activeSheet.viewportBounds;

  // Flips, cache read and axis-corrected transform share one resolver with Drawing2DCanvas (#2940).
  const resolved = resolveSheetTransform({
    sheet: activeSheet,
    drawingBounds: sheetBoundsForDrawing(placementDrawing ?? drawing),
    axis: sectionPlane.axis,
    isPinned,
    cached: cachedSheetTransformRef?.current,
    levelMarkers: drawing.levelMarkers,
  });
  const { flipX, flipY } = resolved;
  const { translateX, translateY, scaleFactor } = resolved.transform;
  const modelToPaper = (x: number, y: number): { x: number; y: number } => ({
    x: (flipX ? -x : x) * scaleFactor + translateX,
    y: (flipY ? -y : y) * scaleFactor + translateY,
  });

  const header = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
     width="${paperWidth}mm"
     height="${paperHeight}mm"
     viewBox="0 0 ${paperWidth} ${paperHeight}">
  <!-- Background -->
  <rect x="0" y="0" width="${paperWidth}" height="${paperHeight}" fill="#FFFFFF"/>

  <defs>
    <clipPath id="viewport-clip">
      <rect x="${svgNum(viewport.x, 2)}" y="${svgNum(viewport.y, 2)}" width="${svgNum(viewport.width, 2)}" height="${svgNum(viewport.height, 2)}"/>
    </clipPath>
  </defs>

  <g id="drawing-content" clip-path="url(#viewport-clip)">
`;
  const { bodySvg, warnings } = renderDrawingSvgBody(ctx, {
    indent: '    ',
    mapPoint: modelToPaper,
    mmToUnit: (mm) => mm,
    dxfTextScale: scaleFactor,
    gridScale: scaleFactor,
    formatStrokeWidth: (mm) => svgNum(mm, 4),
    levelMarkersSvg: sheetLevelMarkersSvg(drawing.levelMarkers, { scale: scaleFactor, offsetX: translateX, offsetY: translateY, flipX, flipY }),
    dims: writerDimensionGraphicsAt(1000 / scaleFactor, { flipX, flipY }),
  });

  const frameResult = renderFrame(activeSheet.paper, activeSheet.frame);
  const titleBlockExtras: TitleBlockExtras = {
    scaleBar: activeSheet.scaleBar,
    northArrow: sheetNorthArrow(sourceDrawing ?? drawing, activeSheet.northArrow, sectionPlane),
    scale: activeSheet.scale,
    effectiveScaleFactor: scaleFactor,
  };
  const titleBlockResult = renderTitleBlock(
    printedTitleBlock(activeSheet.titleBlock, activeSheet.scale.factor, scaleFactor, sectionPlane),
    frameResult.innerBounds,
    activeSheet.revisions,
    titleBlockExtras,
  );

  return {
    svg: `${header}${bodySvg}  </g>\n\n${frameResult.svgElements}\n${titleBlockResult.svgElements}\n</svg>`,
    warnings,
  };
}
