/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * SVG Exporter - Export 2D drawings to SVG format
 *
 * Generates architectural-quality SVG output with:
 * - Proper line weights and styles
 * - Hatch patterns
 * - Layer organization
 * - Scale and paper size handling
 */

import { escapeXml } from './xml-escape.js';
import type { Drawing2D, DrawingLine, DrawingPolygon, Bounds2D } from './types.js';
import { createHatchPatternDefs } from './svg-hatch-patterns.js';
import {
  getLineStyle,
  PAPER_SIZES,
  COMMON_SCALES,
  type PaperSize,
  type DrawingScale,
} from './styles.js';
import {
  computeTransform, scaleLabel, sheetFlipsX, sheetFlipsY, transformPoint,
} from './svg-transform.js';
import { createPlanSymbolLayer } from './svg-plan-symbols.js';
import { createAnnotationTextLayer } from './svg-annotation-text.js';
import { createAnnotationFillLayer } from './svg-annotation-fill.js';
import { annotationFitBounds } from './annotation-fit-bounds.js';
import { gridSymbolLayerSvg } from './grid-symbols.js';
import { computeTransformForLevelMarkers, createLevelMarkerLayer } from './svg-level-markers.js';
import { withoutSymbolizedBodies } from './symbols/symbolized-bodies.js';
import { createSvgUnderlayLayer, type SVGUnderlayOptions } from './svg-underlay-layer.js';
import { renderSvgHatchingLayer, renderSvgLineLayer, type LineStyleCache } from './svg-geometry-layers.js';

// ═══════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════

export interface SVGExportOptions {
  /** Paper size */
  paperSize?: PaperSize;
  /** Drawing scale (e.g., { name: '1:100', factor: 100 }) */
  scale?: DrawingScale;
  /** Padding around drawing in mm */
  padding?: number;
  /** Include hidden lines */
  showHiddenLines?: boolean;
  /** Include hatching */
  showHatching?: boolean;
  /** Include title block */
  showTitleBlock?: boolean;
  /** Drawing title */
  title?: string;
  /** Project name */
  projectName?: string;
  /** Background color (default: white) */
  backgroundColor?: string;
  /**
   * Declared but never read. `export()` does not destructure `units` and no
   * other code path consults it, so setting it has no effect on the emitted
   * SVG. The exporter emits no dimension annotations at all, and the sheet
   * itself is always sized in millimetres (`width="…mm"`), so there is no
   * substitute option to reach for. Slated for removal; see issue #2731.
   *
   * @deprecated Ignored by the exporter — see above.
   */
  units?: 'mm' | 'm';
  /** DXF reference underlays rendered beneath the drawing (issue #1782) */
  underlays?: SVGUnderlayOptions[];
}

// ═══════════════════════════════════════════════════════════════════════════
// SVG EXPORTER CLASS
// ═══════════════════════════════════════════════════════════════════════════

/** `drawing.config.scale` is any positive number, not just the ten
 *  {@link COMMON_SCALES} presets; a `.find()` miss (a custom scale) must
 *  build a synthetic `DrawingScale`, not fall to the same 1:50 as "absent". */
function resolveDrawingScale(configScale: number): DrawingScale {
  const common = COMMON_SCALES.find((s) => s.factor === configScale);
  if (common) return common;
  return Number.isFinite(configScale) && configScale > 0
    ? { name: `1:${configScale}`, factor: configScale, useCase: 'Custom scale' }
    : COMMON_SCALES[5];
}

