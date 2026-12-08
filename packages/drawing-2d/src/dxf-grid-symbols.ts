/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Point2D } from './types.js';
import type { GridSymbol } from './grid-symbols.js';
import { GRID_DXF_LAYER } from './grid-symbols.js';
import type { DxfWriter } from './dxf/writer.js';

/**
 * Writes the grid on its own `IFC-GRID` layer (#12776): the axis LINE on a chain-dotted
 * linetype, a CIRCLE-approximating closed POLYLINE per bubble, and the tag (when it has one) as centred TEXT.
 */
export function writeGridSymbols(
  writer: DxfWriter,
  symbols: readonly GridSymbol[],
  map: (p: Point2D) => Point2D,
  color: string,
): void {
  if (symbols.length === 0) return;
  const layer = writer.layer(GRID_DXF_LAYER, color, 'CENTER');
  for (const { line, bubbles, tag, tagHeight } of symbols) {
    writer.addLine(map(line.start), map(line.end), layer);
    for (const { center, radius } of bubbles) {
      const ring: Point2D[] = [];
      for (let i = 0; i < 32; i++) {
        const angle = (i / 32) * Math.PI * 2;
        ring.push(map({ x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius }));
      }
      writer.addPolyline(ring, layer, true);
      if (!tag) continue;
      // The tag sits in the ring, so it scales with it when `map` scales (a georeferenced export).
      const c = map(center);
      const unit = map({ x: center.x + 1, y: center.y });
      writer.addText(c, tag, tagHeight * Math.hypot(unit.x - c.x, unit.y - c.y), layer, { hAlign: 'center', vAlign: 'middle' });
    }
  }
}
