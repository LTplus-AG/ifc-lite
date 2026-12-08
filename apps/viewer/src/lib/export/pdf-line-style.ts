/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Line weight + dash pattern for one `DrawingLine` in a PDF export (#2042).
 *
 * DEFECT CLASS: two PDF writers that each hand-roll the same `switch` on
 * `line.category`. The section PDF (`useDrawingExport.ts`) had the only copy;
 * the to-scale 3D-view PDF is a second writer of the SAME drawing model, and a
 * second inline switch would drift the moment either one gains a category or
 * changes a weight — printing the same model at two different line hierarchies
 * from one app, with nothing failing. Both writers now read this table.
 *
 * The pen itself (per-category and per-IFC-type width, hidden dash, colour)
 * now lives in `resolveDrawingPen` in drawing-2d, shared with the SVG and
 * canvas writers (#12697); this only adapts it to jsPDF's shape.
 *
 * mm on paper, not world units — line weights are a drafting convention and do
 * NOT scale with the drawing's 1:N factor.
 */

import { resolveDrawingPen, type LineCategory, type VisibilityState } from '@ifc-lite/drawing-2d';
import { rgbChannels } from '@/lib/color-contrast';

/** Stroke style for one line, in PDF page units (mm). */
export interface PdfLineStyle {
  /** Stroke width in mm on paper. */
  lineWidthMm: number;
  /** jsPDF dash pattern in mm. Empty means a solid stroke. */
  dash: number[];
  /** Stroke colour as 0-255 RGB, for `setDrawColor(r, g, b)`. */
  rgb: [number, number, number];
}

/** The only colour form `rgbChannels` parses correctly. */
const HEX_RRGGBB = /^#[0-9a-f]{6}$/i;

/**
 * Weight, dash and colour for a drawing line.
 *
 * `visibility: 'hidden'` (the hidden-line pass found the segment occluded)
 * dashes the line and thins it to 70% — applied on top of the category weight,
 * so an occluded silhouette still reads heavier than an occluded crease.
 *
 * Returns a fresh `dash` array on every call: jsPDF's `setLineDashPattern`
 * keeps the array the caller hands it, so a shared instance could be mutated
 * out from under a previous stroke.
 */
export function pdfLineStyleFor(
  category: LineCategory,
  visibility: VisibilityState,
  ifcType?: string,
): PdfLineStyle {
  const { widthMm, dashMm, color } = resolveDrawingPen(category, visibility, ifcType);
  // `LINE_STYLES` is exported and mutable, so anything but `#rrggbb` strokes black.
  if (!HEX_RRGGBB.test(color)) return { lineWidthMm: widthMm, dash: dashMm, rgb: [0, 0, 0] };
  const [r, g, b] = rgbChannels(color).map((c) => Math.round(c * 255));
  return { lineWidthMm: widthMm, dash: dashMm, rgb: [r, g, b] };
}
