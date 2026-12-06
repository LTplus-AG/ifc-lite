/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { annotationFillStyle } from '@/lib/drawing/annotation-fills';
import type { AnnotationFill2D } from '@/lib/overlay-parse/symbolic-shapes';

/** Most hatch lines one region may draw; a denser hatch is shown as a tint instead of a stall. */
const MAX_HATCH_LINES = 2000;

/**
 * Paint the authored fill areas in screen pixels, under the annotation lines.
 * Each region takes its look from `annotationFillStyle`, the rule the SVG and
 * DXF exports follow: a solid colour, hatch lines clipped to the region, or
 * (no style) the outline alone. The even-odd rule keeps the holes open.
 */
export function paintAnnotationFills(
  ctx: CanvasRenderingContext2D,
  fills: readonly AnnotationFill2D[],
  modelToScreen: (x: number, y: number) => { x: number; y: number },
  outlinePx: number,
): void {
  for (const fill of fills) {
    const pts = fill.points;
    if (pts.length < 6) continue;
    const style = annotationFillStyle(fill);
    const starts = [0, ...Array.from(fill.holesOffsets), pts.length / 2];
    ctx.beginPath();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let ri = 0; ri < starts.length - 1; ri++) {
      const start = starts[ri], end = starts[ri + 1];
      if (end - start < 3) continue;
      for (let i = start; i < end; i++) {
        const p = modelToScreen(pts[i * 2], pts[i * 2 + 1]);
        if (i === start) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      }
      ctx.closePath();
    }
    if (style.kind === 'none') {
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = outlinePx;
      ctx.setLineDash([]);
      ctx.stroke();
    } else if (style.kind === 'solid') {
      ctx.fillStyle = style.color;
      ctx.globalAlpha = style.opacity ?? 1;
      ctx.fill('evenodd');
      ctx.globalAlpha = 1;
    } else {
      const a = (style.angle * Math.PI) / 180;
      const o = modelToScreen(pts[0], pts[1]);
      const tip = modelToScreen(pts[0] + Math.cos(a), pts[1] + Math.sin(a));
      const step = modelToScreen(pts[0] - Math.sin(a) * style.spacing, pts[1] + Math.cos(a) * style.spacing);
      const unit = Math.hypot(tip.x - o.x, tip.y - o.y);
      const pitch = Math.hypot(step.x - o.x, step.y - o.y);
      const diag = Math.hypot(maxX - minX, maxY - minY);
      ctx.save();
      if (style.background) {
        // The colour IFC puts behind the lines, under the (clipped) hatch.
        ctx.fillStyle = style.background.color;
        ctx.globalAlpha = style.background.opacity ?? 1;
        ctx.fill('evenodd');
        ctx.globalAlpha = 1;
      }
      if (!(unit > 0) || !(pitch >= 2) || diag / pitch > MAX_HATCH_LINES) {
        ctx.fillStyle = style.color; // too fine to resolve: a tint of the hatch colour
        ctx.globalAlpha = 0.35;
        ctx.fill('evenodd');
      } else {
        ctx.clip('evenodd');
        const ux = (tip.x - o.x) / unit, uy = (tip.y - o.y) / unit;
        const nx = -uy, ny = ux;
        const t0 = o.x * nx + o.y * ny;
        const corners = [[minX, minY], [minX, maxY], [maxX, minY], [maxX, maxY]].map(([x, y]) => x * nx + y * ny);
        const first = Math.ceil((Math.min(...corners) - t0) / pitch), last = Math.floor((Math.max(...corners) - t0) / pitch);
        // Each line is centred on the region along the hatch direction, so it
        // reaches the region wherever the view is panned.
        const along = ((minX + maxX) / 2) * ux + ((minY + maxY) / 2) * uy;
        ctx.strokeStyle = style.color;
        ctx.lineWidth = Math.max(0.5, style.lineWidth ? style.lineWidth * unit : pitch * 0.06);
        ctx.beginPath();
        for (let k = first; k <= last; k++) {
          const t = t0 + k * pitch;
          const cx = t * nx + along * ux, cy = t * ny + along * uy;
          ctx.moveTo(cx - ux * diag * 2, cy - uy * diag * 2);
          ctx.lineTo(cx + ux * diag * 2, cy + uy * diag * 2);
        }
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}
