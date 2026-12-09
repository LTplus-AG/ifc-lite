/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A vertical section's storey level markers (`Drawing2D.levelMarkers`) on the
 * 2D drawing canvas, in screen space, so the screen shows what the SVG export
 * writes in its `level-markers` layer: the datum line, the level symbol and
 * the label, in black round-capped strokes at the projection line weight.
 */

import { getLineStyle, placeLevelMarkerOnSheet, type LevelMarker } from '@ifc-lite/drawing-2d';

type MapPoint = (x: number, y: number) => { x: number; y: number };

export function drawLevelMarkers2D(
  ctx: CanvasRenderingContext2D,
  markers: readonly LevelMarker[] | undefined,
  modelToScreen: MapPoint,
  mmLineToScreen: (mmWeight: number) => number,
  ink = '#000000',
  mmSizeToScreen?: (mm: number) => number,
): void {
  if (!markers || markers.length === 0) return;
  // The mapping says whether this view mirrors X (a sheet or a 'side' section
  // does), which way drawing-up points on screen, and how many pixels a metre
  // is, so alignment, symbol geometry and text size follow the view they are
  // drawn in and cannot disagree with it.
  const origin = modelToScreen(0, 0);
  const unitX = modelToScreen(1, 0);
  const unitY = modelToScreen(0, 1);
  const mirrored = unitX.x < origin.x;
  const pxPerMetre = Math.hypot(unitX.x - origin.x, unitX.y - origin.y);
  const away: -1 | 1 = mirrored ? 1 : -1;
  const up: -1 | 1 = unitY.y < origin.y ? -1 : 1;
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = mmLineToScreen(getLineStyle('projection').weight);
  ctx.lineCap = 'round';
  ctx.setLineDash([]);
  for (const marker of markers) {
    const placed = mmSizeToScreen
      ? placeLevelMarkerOnSheet(marker, modelToScreen, mmSizeToScreen, away, up, pxPerMetre)
      : {
          line: [
            modelToScreen(marker.line.start.x, marker.line.start.y),
            modelToScreen(marker.line.end.x, marker.line.end.y),
          ] as const,
          symbol: marker.symbol.map(({ start, end }) => [
            modelToScreen(start.x, start.y),
            modelToScreen(end.x, end.y),
          ] as const),
          at: modelToScreen(marker.text.at.x, marker.text.at.y),
          fontSize: marker.text.heightM * pxPerMetre,
        };
    ctx.beginPath();
    for (const [a, b] of [placed.line, ...placed.symbol]) {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
    if (!(placed.fontSize > 0) || !Number.isFinite(placed.fontSize)) continue;
    ctx.font = `${placed.fontSize}px Arial, sans-serif`;
    // The label sits on the side of the symbol away from the drawing; a view
    // that mirrors X puts that side on the other hand (as the SVG does).
    ctx.textAlign = mirrored ? 'left' : 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(marker.text.value, placed.at.x, placed.at.y);
  }
  ctx.restore();
}
