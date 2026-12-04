/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The drawing panel's markups for DXF (#12678): polygon areas, text boxes and
 * revision clouds, sized and laid out the way `generateExportSVG` draws them,
 * each kind on its own layer. Points stay in drawing space, so the exporter
 * maps them with the cut. Fills (box background, area tint) are not written.
 */

import { dxfPaperAxes, type Drawing2D, type DXFExportOptions, type DXFPolylineLayer, type DXFText, type DXFTextLayer, type Point2D } from '@ifc-lite/drawing-2d';
import { computePolygonCentroid, formatArea } from '@/components/viewer/tools/computePolygonArea';
import { cloudArcRadius, generateCloudArcs } from '@/components/viewer/tools/cloudPathGenerator';
import type { CloudAnnotation2D, PolygonArea2DResult, TextAnnotation2D } from '@/store/slices/drawing2DSlice';

export interface DrawingMarkups {
  areas: readonly PolygonArea2DResult[];
  texts: readonly TextAnnotation2D[];
  clouds: readonly CloudAnnotation2D[];
}

/** Segments per scallop; the SVG draws each as one half-circle arc. */
const SCALLOP_STEPS = 8;

/**
 * `scale` is the 1:N the SVG sizes its markup text at; `coordinateTransform`
 * is the one handed to `exportToDXF`.
 */
export function markupsDxf(
  { areas, texts, clouds }: DrawingMarkups,
  drawing: Drawing2D,
  scale: number,
  coordinateTransform: (p: Point2D) => Point2D,
): Required<Pick<DXFExportOptions, 'polylineLayers' | 'textLayers'>> {
  const { right, down, rightScale, downScale } = dxfPaperAxes(drawing.config.plane, coordinateTransform);
  const mm = (paperMm: number) => paperMm * scale / 1000;
  const at = (p: Point2D, r: number, d: number): Point2D => ({ x: p.x + right.x * r + down.x * d, y: p.y + right.y * r + down.y * d });
  const label = (position: Point2D, text: string, color: string): DXFText =>
    ({ position, text, height: mm(3) * downScale, color, direction: right, keepUpright: true, hAlign: 'center', vAlign: 'middle' });

  const drawnAreas = areas.filter(a => a.points.length >= 3);
  const drawnClouds = clouds.filter(c => c.points.length >= 2);
  const font = mm(2.5);
  const padding = mm(1);
  const lineHeight = font * 1.3;
  const boxes = texts.filter(t => t.text.trim()).map(note => {
    const lines = note.text.split('\n');
    // Glyphs scale with downScale in the output; widen the box to match when the axes differ.
    const width = Math.max(...lines.map(l => l.length * font * 0.6)) * downScale / rightScale + padding * 2;
    const height = lines.length * lineHeight + padding * 2;
    const p = note.position;
    return {
      note,
      corners: [p, at(p, width, 0), at(p, width, height), at(p, 0, height)],
      lines: lines.map((text, i): DXFText => ({ position: at(p, padding, padding + font * 0.8 + i * lineHeight),
        text, height: font * downScale, color: note.color, direction: right, hAlign: 'left', vAlign: 'baseline' })),
    };
  });

  const layers: (DXFPolylineLayer & DXFTextLayer)[] = [
    { name: 'MARKUP-AREA', color: '#2196F3', dashed: true, polylines: drawnAreas.map(a => a.points),
      texts: drawnAreas.map(a => label(computePolygonCentroid(a.points), formatArea(a.area), '#000000')) },
    { name: 'MARKUP-TEXT', color: '#000000', polylines: boxes.map(b => b.corners), colors: boxes.map(b => b.note.borderColor),
      texts: boxes.flatMap(b => b.lines) },
    { name: 'MARKUP-CLOUD', color: '#E53935', polylines: drawnClouds.map(cloudOutline), colors: drawnClouds.map(c => c.color),
      texts: drawnClouds.filter(c => c.label).map(c => label({ x: (c.points[0].x + c.points[1].x) / 2, y: (c.points[0].y + c.points[1].y) / 2 }, c.label, c.color)) },
  ].filter(layer => layer.polylines.length > 0);
  return { polylineLayers: layers, textLayers: layers.filter(layer => layer.texts.length > 0) };
}

/** The scalloped border the SVG draws, each half-circle sampled, bulging away from the rectangle. */
function cloudOutline(cloud: CloudAnnotation2D): Point2D[] {
  const [a, b] = cloud.points;
  return generateCloudArcs(a, b, cloudArcRadius(a, b)).flatMap(arc => {
    const ux = (arc.end.x - arc.start.x) / (2 * arc.radius);
    const uy = (arc.end.y - arc.start.y) / (2 * arc.radius);
    // The corners run min-to-max, so (uy, -ux) points out of the rectangle.
    return Array.from({ length: SCALLOP_STEPS }, (_, k) => {
      const phi = (Math.PI * k) / SCALLOP_STEPS;
      const along = -Math.cos(phi) * arc.radius;
      const out = Math.sin(phi) * arc.radius;
      return { x: arc.center.x + ux * along + uy * out, y: arc.center.y + uy * along - ux * out };
    });
  });
}
