/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Screen-space 2D markup annotation renderers for `Drawing2DCanvas`:
 * polygon area measurements, text annotations, revision clouds, and selection
 * handles.
 */

import type { DrawingViewMapping } from '@/lib/drawing2d-markup/drawing-view-mapping';
import { formatDistance } from '../tools/formatDistance';
import { formatArea, computePolygonCentroid } from '../tools/computePolygonArea';
import { cloudArcRadius, drawCloudOnCanvas } from '../tools/cloudPathGenerator';
import type {
  PolygonArea2DResult,
  TextAnnotation2D,
  CloudAnnotation2D,
  Annotation2DTool,
  Point2D,
  SelectedAnnotation2D,
} from '@/store/slices/drawing2DSlice';
import type { Measure2DResultData } from '../Drawing2DCanvas';

const AREA_COLOR = '#2196F3';
const AREA_PREVIEW_COLOR = '#FF5722';
const CLOUD_PREVIEW_COLOR = '#E53935';
const SELECTION_COLOR = '#1976D2';
const LABEL_INK = '#000000';
const LABEL_SUBTLE = '#666666';
const HANDLE_FILL = '#ffffff';

interface MarkupScreenCoords {
  drawingToScreenX: (x: number) => number;
  drawingToScreenY: (y: number) => number;
  screenScale: number;
}

// Markup coordinates are in drawing metres, including when the cut is placed on a sheet.
export function markupScreenCoordinates(mapping: DrawingViewMapping): MarkupScreenCoords {
  return {
    drawingToScreenX: (x) => mapping.toScreen({ x, y: 0 }).x,
    drawingToScreenY: (y) => mapping.toScreen({ x: 0, y }).y,
    screenScale: mapping.pxPerMetre,
  };
}

interface MarkupAnnotationsInput {
  annotation2DActiveTool: Annotation2DTool;
  annotation2DCursorPos: Point2D | null;
  polygonAreaPoints: readonly Point2D[];
  polygonAreaResults: readonly PolygonArea2DResult[];
  textAnnotations: readonly TextAnnotation2D[];
  textAnnotationEditing: string | null;
  cloudAnnotationPoints: readonly Point2D[];
  cloudAnnotations: readonly CloudAnnotation2D[];
  measureResults: readonly Measure2DResultData[];
  selectedAnnotation: SelectedAnnotation2D | null;
  unitDisplayOverrides: Record<string, string>;
}

