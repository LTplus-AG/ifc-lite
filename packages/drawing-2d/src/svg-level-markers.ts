/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Bounds2D, LevelMarker, Point2D } from './types.js';
import {
  computeTransform,
  finiteOr0,
  resolveEffectivePadding,
  transformPoint,
  type Transform2D,
} from './svg-transform.js';
import { escapeXml, svgNum } from './xml-escape.js';
import { getLineStyle, type DrawingScale, type PaperSize } from './styles.js';
import { calculateDrawingTransformForAxis, type ViewportBounds } from './sheet/sheet-types.js';

type Segment = readonly [Point2D, Point2D];
interface LinearBound {
  a: number;
  b: number;
}
interface PaperRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedLevelMarker {
  line: Segment;
  symbol: readonly Segment[];
  at: Point2D;
  fontSize: number;
}

/**
 * Conservative upper-bound advance width (in `fontSize` units) for Arial /
 * Helvetica and fallback CJK/symbol fonts so fitted viewports, pages, and
 * viewBoxes never clip wide uppercase (`W`, `M`, `@`, `O`), ligature, or
 * full-width non-Latin storey labels.
 */
export function estimateLevelLabelWidth(text: string, fontSize: number): number {
  let ems = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp > 0x024f) {
      ems += 1.05;
    } else if (ch === '@' || ch === 'Æ' || ch === 'Œ' || ch === 'æ' || ch === 'œ') {
      ems += 1.05;
    } else if (ch === 'W' || ch === 'M' || ch === 'm' || ch === 'w' || ch === '%') {
      ems += 0.96;
    } else if (ch === 'O' || ch === 'Q' || ch === 'G' || ch === 'C' || ch === 'D' || (cp >= 0x0080 && cp <= 0x024f)) {
      ems += 0.85;
    } else if ((ch >= 'A' && ch <= 'Z') || ch === '&') {
      ems += 0.74;
    } else {
      ems += 0.62;
    }
  }
  return ems * fontSize;
}

/** `bounds` grown to hold `markers` at their metre coordinates: datum line, symbol and label (ending at `text.at`, centred on its line). */
export function boundsWithLevelMarkerExtents(bounds: Bounds2D, markers: readonly LevelMarker[]): Bounds2D {
  const min = { ...bounds.min }, max = { ...bounds.max };
  const include = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    min.x = Math.min(min.x, x); min.y = Math.min(min.y, y);
    max.x = Math.max(max.x, x); max.y = Math.max(max.y, y);
  };
  for (const { line, symbol, text: { at, heightM, value } } of markers) {
    for (const { start, end } of [line, ...symbol]) { include(start.x, start.y); include(end.x, end.y); }
    if (!(heightM > 0) || !Number.isFinite(heightM)) continue;
    include(at.x - estimateLevelLabelWidth(value, heightM), at.y - heightM / 2);
    include(at.x, at.y + heightM / 2);
  }
  return { min, max };
}

function hasPaperMm(marker: LevelMarker): boolean {
  const paper = marker.paperMm;
  return Boolean(
    paper
    && marker.symbol[1]?.end
    && Number.isFinite(paper.symbol)
    && paper.symbol > 0
    && Number.isFinite(paper.text)
    && paper.text > 0,
  );
}

/**
 * Drawing-edge X coordinate that `buildLevelMarkers` offset the symbol apex
 * from (`symbolX = drawing.bounds.min.x - symbol`). Recovering it lets sheet
 * exports and sheet canvas previews offset the apex by a fixed `paper.symbol`
 * mm outside the drawing edge so smaller scales (e.g. 1:200, 1:500) never pull
 * the symbol into the drawing.
 */
function markerEdgeX(marker: LevelMarker): number | null {
  const apexAt = marker.symbol[1]?.end;
  if (!apexAt) return null;
  const topSeg = marker.symbol[0];
  const modelSymbolWidth = topSeg ? Math.abs(topSeg.end.x - topSeg.start.x) : 0;
  return modelSymbolWidth > 0 ? apexAt.x + modelSymbolWidth : null;
}

function dedupeBounds(bounds: readonly LinearBound[], keep: 'min' | 'max'): LinearBound[] {
  const byB = new Map<number, number>();
  for (const { a, b } of bounds) {
    const prev = byB.get(b);
    if (prev === undefined || (keep === 'min' ? a < prev : a > prev)) {
      byB.set(b, a);
    }
  }
  return [...byB].map(([b, a]) => ({ a, b }));
}

