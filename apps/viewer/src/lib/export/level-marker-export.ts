/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared storey level-marker export helpers for the viewer's SVG
 * (`generateExportSVG`, `generateSheetSVG`) and non-sheet vector PDF
 * (`createPdfArtifact`) writers.
 * Every consumer derives apex offset, symbol triangle, datum line and label
 * placement from `@ifc-lite/drawing-2d`'s `placeLevelMarkerOnSheet` so paper-mm
 * sizing stays identical across canvas sheet preview, sheet SVG, direct SVG and
 * vector PDF.
 */

import {
  createLevelMarkerLayer,
  escapeXml,
  estimateLevelLabelWidth,
  getLineStyle,
  placeLevelMarkerOnSheet,
  svgNum,
  type LevelMarker,
  type Point2D,
} from '@ifc-lite/drawing-2d';
import type { jsPDF } from 'jspdf';
import { StandardFontLedger, toStandardFontText } from '@/lib/document/standard-font-text';
import { pdfLineStyleFor } from './pdf-line-style';

const PT_PER_MM = 72 / 25.4;

/**
 * The sheet SVG's `level-markers` layer, placed through the sheet's
 * drawing-to-paper transform (paper mm).
 */
export function sheetLevelMarkersSvg(
  markers: readonly LevelMarker[] | undefined,
  sheet: { scale: number; offsetX: number; offsetY: number; flipX: boolean; flipY: boolean },
): string {
  return createLevelMarkerLayer(markers ?? [], { ...sheet, clamped: false }, { inkscape: false });
}

/**
 * Convert level-marker labels to printable standard-font PDF text ahead of
 * page sizing so layout and painting measure the exact same string. Any
 * character substitution goes to `warn`, the export's warning path.
 */
export function preparePdfLevelMarkers(
  markers: readonly LevelMarker[] | undefined,
  warn: (message: string) => void,
): readonly LevelMarker[] {
  if (!markers || markers.length === 0) return [];
  const ledger = new StandardFontLedger();
  const prepared = markers.map((marker) => {
    const printable = ledger.print(marker.text.value);
    return printable === marker.text.value
      ? marker
      : { ...marker, label: printable, text: { ...marker.text, value: printable } };
  });
  const notice = ledger.notice();
  if (notice) warn(ledger.replaced.size > 0 ? `${notice} Use SVG export to preserve original storey names.` : notice);
  return prepared;
}

function isFinitePoint(p: Point2D): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

/**
 * Grow drawing-space `bounds` (metres) to hold every level marker placed at
 * `effectiveScale` (1:N), so direct SVG `viewBox` and non-sheet PDF page sizing
 * never clip markers when exported at a different scale than the drawing was
 * generated for.
 */
