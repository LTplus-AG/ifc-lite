/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PlanSymbol } from '@ifc-lite/drawing-2d';

export interface PlanSymbolStrokeStyle {
  color: string;
  lineWidth: number;
}

/** Door swings and window frames of a plan, batched by stroke colour and width, in the space `map` returns. */
export function drawPlanSymbols2D(
  ctx: CanvasRenderingContext2D,
  symbols: readonly PlanSymbol[] | undefined,
  map: (x: number, y: number) => { x: number; y: number },
  lineWidth: number,
  color: string | ((symbol: PlanSymbol) => string | PlanSymbolStrokeStyle),
): void {
  if (!symbols?.length) return;
  ctx.setLineDash([]);
  const batches = new Map<string, { stroke: string; width: number; group: PlanSymbol[] }>();
  for (const symbol of symbols) {
    const resolved = typeof color === 'function' ? color(symbol) : color;
    const stroke = typeof resolved === 'string' ? resolved : resolved.color;
    const width = typeof resolved === 'string' ? lineWidth : resolved.lineWidth;
    if (!(width > 0)) continue;
    const key = `${stroke}\0${width}`;
    const bucket = batches.get(key);
    if (bucket) bucket.group.push(symbol);
    else batches.set(key, { stroke, width, group: [symbol] });
  }
  for (const { stroke, width, group } of batches.values()) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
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
