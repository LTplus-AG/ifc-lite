/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { dxfTextLineOffset } from '@/lib/drawing/dxf-text-layout';
import type { Drawing2D, Point2D } from '@ifc-lite/drawing-2d';
import type { DxfUnderlayRenderData } from './dxfUnderlayMath';
import { drawingWithReferenceBounds, hasGeneratedGeometry, referenceBoundsGrower, type DrawingReferenceImage } from '@/lib/appearance/references/drawing';

/** Fit, sheet layout and exports share these immutable displayed extents. */
export function drawingWithDxfBounds(drawing: Drawing2D | null, references: readonly DxfUnderlayRenderData[], hasRasterReferences = false): Drawing2D | null {
  if (!drawing || !references.length) return drawing;
  const grower=referenceBoundsGrower(drawing, hasRasterReferences || hasGeneratedGeometry(drawing));
  for (const reference of references) {
    for (const line of reference.lines) for (const point of line.points) grower.include(point);
    for (const fill of reference.fills) for (const loop of fill.loops) for (const point of loop) grower.include(point);
    for (const text of reference.texts) {
      // Conservative glyph envelope; source DXF text height is metric and width
      // varies by font. Include baseline and height in the mapped direction.
      const length=Math.hypot(text.dirX,text.dirY)||1, ux=text.dirX/length,uy=text.dirY/length;
      const lines = text.text.split('\n');
      // Aligned/fit text spans exactly its fitWidth in every renderer.
      const width = lines.length === 1 && text.fitWidth !== undefined && Number.isFinite(text.fitWidth) && text.fitWidth > 0
        ? text.fitWidth
        : text.height * (text.widthScale && text.widthScale > 0 ? text.widthScale : 1)
          * lines.reduce((longest, line) => Math.max(longest, line.length), 0);
      const left = text.align === 'right' ? -width : text.align === 'center' ? -width / 2 : 0;
      // Cardinal display/export mappings may reverse the stacking perpendicular.
      // Cover both directions and one glyph height beyond the farthest line of
      // the attached block (bottom grows up, middle centres, top grows down).
      // Aligned text grows with the measured glyphs, which bounds cannot measure;
      // allow for glyphs as narrow as 0.2 em (e.g. "iiii") so they stay inside.
      const glyphHeight = text.fitUniform && width === text.fitWidth
        ? Math.max(text.height, width / (Math.max(1, lines[0].length) * 0.2)) : text.height;
      const extent = glyphHeight + Math.max(
        Math.abs(dxfTextLineOffset(0, lines.length, text.valign, text.height, text.lineSpacingFactor)),
        Math.abs(dxfTextLineOffset(lines.length - 1, lines.length, text.valign, text.height, text.lineSpacingFactor)));
      for (const x of [left,left+width]) for (const y of [-extent,extent]) grower.include({x:text.x+ux*x-uy*y,y:text.y+uy*x+ux*y});
    }
  }
  return grower.drawing() ?? drawing;
}

/** The visible references' own extent (raster corners and mapped DXF content),
 *  without the generated geometry; null when no reference is shown. Fit always
 *  frames it (#8802), even where it frames less than the whole drawing. */
export function referenceOnlyBounds(
  drawing: Drawing2D | null,
  rasterCorners: readonly DrawingReferenceImage['corners'][],
  dxf: readonly DxfUnderlayRenderData[],
): Drawing2D['bounds'] | null {
  if (!drawing || (!rasterCorners.length && !dxf.length)) return null;
  const empty: Drawing2D = { ...drawing, lines: [], cutPolygons: [], projectionPolygons: [], levelMarkers: undefined, geometryBounds: undefined };
  const raster = drawingWithReferenceBounds(empty, rasterCorners);
  const both = drawingWithDxfBounds(raster, dxf, raster !== empty);
  if (!both || both === empty) return null;
  const { min, max } = both.bounds;
  return [min.x, min.y, max.x, max.y].every(Number.isFinite) ? both.bounds : null;
}

/** Empty generated geometry has no model centre, even when display references
 * have enlarged its derived bounds. A one-dimensional section still has one.
 * Level markers widen `bounds` unevenly (symbols and labels beside the
 * geometry), so a marked drawing centres on `geometryBounds`. */
export function drawingModelCenter(drawing: Drawing2D | null | undefined): Point2D | null {
  if (!drawing || !hasGeneratedGeometry(drawing)) return null;
  const { min, max } = drawing.geometryBounds ?? drawing.bounds;
  if (![min.x, min.y, max.x, max.y].every(Number.isFinite)
    || max.x < min.x || max.y < min.y || (max.x === min.x && max.y === min.y)) return null;
  return { x: min.x / 2 + max.x / 2, y: min.y / 2 + max.y / 2 };
}