function drawPolygonAreas(
  ctx: CanvasRenderingContext2D,
  coords: MarkupScreenCoords,
  input: MarkupAnnotationsInput,
): void {
  const { drawingToScreenX, drawingToScreenY } = coords;
  const { polygonAreaResults, polygonAreaPoints, annotation2DActiveTool, annotation2DCursorPos, unitDisplayOverrides } = input;

  for (const result of polygonAreaResults) {
    if (result.points.length < 3) continue;
    const first = result.points[0];

    ctx.globalAlpha = 0.1;
    ctx.fillStyle = AREA_COLOR;
    ctx.beginPath();
    ctx.moveTo(drawingToScreenX(first.x), drawingToScreenY(first.y));
    for (let i = 1; i < result.points.length; i++) {
      ctx.lineTo(drawingToScreenX(result.points[i].x), drawingToScreenY(result.points[i].y));
    }
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.strokeStyle = AREA_COLOR;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 3]);
    ctx.beginPath();
    ctx.moveTo(drawingToScreenX(first.x), drawingToScreenY(first.y));
    for (let i = 1; i < result.points.length; i++) {
      ctx.lineTo(drawingToScreenX(result.points[i].x), drawingToScreenY(result.points[i].y));
    }
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = AREA_COLOR;
    for (const pt of result.points) {
      ctx.beginPath();
      ctx.arc(drawingToScreenX(pt.x), drawingToScreenY(pt.y), 3, 0, Math.PI * 2);
      ctx.fill();
    }

    const centroid = computePolygonCentroid(result.points);
    const cx = drawingToScreenX(centroid.x);
    const cy = drawingToScreenY(centroid.y);
    const areaText = formatArea(result.area);
    const perimText = `P: ${formatDistance(result.perimeter, unitDisplayOverrides)}`;

    ctx.font = 'bold 12px system-ui, sans-serif';
    const areaMetrics = ctx.measureText(areaText);
    ctx.font = '10px system-ui, sans-serif';
    const perimMetrics = ctx.measureText(perimText);
    const labelW = Math.max(areaMetrics.width, perimMetrics.width) + 12;
    const labelH = 32;

    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.fillRect(cx - labelW / 2, cy - labelH / 2, labelW, labelH);
    ctx.strokeStyle = AREA_COLOR;
    ctx.lineWidth = 1;
    ctx.strokeRect(cx - labelW / 2, cy - labelH / 2, labelW, labelH);

    ctx.fillStyle = LABEL_INK;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.fillText(areaText, cx, cy - 6);
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillStyle = LABEL_SUBTLE;
    ctx.fillText(perimText, cx, cy + 8);
  }

  if (polygonAreaPoints.length > 0 && annotation2DActiveTool === 'polygon-area') {
    const first = polygonAreaPoints[0];
    ctx.strokeStyle = AREA_PREVIEW_COLOR;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 3]);
    ctx.beginPath();
    ctx.moveTo(drawingToScreenX(first.x), drawingToScreenY(first.y));
    for (let i = 1; i < polygonAreaPoints.length; i++) {
      ctx.lineTo(drawingToScreenX(polygonAreaPoints[i].x), drawingToScreenY(polygonAreaPoints[i].y));
    }
    if (annotation2DCursorPos) {
      ctx.lineTo(drawingToScreenX(annotation2DCursorPos.x), drawingToScreenY(annotation2DCursorPos.y));
    }
    ctx.stroke();
    ctx.setLineDash([]);

    if (polygonAreaPoints.length >= 3 && annotation2DCursorPos) {
      ctx.globalAlpha = 0.08;
      ctx.fillStyle = AREA_PREVIEW_COLOR;
      ctx.beginPath();
      ctx.moveTo(drawingToScreenX(first.x), drawingToScreenY(first.y));
      for (let i = 1; i < polygonAreaPoints.length; i++) {
        ctx.lineTo(drawingToScreenX(polygonAreaPoints[i].x), drawingToScreenY(polygonAreaPoints[i].y));
      }
      ctx.lineTo(drawingToScreenX(annotation2DCursorPos.x), drawingToScreenY(annotation2DCursorPos.y));
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    ctx.fillStyle = AREA_PREVIEW_COLOR;
    for (const pt of polygonAreaPoints) {
      ctx.beginPath();
      ctx.arc(drawingToScreenX(pt.x), drawingToScreenY(pt.y), 4, 0, Math.PI * 2);
      ctx.fill();
    }

    if (polygonAreaPoints.length >= 3) {
      ctx.strokeStyle = AREA_PREVIEW_COLOR;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(drawingToScreenX(first.x), drawingToScreenY(first.y), 8, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

function drawTextAnnotations(
  ctx: CanvasRenderingContext2D,
  coords: MarkupScreenCoords,
  input: MarkupAnnotationsInput,
): void {
  const { drawingToScreenX, drawingToScreenY } = coords;
  for (const textAnnotation of input.textAnnotations) {
    if (textAnnotation.id === input.textAnnotationEditing) continue;
    if (!textAnnotation.text.trim()) continue;

    const sx = drawingToScreenX(textAnnotation.position.x);
    const sy = drawingToScreenY(textAnnotation.position.y);
    ctx.font = `${textAnnotation.fontSize}px system-ui, sans-serif`;
    const lines = textAnnotation.text.split('\n');
    const lineHeight = textAnnotation.fontSize * 1.3;
    let maxWidth = 0;
    for (const line of lines) {
      const m = ctx.measureText(line);
      if (m.width > maxWidth) maxWidth = m.width;
    }

    const padding = 6;
    const bgW = maxWidth + padding * 2;
    const bgH = lines.length * lineHeight + padding * 2;

    ctx.fillStyle = textAnnotation.backgroundColor;
    ctx.fillRect(sx, sy, bgW, bgH);
    ctx.strokeStyle = textAnnotation.borderColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(sx, sy, bgW, bgH);

    ctx.fillStyle = textAnnotation.color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], sx + padding, sy + padding + i * lineHeight);
    }
  }
}

function drawCloudAnnotations(
  ctx: CanvasRenderingContext2D,
  coords: MarkupScreenCoords,
  input: MarkupAnnotationsInput,
): void {
  const { drawingToScreenX, drawingToScreenY, screenScale } = coords;
  for (const cloud of input.cloudAnnotations) {
    if (cloud.points.length < 2) continue;
    const [p1, p2] = cloud.points;
    const arcRadius = cloudArcRadius(p1, p2);

    ctx.globalAlpha = 0.05;
    ctx.fillStyle = cloud.color;
    drawCloudOnCanvas(ctx, p1, p2, arcRadius, drawingToScreenX, drawingToScreenY, screenScale);
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.strokeStyle = cloud.color;
    ctx.lineWidth = 2;
    drawCloudOnCanvas(ctx, p1, p2, arcRadius, drawingToScreenX, drawingToScreenY, screenScale);
    ctx.stroke();

    if (cloud.label) {
      const labelX = drawingToScreenX((p1.x + p2.x) / 2);
      const labelY = drawingToScreenY((p1.y + p2.y) / 2);
      ctx.font = 'bold 12px system-ui, sans-serif';
      const lW = ctx.measureText(cloud.label).width + 10;
      const lH = 20;

      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.fillRect(labelX - lW / 2, labelY - lH / 2, lW, lH);
      ctx.strokeStyle = cloud.color;
      ctx.lineWidth = 1;
      ctx.strokeRect(labelX - lW / 2, labelY - lH / 2, lW, lH);

      ctx.fillStyle = cloud.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cloud.label, labelX, labelY);
    }
  }

  if (input.cloudAnnotationPoints.length === 1 && input.annotation2DCursorPos && input.annotation2DActiveTool === 'cloud') {
    const p1 = input.cloudAnnotationPoints[0];
    const p2 = input.annotation2DCursorPos;
    const sx1 = drawingToScreenX(p1.x);
    const sy1 = drawingToScreenY(p1.y);
    const sx2 = drawingToScreenX(p2.x);
    const sy2 = drawingToScreenY(p2.y);

    ctx.strokeStyle = CLOUD_PREVIEW_COLOR;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 3]);
    ctx.strokeRect(Math.min(sx1, sx2), Math.min(sy1, sy2), Math.abs(sx2 - sx1), Math.abs(sy2 - sy1));
    ctx.setLineDash([]);
  }
}

