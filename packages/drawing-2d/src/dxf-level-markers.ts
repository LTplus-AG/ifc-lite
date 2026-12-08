/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LevelMarker, Point2D } from './types.js';
import type { DxfWriter } from './dxf/writer.js';

/**
 * The storey level markers of a vertical section as LINEs and upright TEXT on
 * one `IFC-LEVELS` layer. The label sits away from the drawing: right-aligned
 * in drawing space, so its text runs toward drawing -X. `map` may mirror or
 * turn the sheet; the alignment follows where it puts the text's baseline, and
 * `keepUpright` keeps a label that would read backwards reading left to right
 * instead of half a turn over, which turns it to the other side of its anchor.
 */
export function writeLevelMarkers(
  writer: DxfWriter,
  markers: readonly LevelMarker[] | undefined,
  map: (p: Point2D) => Point2D,
  writeText: (text: { position: Point2D; text: string; height: number; keepUpright: boolean; hAlign: 'left' | 'right'; vAlign: 'middle' }, layer: ReturnType<DxfWriter['layer']>) => void,
): void {
  if (!markers?.length) return;
  const layer = writer.layer('IFC-LEVELS', '#000000');
  for (const marker of markers) {
    for (const { start, end } of [marker.line, ...marker.symbol]) writer.addLine(map(start), map(end), layer);
    // The text's baseline runs toward drawing +X. If the mapped baseline reads backwards, the
    // upright rule of `outputTextAngle` reverses it, and the label then has to hang from its
    // other side to keep running away from the drawing.
    const anchor = map(marker.text.at);
    const tip = map({ x: marker.text.at.x + 1, y: marker.text.at.y });
    const dx = tip.x - anchor.x;
    const reversed = dx < -1e-9 || (Math.abs(dx) <= 1e-9 && tip.y - anchor.y < 0);
    writeText({
      position: marker.text.at, text: marker.text.value, height: marker.text.heightM,
      keepUpright: true, hAlign: reversed ? 'left' : 'right', vAlign: 'middle',
    }, layer);
  }
}
