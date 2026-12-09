/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Design-grid linework for a drawing (#12776): each IfcGridAxis as a chain-dotted
 * line with its AxisTag in a bubble. An axis has no mesh, so the cutter never
 * produces it; these are pure functions from the axes (render frame, Y up,
 * metres) to drawing-space symbols, shared by the canvas, the SVG and the DXF.
 *
 * Straight axes only. A plan draws each axis along its length with a bubble
 * past each end; a vertical section draws a vertical line with a bubble at the
 * top for every axis the plane crosses, wherever the axis's own centroid is.
 */

import type { Drawing2D, Line2D, Point2D, Vec3 } from './types.js';
import { boundsExtendPoint, projectTo2D } from './math.js';
import { entityIdAttr, escapeXml, svgNum } from './xml-escape.js';

/** One IfcGridAxis in the render frame (`x`, elevation `y`, `z`), metres. */
export interface GridAxisWorld {
  entityId: number;
  /** IfcGridAxis.AxisTag; may be empty. */
  tag: string;
  start: Vec3;
  end: Vec3;
}

export interface GridBubble {
  center: Point2D;
  radius: number;
}

/** A grid axis in drawing space, ready to draw. */
export interface GridSymbol {
  entityId: number;
  tag: string;
  line: Line2D;
  bubbles: GridBubble[];
  /** Cap height of the tag in the bubble, metres. */
  tagHeight: number;
}

/** Bubble radius in metres: 4 mm of paper at 1:100. */
export const GRID_BUBBLE_RADIUS_M = 0.4;
/** Chain-dotted pattern as multiples of the line width, long dash, gap, dot, gap. */
export const GRID_DASH_PATTERN: readonly number[] = [12, 3, 1, 3];
/** Font size of a bubble tag over its cap height, for the canvas and the SVG. */
export const GRID_TAG_FONT_SCALE = 1.4;
/** DXF layer and SVG layer id/label the grid is written on. */
export const GRID_DXF_LAYER = 'IFC-GRID';
export const GRID_SVG_LAYER_ID = 'grid';

const EPS = 1e-9;

const tagHeightFor = (radius: number, tag: string): number =>
  Math.min(radius, (radius * 1.5) / Math.max(1, tag.length * 0.6 + 0.4));

const key = (n: number) => Math.round(n * 1000);

/** Drops a repeat of the same tag at the same place (a grid read once per storey). */
function dedupe(symbols: GridSymbol[]): GridSymbol[] {
  const seen = new Set<string>();
  return symbols.filter((s) => {
    const a = `${key(s.line.start.x)},${key(s.line.start.y)}`;
    const b = `${key(s.line.end.x)},${key(s.line.end.y)}`;
    const id = `${s.tag}|${a < b ? a + '|' + b : b + '|' + a}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * A plan draws every straight axis along its length, with a bubble just past each
 * end. Drawing space is the plan cutter's `(x, z)`; a flipped section mirrors X.
 */
export function planGridSymbols(axes: readonly GridAxisWorld[], flipped: boolean): GridSymbol[] {
  const radius = GRID_BUBBLE_RADIUS_M;
  const out: GridSymbol[] = [];
  for (const axis of axes) {
    const a = projectTo2D(axis.start, 'y', flipped);
    const b = projectTo2D(axis.end, 'y', flipped);
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!Number.isFinite(length) || length < EPS) continue;
    const dx = (b.x - a.x) / length;
    const dy = (b.y - a.y) / length;
    out.push({
      entityId: axis.entityId,
      tag: axis.tag,
      line: { start: a, end: b },
      bubbles: [
        { center: { x: a.x - dx * radius, y: a.y - dy * radius }, radius },
        { center: { x: b.x + dx * radius, y: b.y + dy * radius }, radius },
      ],
      tagHeight: tagHeightFor(radius, axis.tag),
    });
  }
  return dedupe(out);
}

/** The cardinal vertical plane of a section: `z` cuts at render z = position, `x` at render x = position. */
export interface GridSectionPlane {
  axis: 'x' | 'z';
  position: number;
  flipped: boolean;
}

/**
 * A vertical section draws, for every axis the plane crosses, a vertical line over
 * `elevation` with its bubble at the top. The crossing is tested on the whole axis,
 * not its centroid, so an axis far from the plane still shows where it meets it. An
 * axis that stays on one side, or runs along the plane, produces nothing.
 */
export function sectionGridSymbols(
  axes: readonly GridAxisWorld[],
  plane: GridSectionPlane,
  elevation: { min: number; max: number },
): GridSymbol[] {
  if (!Number.isFinite(elevation.min) || !Number.isFinite(elevation.max) || elevation.max <= elevation.min) return [];
  const radius = GRID_BUBBLE_RADIUS_M;
  const out: GridSymbol[] = [];
  for (const axis of axes) {
    const da = axis.start[plane.axis] - plane.position;
    const db = axis.end[plane.axis] - plane.position;
    if (![da, db].every(Number.isFinite)) continue;
    if (Math.abs(da - db) < EPS || Math.min(da, db) > EPS || Math.max(da, db) < -EPS) continue;
    const t = Math.min(1, Math.max(0, da / (da - db)));
    const lerp = (k: 'x' | 'y' | 'z') => axis.start[k] + (axis.end[k] - axis.start[k]) * t;
    const u = projectTo2D({ x: lerp('x'), y: lerp('y'), z: lerp('z') }, plane.axis, plane.flipped).x;
    if (!Number.isFinite(u)) continue;
    out.push({
      entityId: axis.entityId,
      tag: axis.tag,
      line: { start: { x: u, y: elevation.min }, end: { x: u, y: elevation.max } },
      bubbles: [{ center: { x: u, y: elevation.max + radius }, radius }],
      tagHeight: tagHeightFor(radius, axis.tag),
    });
  }
  return dedupe(out);
}

/** The drawing with its grid symbols attached (empty still marks the grid as drawn) and its bounds grown to hold their bubbles. */
export function withGridSymbols(drawing: Drawing2D, symbols: readonly GridSymbol[]): Drawing2D {
  if (symbols.length === 0) return { ...drawing, gridSymbols: [] };
  let bounds = drawing.bounds;
  for (const { line, bubbles } of symbols) {
    bounds = boundsExtendPoint(boundsExtendPoint(bounds, line.start), line.end);
    for (const { center, radius } of bubbles) {
      bounds = boundsExtendPoint(bounds, { x: center.x - radius, y: center.y - radius });
      bounds = boundsExtendPoint(bounds, { x: center.x + radius, y: center.y + radius });
    }
  }
  return { ...drawing, gridSymbols: [...symbols], bounds };
}

/**
 * The grid layer (chain-dotted axes, bubbles and tags) for any SVG frame (#12776): `map` takes a
 * drawing point to SVG coordinates, `unitScale` is SVG units per drawing metre (bubble radii and
 * tag sizes), `strokeWidth` is in SVG units. Empty when there is nothing to draw.
 */
export function gridSymbolLayerSvg(
  symbols: readonly GridSymbol[],
  map: (point: Point2D) => Point2D,
  unitScale: number,
  strokeWidth: number,
): string {
  if (symbols.length === 0) return '';
  const dash = GRID_DASH_PATTERN.map((n) => svgNum(n * strokeWidth, 4)).join(' ');
  let svg = `  <g id="${GRID_SVG_LAYER_ID}" inkscape:label="Grid" inkscape:groupmode="layer" fill="none" stroke="#000000" stroke-width="${svgNum(strokeWidth, 4)}">\n`;
  for (const symbol of symbols) {
    const a = map(symbol.line.start);
    const b = map(symbol.line.end);
    svg += `    <g${entityIdAttr(symbol.entityId)} data-ifc-type="IfcGridAxis" data-grid-tag="${escapeXml(symbol.tag)}">\n`;
    svg += `      <line x1="${svgNum(a.x, 4)}" y1="${svgNum(a.y, 4)}" x2="${svgNum(b.x, 4)}" y2="${svgNum(b.y, 4)}" stroke-dasharray="${dash}"/>\n`;
    for (const bubble of symbol.bubbles) {
      const c = map(bubble.center);
      svg += `      <circle cx="${svgNum(c.x, 4)}" cy="${svgNum(c.y, 4)}" r="${svgNum(bubble.radius * unitScale, 4)}"/>\n`;
      if (symbol.tag) {
        svg += `      <text x="${svgNum(c.x, 4)}" y="${svgNum(c.y, 4)}" font-size="${svgNum(symbol.tagHeight * unitScale * GRID_TAG_FONT_SCALE, 4)}" font-family="Arial, Helvetica, sans-serif" text-anchor="middle" dominant-baseline="central" fill="#000000" stroke="none">${escapeXml(symbol.tag)}</text>\n`;
      }
    }
    svg += '    </g>\n';
  }
  return svg + '  </g>\n';
}