export class SVGExporter {
  /**
   * Export a 2D drawing to SVG string
   */
  export(source: Drawing2D, options: SVGExportOptions = {}): string {
    const drawing = withoutSymbolizedBodies(source); // a door symbol stands in for its body
    const {
      paperSize = PAPER_SIZES.A3_LANDSCAPE,
      scale = resolveDrawingScale(drawing.config.scale),
      padding = 20,
      showHiddenLines = true,
      showHatching = true,
      showTitleBlock = false,
      title = 'Section',
      projectName = '',
      backgroundColor = '#FFFFFF',
      underlays = [],
    } = options;

    const transform = computeTransformForLevelMarkers(
      annotationFitBounds(drawing),
      drawing.levelMarkers,
      paperSize,
      scale,
      padding,
      sheetFlipsY(drawing.config.plane),
      sheetFlipsX(drawing.config.plane),
      showTitleBlock ? 65 : 0,
    );

    const parts: string[] = [
      this.createHeader(paperSize, backgroundColor),
      this.createDefs(),
    ];

    // Layer: DXF reference underlays (bottom-most, issue #1782)
    for (let i = 0; i < underlays.length; i++) {
      parts.push(createSvgUnderlayLayer(underlays[i], transform));
    }

    // Layer: Hatching (bottom)
    if (showHatching && drawing.cutPolygons.length > 0) {
      parts.push(renderSvgHatchingLayer(drawing.cutPolygons, transform));
    }
    parts.push(createAnnotationFillLayer(drawing.annotationFills ?? [], (p) => transformPoint(p, transform), 0.18)); // authored fills, under the linework

    // Partition lines into SVG layers in a single pass.
    const hiddenLines: DrawingLine[] = [];
    const projectionLines: DrawingLine[] = [];
    const featureLines: DrawingLine[] = [];
    const cutLines: DrawingLine[] = [];
    const annotationLines: DrawingLine[] = [];
    const lines = drawing.lines;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.visibility === 'hidden') {
        if (showHiddenLines) hiddenLines.push(l);
      } else {
        const cat = l.category;
        if (cat === 'projection') projectionLines.push(l);
        else if (cat === 'silhouette' || cat === 'crease' || cat === 'boundary') featureLines.push(l);
        else if (cat === 'cut') cutLines.push(l);
        else if (cat === 'annotation') annotationLines.push(l);
        else if (cat === 'hidden' && showHiddenLines) hiddenLines.push(l);
      }
    }

    const lineStyleCache: LineStyleCache = new Map();

    // Layer: Hidden lines
    if (hiddenLines.length > 0) {
      parts.push(renderSvgLineLayer('hidden-lines', hiddenLines, transform, 'Hidden Lines', lineStyleCache));
    }

    // Layer: Projection lines
    if (projectionLines.length > 0) {
      parts.push(renderSvgLineLayer('projection-lines', projectionLines, transform, 'Projection', lineStyleCache));
    }

    // Layer: Silhouettes and creases
    if (featureLines.length > 0) {
      parts.push(renderSvgLineLayer('feature-lines', featureLines, transform, 'Feature Edges', lineStyleCache));
    }

    // Layer: Cut lines (top)
    if (cutLines.length > 0) {
      parts.push(renderSvgLineLayer('cut-lines', cutLines, transform, 'Cut Lines', lineStyleCache));
    }

    // Layer: Annotation lines
    if (annotationLines.length > 0) {
      parts.push(renderSvgLineLayer('annotation-lines', annotationLines, transform, 'Annotations', lineStyleCache));
    }
    parts.push(
      createPlanSymbolLayer(drawing.planSymbols ?? [], transform),
      createAnnotationTextLayer(drawing.annotationTexts ?? [], (p) => transformPoint(p, transform)),
      gridSymbolLayerSvg(drawing.gridSymbols ?? [], (p) => transformPoint(p, transform), transform.scale, getLineStyle('projection').weight),
      createLevelMarkerLayer(drawing.levelMarkers ?? [], transform),
    );

    // Title block
    if (showTitleBlock) {
      parts.push(this.createTitleBlock(paperSize, title, projectName, scaleLabel(scale, transform)));
    }

    parts.push('</svg>');

    return parts.join('');
  }

  /**
   * Export just the cut polygons with hatching (for section fills)
   */
  exportPolygons(polygons: DrawingPolygon[], bounds: Bounds2D, options: SVGExportOptions = {}): string {
    const {
      paperSize = PAPER_SIZES.A3_LANDSCAPE,
      scale = COMMON_SCALES[5],
      padding = 20,
      backgroundColor = '#FFFFFF',
    } = options;

    const transform = computeTransform(bounds, paperSize, scale, padding);

    return [
      this.createHeader(paperSize, backgroundColor),
      this.createDefs(),
      renderSvgHatchingLayer(polygons, transform),
      '</svg>',
    ].join('');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PRIVATE METHODS
  // ═══════════════════════════════════════════════════════════════════════════

  private createHeader(paperSize: PaperSize, backgroundColor: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
     width="${paperSize.width}mm"
     height="${paperSize.height}mm"
     viewBox="0 0 ${paperSize.width} ${paperSize.height}">
  <rect width="100%" height="100%" fill="${escapeXml(backgroundColor)}"/>
`;
  }

  private createDefs(): string {
    return `  <defs>\n${createHatchPatternDefs()}  </defs>\n`;
  }

  private createTitleBlock(
    paperSize: PaperSize,
    title: string,
    projectName: string,
    // Not `scaleLabel`: that name now belongs to the imported function from
    // ./svg-transform.js, and shadowing it here would read as a call site.
    scaleText: string
  ): string {
    const blockWidth = 180;
    const blockHeight = 50;
    const x = paperSize.width - blockWidth - 10;
    const y = paperSize.height - blockHeight - 10;

    return `  <g id="title-block">
    <rect x="${x}" y="${y}" width="${blockWidth}" height="${blockHeight}"
          fill="white" stroke="black" stroke-width="0.5"/>
    <line x1="${x}" y1="${y + 20}" x2="${x + blockWidth}" y2="${y + 20}" stroke="black" stroke-width="0.3"/>
    <line x1="${x}" y1="${y + 35}" x2="${x + blockWidth}" y2="${y + 35}" stroke="black" stroke-width="0.3"/>
    <line x1="${x + 100}" y1="${y + 20}" x2="${x + 100}" y2="${y + blockHeight}" stroke="black" stroke-width="0.3"/>
    <text x="${x + 5}" y="${y + 14}" font-family="Arial" font-size="10" font-weight="bold">${escapeXml(title)}</text>
    <text x="${x + 5}" y="${y + 30}" font-family="Arial" font-size="8">${escapeXml(projectName)}</text>
    <text x="${x + 5}" y="${y + 45}" font-family="Arial" font-size="8">Scale: ${escapeXml(scaleText)}</text>
    <text x="${x + 105}" y="${y + 30}" font-family="Arial" font-size="7">Date:</text>
    <text x="${x + 105}" y="${y + 45}" font-family="Arial" font-size="7">${new Date().toLocaleDateString()}</text>
  </g>\n`;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// CONVENIENCE FUNCTION
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Export a Drawing2D to SVG string
 */
export function exportToSVG(drawing: Drawing2D, options?: SVGExportOptions): string {
  const exporter = new SVGExporter();
  return exporter.export(drawing, options);
}
