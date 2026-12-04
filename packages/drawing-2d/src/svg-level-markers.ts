/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LevelMarker } from './types.js';
import { transformPoint, type Transform2D } from './svg-transform.js';
import { escapeXml, svgNum } from './xml-escape.js';
import { getLineStyle } from './styles.js';

/** The storey level markers of a section, empty when it has none. */
export function createLevelMarkerLayer(markers: readonly LevelMarker[], transform: Transform2D): string {
  if (markers.length === 0) return '';
  const weight = getLineStyle('projection').weight;
  // The label sits on the side of the symbol away from the drawing; a sheet
  // that mirrors X puts that side on the other hand.
  const anchor = transform.flipX ? 'start' : 'end';
  let svg = '  <g id="level-markers" inkscape:label="Levels" inkscape:groupmode="layer" fill="none">\n';
  for (const marker of markers) {
    const a = transformPoint(marker.line.start, transform);
    const b = transformPoint(marker.line.end, transform);
    svg += `    <g data-level="${escapeXml(marker.name)}" stroke="#000000" stroke-width="${weight}" stroke-linecap="round">\n`;
    svg += `      <line x1="${svgNum(a.x)}" y1="${svgNum(a.y)}" x2="${svgNum(b.x)}" y2="${svgNum(b.y)}"/>\n`;
    for (const { start, end } of marker.symbol) {
      const s = transformPoint(start, transform);
      const e = transformPoint(end, transform);
      svg += `      <line x1="${svgNum(s.x)}" y1="${svgNum(s.y)}" x2="${svgNum(e.x)}" y2="${svgNum(e.y)}"/>\n`;
    }
    const at = transformPoint(marker.text.at, transform);
    const heightMm = marker.text.heightM * transform.scale;
    svg += `      <text x="${svgNum(at.x)}" y="${svgNum(at.y)}" font-family="Arial, sans-serif" font-size="${svgNum(heightMm)}" fill="#000000" stroke="none" text-anchor="${anchor}" dominant-baseline="middle">${escapeXml(marker.text.value)}</text>\n`;
    svg += '    </g>\n';
  }
  return svg + '  </g>\n';
}
