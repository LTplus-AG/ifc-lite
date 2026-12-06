/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { dxfTextLineOffset } from '@/lib/drawing/dxf-text-layout';
import type { DxfUnderlayRenderData } from '@/hooks/useDxfUnderlay';
import type { AnnotationText2D } from '@/hooks/useSymbolicAnnotations';

function dxfValignToBaseline(valign: 'baseline' | 'bottom' | 'middle' | 'top'): CanvasTextBaseline {
  switch (valign) {
    case 'bottom': return 'bottom';
    case 'middle': return 'middle';
    case 'top': return 'top';
    default: return 'alphabetic';
  }
}

/**
 * Render imported DXF underlays beneath the generated drawing, in screen
 * pixels. Geometry arrives pre-mapped to drawing space (render-frame
 * shift, flipped-section mirror, and user placement already applied by
 * useDxfUnderlaysForDrawing — plan sections only), so the caller supplies
 * the plain drawing→screen transform. Text is drawn in screen space (like
 * the IFC annotation overlay) so canvas scaling never mirrors glyphs.
 */
export function drawDxfUnderlaysScreenSpace(
  ctx: CanvasRenderingContext2D,
  underlays: readonly DxfUnderlayRenderData[] | undefined,
  modelToScreen: (x: number, y: number) => { x: number; y: number },
  mmLineToScreen: (mmWeight: number) => number,
  worldHeightToScreenPx: (worldHeight: number) => number,
): void {
  if (!underlays || underlays.length === 0) return;

  for (const data of underlays) {
    if (data.opacity <= 0) continue;
    ctx.save();
    ctx.globalAlpha = data.opacity;

    // Fills first so linework composites on top.
    for (const fill of data.fills) {
      ctx.fillStyle = fill.color;
      ctx.globalAlpha = data.opacity * (fill.pattern ? 0.25 : 1);
      ctx.beginPath();
      for (const ring of fill.loops) {
        if (ring.length < 3) continue;
        const first = modelToScreen(ring[0].x, ring[0].y);
        ctx.moveTo(first.x, first.y);
        for (let i = 1; i < ring.length; i++) {
          const p = modelToScreen(ring[i].x, ring[i].y);
          ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();
      }
      ctx.fill('evenodd');
      ctx.globalAlpha = data.opacity;
    }

    for (const line of data.lines) {
      if (line.points.length < 2) continue;
      ctx.strokeStyle = line.color;
      ctx.lineWidth = mmLineToScreen(line.widthMm ?? 0.18);
      ctx.setLineDash(line.dashed ? [5, 4] : []);
      ctx.beginPath();
      const first = modelToScreen(line.points[0].x, line.points[0].y);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < line.points.length; i++) {
        const p = modelToScreen(line.points[i].x, line.points[i].y);
        ctx.lineTo(p.x, p.y);
      }
      if (line.closed) ctx.closePath();
      ctx.stroke();
    }
    ctx.setLineDash([]);

    for (const text of data.texts) {
      const fontPx = worldHeightToScreenPx(text.height);
      // Aligned text can grow past its estimated height once measured, so it is
      // decluttered by its fitted size further down instead.
      const fitsUniformly = text.fitUniform && text.fitWidth !== undefined && text.fitWidth > 0 && !text.text.includes('\n');
      if (fontPx < 4 && !fitsUniformly) continue; // declutter when zoomed far out
      const anchor = modelToScreen(text.x, text.y);
      const tip = modelToScreen(text.x + text.dirX, text.y + text.dirY);
      const sx = tip.x - anchor.x;
      const sy = tip.y - anchor.y;
      const angle = Math.abs(sx) + Math.abs(sy) > 1e-6 ? Math.atan2(sy, sx) : 0;

      ctx.save();
      ctx.fillStyle = text.color;
      ctx.font = `${fontPx}px system-ui, sans-serif`;
      ctx.textAlign = text.align;
      ctx.textBaseline = dxfValignToBaseline(text.valign);
      ctx.translate(anchor.x, anchor.y);
      ctx.rotate(angle);
      const lines = text.text.split('\n');
      const fitPx = text.fitWidth !== undefined && Number.isFinite(text.fitWidth) && text.fitWidth > 0 && lines.length === 1
        ? worldHeightToScreenPx(text.fitWidth) : 0;
      for (let i = 0; i < lines.length; i++) {
        // Exact span: stretch by the measured width; otherwise the width estimate.
        let stretch = text.widthScale && text.widthScale > 0 ? text.widthScale : 1;
        if (fitPx) {
          const measured = ctx.measureText(lines[i]).width;
          if (Number.isFinite(measured) && measured > 0) stretch = fitPx / measured;
        }
        if (fitPx && text.fitUniform && fontPx * stretch < 4) continue; // fitted size still too small
        ctx.save();
        // Aligned text scales height with width (uniform); fit/width-factor text stretches width only.
        if (stretch !== 1) ctx.scale(stretch, fitPx && text.fitUniform ? stretch : 1);
        ctx.fillText(lines[i], 0, dxfTextLineOffset(i, lines.length, text.valign, fontPx, text.lineSpacingFactor));
        ctx.restore();
      }
      ctx.restore();
    }

    ctx.restore();
  }
}

