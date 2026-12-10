/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The authored `IfcAnnotation` text of the drawn storey as `Drawing2D`
 * text, so the SVG and DXF exports write what the canvas overlay draws.
 *
 * The input is the very array the canvas paints (`useSymbolicAnnotationsForDrawing`):
 * the same storey slab, the same X mirror of a flipped cut, the same gates. The
 * exports take it through here rather than re-deriving it, so a label cannot be
 * on the screen and not in the file, or the other way round.
 */

import type { AnnotationText, Drawing2D, Point2D } from '@ifc-lite/drawing-2d';
import type { AnnotationText2D } from '@/lib/overlay-parse/symbolic-shapes';
import { drawingCoveringPoints } from './annotation-bounds';

const hex = (v: number): string => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
const cssColor = (c: readonly [number, number, number, number] | undefined): string | undefined => {
  if (!c || !(c[3] > 0) || !c.every(Number.isFinite)) return undefined;
  return `#${hex(c[0])}${hex(c[1])}${hex(c[2])}`;
};

/**
 * An IFC `BoxAlignment` ("bottom-left", "top-middle", "center", ...) as the
 * text-box anchor. The IFC string is vertical first, horizontal second; a
 * lone word names one axis, or both for "center"/"middle". An axis the string
 * does not name keeps the literal's default: left, on the baseline.
 */
export function boxAlignment(raw: string | undefined): Pick<AnnotationText, 'hAlign' | 'vAlign'> {
  const words = (raw ?? '').toLowerCase().split(/[-_\s]+/).filter(Boolean);
  let hAlign: AnnotationText['hAlign'] = 'left';
  let vAlign: AnnotationText['vAlign'] = 'baseline';
  const horizontal = (w: string) => (w === 'left' || w === 'right' ? w : w === 'center' || w === 'middle' ? 'center' : undefined);
  const vertical = (w: string) => (w === 'top' || w === 'bottom' ? w : w === 'center' || w === 'middle' ? 'middle' : undefined);
  if (words.length === 1) {
    const [w] = words;
    if (w === 'center' || w === 'middle') { hAlign = 'center'; vAlign = 'middle'; }
    else if (w === 'top' || w === 'bottom') vAlign = w;
    else hAlign = horizontal(w) ?? hAlign;
  } else if (words.length >= 2) {
    vAlign = vertical(words[0]) ?? vAlign;
    hAlign = horizontal(words[1]) ?? hAlign;
  }
  return { hAlign, vAlign };
}

/**
 * Overlay texts to drawing texts. The overlay stacks the lines of a multi-line
 * literal with a non-positive `lineYOffset` (down the page); in the plan's
 * drawing frame (Y down the sheet) the page-down side of a baseline `d` is
 * `(-d.y, d.x)`, so each line moves that far along it.
 */
export function annotationTextsToDrawing(texts: readonly AnnotationText2D[]): AnnotationText[] {
  const out: AnnotationText[] = [];
  for (const t of texts) {
    if (!t.content || !(t.height > 0) || !Number.isFinite(t.x) || !Number.isFinite(t.y)) continue;
    const len = Math.hypot(t.dirX, t.dirY);
    const dir = len > 1e-9 ? { x: t.dirX / len, y: t.dirY / len } : { x: 1, y: 0 };
    const down = -(t.lineYOffset ?? 0);
    const color = cssColor(t.color);
    out.push({
      at: { x: t.x - dir.y * down, y: t.y + dir.x * down },
      value: t.content,
      height: t.height,
      direction: dir,
      ...boxAlignment(t.alignment),
      ...(color ? { color } : {}),
      entityId: t.ownerId,
    });
  }
  return out;
}

/** `drawing` carrying `texts`; the same object when there is nothing to add. */
export function withAnnotationTexts(drawing: Drawing2D | null, texts: readonly AnnotationText2D[]): Drawing2D | null {
  if (!drawing || texts.length === 0) return drawing;
  const annotationTexts = annotationTextsToDrawing(texts);
  if (annotationTexts.length === 0) return drawing;
  // The exports' viewport comes from `bounds`: cover the labels too. The box is
  // a generous envelope (one em per character along the baseline in both
  // directions, one height across) because the glyph width is not known here.
  const corners: Point2D[] = [];
  for (const t of annotationTexts) {
    const w = t.height * t.value.length;
    for (const along of [-w, w]) for (const across of [-t.height, t.height]) {
      corners.push({ x: t.at.x + t.direction.x * along - t.direction.y * across, y: t.at.y + t.direction.y * along + t.direction.x * across });
    }
  }
  return { ...drawingCoveringPoints(drawing, corners), annotationTexts };
}
