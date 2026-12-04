/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { AnnotationFill, Point2D } from './types.js';
import { entityIdAttr, escapeXml, svgNum } from './xml-escape.js';

/** Fraction of the line spacing a hatch line is thick when the style gives no width. */
const DEFAULT_HATCH_WIDTH = 0.06;

const ring = (points: readonly Point2D[], map: (p: Point2D) => Point2D): string => {
  const out: Point2D[] = [];
  for (const p of points) {
    const q = map(p);
    if (Number.isFinite(q.x) && Number.isFinite(q.y)) out.push(q);
  }
  if (out.length < 3) return '';
  return `M ${out.map((q) => `${svgNum(q.x)} ${svgNum(q.y)}`).join(' L ')} Z`;
};

/**
 * The authored fill-area layer, empty when there is none.
 *
 * `map` takes a drawing-space point to the output frame and `outlineWidth` is
 * the stroke width, in output units, of a region without a fill style. A hole
 * stays a hole under `evenodd`. A hatched region is ONE element filled with a
 * `<pattern>`: the lines are the pattern, never also drawn as lines (#12641).
 * The pattern turns with the hatch direction as `map` carries it and its pitch
 * follows `map`'s scale, so one writer serves the sheet export, the direct
 * export and a mirrored view alike.
 */
export function createAnnotationFillLayer(
  fills: readonly AnnotationFill[],
  map: (p: Point2D) => Point2D,
  outlineWidth: number,
): string {
  let defs = '';
  let body = '';
  const patterns = new Map<string, string>();
  for (const fill of fills) {
    const d = [fill.polygon.outer, ...fill.polygon.holes].map((r) => ring(r, map)).filter(Boolean);
    if (!d[0] || !ring(fill.polygon.outer, map)) continue; // a hole alone is not a region
    const id = fill.entityId !== undefined ? entityIdAttr(fill.entityId) : '';
    const path = d.join(' ');
    const { style } = fill;
    if (style.kind === 'solid') {
      const opacity = style.opacity !== undefined && style.opacity < 1 ? ` fill-opacity="${svgNum(Math.max(0, style.opacity))}"` : '';
      body += `    <path d="${path}" fill="${escapeXml(style.color)}"${opacity} fill-rule="evenodd" stroke="none"${id}/>\n`;
    } else if (style.kind === 'none') {
      body += `    <path d="${path}" fill="none" stroke="#000000" stroke-width="${svgNum(outlineWidth)}"${id}/>\n`;
    } else {
      const origin = fill.polygon.outer[0];
      const a = (style.angle * Math.PI) / 180;
      const along = { x: Math.cos(a), y: Math.sin(a) };
      const across = { x: -Math.sin(a), y: Math.cos(a) };
      const o = map(origin);
      const tip = map({ x: origin.x + along.x, y: origin.y + along.y });
      const step = map({ x: origin.x + across.x * style.spacing, y: origin.y + across.y * style.spacing });
      const pitch = Math.hypot(step.x - o.x, step.y - o.y);
      const unit = Math.hypot(tip.x - o.x, tip.y - o.y); // output length of one drawing unit along the lines
      if (!(pitch > 1e-9) || !Number.isFinite(pitch) || !(unit > 0)) continue;
      const turn = (Math.atan2(tip.y - o.y, tip.x - o.x) * 180) / Math.PI;
      const width = style.lineWidth && style.lineWidth > 0 ? style.lineWidth * unit : pitch * DEFAULT_HATCH_WIDTH;
      const key = `${svgNum(turn)}|${svgNum(pitch)}|${svgNum(width)}|${style.color}`;
      let pid = patterns.get(key);
      if (!pid) {
        pid = `annotation-fill-hatch-${patterns.size + 1}`;
        patterns.set(key, pid);
        defs += `    <pattern id="${pid}" patternUnits="userSpaceOnUse" width="${svgNum(pitch)}" height="${svgNum(pitch)}" patternTransform="rotate(${svgNum(turn)})">\n`
          + `      <line x1="0" y1="${svgNum(pitch / 2)}" x2="${svgNum(pitch)}" y2="${svgNum(pitch / 2)}" stroke="${escapeXml(style.color)}" stroke-width="${svgNum(width)}"/>\n    </pattern>\n`;
      }
      body += `    <path d="${path}" fill="url(#${pid})" fill-rule="evenodd" stroke="${escapeXml(style.color)}" stroke-width="${svgNum(outlineWidth)}"${id}/>\n`;
    }
  }
  if (!body) return '';
  return `  <g id="annotation-fill">\n${defs ? `    <defs>\n${defs}    </defs>\n` : ''}${body}  </g>\n`;
}
