/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The accumulator behind `useSymbolicAnnotationsForDrawing`: places each parsed
 * primitive into the drawing's frame (mirroring it on a flipped cut) and sorts
 * what the canvas paints from what the SVG and DXF exports take.
 */

import type { DrawingLine2D } from '@ifc-lite/renderer';
import type { AnnotationFill2D, AnnotationText2D } from '../lib/overlay-parse/symbolic-shapes.js';

export interface DrawingAnnotationData {
  lines: DrawingLine2D[];
  /** Everything the canvas paints: authored annotation text and grid bubbles/tags. */
  texts: AnnotationText2D[];
  fills: AnnotationFill2D[];
  /**
   * The authored `IfcAnnotation` subset of `texts` and `fills`: what the SVG and
   * DXF exports write. Grid axes (`IfcGridAxis` tags and bubbles) are not in it,
   * since their linework is not exported and a bubble glyph alone would float
   * in the file as a 2 m "◯"; grids are tracked in #12776.
   */
  exportTexts: AnnotationText2D[];
  exportFills: AnnotationFill2D[];
}

export const EMPTY_DRAWING_ANNOTATIONS: DrawingAnnotationData = {
  lines: [],
  texts: [],
  fills: [],
  exportTexts: [],
  exportFills: [],
};

/**
 * The drawing-2d cutter negates the 2D U axis on flipped cardinal cuts (see
 * `projectTo2D` in @ifc-lite/drawing-2d/math.ts and `flipU` in the GPU cutter).
 * Annotation primitives come out of WASM in the cutter's UNFLIPPED basis, so on
 * a flipped section they'd sit beside the model (mirrored across X=0) instead
 * of on top of it: the "dimensions floating to the right of the floor plan"
 * symptom. `flipped` mirrors X for lines, texts and fills so they line up with
 * the cut underneath. Y stays put (the cutter only flips U).
 *
 * A direction mirrors with the points: (cos a, sin a) -> (-cos a, sin a) is
 * the angle PI - a, so a hatch turns the same way as the ring it fills.
 */
export function createDrawingAnnotationCollector(flipped: boolean) {
  const lines: DrawingLine2D[] = [];
  const texts: AnnotationText2D[] = [];
  const fills: AnnotationFill2D[] = [];
  const exportTexts: AnnotationText2D[] = [];
  const exportFills: AnnotationFill2D[] = [];
  const mirrorAngle = (a: number) => Math.PI - a;

  return {
    pushLine(ln: DrawingLine2D): void {
      lines.push(flipped
        ? {
            line: {
              start: { x: -ln.line.start.x, y: ln.line.start.y },
              end:   { x: -ln.line.end.x,   y: ln.line.end.y   },
            },
            category: ln.category,
          }
        : ln);
    },
    pushText(t: AnnotationText2D, fromGrid: boolean): void {
      const placed = flipped ? { ...t, x: -t.x, dirX: -t.dirX } : t;
      texts.push(placed);
      if (!fromGrid) exportTexts.push(placed);
    },
    pushFill(f: AnnotationFill2D, fromGrid: boolean): void {
      let placed = f;
      if (flipped) {
        const src = f.points;
        const dst = new Float32Array(src.length);
        for (let i = 0; i < src.length; i += 2) {
          dst[i]     = -src[i];
          dst[i + 1] =  src[i + 1];
        }
        const h = f.hatching;
        placed = {
          ...f,
          points: dst,
          hatching: h && {
            ...h,
            angle: mirrorAngle(h.angle),
            angleSecondary: h.angleSecondary === null ? null : mirrorAngle(h.angleSecondary),
          },
        };
      }
      fills.push(placed);
      if (!fromGrid) exportFills.push(placed);
    },
    /** The collected data; the shared empty value when nothing was pushed. */
    result(): DrawingAnnotationData {
      if (lines.length === 0 && texts.length === 0 && fills.length === 0) return EMPTY_DRAWING_ANNOTATIONS;
      return { lines, texts, fills, exportTexts, exportFills };
    },
  };
}
