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

import { escapeXml, entityIdAttr, svgNum } from './xml-escape.js';
import { styleCategoryOf, type Drawing2D, type DrawingLine, type DrawingPolygon, type Point2D, type Bounds2D } from './types.js';
import { createHatchPatternDefs } from './svg-hatch-patterns.js';
import {
  getLineStyle,
  getHatchPattern,
  PAPER_SIZES,
  COMMON_SCALES,
  type PaperSize,
  type DrawingScale,
  type HatchPattern,
} from './styles.js';
import {
  computeTransform, scaleLabel, sheetFlipsX, sheetFlipsY, transformPoint, type Transform2D,
} from './svg-transform.js';
import { createPlanSymbolLayer } from './svg-plan-symbols.js';
import { createAnnotationTextLayer } from './svg-annotation-text.js';
import { createAnnotationFillLayer } from './svg-annotation-fill.js';
import { annotationFitBounds } from './annotation-fit-bounds.js';
import { gridSymbolLayerSvg } from './grid-symbols.js';
import { computeTransformForLevelMarkers, createLevelMarkerLayer } from './svg-level-markers.js';
import { applyDxfPlacement } from './dxf/convert.js';
import { dxfTextLineOffset } from './dxf/text-layout.js';
import { withoutSymbolizedBodies } from './symbols/symbolized-bodies.js';
import { DEFAULT_DXF_PLACEMENT, type DxfPlacement, type DxfUnderlay } from './dxf/types.js';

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

/** One DXF reference underlay to composite under the drawing. */
export interface SVGUnderlayOptions {
  underlay: DxfUnderlay;
  /** Placement in drawing space; identity when omitted. */
  placement?: DxfPlacement;
  /** Per-layer visibility override; falls back to the DXF layer state. */
  layerVisibility?: Record<string, boolean>;
  /** Overall opacity (default 1). */
  opacity?: number;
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

    // Build SVG
    let svg = this.createHeader(paperSize, backgroundColor);
    svg += this.createDefs();

    // Layer: DXF reference underlays (bottom-most, issue #1782)
    for (const underlayOptions of underlays) {
      svg += this.createUnderlayLayer(underlayOptions, transform);
    }

    // Layer: Hatching (bottom)
    if (showHatching && drawing.cutPolygons.length > 0) {
      svg += this.createHatchingLayer(drawing.cutPolygons, transform);
    }
    svg += createAnnotationFillLayer(drawing.annotationFills ?? [], (p) => transformPoint(p, transform), 0.18); // authored fills, under the linework

    // Layer: Hidden lines
    if (showHiddenLines) {
      const hiddenLines = drawing.lines.filter((l) => l.visibility === 'hidden');
      if (hiddenLines.length > 0) {
        svg += this.createLineLayer('hidden-lines', hiddenLines, transform, 'Hidden Lines');
      }
    }

    // Layer: Projection lines
    const projectionLines = drawing.lines.filter(
      (l) => l.category === 'projection' && l.visibility !== 'hidden'
    );
    if (projectionLines.length > 0) {
      svg += this.createLineLayer('projection-lines', projectionLines, transform, 'Projection');
    }

    // Layer: Silhouettes and creases
    const featureLines = drawing.lines.filter((l) =>
      (l.category === 'silhouette' || l.category === 'crease' || l.category === 'boundary') && l.visibility !== 'hidden');
    if (featureLines.length > 0) {
      svg += this.createLineLayer('feature-lines', featureLines, transform, 'Feature Edges');
    }

    // Layer: Cut lines (top)
    const cutLines = drawing.lines.filter((l) => l.category === 'cut' && l.visibility !== 'hidden');
    if (cutLines.length > 0) {
      svg += this.createLineLayer('cut-lines', cutLines, transform, 'Cut Lines');
    }
    svg += createPlanSymbolLayer(drawing.planSymbols ?? [], transform);
    svg += createAnnotationTextLayer(drawing.annotationTexts ?? [], (p) => transformPoint(p, transform));
    svg += gridSymbolLayerSvg(drawing.gridSymbols ?? [], (p) => transformPoint(p, transform), transform.scale, getLineStyle('projection').weight);
    svg += createLevelMarkerLayer(drawing.levelMarkers ?? [], transform);

