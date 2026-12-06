/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PlanSymbol } from '@ifc-lite/drawing-2d';

/** Door swings and window frames of a plan, batched by stroke colour, in the space `map` returns. */
export function drawPlanSymbols2D(
  ctx: CanvasRenderingContext2D,
  symbols: readonly PlanSymbol[] | undefined,
  map: (x: number, y: number) => { x: number; y: number },
  lineWidth: number,
  color: string | ((symbol: PlanSymbol) => string),
): void {
  if (!symbols?.length) return;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash([]);
  const byColor = new Map<string, PlanSymbol[]>();
  for (const symbol of symbols) {
    const stroke = typeof color === 'function' ? color(symbol) : color;
    const bucket = byColor.get(stroke);
    if (bucket) bucket.push(symbol);
    else byColor.set(stroke, [symbol]);
  }
  for (const [stroke, group] of byColor) {
    ctx.strokeStyle = stroke;
    ctx.beginPath();
    for (const { lines } of group) {
      for (const { start, end } of lines) {
        if (!(isFinite(start.x) && isFinite(start.y) && isFinite(end.x) && isFinite(end.y))) continue;
        const a = map(start.x, start.y);
        const b = map(end.x, end.y);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
    }
    ctx.stroke();
  }
}
