/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { AnnotationText2D } from '@/hooks/useSymbolicAnnotations';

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
