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

const hex = (v: number): string => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');

/**
 * How a fill is painted.
 *
 * Hatching wins over colour: the style says lines and the colour is theirs.
 * Without hatching the colour is a solid. An opaque pure black is what the
 * extraction hands over when the fill has NO style at all (it cannot tell that
 * from a black one), and an area without a style must not blot out the
 * storey: it is drawn as its outline only. An explicit black solid is lost to
 * that, which is the cheaper error against a black slab over every unstyled
 * Bonsai fill area.
 */
export function annotationFillStyle(fill: Pick<AnnotationFill2D, 'color' | 'hatching'>): AnnotationFillStyle {
  const [r, g, b, a] = fill.color;
  const color = `#${hex(r)}${hex(g)}${hex(b)}`;
  const h = fill.hatching;
  if (h && h.spacing > 0 && Number.isFinite(h.spacing) && Number.isFinite(h.angle)) {
    return { kind: 'hatch', color, angle: h.angle, spacing: h.spacing, lineWidth: h.lineWidth > 0 ? h.lineWidth : undefined };
  }
  if (r === 0 && g === 0 && b === 0 && a === 1) return { kind: 'none' };
  if (!(a > 0)) return { kind: 'none' };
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
  return annotationFills.length === 0 ? drawing : { ...drawing, annotationFills };
}
