/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { AnnotationText, Point2D } from './types.js';
import { mappedFrame } from './annotation-scale.js';
import { escapeXml, svgNum } from './xml-escape.js';

const BASELINE = {
  baseline: 'alphabetic',
  bottom: 'text-after-edge',
  middle: 'central',
  top: 'text-before-edge',
} as const;
const ANCHOR = { left: 'start', center: 'middle', right: 'end' } as const;

/** Decimal places giving a positive glyph height at least three significant digits (min 3, max 12). */
const sizeDigits = (n: number): number =>
  Number.isFinite(n) && n > 0 ? Math.min(12, Math.max(3, 2 - Math.floor(Math.log10(n)))) : 3;

/**
 * The authored annotation text layer, empty when there is none.
 *
 * `map` takes a drawing-space point to the output frame. The anchor, the
 * baseline angle and the glyph size all come through it, so one writer serves
 * the sheet export (drawing units to paper mm), the direct export and a
 * mirrored view alike. Glyphs are turned, never mirrored.
 */
export function createAnnotationTextLayer(texts: readonly AnnotationText[], map: (p: Point2D) => Point2D): string {
  let body = '';
  for (const t of texts) {
    if (!t.value.trim()) continue;
    const dirLen = Math.hypot(t.direction.x, t.direction.y);
    if (!(dirLen > 0)) continue;
    // The glyph height is across the baseline, so it scales by the output length across it.
    const { from: at, tip, along, across } = mappedFrame(t.at, t.direction.x / dirLen, t.direction.y / dirLen, map);
    const size = t.height * across;
    if (!(size > 0) || !Number.isFinite(size) || !Number.isFinite(at.x) || !Number.isFinite(at.y)) continue;
    const digits = sizeDigits(size);
    const x = svgNum(at.x, digits);
    const y = svgNum(at.y, digits);
    const angle = along > 1e-12 ? (Math.atan2(tip.y - at.y, tip.x - at.x) * 180) / Math.PI : 0;
    const turn = Math.abs(angle) > 1e-9 ? ` transform="rotate(${svgNum(angle)} ${x} ${y})"` : '';
    const fill = t.color ? ` fill="${escapeXml(t.color)}"` : '';
    body += `    <text x="${x}" y="${y}" font-size="${svgNum(size, digits)}" text-anchor="${ANCHOR[t.hAlign]}" dominant-baseline="${BASELINE[t.vAlign]}"${fill}${turn}>${escapeXml(t.value)}</text>\n`;
  }
  if (!body) return '';
  return `  <g id="annotation-text" font-family="Arial, sans-serif" fill="#000000" stroke="none" xml:space="preserve">\n${body}  </g>\n`;
}
