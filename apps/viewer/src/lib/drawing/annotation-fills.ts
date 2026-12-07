/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The authored `IfcAnnotationFillArea` regions of the drawn storey as
 * `Drawing2D` fills, and the one rule that says how each is painted.
 *
 * The input is the very array the canvas paints (`useSymbolicAnnotationsForDrawing`),
 * so the SVG and DXF exports cannot differ from the screen in what is there.
 * The canvas takes its style from `annotationFillStyle` too.
 */

import type { AnnotationFill, AnnotationFillStyle, Drawing2D, Point2D } from '@ifc-lite/drawing-2d';
import type { AnnotationFill2D } from '@/lib/overlay-parse/symbolic-shapes';
import { drawingCoveringPoints } from './annotation-bounds';

const hex = (v: number): string => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');

/**
 * How a fill is painted: exactly what the extraction says the IFC authored.
 *
 * - `hatch`: parallel lines in the fill's colour, over the background colour
 *   when the style has one. The wire angle is radians from +X towards +Y of the
 *   plan frame the ring is in; the drawing style takes degrees in the same frame.
 * - `solid`: the authored flat colour, deliberate pure black included.
 * - `none`: no usable `IfcFillAreaStyle`, so the outline only; an unstyled
 *   area must not blot out the storey. (The colour it carries is a default.)
 */
export function annotationFillStyle(
  fill: Pick<AnnotationFill2D, 'color' | 'hatching' | 'styleKind'>,
): AnnotationFillStyle {
  const [r, g, b, a] = fill.color;
  const color = `#${hex(r)}${hex(g)}${hex(b)}`;
  const h = fill.hatching;
  if (fill.styleKind === 'hatch' && h && h.spacing > 0 && Number.isFinite(h.spacing) && Number.isFinite(h.angle)) {
    const [br, bg, bb, ba] = h.background ?? [0, 0, 0, 0];
    return {
      kind: 'hatch',
      color,
      angle: (h.angle * 180) / Math.PI,
      spacing: h.spacing,
      lineWidth: h.lineWidth > 0 ? h.lineWidth : undefined,
      ...(h.background && ba > 0
        ? { background: ba < 1 ? { color: `#${hex(br)}${hex(bg)}${hex(bb)}`, opacity: ba } : { color: `#${hex(br)}${hex(bg)}${hex(bb)}` } }
        : {}),
    };
  }
  if (fill.styleKind !== 'solid' || !(a > 0)) return { kind: 'none' };
  return a < 1 ? { kind: 'solid', color, opacity: a } : { kind: 'solid', color };
}

/** Overlay fills to drawing fills: the flat ring buffer becomes an outer boundary plus holes. */
export function annotationFillsToDrawing(fills: readonly AnnotationFill2D[]): AnnotationFill[] {
  const out: AnnotationFill[] = [];
  for (const f of fills) {
    const count = f.points.length / 2;
    const starts = [0, ...Array.from(f.holesOffsets)];
    const rings: Point2D[][] = [];
    for (let i = 0; i < starts.length; i++) {
      const end = i + 1 < starts.length ? starts[i + 1] : count;
      const ring: Point2D[] = [];
      for (let v = starts[i]; v < end; v++) ring.push({ x: f.points[v * 2], y: f.points[v * 2 + 1] });
      if (ring.length >= 3 && ring.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) rings.push(ring);
      else if (i === 0) break; // no outer boundary, no region
    }
    if (rings.length === 0) continue;
    out.push({ polygon: { outer: rings[0], holes: rings.slice(1) }, style: annotationFillStyle(f), entityId: f.ownerId });
  }
  return out;
}

/** `drawing` carrying `fills`; the same object when there is nothing to add. */
export function withAnnotationFills(drawing: Drawing2D | null, fills: readonly AnnotationFill2D[]): Drawing2D | null {
  if (!drawing || fills.length === 0) return drawing;
  const annotationFills = annotationFillsToDrawing(fills);
  if (annotationFills.length === 0) return drawing;
  // The exports' viewport comes from `bounds`: cover the regions too.
  return { ...drawingCoveringPoints(drawing, annotationFills.flatMap((f) => f.polygon.outer)), annotationFills };
}
