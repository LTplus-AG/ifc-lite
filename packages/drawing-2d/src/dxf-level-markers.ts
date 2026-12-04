/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LevelMarker, Point2D } from './types.js';
import type { DxfWriter } from './dxf/writer.js';

/**
 * The storey level markers of a vertical section as LINEs and upright TEXT on
 * one `IFC-LEVELS` layer. The label sits away from the drawing: right-aligned
 * in drawing space, left-aligned on a sheet that mirrors X. `keepUpright`
 * keeps the mirrored label reading left to right instead of half a turn over.
 */
export function writeLevelMarkers(
  writer: DxfWriter,
  markers: readonly LevelMarker[] | undefined,
  map: (p: Point2D) => Point2D,
  flipX: boolean,
  writeText: (text: { position: Point2D; text: string; height: number; keepUpright: boolean; hAlign: 'left' | 'right'; vAlign: 'middle' }, layer: ReturnType<DxfWriter['layer']>) => void,
): void {
  if (!markers?.length) return;
  const layer = writer.layer('IFC-LEVELS', '#000000');
  for (const marker of markers) {
    for (const { start, end } of [marker.line, ...marker.symbol]) writer.addLine(map(start), map(end), layer);
    writeText({
      position: marker.text.at, text: marker.text.value, height: marker.text.heightM,
      keepUpright: true, hAlign: flipX ? 'left' : 'right', vAlign: 'middle',
    }, layer);
  }
}
