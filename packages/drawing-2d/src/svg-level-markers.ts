/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LevelMarker, Point2D } from './types.js';
import { transformPoint, type Transform2D } from './svg-transform.js';
import { escapeXml, svgNum } from './xml-escape.js';
import { getLineStyle } from './styles.js';

type Segment = readonly [Point2D, Point2D];

/**
 * A marker's datum line, symbol and label on the sheet. The symbol and label
 * keep the paper size the marker was built for (`paperMm`) at whatever scale
 * the sheet is exported at; the symbol's apex stays on the datum height. A
 * marker without `paperMm` is drawn at the metres it carries.
 */
function onSheet(marker: LevelMarker, transform: Transform2D): { line: Segment; symbol: Segment[]; at: Point2D; heightMm: number } {
  const to = (p: Point2D) => transformPoint(p, transform);
  const paper = marker.paperMm;
  const apexAt = marker.symbol[1]?.end;
  if (!paper || !apexAt) {
    return {
      line: [to(marker.line.start), to(marker.line.end)],
      symbol: marker.symbol.map(({ start, end }) => [to(start), to(end)] as const),
      at: to(marker.text.at),
      heightMm: marker.text.heightM * transform.scale,
    };
  }
  const apex = to(apexAt);
  const away = transform.flipX ? 1 : -1; // paper X pointing away from the drawing
  const up = transform.flipY ? -1 : 1; // paper Y of drawing up
  const half = paper.symbol / 2;
  const top = apex.y + up * paper.symbol * 0.866;
  const left = { x: apex.x - half, y: top };
  const right = { x: apex.x + half, y: top };
  const start = { x: apex.x + away * half, y: apex.y };
  return {
    line: [start, to(marker.line.end)],
    symbol: [[left, right], [right, apex], [apex, left]],
    at: { x: start.x + away * half, y: apex.y },
    heightMm: paper.text,
  };
}

/** The storey level markers of a section, empty when it has none. */
export function createLevelMarkerLayer(markers: readonly LevelMarker[], transform: Transform2D): string {
  if (markers.length === 0) return '';
  const weight = getLineStyle('projection').weight;
  // The label sits on the side of the symbol away from the drawing; a sheet
  // that mirrors X puts that side on the other hand.
  const anchor = transform.flipX ? 'start' : 'end';
  let svg = '  <g id="level-markers" inkscape:label="Levels" inkscape:groupmode="layer" fill="none">\n';
  for (const marker of markers) {
    const { line: [a, b], symbol, at, heightMm } = onSheet(marker, transform);
    svg += `    <g data-level="${escapeXml(marker.name)}" stroke="#000000" stroke-width="${weight}" stroke-linecap="round">\n`;
    svg += `      <line x1="${svgNum(a.x)}" y1="${svgNum(a.y)}" x2="${svgNum(b.x)}" y2="${svgNum(b.y)}"/>\n`;
    for (const [s, e] of symbol) {
      svg += `      <line x1="${svgNum(s.x)}" y1="${svgNum(s.y)}" x2="${svgNum(e.x)}" y2="${svgNum(e.y)}"/>\n`;
    }
    svg += `      <text x="${svgNum(at.x)}" y="${svgNum(at.y)}" font-family="Arial, sans-serif" font-size="${svgNum(heightMm)}" fill="#000000" stroke="none" text-anchor="${anchor}" dominant-baseline="middle">${escapeXml(marker.text.value)}</text>\n`;
    svg += '    </g>\n';
  }
  return svg + '  </g>\n';
}
