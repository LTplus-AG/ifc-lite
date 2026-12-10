/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { makeEntityKey, type Drawing2D } from '../types.js';

/**
 * The drawing as a renderer draws it: an entity with a replacement plan symbol
 * (`door` or `window`) is drawn as that symbol, so its cut and projection
 * linework and polygons are left out. Augmenting symbols (`stair-arrow`,
 * `opening-lines`) keep their host body drawn. A drawing may keep symbolized
 * bodies for hit-testing, tags, snapping and section caps (the viewer does);
 * every renderer goes through here. Returns `drawing` itself when nothing is
 * replaced.
 */
export function withoutSymbolizedBodies(drawing: Drawing2D): Drawing2D {
  if (!drawing.planSymbols?.length) return drawing;
  const symbolized = new Set(
    drawing.planSymbols
      .filter((symbol) => symbol.kind !== 'stair-arrow' && symbol.kind !== 'opening-lines')
      .map((symbol) => makeEntityKey(symbol.modelIndex, symbol.entityId)),
  );
  if (symbolized.size === 0) return drawing;
  const drawn = <T extends { entityId: number; modelIndex: number }>(items: T[]): T[] =>
    items.filter((item) => !symbolized.has(makeEntityKey(item.modelIndex, item.entityId)));
  return {
    ...drawing,
    lines: drawn(drawing.lines),
    cutPolygons: drawn(drawing.cutPolygons),
    projectionPolygons: drawn(drawing.projectionPolygons),
    ...(drawing.layerBaseCutPolygons ? { layerBaseCutPolygons: drawn(drawing.layerBaseCutPolygons) } : {}),
  };
}