    // Title block
    if (showTitleBlock) {
      svg += this.createTitleBlock(paperSize, title, projectName, scaleLabel(scale, transform));
    }

    svg += '</svg>';

    return svg;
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

    let svg = this.createHeader(paperSize, backgroundColor);
    svg += this.createDefs();
    svg += this.createHatchingLayer(polygons, transform);
    svg += '</svg>';

    return svg;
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

  private createLineLayer(
    id: string,
    lines: DrawingLine[],
    transform: Transform2D,
    label: string
  ): string {
    let layer = `  <g id="${id}" inkscape:label="${label}" inkscape:groupmode="layer">\n`;

    for (const line of lines) {
      layer += this.renderLine(line, transform);
    }

    layer += '  </g>\n';
    return layer;
  }

  private renderLine(line: DrawingLine, transform: Transform2D): string {
    const style = getLineStyle(styleCategoryOf(line), line.ifcType);
    const p0 = transformPoint(line.line.start, transform);
    const p1 = transformPoint(line.line.end, transform);

    const dashArray =
      style.dashPattern.length > 0 ? ` stroke-dasharray="${style.dashPattern.join(' ')}"` : '';

    return `    <line x1="${svgNum(p0.x)}" y1="${svgNum(p0.y)}" x2="${svgNum(p1.x)}" y2="${svgNum(p1.y)}"
          stroke="${escapeXml(style.color)}" stroke-width="${style.weight}"
          stroke-linecap="${style.lineCap}"${dashArray}
          ${entityIdAttr(line.entityId)} data-ifc-type="${escapeXml(line.ifcType)}"/>\n`;
  }

  private createHatchingLayer(
    polygons: DrawingPolygon[],
    transform: Transform2D
  ): string {
    let layer = '  <g id="hatching" inkscape:label="Hatching" inkscape:groupmode="layer">\n';

    const drawableRing = (ring: Point2D[]): boolean => ring.length > 0 && ring.every(point => {
      const paper = transformPoint(point, transform);
      return Number.isFinite(paper.x) && Number.isFinite(paper.y);
    });

    for (const polygon of polygons) {
      const pattern = getHatchPattern(polygon.ifcType);
      if (pattern.type === 'none' || !drawableRing(polygon.polygon.outer)) continue;

      // Leave out a hole that does not map to finite paper points (#11467).
      const holes = polygon.polygon.holes.filter(drawableRing);
      const drawable = holes.length === polygon.polygon.holes.length
        ? polygon
        : { ...polygon, polygon: { outer: polygon.polygon.outer, holes } };
      // The `<pattern>` fill is the whole hatch; adding HatchGenerator lines drew it twice (#12641).
      layer += this.renderPolygon(drawable, transform, pattern);
    }

    layer += '  </g>\n';
    return layer;
  }

