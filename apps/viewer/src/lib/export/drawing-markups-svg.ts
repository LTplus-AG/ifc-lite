/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The drawing panel's markups for the direct (non-sheet) SVG export: polygon
 * areas, text boxes and revision clouds, in drawing space with the export's
 * axis flips applied. `mmToModel` sizes paper millimetres in model units.
 */

import { escapeXml, svgNum } from '@ifc-lite/drawing-2d';
import { svgStrokeWidth } from '@/hooks/svgExportViewport';
import { computePolygonCentroid, formatArea } from '@/components/viewer/tools/computePolygonArea';
import { cloudArcRadius, generateCloudSVGPath } from '@/components/viewer/tools/cloudPathGenerator';
import type { DrawingMarkups } from './drawing-markups-dxf';

export function markupsSvg(
  { areas, texts, clouds }: DrawingMarkups,
  flipX: boolean,
  flipY: boolean,
  mmToModel: (mm: number) => number,
): string {
  let svg = '';

  // Polygon area measurements
  if (areas.length > 0) {
    svg += '  <g id="polygon-area-measurements">\n';
    for (const result of areas) {
      if (result.points.length < 3) continue;
      const pointsStr = result.points.map(p => {
        const pt = { x: flipX ? -p.x : p.x, y: flipY ? -p.y : p.y };
        return `${svgNum(pt.x, 4)},${svgNum(pt.y, 4)}`;
      }).join(' ');

      const measureColor = '#2196F3';
      const lineWidth = mmToModel(0.3);

      svg += `    <polygon points="${pointsStr}" fill="rgba(33,150,243,0.1)" stroke="${measureColor}" stroke-width="${svgStrokeWidth(lineWidth)}" stroke-dasharray="${svgNum(mmToModel(1), 4)} ${svgNum(mmToModel(0.5), 4)}"/>\n`;

      // Label at centroid
      const centroid = computePolygonCentroid(result.points);
      const ct = { x: flipX ? -centroid.x : centroid.x, y: flipY ? -centroid.y : centroid.y };
      const areaText = formatArea(result.area);
      const fontSize = mmToModel(3);

      svg += `    <text x="${svgNum(ct.x, 4)}" y="${svgNum(ct.y, 4)}" font-family="Arial, sans-serif" font-size="${svgNum(fontSize, 4)}" fill="#000000" text-anchor="middle" dominant-baseline="middle" font-weight="bold">${escapeXml(areaText)}</text>\n`;
    }
    svg += '  </g>\n';
  }

  // Text annotations
  if (texts.length > 0) {
    svg += '  <g id="text-annotations">\n';
    for (const annotation of texts) {
      if (!annotation.text.trim()) continue;
      const pt = { x: flipX ? -annotation.position.x : annotation.position.x, y: flipY ? -annotation.position.y : annotation.position.y };
      const fontSize = mmToModel(2.5);
      const padding = mmToModel(1);
      const lines = annotation.text.split('\n');
      const lineHeight = fontSize * 1.3;
      const approxWidth = Math.max(...lines.map(l => l.length * fontSize * 0.6)) + padding * 2;
      const height = lines.length * lineHeight + padding * 2;

      svg += `    <rect x="${svgNum(pt.x, 4)}" y="${svgNum(pt.y, 4)}" width="${svgNum(approxWidth, 4)}" height="${svgNum(height, 4)}" fill="${escapeXml(annotation.backgroundColor)}" stroke="${escapeXml(annotation.borderColor)}" stroke-width="${svgStrokeWidth(mmToModel(0.15))}"/>\n`;
      for (let i = 0; i < lines.length; i++) {
        svg += `    <text x="${svgNum((pt.x + padding), 4)}" y="${svgNum((pt.y + padding + fontSize * 0.8 + i * lineHeight), 4)}" font-family="Arial, sans-serif" font-size="${svgNum(fontSize, 4)}" fill="${escapeXml(annotation.color)}">${escapeXml(lines[i])}</text>\n`;
      }
    }
    svg += '  </g>\n';
  }

  // Revision clouds
  if (clouds.length > 0) {
    svg += '  <g id="cloud-annotations">\n';
    for (const cloud of clouds) {
      if (cloud.points.length < 2) continue;
      const arcRadius = cloudArcRadius(cloud.points[0], cloud.points[1]);

      const transformX = (x: number) => flipX ? -x : x;
      const transformY = (y: number) => flipY ? -y : y;
      const pathData = generateCloudSVGPath(cloud.points[0], cloud.points[1], arcRadius, transformX, transformY);
      const lineWidth = mmToModel(0.4);

      svg += `    <path d="${pathData}" fill="rgba(229,57,53,0.05)" stroke="${escapeXml(cloud.color)}" stroke-width="${svgStrokeWidth(lineWidth)}"/>\n`;

      if (cloud.label) {
        const cx = transformX((cloud.points[0].x + cloud.points[1].x) / 2);
        const cy = transformY((cloud.points[0].y + cloud.points[1].y) / 2);
        const fontSize = mmToModel(3);
        svg += `    <text x="${svgNum(cx, 4)}" y="${svgNum(cy, 4)}" font-family="Arial, sans-serif" font-size="${svgNum(fontSize, 4)}" fill="${escapeXml(cloud.color)}" text-anchor="middle" dominant-baseline="middle" font-weight="bold">${escapeXml(cloud.label)}</text>\n`;
      }
    }
    svg += '  </g>\n';
  }

  return svg;
}