function clampScaleForAxis(
  lowers: readonly LinearBound[],
  uppers: readonly LinearBound[],
  available: number,
  currentScale: number,
  axis: 'width' | 'height',
): number {
  if (!(available > 0)) return currentScale;
  let scale = currentScale;
  let maxInfeasibleFixed = 0;
  for (const u of uppers) {
    for (const l of lowers) {
      const da = u.a - l.a;
      if (da < 0) continue;
      const db = u.b - l.b;
      const remaining = available - db;
      if (da === 0 ? remaining < 0 : remaining <= 0) {
        if (db > maxInfeasibleFixed) maxInfeasibleFixed = db;
        continue;
      }
      if (da > 0) {
        scale = Math.min(scale, remaining / da);
      }
    }
  }
  if (maxInfeasibleFixed > 0) {
    // deliberate: caller-visible, not a silent discard of an infeasible fit
    console.warn(
      `[drawing-2d] Fixed paper-mm level-marker extent (${maxInfeasibleFixed.toFixed(2)}mm) exceeds available sheet ${axis} ` +
        `(${available.toFixed(2)}mm); markers may overflow the requested margin.`,
    );
  }
  return scale;
}

/**
 * Fit `bounds` together with the fixed paper-mm level-marker extents into
 * `rect` (in paper mm). Shared by standalone SVG export (`SVGExporter.export`)
 * and sheet-viewport placement (`resolveSheetTransform` in preview & print).
 */
function fitPaperRectForLevelMarkers(
  bounds: Bounds2D,
  sized: readonly LevelMarker[],
  rect: PaperRect,
  scale: DrawingScale,
  flipY: boolean,
  flipX: boolean,
): Transform2D {
  const safeBounds: Bounds2D = {
    min: { x: finiteOr0(bounds.min.x), y: finiteOr0(bounds.min.y) },
    max: { x: finiteOr0(bounds.max.x), y: finiteOr0(bounds.max.y) },
  };
  const requestedWorldToMm = 1000 / scale.factor;
  const away = flipX ? 1 : -1;

  const xLowers: LinearBound[] = [{ a: flipX ? -safeBounds.max.x : safeBounds.min.x, b: 0 }];
  const xUppers: LinearBound[] = [{ a: flipX ? -safeBounds.min.x : safeBounds.max.x, b: 0 }];
  const yLowers: LinearBound[] = [{ a: flipY ? -safeBounds.max.y : safeBounds.min.y, b: 0 }];
  const yUppers: LinearBound[] = [{ a: flipY ? -safeBounds.min.y : safeBounds.max.y, b: 0 }];

  for (const marker of sized) {
    const paper = marker.paperMm!;
    const apexAt = marker.symbol[1]!.end;
    const edgeX = markerEdgeX(marker) ?? apexAt.x;
    const endX = marker.line.end.x;
    const y = apexAt.y;
    if (!Number.isFinite(edgeX) || !Number.isFinite(endX) || !Number.isFinite(y)) continue;

    const aEdge = flipX ? -edgeX : edgeX;
    const aEnd = flipX ? -endX : endX;
    const labelWidthMm = estimateLevelLabelWidth(marker.text.value, paper.text);
    const outerDelta = away * (2 * paper.symbol + labelWidthMm);
    const innerDelta = away * (paper.symbol / 2);
    xLowers.push({ a: aEnd, b: 0 }, { a: aEdge, b: Math.min(0, outerDelta, innerDelta) });
    xUppers.push({ a: aEnd, b: 0 }, { a: aEdge, b: Math.max(0, outerDelta, innerDelta) });

    const aY = flipY ? -y : y;
    const symHeight = paper.symbol * 0.866;
    const halfText = paper.text / 2;
    const lowB = flipY ? -Math.max(symHeight, halfText) : -halfText;
    const highB = flipY ? halfText : Math.max(symHeight, halfText);
    yLowers.push({ a: aY, b: lowB });
    yUppers.push({ a: aY, b: highB });
  }

  const minXBounds = dedupeBounds(xLowers, 'min');
  const maxXBounds = dedupeBounds(xUppers, 'max');
  const minYBounds = dedupeBounds(yLowers, 'min');
  const maxYBounds = dedupeBounds(yUppers, 'max');

  let worldToMm = requestedWorldToMm;
  worldToMm = clampScaleForAxis(minXBounds, maxXBounds, rect.width, worldToMm, 'width');
  worldToMm = clampScaleForAxis(minYBounds, maxYBounds, rect.height, worldToMm, 'height');

  const minX = Math.min(...minXBounds.map((p) => p.a * worldToMm + p.b));
  const maxX = Math.max(...maxXBounds.map((p) => p.a * worldToMm + p.b));
  const minY = Math.min(...minYBounds.map((p) => p.a * worldToMm + p.b));
  const maxY = Math.max(...maxYBounds.map((p) => p.a * worldToMm + p.b));

  return {
    scale: worldToMm,
    offsetX: rect.x + rect.width / 2 - (minX + maxX) / 2,
    offsetY: rect.y + rect.height / 2 - (minY + maxY) / 2,
    flipY,
    flipX,
    clamped: worldToMm !== requestedWorldToMm,
  };
}

