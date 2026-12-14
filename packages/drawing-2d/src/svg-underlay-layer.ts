/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * DXF reference underlay SVG layer rendering for {@link SVGExporter}.
 */

import { escapeXml, svgNum } from './xml-escape.js';
import type { Point2D } from './types.js';
import { transformPoint, type Transform2D } from './svg-transform.js';
import { applyDxfPlacement, DEFAULT_DXF_PLACEMENT, type DxfPlacement, type DxfUnderlay } from './dxf/types.js';
import { dxfTextLineOffset } from './dxf/text-layout.js';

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

/**
 * Render one DXF reference underlay as an SVG layer group (issue #1782).
 * Underlay geometry is in world plan coordinates (metres, +Y = north);
 * it maps to plan drawing space (`x, -y`), takes the user placement,
 * then goes through the shared drawing → paper transform. Note this
 * assumes the Drawing2D was generated without a render-frame origin
 * shift; shifted/georeferenced pipelines (like the viewer) must handle
 * the shift themselves before calling into SVG export.
 */
export function createSvgUnderlayLayer(options: SVGUnderlayOptions, transform: Transform2D): string {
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