export function drawAnnotationSelection2D(
  ctx: CanvasRenderingContext2D,
  coords: MarkupScreenCoords,
  input: MarkupAnnotationsInput,
): void {
  const { selectedAnnotation } = input;
  if (!selectedAnnotation) return;
  const { drawingToScreenX, drawingToScreenY } = coords;
  const handleSize = 5;

  const drawSelectionRect = (x: number, y: number, w: number, h: number) => {
    const margin = 4;
    ctx.strokeStyle = SELECTION_COLOR;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x - margin, y - margin, w + margin * 2, h + margin * 2);
    ctx.setLineDash([]);

    ctx.fillStyle = HANDLE_FILL;
    ctx.strokeStyle = SELECTION_COLOR;
    ctx.lineWidth = 1.5;
    const corners = [
      [x - margin, y - margin],
      [x + w + margin, y - margin],
      [x - margin, y + h + margin],
      [x + w + margin, y + h + margin],
    ];
    for (const [cx, cy] of corners) {
      ctx.fillRect(cx - handleSize, cy - handleSize, handleSize * 2, handleSize * 2);
      ctx.strokeRect(cx - handleSize, cy - handleSize, handleSize * 2, handleSize * 2);
    }
  };

  switch (selectedAnnotation.type) {
    case 'measure': {
      const result = input.measureResults.find((r) => r.id === selectedAnnotation.id);
      if (result) {
        const sa = { x: drawingToScreenX(result.start.x), y: drawingToScreenY(result.start.y) };
        const sb = { x: drawingToScreenX(result.end.x), y: drawingToScreenY(result.end.y) };
        drawSelectionRect(Math.min(sa.x, sb.x), Math.min(sa.y, sb.y), Math.abs(sb.x - sa.x), Math.abs(sb.y - sa.y));
      }
      break;
    }
    case 'polygon': {
      const result = input.polygonAreaResults.find((r) => r.id === selectedAnnotation.id);
      if (result && result.points.length >= 3) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const pt of result.points) {
          const sx = drawingToScreenX(pt.x);
          const sy = drawingToScreenY(pt.y);
          if (sx < minX) minX = sx;
          if (sy < minY) minY = sy;
          if (sx > maxX) maxX = sx;
          if (sy > maxY) maxY = sy;
        }
        drawSelectionRect(minX, minY, maxX - minX, maxY - minY);
      }
      break;
    }
    case 'text': {
      const annotation = input.textAnnotations.find((a) => a.id === selectedAnnotation.id);
      if (annotation && annotation.text.trim()) {
        const sx = drawingToScreenX(annotation.position.x);
        const sy = drawingToScreenY(annotation.position.y);
        ctx.font = `${annotation.fontSize}px system-ui, sans-serif`;
        const lines = annotation.text.split('\n');
        const lineHeight = annotation.fontSize * 1.3;
        const padding = 6;
        let maxWidth = 0;
        for (const line of lines) {
          const m = ctx.measureText(line);
          if (m.width > maxWidth) maxWidth = m.width;
        }
        drawSelectionRect(sx, sy, maxWidth + padding * 2, lines.length * lineHeight + padding * 2);
      }
      break;
    }
    case 'cloud': {
      const cloud = input.cloudAnnotations.find((a) => a.id === selectedAnnotation.id);
      if (cloud && cloud.points.length >= 2) {
        const sp1x = drawingToScreenX(cloud.points[0].x);
        const sp1y = drawingToScreenY(cloud.points[0].y);
        const sp2x = drawingToScreenX(cloud.points[1].x);
        const sp2y = drawingToScreenY(cloud.points[1].y);
        drawSelectionRect(Math.min(sp1x, sp2x), Math.min(sp1y, sp2y), Math.abs(sp2x - sp1x), Math.abs(sp2y - sp1y));
      }
      break;
    }
  }
}

export function drawMarkupAnnotations2D(
  ctx: CanvasRenderingContext2D,
  coords: MarkupScreenCoords,
  input: MarkupAnnotationsInput,
): void {
  drawPolygonAreas(ctx, coords, input);
  drawTextAnnotations(ctx, coords, input);
  drawCloudAnnotations(ctx, coords, input);
}
