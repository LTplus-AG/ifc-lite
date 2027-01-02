/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Line and hatching-polygon SVG layer builders for {@link SVGExporter}.
 *
 * Uses scalar coordinate transforms, per-export style-attribute caching,
 * single-pass ring finiteness/path emission, and array joins to avoid
 * per-line/per-vertex allocations on large drawings while keeping exact
 * byte-for-byte SVG output.
 */

import { escapeXml, entityIdAttr, svgNum } from './xml-escape.js';
import { styleCategoryOf, type DrawingLine, type DrawingPolygon, type Point2D } from './types.js';
import { getLineStyle, getHatchPattern, type HatchPattern } from './styles.js';
import type { Transform2D } from './svg-transform.js';

export type LineStyleCache = Map<string, { mid: string; end: string }>;

/** Render one SVG line layer using cached style/type fragments and scalar transforms. */
export function renderSvgLineLayer(
  id: string,
  lines: DrawingLine[],
  transform: Transform2D,
  label: string,
  styleCache: LineStyleCache,
): string {
  const sx = transform.flipX ? -transform.scale : transform.scale;
  const sy = transform.flipY ? -transform.scale : transform.scale;
  const ox = transform.offsetX;
  const oy = transform.offsetY;

  const parts: string[] = new Array(lines.length + 2);
  parts[0] = `  <g id="${id}" inkscape:label="${label}" inkscape:groupmode="layer">\n`;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const styleCat = styleCategoryOf(line);
    const ifcType = line.ifcType;
    const cacheKey = `${styleCat}\0${ifcType}`;
    let cached = styleCache.get(cacheKey);
    if (!cached) {
      const style = getLineStyle(styleCat, ifcType);
      const dashArray =
        style.dashPattern.length > 0 ? ` stroke-dasharray="${style.dashPattern.join(' ')}"` : '';
      cached = {
        mid: `"\n          stroke="${escapeXml(style.color)}" stroke-width="${style.weight}"\n          stroke-linecap="${style.lineCap}"${dashArray}\n          `,
        end: ` data-ifc-type="${escapeXml(ifcType)}"/>\n`,
      };
      styleCache.set(cacheKey, cached);
    }

    const start = line.line.start;
    const end = line.line.end;
    const x1 = start.x * sx + ox;
    const y1 = start.y * sy + oy;
    const x2 = end.x * sx + ox;
    const y2 = end.y * sy + oy;

    parts[i + 1] = `    <line x1="${svgNum(x1)}" y1="${svgNum(y1)}" x2="${svgNum(x2)}" y2="${svgNum(y2)}${cached.mid}${entityIdAttr(line.entityId)}${cached.end}`;
  }

  parts[lines.length + 1] = '  </g>\n';
  return parts.join('');
}

/** Render the SVG hatching layer in a single pass per ring (finiteness + path). */
export function renderSvgHatchingLayer(
  polygons: DrawingPolygon[],
  transform: Transform2D,
): string {
  const sx = transform.flipX ? -transform.scale : transform.scale;
  const sy = transform.flipY ? -transform.scale : transform.scale;
  const ox = transform.offsetX;
  const oy = transform.offsetY;

  const parts: string[] = ['  <g id="hatching" inkscape:label="Hatching" inkscape:groupmode="layer">\n'];

  for (let i = 0; i < polygons.length; i++) {
    const polygon = polygons[i];
    const pattern = getHatchPattern(polygon.ifcType);
    if (pattern.type === 'none') continue;

    // Single pass: reject non-finite rings (#11467) while building the SVG path.
    const outerPath = ringToPath(polygon.polygon.outer, sx, sy, ox, oy, 'M ');
    if (outerPath === null) continue;

    const holes = polygon.polygon.holes;
    let pathData = outerPath;
    if (holes.length > 0) {
      const ringParts: string[] = [outerPath];
      for (let h = 0; h < holes.length; h++) {
        const holePath = ringToPath(holes[h], sx, sy, ox, oy, ' M ');
        if (holePath !== null) ringParts.push(holePath);
      }
      if (ringParts.length > 1) pathData = ringParts.join('');
    }

    // The `<pattern>` fill is the whole hatch; adding HatchGenerator lines drew it twice (#12641).
    parts.push(renderPolygonMarkup(polygon, pathData, sx, sy, ox, oy, pattern));
  }

  parts.push('  </g>\n');
  return parts.join('');
}

function renderPolygonMarkup(
  polygon: DrawingPolygon,
  pathData: string,
  sx: number,
  sy: number,
  ox: number,
  oy: number,
  pattern: HatchPattern,
): string {
  let fill: string;
  if (pattern.type === 'solid') {
    fill = pattern.fillColor || '#CCCCCC';
  } else if (pattern.type === 'glass') {
    fill = pattern.fillColor || 'rgba(200, 230, 255, 0.3)';
  } else if (pattern.type === 'none') {
    fill = 'none';
  } else {
    fill = `url(#hatch-${pattern.type})`;
  }

  const ids = `${entityIdAttr(polygon.entityId)} data-ifc-type="${escapeXml(polygon.ifcType)}"`.trimStart();
  const stroke = `stroke="${escapeXml(pattern.strokeColor)}" stroke-width="${pattern.lineWeight}"`;
  if (!polygon.outline) return `    <path d="${pathData}" fill="${fill}"\n          ${stroke}\n          ${ids}/>\n`;
  // Joined with a like cut it touches: filled whole, stroked only where it is the joined region's outline.
  const runParts: string[] = new Array(polygon.outline.length);
  for (let r = 0; r < polygon.outline.length; r++) {
    const { points, closed } = polygon.outline[r];
    const segs: string[] = new Array(points.length);
    for (let k = 0; k < points.length; k++) {
      const pt = points[k];
      segs[k] = `${k === 0 ? 'M' : 'L'} ${svgNum(pt.x * sx + ox)} ${svgNum(pt.y * sy + oy)}`;
    }
    runParts[r] = segs.join(' ') + (closed ? ' Z' : '');
  }
  const runs = runParts.join(' ');
  return `    <path d="${pathData}" fill="${fill}" stroke="none" ${ids}/>\n`
    + (runs ? `    <path d="${runs}" fill="none" ${stroke} stroke-linecap="round" ${ids} data-ifc-outline="joined"/>\n` : '');
}

function ringToPath(
  ring: Point2D[],
  sx: number,
  sy: number,
  ox: number,
  oy: number,
  firstPrefix: string,
): string | null {
  const len = ring.length;
  if (len === 0) return null;
  const p0 = ring[0];
  const x0 = p0.x * sx + ox;
  const y0 = p0.y * sy + oy;
  if (!Number.isFinite(x0) || !Number.isFinite(y0)) return null;

  const parts: string[] = new Array(len + 1);
  parts[0] = `${firstPrefix}${svgNum(x0)} ${svgNum(y0)}`;
  for (let i = 1; i < len; i++) {
    const p = ring[i];
    const x = p.x * sx + ox;
    const y = p.y * sy + oy;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    parts[i] = ` L ${svgNum(x)} ${svgNum(y)}`;
  }
  parts[len] = ' Z';
  return parts.join('');
}
