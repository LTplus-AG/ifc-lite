/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { AnnotationFill, AnnotationText, Point2D } from './types.js';
import type { DXFText } from './dxf-exporter.js';
import type { DxfWriter } from './dxf/writer.js';

/**
 * Authored `IfcAnnotationFillArea` regions as closed polylines on
 * `IFC-ANNOTATION-FILL`, the outer boundary and each hole as a ring of its own.
 * R12 has no HATCH entity, so, as for the cut polygons, only the boundary is
 * written, in the colour of a solid or hatch style and black without one.
 */
export function writeAnnotationFills(writer: DxfWriter, fills: readonly AnnotationFill[] | undefined, map: (p: Point2D) => Point2D): void {
  if (!fills?.length) return;
  const layer = writer.layer('IFC-ANNOTATION-FILL', '#000000');
  for (const fill of fills) {
    const color = fill.style.kind === 'none' ? '#000000' : fill.style.color;
    for (const ring of [fill.polygon.outer, ...fill.polygon.holes]) {
      if (ring.length >= 3) writer.addPolyline(ring.map(map), layer, true, color);
    }
  }
}

/** Authored `IfcAnnotation` text, one TEXT per line, on `IFC-ANNOTATION-TEXT`. */
export function writeAnnotationTexts(
  writer: DxfWriter,
  texts: readonly AnnotationText[] | undefined,
  map: (p: Point2D) => Point2D,
  writeText: (w: DxfWriter, text: DXFText, layer: ReturnType<DxfWriter['layer']>, map: (p: Point2D) => Point2D) => void,
): void {
  if (!texts?.length) return;
  const layer = writer.layer('IFC-ANNOTATION-TEXT', '#000000');
  for (const t of texts) {
    if (!t.value.trim()) continue;
    // `DXFText.height` is in output units, like the mapped anchor: scale it by
    // what `map` does across the baseline (1 for an identity-scale map).
    const len = Math.hypot(t.direction.x, t.direction.y) || 1;
    const from = map(t.at);
    const across = map({ x: t.at.x - t.direction.y / len, y: t.at.y + t.direction.x / len });
    const scale = Math.hypot(across.x - from.x, across.y - from.y);
    const height = Number.isFinite(scale) && scale > 0 ? t.height * scale : t.height;
    writeText(writer, { position: t.at, text: t.value, height, direction: t.direction, hAlign: t.hAlign, vAlign: t.vAlign }, layer, map);
  }
}
