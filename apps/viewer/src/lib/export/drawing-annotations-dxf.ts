/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The drawing panel's markups as DXF layers: user text boxes, polygon-area
 * measurements and revision clouds, which the SVG export already draws. Sizes
 * are the SVG export's paper millimetres at the same effective scale, and
 * every point stays in drawing space so `exportToDXF`'s `coordinateTransform`
 * places it like the cut. Layers: `IFC-NOTES` (text), `IFC-NOTES-BOX`,
 * `IFC-AREAS`, `IFC-AREAS-TEXT`, `IFC-CLOUDS`, `IFC-CLOUDS-TEXT`.
 */

import type { DXFPolylineLayer, DXFText, DXFTextLayer } from '@ifc-lite/drawing-2d';
import type { CloudAnnotation2D, PolygonArea2DResult, Point2D, TextAnnotation2D } from '@/store/slices/drawing2DSlice';
import { generateCloudArcs } from '@/components/viewer/tools/cloudPathGenerator';
import { computePolygonCentroid, formatArea } from '@/components/viewer/tools/computePolygonArea';
import { svgExportMmToWorld } from '@/hooks/svgExportViewport';

export interface DrawingAnnotationsDxfInput {
  texts: readonly TextAnnotation2D[];
  areas: readonly PolygonArea2DResult[];
  clouds: readonly CloudAnnotation2D[];
  /** The SVG export's effective scale (`svgExportScale`). */
  effectiveScale: number;
  /** The SVG export's axis flips: visual right / down in drawing space is -x / -y when set. */
  flipX: boolean;
  flipY: boolean;
}

const CLOUD_ARC_SEGMENTS = 8;

/** Layers for `exportToDXF`'s `textLayers` / `polylineLayers`; empty layers are omitted. */
export function drawingAnnotationsDxf(input: DrawingAnnotationsDxfInput): { textLayers: DXFTextLayer[]; polylineLayers: DXFPolylineLayer[] } {
  const { texts, areas, clouds, effectiveScale, flipX, flipY } = input;
  const mm = (value: number): number => svgExportMmToWorld(value, effectiveScale);
  const right = flipX ? -1 : 1;
  const down = flipY ? -1 : 1;
  const direction = { x: right, y: 0 };
  const textLayers: DXFTextLayer[] = [];
  const polylineLayers: DXFPolylineLayer[] = [];
  const addText = (layers: DXFTextLayer[], name: string, color: string, text: DXFText): void => {
    const layer = layers.find(l => l.name === name);
    if (layer) (layer.texts as DXFText[]).push(text);
    else layers.push({ name, color, texts: [text] });
  };

  // Text boxes: same geometry as the SVG (top-left anchor, 2.5 mm text, 1 mm padding, 0.8 ascent, 1.3 leading).
  const noteBoxes: Point2D[][] = [];
  const fontSize = mm(2.5);
  const padding = mm(1);
  const lineHeight = fontSize * 1.3;
  for (const note of texts) {
    if (!note.text.trim()) continue;
    const lines = note.text.split('\n');
    const width = Math.max(...lines.map(l => l.length * fontSize * 0.6)) + padding * 2;
    const height = lines.length * lineHeight + padding * 2;
    const { x, y } = note.position;
    noteBoxes.push([{ x, y }, { x: x + right * width, y }, { x: x + right * width, y: y + down * height }, { x, y: y + down * height }]);
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      addText(textLayers, 'IFC-NOTES', '#000000', {
        position: { x: x + right * padding, y: y + down * (padding + fontSize * 0.8 + i * lineHeight) },
        text: line, height: fontSize, direction, keepUpright: true, hAlign: 'left', vAlign: 'baseline',
      });
    });
  }
  if (noteBoxes.length) polylineLayers.push({ name: 'IFC-NOTES-BOX', color: '#000000', polylines: noteBoxes });

  // Polygon-area measurements: outline plus the area label at the centroid.
  const outlines = areas.filter(a => a.points.length >= 3);
  if (outlines.length) polylineLayers.push({ name: 'IFC-AREAS', color: '#2196F3', polylines: outlines.map(a => a.points) });
  for (const area of outlines) {
    addText(textLayers, 'IFC-AREAS-TEXT', '#000000', {
      position: computePolygonCentroid(area.points), text: formatArea(area.area), height: mm(3),
      direction, keepUpright: true, hAlign: 'center', vAlign: 'middle',
    });
  }

  // Revision clouds: the scalloped border sampled to a closed polyline, label at the centre.
  const cloudLines: Point2D[][] = [];
  for (const cloud of clouds) {
    if (cloud.points.length < 2) continue;
    const [a, b] = cloud.points;
    const arcRadius = Math.min(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) * 0.15 || 0.2;
    const ring: Point2D[] = [];
    for (const arc of generateCloudArcs(a, b, arcRadius)) {
      const ux = (arc.end.x - arc.start.x) / (2 * arc.radius);
      const uy = (arc.end.y - arc.start.y) / (2 * arc.radius);
      for (let i = ring.length ? 1 : 0; i <= CLOUD_ARC_SEGMENTS; i++) {
        const t = (Math.PI * i) / CLOUD_ARC_SEGMENTS;
        // From the arc start, over the outward bulge (uy, -ux), to its end.
        ring.push({
          x: arc.center.x - ux * arc.radius * Math.cos(t) + uy * arc.radius * Math.sin(t),
          y: arc.center.y - uy * arc.radius * Math.cos(t) - ux * arc.radius * Math.sin(t),
        });
      }
    }
    ring.pop(); // the last arc ends where the first began; the polyline closes itself
    if (ring.length) cloudLines.push(ring);
    if (cloud.label) {
      addText(textLayers, 'IFC-CLOUDS-TEXT', '#E53935', {
        position: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, text: cloud.label, height: mm(3),
        direction, keepUpright: true, hAlign: 'center', vAlign: 'middle',
      });
    }
  }
  if (cloudLines.length) polylineLayers.push({ name: 'IFC-CLOUDS', color: '#E53935', polylines: cloudLines });

  return { textLayers, polylineLayers };
}
