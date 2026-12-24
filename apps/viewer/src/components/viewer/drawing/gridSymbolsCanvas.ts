/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { GRID_DASH_PATTERN, GRID_TAG_FONT_SCALE, getLineStyle, gridSymbolPath, type GridSymbol } from '@ifc-lite/drawing-2d';

/** Smallest tag font worth painting, in CSS pixels. */
const MIN_TAG_PX = 4;

/** The grid pen, as the SVG and DXF exports draw it. */
const GRID_PEN_MM = getLineStyle('projection').weight;

/**
 * Paints the design grid (#12776) in screen space: chain-dotted axis, a circle per
 * bubble and the tag centred in it. `toScreen` maps drawing space to canvas pixels;
 * a bubble's radius follows from the distance it maps one drawing metre to. `penPx` is
 * the view's own mm-to-pixel rule for its drawing lines, so the grid weighs like them.
 */
export function drawGridSymbols(
  ctx: CanvasRenderingContext2D,
  symbols: readonly GridSymbol[] | undefined,
  toScreen: (x: number, y: number) => { x: number; y: number },
  ink: string,
  penPx: (mm: number) => number,
): void {
  if (!symbols?.length) return;
  const lineWidthPx = penPx(GRID_PEN_MM);
  const origin = toScreen(0, 0);
  const unit = toScreen(1, 0);
  const pxPerMetre = Math.hypot(unit.x - origin.x, unit.y - origin.y);
  if (!(pxPerMetre > 0)) return;
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = lineWidthPx;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const dash = GRID_DASH_PATTERN.map((n) => n * lineWidthPx);
  for (const symbol of symbols) {
    const { bubbles, tag, tagHeight } = symbol;
    const path = gridSymbolPath(symbol).map((p) => toScreen(p.x, p.y));
    if (!path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) continue;
    ctx.setLineDash(dash);
    ctx.beginPath();
    path.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();
    ctx.setLineDash([]);
    for (const bubble of bubbles) {
      const c = toScreen(bubble.center.x, bubble.center.y);
      ctx.beginPath();
      ctx.arc(c.x, c.y, bubble.radius * pxPerMetre, 0, Math.PI * 2);
      ctx.stroke();
      // The tag stays inside its bubble: too short to read, it is left out; too wide (a long
      // tag, wide glyphs), canvas condenses it to the ring's inner chord at the text's top and bottom.
      const fontPx = tagHeight * pxPerMetre * GRID_TAG_FONT_SCALE;
      if (!tag || fontPx < MIN_TAG_PX) continue;
      const inner = Math.max(0, bubble.radius * pxPerMetre - lineWidthPx / 2);
      const chord = 2 * Math.sqrt(Math.max(0, inner * inner - (fontPx / 2) ** 2));
      if (chord < MIN_TAG_PX) continue;
      ctx.font = `${fontPx}px sans-serif`;
      ctx.fillText(tag, c.x, c.y, chord);
    }
  }
  ctx.restore();
}