export function boundsWithLevelMarkers<B extends { min: Point2D; max: Point2D }>(
  bounds: B,
  markers: readonly LevelMarker[] | undefined,
  effectiveScale: number,
): B {
  if (!markers || markers.length === 0 || !(effectiveScale > 0) || !Number.isFinite(effectiveScale)) {
    return bounds;
  }
  const mmToM = (mm: number) => (mm * effectiveScale) / 1000;
  let { x: minX, y: minY } = bounds.min;
  let { x: maxX, y: maxY } = bounds.max;
  const include = (p: Point2D) => {
    if (!isFinitePoint(p)) return;
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  };
  for (const marker of markers) {
    const placed = placeLevelMarkerOnSheet(marker, (x, y) => ({ x, y }), mmToM, -1, 1, 1);
    for (const [a, b] of [placed.line, ...placed.symbol]) {
      include(a);
      include(b);
    }
    if (isFinitePoint(placed.at) && Number.isFinite(placed.fontSize) && placed.fontSize > 0) {
      const textWidthM = estimateLevelLabelWidth(marker.text.value, placed.fontSize);
      const halfHeightM = placed.fontSize / 2;
      include({ x: placed.at.x - textWidthM, y: placed.at.y - halfHeightM });
      include({ x: placed.at.x, y: placed.at.y + halfHeightM });
    }
  }
  return { ...bounds, min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
}

/**
 * Emit `markers` as an SVG `<g id="level-markers">` layer in direct SVG user
 * units (flipped drawing metres), sizing `paperMm` symbols and text through
 * `mmToModel` so the rendered SVG keeps its stated physical mm dimensions.
 */
export function levelMarkersToSvg(
  markers: readonly LevelMarker[] | undefined,
  flipX: boolean,
  flipY: boolean,
  mmToModel: (mm: number) => number,
): string {
  if (!markers || markers.length === 0) return '';
  const map = (x: number, y: number): Point2D => ({ x: flipX ? -x : x, y: flipY ? -y : y });
  const away: -1 | 1 = flipX ? 1 : -1;
  const up: -1 | 1 = flipY ? -1 : 1;
  const anchor = flipX ? 'start' : 'end';
  const weight = mmToModel(getLineStyle('projection').weight);
  let svg = '  <g id="level-markers" fill="none">\n';
  for (const marker of markers) {
    const placed = placeLevelMarkerOnSheet(marker, map, mmToModel, away, up, 1);
    svg += `    <g data-level="${escapeXml(marker.name)}" stroke="#000000" stroke-width="${svgNum(weight, 4)}" stroke-linecap="round">\n`;
    for (const [a, b] of [placed.line, ...placed.symbol]) {
      if (!isFinitePoint(a) || !isFinitePoint(b)) continue;
      svg += `      <line x1="${svgNum(a.x, 4)}" y1="${svgNum(a.y, 4)}" x2="${svgNum(b.x, 4)}" y2="${svgNum(b.y, 4)}"/>\n`;
    }
    if (isFinitePoint(placed.at) && placed.fontSize > 0 && Number.isFinite(placed.fontSize)) {
      svg += `      <text x="${svgNum(placed.at.x, 4)}" y="${svgNum(placed.at.y, 4)}" font-family="Arial, sans-serif" font-size="${svgNum(placed.fontSize, 4)}" fill="#000000" stroke="none" text-anchor="${anchor}" dominant-baseline="middle">${escapeXml(marker.text.value)}</text>\n`;
    }
    svg += '    </g>\n';
  }
  return svg + '  </g>\n';
}

/**
 * Draw `markers` onto a jsPDF page in millimetres (`map` converts drawing
 * metres to page mm, Y down), keeping `paperMm` symbol and text sizes.
 */
export function drawLevelMarkersPdf(
  doc: jsPDF,
  markers: readonly LevelMarker[] | undefined,
  map: (x: number, y: number) => Point2D,
): void {
  if (!markers || markers.length === 0) return;
  const origin = map(0, 0);
  const unitX = map(1, 0);
  const unitY = map(0, 1);
  const mirrored = unitX.x < origin.x;
  const away: -1 | 1 = mirrored ? 1 : -1;
  const up: -1 | 1 = unitY.y < origin.y ? -1 : 1;
  const mmPerMetre = Math.hypot(unitX.x - origin.x, unitX.y - origin.y);

  doc.saveGraphicsState();
  doc.setDrawColor(0, 0, 0);
  doc.setTextColor(0, 0, 0);
  doc.setLineCap('round');
  doc.setLineDashPattern([], 0);
  doc.setLineWidth(pdfLineStyleFor('projection', 'visible').lineWidthMm);
  for (const marker of markers) {
    const placed = placeLevelMarkerOnSheet(marker, map, (mm) => mm, away, up, mmPerMetre);
    for (const [a, b] of [placed.line, ...placed.symbol]) {
      if (!isFinitePoint(a) || !isFinitePoint(b)) continue;
      doc.line(a.x, a.y, b.x, b.y);
    }
    if (isFinitePoint(placed.at) && placed.fontSize > 0 && Number.isFinite(placed.fontSize)) {
      doc.setFontSize(placed.fontSize * PT_PER_MM);
      const label = toStandardFontText(marker.text.value).text;
      doc.text(label, placed.at.x, placed.at.y, {
        align: mirrored ? 'left' : 'right',
        baseline: 'middle',
      });
    }
  }
  doc.restoreGraphicsState();
}
