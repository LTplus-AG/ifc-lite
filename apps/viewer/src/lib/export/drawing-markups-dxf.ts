/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The drawing panel's markups for DXF (#12678): polygon areas, text boxes and
 * revision clouds, sized and laid out the way `generateExportSVG` draws them,
 * each kind on its own layer. Points stay in drawing space, so the exporter
 * maps them with the cut. Fills (box background, area tint) are not written.
 */

import { dxfSheetFlips, type Drawing2D, type DXFExportOptions, type DXFPolylineLayer, type DXFText, type DXFTextLayer, type Point2D } from '@ifc-lite/drawing-2d';
import { computePolygonCentroid, formatArea } from '@/components/viewer/tools/computePolygonArea';
import { generateCloudArcs } from '@/components/viewer/tools/cloudPathGenerator';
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
  const mm = (paperMm: number) => paperMm * scale / 1000;
  const { right, down } = paperAxes(drawing, coordinateTransform);
  const at = (p: Point2D, r: number, d: number): Point2D => ({ x: p.x + right.x * r + down.x * d, y: p.y + right.y * r + down.y * d });
  const label = (position: Point2D, text: string, color: string): DXFText =>
    ({ position, text, height: mm(3), color, direction: right, keepUpright: true, hAlign: 'center', vAlign: 'middle' });

  const drawnAreas = areas.filter(a => a.points.length >= 3);
  const drawnClouds = clouds.filter(c => c.points.length >= 2);
  const font = mm(2.5);
  const padding = mm(1);
  const lineHeight = font * 1.3;
  const boxes = texts.filter(t => t.text.trim()).map(note => {
    const lines = note.text.split('\n');
    const width = Math.max(...lines.map(l => l.length * font * 0.6)) + padding * 2;
    const height = lines.length * lineHeight + padding * 2;
    const p = note.position;
    return {
      note,
      corners: [p, at(p, width, 0), at(p, width, height), at(p, 0, height)],
      lines: lines.map((text, i): DXFText => ({ position: at(p, padding, padding + font * 0.8 + i * lineHeight),
        text, height: font, color: note.color, direction: right, hAlign: 'left', vAlign: 'baseline' })),
    };
  });

  const layers: (DXFPolylineLayer & DXFTextLayer)[] = [
    { name: 'MARKUP-AREA', color: '#2196F3', polylines: drawnAreas.map(a => a.points),
      texts: drawnAreas.map(a => label(computePolygonCentroid(a.points), formatArea(a.area), '#000000')) },
    { name: 'MARKUP-TEXT', color: '#000000', polylines: boxes.map(b => b.corners), colors: boxes.map(b => b.note.borderColor),
      texts: boxes.flatMap(b => b.lines) },
    { name: 'MARKUP-CLOUD', color: '#E53935', polylines: drawnClouds.map(cloudOutline), colors: drawnClouds.map(c => c.color),
      texts: drawnClouds.filter(c => c.label).map(c => label(midpoint(c.points[0], c.points[1]), c.label, c.color)) },
  ].filter(layer => layer.polylines.length > 0);
  return { polylineLayers: layers, textLayers: layers.filter(layer => layer.texts.length > 0) };
}

/**
 * Paper right and down in drawing space for the DXF's own flips. A
 * `coordinateTransform` that mirrors (a flipped plan written in world
 * coordinates) turns right back, so text still reads left to right.
 */
function paperAxes(drawing: Drawing2D, transform: (p: Point2D) => Point2D): { right: Point2D; down: Point2D } {
  const { flipX, flipY } = dxfSheetFlips(drawing.config.plane);
  const o = transform({ x: 0, y: 0 });
  const ex = transform({ x: 1, y: 0 });
  const ey = transform({ x: 0, y: 1 });
  const mirrored = (ex.x - o.x) * (ey.y - o.y) - (ex.y - o.y) * (ey.x - o.x) < 0;
  return { right: { x: flipX !== mirrored ? -1 : 1, y: 0 }, down: { x: 0, y: flipY ? 1 : -1 } };
}

function midpoint(a: Point2D, b: Point2D): Point2D {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** The scalloped border the SVG draws, each half-circle sampled, bulging away from the rectangle. */
function cloudOutline(cloud: CloudAnnotation2D): Point2D[] {
  const [a, b] = cloud.points;
  const radius = Math.min(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) * 0.15 || 0.2;
  return generateCloudArcs(a, b, radius).flatMap(arc => {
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