  private renderPolygon(
    polygon: DrawingPolygon,
    transform: Transform2D,
    pattern: HatchPattern
  ): string {
    const pathData = this.polygonToPath(polygon.polygon, transform);

    let fill: string;
    if (pattern.type === 'solid') {
      fill = pattern.fillColor || '#CCCCCC';
    } else if (pattern.type === 'glass') {
      fill = pattern.fillColor || 'rgba(200, 230, 255, 0.3)';
    } else if (pattern.type === 'none') {
      fill = 'none';
    } else {
      // Use pattern fill
      fill = `url(#hatch-${pattern.type})`;
    }

    const ids = `${entityIdAttr(polygon.entityId)} data-ifc-type="${escapeXml(polygon.ifcType)}"`.trimStart();
    const stroke = `stroke="${escapeXml(pattern.strokeColor)}" stroke-width="${pattern.lineWeight}"`;
    if (!polygon.outline) return `    <path d="${pathData}" fill="${fill}"\n          ${stroke}\n          ${ids}/>\n`;
    // Joined with a like cut it touches: filled whole, stroked only where it is the joined region's outline.
    const runs = polygon.outline.map(({ points, closed }) => points.map((point, i) => {
      const p = transformPoint(point, transform);
      return `${i === 0 ? 'M' : 'L'} ${svgNum(p.x)} ${svgNum(p.y)}`;
    }).join(' ') + (closed ? ' Z' : '')).join(' ');
    return `    <path d="${pathData}" fill="${fill}" stroke="none" ${ids}/>\n`
      + (runs ? `    <path d="${runs}" fill="none" ${stroke} stroke-linecap="round" ${ids} data-ifc-outline="joined"/>\n` : '');
  }

