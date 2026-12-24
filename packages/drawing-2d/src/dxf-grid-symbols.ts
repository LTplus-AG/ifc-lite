/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Point2D } from './types.js';
import type { GridSymbol } from './grid-symbols.js';
import { GRID_DXF_LAYER, gridSymbolPath } from './grid-symbols.js';
import type { DxfWriter } from './dxf/writer.js';
import { sampleCircle } from './dxf/geom.js';

/**
 * Writes the grid on its own `IFC-GRID` layer (#12776): the axis LINE (an open POLYLINE when
 * it is bent or curved) on a chain-dotted linetype, a CIRCLE-approximating closed POLYLINE per
 * bubble, and the tag (when it has one) as centred TEXT.
 */
export function writeGridSymbols(
  writer: DxfWriter,
  symbols: readonly GridSymbol[],
  map: (p: Point2D) => Point2D,
  color: string,
): void {
  if (symbols.length === 0) return;
  const layer = writer.layer(GRID_DXF_LAYER, color, 'CENTER');
  for (const symbol of symbols) {
    const { bubbles, tag, tagHeight } = symbol;
    const path = gridSymbolPath(symbol).map(map);
    if (path.length === 2) writer.addLine(path[0], path[1], layer);
    else writer.addPolyline(path, layer, false);
    for (const { center, radius } of bubbles) {
      writer.addPolyline(sampleCircle(center.x, center.y, radius).map(map), layer, true);
      if (!tag) continue;
      // The tag sits in the ring, so it scales with it when `map` scales (a georeferenced
      // export); on a non-uniform map it takes the smaller axis scale, so it stays inside.
      const c = map(center);
      const ux = map({ x: center.x + 1, y: center.y });
      const uy = map({ x: center.x, y: center.y + 1 });
      const scale = Math.min(Math.hypot(ux.x - c.x, ux.y - c.y), Math.hypot(uy.x - c.x, uy.y - c.y));
      if (!(scale > 0)) continue; // a collapsed axis leaves no room; TEXT height 0 means "default" in CAD
      writer.addText(c, tag, tagHeight * scale, layer, { hAlign: 'center', vAlign: 'middle' });
    }
  }
}
