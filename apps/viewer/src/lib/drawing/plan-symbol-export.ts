/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Door swings and window frames in the drawing panel's own SVG, sheet SVG and
 * PDF writers (#12672). Each writer draws the bodies through
 * `withoutSymbolizedBodies` and these lines in their place.
 */

import { entityIdAttr, escapeXml, svgNum, type Drawing2D, type PlanSymbol } from '@ifc-lite/drawing-2d';
import type { jsPDF } from 'jspdf';
import { pdfLineStyleFor } from '@/lib/export/pdf-line-style';
import { isPagePoint } from '@/lib/export/section-pdf-cut-polygons';

type MapPoint = (x: number, y: number) => { x: number; y: number };

const finite = (p: { x: number; y: number }) => Number.isFinite(p.x) && Number.isFinite(p.y);

/** One `<g>` of symbol lines in the frame `map` gives, stroked at `strokeWidth` in that frame; '' when there are none. */
export function planSymbolsSvg(
  drawing: Drawing2D,
  map: MapPoint,
  strokeWidth: number,
  colorFor?: (symbol: PlanSymbol) => string,
): string {
  if (!drawing.planSymbols?.length) return '';
  let svg = `  <g id="plan-symbols" fill="none" stroke="#000000" stroke-width="${svgNum(strokeWidth, 4)}" stroke-linecap="round">\n`;
  for (const symbol of drawing.planSymbols) {
    const stroke = colorFor?.(symbol);
    const strokeAttr = stroke && stroke !== '#000000' ? ` stroke="${escapeXml(stroke)}"` : '';
    for (const { start, end } of symbol.lines) {
      const a = map(start.x, start.y);
      const b = map(end.x, end.y);
      if (!finite(a) || !finite(b)) continue;
      svg += `    <line${entityIdAttr(symbol.entityId)} data-symbol="${symbol.kind}"${strokeAttr} x1="${svgNum(a.x, 4)}" y1="${svgNum(a.y, 4)}" x2="${svgNum(b.x, 4)}" y2="${svgNum(b.y, 4)}"/>\n`;
    }
  }
  return svg + '  </g>\n';
}

/** The symbol lines on a PDF page, styled as visible projection lines (honouring stroke overrides when provided). */
export function drawPlanSymbolsPdf(
  doc: jsPDF,
  drawing: Drawing2D,
  map: MapPoint,
  colorFor?: (symbol: PlanSymbol) => string,
): void {
  if (!drawing.planSymbols?.length) return;
  const { lineWidthMm, dash } = pdfLineStyleFor('projection', 'visible');
  doc.setLineWidth(lineWidthMm);
  doc.setLineDashPattern(dash, 0);
  for (const symbol of drawing.planSymbols) {
    doc.setDrawColor(colorFor?.(symbol) || '#000000');
    for (const { start, end } of symbol.lines) {
      const a = map(start.x, start.y);
      const b = map(end.x, end.y);
      if (isPagePoint(a) && isPagePoint(b)) doc.line(a.x, a.y, b.x, b.y);
    }
  }
  doc.setDrawColor('#000000');
  doc.setLineDashPattern([], 0);
}