  private polygonToPath(polygon: { outer: Point2D[]; holes: Point2D[][] }, transform: Transform2D): string {
    let path = '';

    // Outer boundary
    if (polygon.outer.length > 0) {
      const first = transformPoint(polygon.outer[0], transform);
      path += `M ${svgNum(first.x)} ${svgNum(first.y)}`;
      for (let i = 1; i < polygon.outer.length; i++) {
        const p = transformPoint(polygon.outer[i], transform);
        path += ` L ${svgNum(p.x)} ${svgNum(p.y)}`;
      }
      path += ' Z';
    }

    // Holes
    for (const hole of polygon.holes) {
      if (hole.length > 0) {
        const first = transformPoint(hole[0], transform);
        path += ` M ${svgNum(first.x)} ${svgNum(first.y)}`;
        for (let i = 1; i < hole.length; i++) {
          const p = transformPoint(hole[i], transform);
          path += ` L ${svgNum(p.x)} ${svgNum(p.y)}`;
        }
        path += ' Z';
      }
    }

    return path;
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

  /**
   * Render one DXF reference underlay as an SVG layer group (issue #1782).
   * Underlay geometry is in world plan coordinates (metres, +Y = north);
   * it maps to plan drawing space (`x, -y`), takes the user placement,
   * then goes through the shared drawing → paper transform. Note this
   * assumes the Drawing2D was generated without a render-frame origin
   * shift; shifted/georeferenced pipelines (like the viewer) must handle
   * the shift themselves before calling into SVG export.
   */
  private createUnderlayLayer(options: SVGUnderlayOptions, transform: Transform2D): string {
    const { underlay, placement = DEFAULT_DXF_PLACEMENT, layerVisibility = {}, opacity = 1 } = options;
    const mapPoint = (p: Point2D): Point2D =>
      transformPoint(applyDxfPlacement({ x: p.x, y: -p.y }, placement), transform);
    const groupId = `dxf-${underlay.name.replace(/[^A-Za-z0-9_-]/g, '_')}`;

    let layer = `  <g id="${escapeXml(groupId)}" inkscape:label="${escapeXml(underlay.name)}" inkscape:groupmode="layer" opacity="${opacity}">\n`;

    for (const dxfLayer of underlay.layers) {
      const visible = layerVisibility[dxfLayer.name] ?? dxfLayer.visible;
      if (!visible) continue;
      layer += `    <g data-dxf-layer="${escapeXml(dxfLayer.name)}">\n`;

      for (const fill of dxfLayer.fills) {
        let d = '';
        const rings = [fill.polygon.outer, ...fill.polygon.holes];
        for (const ring of rings) {
          if (ring.length === 0) continue;
          const first = mapPoint(ring[0]);
          d += `${d ? ' ' : ''}M ${svgNum(first.x)} ${svgNum(first.y)}`;
          for (let i = 1; i < ring.length; i++) {
            const p = mapPoint(ring[i]);
            d += ` L ${svgNum(p.x)} ${svgNum(p.y)}`;
          }
          d += ' Z';
        }
        const fillColor = fill.color ?? dxfLayer.color;
        const fillOpacity = fill.pattern ? 0.25 : 1;
        layer += `      <path d="${d}" fill="${fillColor}" fill-opacity="${fillOpacity}" fill-rule="evenodd" stroke="none"/>\n`;
      }

      for (const path of dxfLayer.paths) {
        if (path.points.length < 2) continue;
        const pts = path.points.map(mapPoint);
        const pointsAttr = pts.map((p) => `${svgNum(p.x)},${svgNum(p.y)}`).join(' ');
        const tag = path.closed ? 'polygon' : 'polyline';
        const strokeWidth = path.widthMm ?? 0.18;
        const dash = path.dashed ? ` stroke-dasharray="${svgNum(strokeWidth * 6)} ${svgNum(strokeWidth * 4)}"` : '';
        layer += `      <${tag} points="${pointsAttr}" fill="none" stroke="${escapeXml(path.color ?? dxfLayer.color)}" stroke-width="${svgNum(strokeWidth)}" stroke-linecap="round"${dash}/>\n`;
      }

      for (const text of dxfLayer.texts) {
        if (!text.text.trim()) continue;
        const anchor = mapPoint(text.position);
        const tip = mapPoint({ x: text.position.x + text.dirX, y: text.position.y + text.dirY });
        const angle = (Math.atan2(tip.y - anchor.y, tip.x - anchor.x) * 180) / Math.PI;
        // Placement scales geometry through mapPoint; the font height must
        // follow or labels detach from their linework.
        const heightMm = text.height * placement.scale * transform.scale;
        const anchorAttr = text.align === 'center' ? 'middle' : text.align === 'right' ? 'end' : 'start';
        const baseline =
          text.valign === 'bottom' ? 'text-after-edge'
            : text.valign === 'middle' ? 'central'
              : text.valign === 'top' ? 'text-before-edge'
                : 'alphabetic';
        // Multiline MTEXT stacks with absolutely placed tspans (in the rotated
        // frame), matching the canvas layout; `dy` would skip empty lines.
        const lines = text.text.split('\n');
        const content = lines
          .map((line, i) => `<tspan x="${svgNum(anchor.x)}" y="${svgNum(anchor.y
            + dxfTextLineOffset(i, lines.length, text.valign, heightMm, text.lineSpacingFactor))}">${escapeXml(line)}</tspan>`)
          .join('');
        // Aligned/fit text carries its exact span (the browser measures via textLength); else the width factor stretches about the anchor.
        const fitLength = lines.length === 1 && text.fitWidth && text.fitWidth > 0 ? text.fitWidth * placement.scale * transform.scale : 0; // exact span; Aligned keeps its estimated height
        const stretch = fitLength ? '' : text.widthScale && text.widthScale !== 1
          ? ` translate(${svgNum(anchor.x)} ${svgNum(anchor.y)}) scale(${svgNum(text.widthScale, 4)} 1) translate(${svgNum(-anchor.x)} ${svgNum(-anchor.y)})` : '';
        layer += `      <text x="${svgNum(anchor.x)}" y="${svgNum(anchor.y)}" font-family="Arial, sans-serif" font-size="${svgNum(heightMm)}" fill="${escapeXml(text.color ?? dxfLayer.color)}" text-anchor="${anchorAttr}" dominant-baseline="${baseline}"${fitLength ? ` textLength="${svgNum(fitLength)}" lengthAdjust="spacingAndGlyphs"` : ''} transform="rotate(${svgNum(angle, 2)} ${svgNum(anchor.x)} ${svgNum(anchor.y)})${stretch}">${content}</text>\n`;
      }

      layer += '    </g>\n';
    }

    layer += '  </g>\n';
    return layer;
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