/**
 * World-to-paper transform that accounts for fixed paper-space level-marker
 * extents (`paperMm`) alongside `bounds`, so shrinking a tall or wide section
 * to fit the sheet never clips restored markers or violates `padding`.
 */
export function computeTransformForLevelMarkers(
  bounds: Bounds2D,
  markers: readonly LevelMarker[] | undefined,
  paperSize: PaperSize,
  scale: DrawingScale,
  padding: number,
  flipY = true,
  flipX = false,
  reserveBottomMm = 0,
): Transform2D {
  const sized = markers?.filter(hasPaperMm) ?? [];
  // A marker without paper sizes is drawn at its metre coordinates, so it fits like geometry.
  const fitBounds = boundsWithLevelMarkerExtents(bounds, markers?.filter((m) => !hasPaperMm(m)) ?? []);
  if (sized.length === 0) {
    return computeTransform(fitBounds, paperSize, scale, padding, flipY, flipX);
  }
  const effectivePadding = resolveEffectivePadding(paperSize, padding);
  const fullBottom = paperSize.height - effectivePadding;
  const reservedBottom = reserveBottomMm > 0 ? Math.min(fullBottom, paperSize.height - reserveBottomMm) : fullBottom;
  const rectBottom = reservedBottom > effectivePadding ? reservedBottom : fullBottom;
  return fitPaperRectForLevelMarkers(
    fitBounds,
    sized,
    {
      x: effectivePadding,
      y: effectivePadding,
      width: paperSize.width - effectivePadding * 2,
      height: rectBottom - effectivePadding,
    },
    scale,
    flipY,
    flipX,
  );
}

/**
 * Sheet-viewport placement (`calculateDrawingTransformForAxis` equivalent) that
 * also fits fixed paper-mm level-marker extents inside the sheet viewport
 * (using the same 0.95 padding factor), keeping preview and print identical.
 */
export function fitSheetViewportForLevelMarkers(
  drawingBounds: { minX: number; minY: number; maxX: number; maxY: number },
  markers: readonly LevelMarker[] | undefined,
  viewportBounds: ViewportBounds,
  scale: DrawingScale,
  flipY: boolean,
  flipX = false,
): { translateX: number; translateY: number; scaleFactor: number } {
  const sized = markers?.filter(hasPaperMm) ?? [];
  if (sized.length === 0) {
    return calculateDrawingTransformForAxis(drawingBounds, viewportBounds, scale, flipY, flipX);
  }
  const paddingFactor = 0.95;
  const availWidth = viewportBounds.width * paddingFactor;
  const availHeight = viewportBounds.height * paddingFactor;
  const fitted = fitPaperRectForLevelMarkers(
    {
      min: { x: drawingBounds.minX, y: drawingBounds.minY },
      max: { x: drawingBounds.maxX, y: drawingBounds.maxY },
    },
    sized,
    {
      x: viewportBounds.x + (viewportBounds.width - availWidth) / 2,
      y: viewportBounds.y + (viewportBounds.height - availHeight) / 2,
      width: availWidth,
      height: availHeight,
    },
    scale,
    flipY,
    flipX,
  );
  return {
    translateX: fitted.offsetX,
    translateY: fitted.offsetY,
    scaleFactor: fitted.scale,
  };
}