/** Straight-alpha [0..1] tuple to CSS `rgba(...)`. */
function rgbaToCss(c: readonly [number, number, number, number]): string {
  const r = Math.round(Math.max(0, Math.min(1, c[0])) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c[1])) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c[2])) * 255);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, c[3]))})`;
}

/**
 * Map IFC `BoxAlignment` to canvas2d `textAlign` + `textBaseline`. Mirrors
 * the renderer's `parseBoxAlignment` semantics so the 2D overlay anchors
 * text the same way the 3D pipeline does. Unknown / empty strings default
 * to bottom-left (IFC4 IfcTextLiteralWithExtent default).
 */
function alignmentToCanvas(s: string): { align: CanvasTextAlign; baseline: CanvasTextBaseline } {
  const norm = (s ?? '').toLowerCase().trim();
  let align: CanvasTextAlign = 'left';
  let baseline: CanvasTextBaseline = 'alphabetic';
  if (norm.includes('right')) align = 'right';
  else if (norm.includes('center')) align = 'center';
  if (norm.includes('top')) baseline = 'top';
  else if (norm.includes('middle') || (norm.includes('center') && !norm.includes('center-'))) baseline = 'middle';
  return { align, baseline };
}

/**
 * Paint IFC annotation text in screen pixels. The baseline direction is
 * recovered in screen space (`modelToScreen` may flip an axis, and mapping the
 * baseline through it keeps the glyphs from being mirrored).
 *
 * The lines of a multi-line literal carry `lineYOffset` = -index * spacing,
 * negative for "down" in the 3D world-Y it was written for. The canvas frame
 * is Y-down, so the screen offset is the NEGATED value, along the text's own
 * down (the `rotate` below turns it with the baseline, which also holds on a
 * flipped cut).
 */
export function drawAnnotationTexts(
  ctx: CanvasRenderingContext2D,
  texts: readonly AnnotationText2D[] | undefined,
  modelToScreen: (x: number, y: number) => { x: number; y: number },
  worldHeightToScreenPx: (worldHeight: number) => number,
): void {
  if (!texts || texts.length === 0) return;
  for (const t of texts) {
    if (!t.content) continue;
    const anchor = modelToScreen(t.x, t.y);
    const baselineEnd = modelToScreen(t.x + t.dirX, t.y + t.dirY);
    const sx = baselineEnd.x - anchor.x;
    const sy = baselineEnd.y - anchor.y;
    const angle = Math.abs(sx) + Math.abs(sy) > 1e-6 ? Math.atan2(sy, sx) : 0;

    const fontPx = t.targetPx && t.targetPx > 0 ? t.targetPx : worldHeightToScreenPx(t.height);
    const { align, baseline } = alignmentToCanvas(t.alignment);
    const lineOffsetPx = -(t.lineYOffset ?? 0) * (fontPx / Math.max(1e-6, t.height));

    ctx.save();
    ctx.fillStyle = t.color ? rgbaToCss(t.color) : '#000000';
    ctx.font = `${fontPx}px system-ui, sans-serif`;
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    ctx.translate(anchor.x, anchor.y);
    ctx.rotate(angle);
    ctx.fillText(t.content, 0, lineOffsetPx);
    ctx.restore();
  }
}
