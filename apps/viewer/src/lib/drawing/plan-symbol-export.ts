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
import { pdfColor, type PdfColor } from '@/lib/export/pdf-color';
import { pdfLineStyleFor } from '@/lib/export/pdf-line-style';
import { svgStrokeWidth } from '@/hooks/svgExportViewport';
import { isPagePoint } from '@/lib/export/section-pdf-cut-polygons';
import { overrideLineWeight } from './override-line-weight';
import type { CutPolygonStyleContext } from '@/components/viewer/drawing/cut-polygon-style';

type MapPoint = (x: number, y: number) => { x: number; y: number };

export interface PlanSymbolExportStyle {
  strokeColor: string;
  lineWeight: number;
}

type PlanSymbolStyleResolver = (symbol: PlanSymbol) => string | PlanSymbolExportStyle;

const DEFAULT_STROKE = '#000000';
const DEFAULT_LINE_WEIGHT = 0.25;
const finite = (p: { x: number; y: number }) => Number.isFinite(p.x) && Number.isFinite(p.y);
const roundOpacity = (value: number) => Math.round(Math.min(1, value) * 100) / 100;

/** Per-symbol stroke from the graphic overrides, or undefined (default stroke) when they are off. */
export const planSymbolStyleFor = (styleContext: CutPolygonStyleContext) =>
  styleContext.overridesEnabled
    ? (symbol: { entityId: number; ifcType: string }): PlanSymbolExportStyle => {
        const { style } = styleContext.overrideEngine.applyOverrides(
          { expressId: symbol.entityId, ifcType: symbol.ifcType, properties: styleContext.getElementProperties(symbol.entityId) },
          { strokeColor: DEFAULT_STROKE, lineWeight: DEFAULT_LINE_WEIGHT },
        );
        return { strokeColor: style.strokeColor, lineWeight: style.lineWeight };
      }
    : undefined;

function resolveExportStyle(resolved: string | PlanSymbolExportStyle | undefined, defaultWeight: number): PlanSymbolExportStyle {
  if (typeof resolved === 'object' && resolved !== null) {
    return { strokeColor: resolved.strokeColor || DEFAULT_STROKE, lineWeight: overrideLineWeight(resolved.lineWeight, defaultWeight) };
  }
  return { strokeColor: resolved || DEFAULT_STROKE, lineWeight: defaultWeight };
}

/** Snapshot each symbol's resolved style synchronously before an async export awaits. */
export function snapshotPlanSymbolStyles(
  drawing: Drawing2D,
  styleFor?: PlanSymbolStyleResolver,
): ((symbol: PlanSymbol) => PlanSymbolExportStyle) | undefined {
  if (!styleFor || !drawing.planSymbols?.length) return undefined;
  const resolved = new Map(
    drawing.planSymbols.map((symbol) => [symbol, resolveExportStyle(styleFor(symbol), DEFAULT_LINE_WEIGHT)]),
  );
  return (symbol) => resolved.get(symbol) ?? { strokeColor: DEFAULT_STROKE, lineWeight: DEFAULT_LINE_WEIGHT };
}

/** One `<g>` of symbol lines in the frame `map` gives, stroked at `strokeWidth` in that frame; '' when there are none. */
export function planSymbolsSvg(
  drawing: Drawing2D,
  map: MapPoint,
  strokeWidth: number,
  styleFor?: PlanSymbolStyleResolver,
): string {
  if (!drawing.planSymbols?.length) return '';
  let svg = `  <g id="plan-symbols" fill="none" stroke="${DEFAULT_STROKE}" stroke-width="${svgStrokeWidth(strokeWidth)}" stroke-linecap="round">\n`;
  for (const symbol of drawing.planSymbols) {
    const { strokeColor, lineWeight } = resolveExportStyle(styleFor?.(symbol), DEFAULT_LINE_WEIGHT);
    if (!(lineWeight > 0)) continue;
    const strokeAttr = strokeColor !== DEFAULT_STROKE ? ` stroke="${escapeXml(strokeColor)}"` : '';
    const widthAttr = lineWeight !== DEFAULT_LINE_WEIGHT
      ? ` stroke-width="${svgStrokeWidth(strokeWidth * (lineWeight / DEFAULT_LINE_WEIGHT))}"`
      : '';
    for (const { start, end } of symbol.lines) {
      const a = map(start.x, start.y);
      const b = map(end.x, end.y);
      if (!finite(a) || !finite(b)) continue;
      svg += `    <line${entityIdAttr(symbol.entityId)} data-symbol="${symbol.kind}"${strokeAttr}${widthAttr} x1="${svgNum(a.x, 4)}" y1="${svgNum(a.y, 4)}" x2="${svgNum(b.x, 4)}" y2="${svgNum(b.y, 4)}"/>\n`;
    }
  }
  return svg + '  </g>\n';
}

/** The symbol lines on a PDF page, styled as visible projection lines (honouring normalized override colours and line weights). */
export function drawPlanSymbolsPdf(
  doc: jsPDF,
  drawing: Drawing2D,
  map: MapPoint,
  styleFor?: PlanSymbolStyleResolver,
): void {
  if (!drawing.planSymbols?.length) return;
  doc.saveGraphicsState();
  try {
    const { lineWidthMm, dash } = pdfLineStyleFor('projection', 'visible');
    doc.setLineDashPattern(dash, 0);
    const colors = new Map<string, PdfColor | null>();
    for (const symbol of drawing.planSymbols) {
      const { strokeColor: raw, lineWeight } = resolveExportStyle(styleFor?.(symbol), lineWidthMm);
      if (!(lineWeight > 0)) continue;
      const key = raw.trim().toLowerCase();
      let parsed = colors.get(key);
      if (parsed === undefined) {
        parsed = pdfColor(raw);
        colors.set(key, parsed);
        if (!parsed) console.warn(`[section PDF] colour ${JSON.stringify(raw)} is not usable in a PDF; affected plan symbols use their fallback colour`);
      }
      const opacity = roundOpacity(parsed?.alpha ?? 1);
      if (!(opacity > 0)) continue;
      doc.setLineWidth(lineWeight);
      doc.setDrawColor(parsed?.color ?? DEFAULT_STROKE);
      doc.setGState(doc.GState({ 'stroke-opacity': opacity }));
      for (const { start, end } of symbol.lines) {
        const a = map(start.x, start.y);
        const b = map(end.x, end.y);
        if (isPagePoint(a) && isPagePoint(b)) doc.line(a.x, a.y, b.x, b.y);
      }
    }
  } finally {
    doc.restoreGraphicsState();
  }
}