/**
 * Place a marker's datum line, symbol triangle and label anchor in paper-mm or
 * sheet-screen space from its `paperMm` sizes, keeping the symbol apex
 * `paper.symbol` mm outside the drawing edge on the datum height. Shared by
 * SVG export and the 2D sheet canvas so both derive identical geometry. A
 * marker without valid `paperMm` falls back to its metre coordinates.
 */
export function placeLevelMarkerOnSheet(
  marker: LevelMarker,
  mapPoint: (x: number, y: number) => Point2D,
  mmToUnit: (mm: number) => number,
  away: -1 | 1,
  up: -1 | 1,
  unitPerMetre: number,
): PlacedLevelMarker {
  if (!hasPaperMm(marker)) {
    return {
      line: [mapPoint(marker.line.start.x, marker.line.start.y), mapPoint(marker.line.end.x, marker.line.end.y)],
      symbol: marker.symbol.map(({ start, end }) => [mapPoint(start.x, start.y), mapPoint(end.x, end.y)] as const),
      at: mapPoint(marker.text.at.x, marker.text.at.y),
      fontSize: marker.text.heightM * unitPerMetre,
    };
  }
  const paper = marker.paperMm!;
  const apexAt = marker.symbol[1]!.end;
  const sym = mmToUnit(paper.symbol);
  const edgeX = markerEdgeX(marker);
  const apex = edgeX !== null
    ? (() => {
        const edge = mapPoint(edgeX, apexAt.y);
        return { x: edge.x + away * sym, y: edge.y };
      })()
    : mapPoint(apexAt.x, apexAt.y);
  const half = sym / 2;
  const top = apex.y + up * sym * 0.866;
  const left = { x: apex.x - half, y: top };
  const right = { x: apex.x + half, y: top };
  const start = { x: apex.x + away * half, y: apex.y };
  return {
    line: [start, mapPoint(marker.line.end.x, marker.line.end.y)],
    symbol: [[left, right], [right, apex], [apex, left]],
    at: { x: start.x + away * half, y: apex.y },
    fontSize: mmToUnit(paper.text),
  };
}

/** The storey level markers of a section, empty when it has none. */
export function createLevelMarkerLayer(
  markers: readonly LevelMarker[],
  transform: Transform2D,
  options: { inkscape?: boolean } = {},
): string {
  if (markers.length === 0) return '';
  const weight = getLineStyle('projection').weight;
  // The label sits on the side of the symbol away from the drawing; a sheet
  // that mirrors X puts that side on the other hand.
  const away: -1 | 1 = transform.flipX ? 1 : -1;
  const up: -1 | 1 = transform.flipY ? -1 : 1;
  const anchor = transform.flipX ? 'start' : 'end';
  const mapPoint = (x: number, y: number) => transformPoint({ x, y }, transform);
  const layerAttrs = options.inkscape === false
    ? 'id="level-markers" fill="none"'
    : 'id="level-markers" inkscape:label="Levels" inkscape:groupmode="layer" fill="none"';
  let svg = `  <g ${layerAttrs}>\n`;
  for (const marker of markers) {
    const { line: [a, b], symbol, at, fontSize } = placeLevelMarkerOnSheet(
      marker,
      mapPoint,
      (mm) => mm,
      away,
      up,
      transform.scale,
    );
    svg += `    <g data-level="${escapeXml(marker.name)}" stroke="#000000" stroke-width="${weight}" stroke-linecap="round">\n`;
    svg += `      <line x1="${svgNum(a.x)}" y1="${svgNum(a.y)}" x2="${svgNum(b.x)}" y2="${svgNum(b.y)}"/>\n`;
    for (const [s, e] of symbol) {
      svg += `      <line x1="${svgNum(s.x)}" y1="${svgNum(s.y)}" x2="${svgNum(e.x)}" y2="${svgNum(e.y)}"/>\n`;
    }
    svg += `      <text x="${svgNum(at.x)}" y="${svgNum(at.y)}" font-family="Arial, sans-serif" font-size="${svgNum(fontSize)}" fill="#000000" stroke="none" text-anchor="${anchor}" dominant-baseline="middle">${escapeXml(marker.text.value)}</text>\n`;
    svg += '    </g>\n';
  }
  return svg + '  </g>\n';
}
