/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { AnnotationFill, Point2D } from './types.js';
import { entityIdAttr, escapeXml, svgNum } from './xml-escape.js';

/** Fraction of the line spacing a hatch line is thick when the style gives no width. */
const DEFAULT_HATCH_WIDTH = 0.06;

/** A positive length with at least three significant digits, so a fine hatch does not round to zero. */
const sigNum = (n: number): string => {
  if (!Number.isFinite(n) || n <= 0) return '0';
  return n.toFixed(Math.min(12, Math.max(3, 2 - Math.floor(Math.log10(n)))));
};

/** Decimal places for ring coordinates: 3 for ordinary spans, scaled up so submillimetre rings stay nondegenerate. */
const coordDigits = (pts: readonly Point2D[]): number => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const q of pts) {
    if (q.x < minX) minX = q.x;
    if (q.y < minY) minY = q.y;
    if (q.x > maxX) maxX = q.x;
    if (q.y > maxY) maxY = q.y;
  }
  const span = Math.max(maxX - minX, maxY - minY);
  return span > 0 && Number.isFinite(span) ? Math.min(12, Math.max(3, 2 - Math.floor(Math.log10(span)))) : 3;
};

const mappedRing = (points: readonly Point2D[], map: (p: Point2D) => Point2D): { d: string; digits: number } | null => {
  const out: Point2D[] = [];
  for (const p of points) {
    const q = map(p);
    if (Number.isFinite(q.x) && Number.isFinite(q.y)) out.push(q);
  }
  if (out.length < 3) return null;
  const digits = coordDigits(out);
  return { d: `M ${out.map((q) => `${svgNum(q.x, digits)} ${svgNum(q.y, digits)}`).join(' L ')} Z`, digits };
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
    const outer = mappedRing(fill.polygon.outer, map);
    if (!outer) continue; // a hole alone is not a region
    const d = [outer.d];
    for (const h of fill.polygon.holes) {
      const hole = mappedRing(h, map);
      if (hole) d.push(hole.d);
    }
    const id = fill.entityId !== undefined ? entityIdAttr(fill.entityId) : '';
    const path = d.join(' ');
    const { style } = fill;
    if (style.kind === 'solid') {
      const opacity = style.opacity !== undefined && style.opacity < 1 ? ` fill-opacity="${svgNum(Math.max(0, style.opacity))}"` : '';
      body += `    <path d="${path}" fill="${escapeXml(style.color)}"${opacity} fill-rule="evenodd" stroke="none"${id}/>\n`;
    } else if (style.kind === 'none') {
      body += `    <path d="${path}" fill="none" stroke="#000000" stroke-width="${sigNum(outlineWidth)}"${id}/>\n`;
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
      // The lines run through the region's first boundary point, as on the
      // canvas, so the screen and the file put them in the same places.
      const phase = `${svgNum(o.x, outer.digits)} ${svgNum(o.y, outer.digits)}|${svgNum(turn)}`;
      const bg = style.background;
      const key = `${phase}|${sigNum(pitch)}|${sigNum(width)}|${style.color}|${bg ? `${bg.color}/${bg.opacity ?? 1}` : ''}`;
      let pid = patterns.get(key);
      if (!pid) {
        pid = `annotation-fill-hatch-${patterns.size + 1}`;
        patterns.set(key, pid);
        const p = sigNum(pitch);
        const backdrop = bg
          ? `      <rect x="0" y="0" width="${p}" height="${p}" fill="${escapeXml(bg.color)}"${bg.opacity !== undefined && bg.opacity < 1 ? ` fill-opacity="${svgNum(Math.max(0, bg.opacity))}"` : ''} stroke="none"/>\n`
          : '';
        // Tile row `pitch/2` lies on the line through `o`.
        defs += `    <pattern id="${pid}" patternUnits="userSpaceOnUse" width="${p}" height="${p}" patternTransform="translate(${svgNum(o.x, outer.digits)} ${svgNum(o.y, outer.digits)}) rotate(${svgNum(turn)}) translate(0 ${svgNum(-pitch / 2, 6)})">\n`
          + backdrop
          + `      <line x1="0" y1="${sigNum(pitch / 2)}" x2="${p}" y2="${sigNum(pitch / 2)}" stroke="${escapeXml(style.color)}" stroke-width="${sigNum(width)}"/>\n    </pattern>\n`;
      }
      // No outline in the hatch colour: the canvas draws the lines alone.
      body += `    <path d="${path}" fill="url(#${pid})" fill-rule="evenodd" stroke="none"${id}/>\n`;
    }
  }
  if (!body) return '';
  return `  <g id="annotation-fill">\n${defs ? `    <defs>\n${defs}    </defs>\n` : ''}${body}  </g>\n`;
}
