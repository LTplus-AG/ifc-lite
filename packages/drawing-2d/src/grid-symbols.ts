/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Design-grid linework for a drawing (#12776): each IfcGridAxis as a chain-dotted
 * line with its AxisTag in a bubble. An axis has no mesh, so the cutter never
 * produces it; these are pure functions from the axes (render frame, Y up,
 * metres) to drawing-space symbols, shared by the canvas, the SVG and the DXF.
 *
 * A plan draws each axis along its course, straight, bent or curved (#14579), with
 * a bubble past each end; a vertical section draws a vertical line with a bubble at
 * the top wherever the plane crosses an axis, whatever the axis's own centroid is.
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
  /** The points a bent or curved axis runs through between its ends, in order. */
  via?: Vec3[];
  end: Vec3;
}

interface GridBubble {
  center: Point2D;
  radius: number;
}

/** A grid axis in drawing space, ready to draw. */
export interface GridSymbol {
  entityId: number;
  tag: string;
  /** From one end of the axis to the other. A curved axis runs through `via` between them. */
  line: Line2D;
  via?: Point2D[];
  bubbles: GridBubble[];
  /** Cap height of the tag in the bubble, metres. */
  tagHeight: number;
}

/** Bubble radius in metres: 4 mm of paper at 1:100. */
const GRID_BUBBLE_RADIUS_M = 0.4;
/** Chain-dotted pattern as multiples of the line width, long dash, gap, dot, gap. */
export const GRID_DASH_PATTERN: readonly number[] = [12, 3, 1, 3];
/** Font size of a bubble tag over its cap height, for the canvas and the SVG. */
export const GRID_TAG_FONT_SCALE = 1.4;
/** DXF layer and SVG layer id/label the grid is written on. */
export const GRID_DXF_LAYER = 'IFC-GRID';
const GRID_SVG_LAYER_ID = 'grid';

const EPS = 1e-9;

/** Every point an axis or its symbol runs through, ends included. */
function course<P>({ start, end }: { start: P; end: P }, via: readonly P[] | undefined): P[] {
  return via?.length ? [start, ...via, end] : [start, end];
}

/** The points to draw a symbol's axis through: its two ends, and what lies between on a curved axis. */
export const gridSymbolPath = (symbol: GridSymbol): Point2D[] => course(symbol.line, symbol.via);

const tagHeightFor = (radius: number, tag: string): number =>
  Math.min(radius, (radius * 1.5) / Math.max(1, tag.length * 0.6 + 0.4));

const key = (n: number) => Math.round(n * 1000);

/**
 * Drops a repeat of the same tag along the same course, in either direction (a grid read
 * once per storey). Axes that only share their ends, such as two opposite arcs, both stay.
 */
function dedupe(symbols: GridSymbol[]): GridSymbol[] {
  const seen = new Set<string>();
  return symbols.filter((s) => {
    const points = gridSymbolPath(s).map((p) => `${key(p.x)},${key(p.y)}`);
    const there = points.join('|');
    const back = points.reverse().join('|');
    const id = `${s.tag}|${there < back ? there : back}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** A bubble touching `end` on the side away from the nearest other point of `path`; null when there is none. */
function bubbleBeyond(end: Point2D, path: readonly Point2D[]): GridBubble | null {
  const radius = GRID_BUBBLE_RADIUS_M;
  for (const p of path) {
    const length = Math.hypot(p.x - end.x, p.y - end.y);
    if (length < EPS) continue;
    return { center: { x: end.x - ((p.x - end.x) / length) * radius, y: end.y - ((p.y - end.y) / length) * radius }, radius };
  }
  return null;
}

/**
 * A plan draws every axis along its course, with a bubble just past each end in the
 * direction the axis has there. An axis that closes on itself gets one bubble. Drawing
 * space is the plan cutter's `(x, z)`; a flipped section mirrors X.
 */
export function planGridSymbols(axes: readonly GridAxisWorld[], flipped: boolean): GridSymbol[] {
  const out: GridSymbol[] = [];
  for (const axis of axes) {
    const path = course(axis, axis.via).map((p) => projectTo2D(p, 'y', flipped));
    if (!path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) continue;
    const start = path[0], end = path[path.length - 1];
    const first = bubbleBeyond(start, path);
    const last = bubbleBeyond(end, [...path].reverse());
    if (!first || !last) continue;
    const closed = Math.hypot(end.x - start.x, end.y - start.y) < EPS;
    out.push({
      entityId: axis.entityId,
      tag: axis.tag,
      line: { start, end },
      ...(path.length > 2 ? { via: path.slice(1, -1) } : {}),
      bubbles: closed ? [first] : [first, last],
      tagHeight: tagHeightFor(first.radius, axis.tag),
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
 * A vertical section draws, wherever the plane crosses an axis, a vertical line over
 * `elevation` with its bubble at the top. The crossing is tested on the whole axis,
 * not its centroid, so an axis far from the plane still shows where it meets it, and
 * a curved axis shows at each place it does. An axis that stays on one side, or runs
 * along the plane, produces nothing.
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
    const path = course(axis, axis.via);
    for (let i = 1; i < path.length; i++) {
      const from = path[i - 1], to = path[i];
      const da = from[plane.axis] - plane.position;
      const db = to[plane.axis] - plane.position;
      if (![da, db].every(Number.isFinite)) continue;
      if (Math.abs(da - db) < EPS || Math.min(da, db) > EPS || Math.max(da, db) < -EPS) continue;
      const t = Math.min(1, Math.max(0, da / (da - db)));
      const lerp = (k: 'x' | 'y' | 'z') => from[k] + (to[k] - from[k]) * t;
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
  }
  return dedupe(out);
}

/** The drawing with its grid symbols attached (empty still marks the grid as drawn) and its bounds grown to hold their bubbles. */
export function withGridSymbols(drawing: Drawing2D, symbols: readonly GridSymbol[]): Drawing2D {
  if (symbols.length === 0) return { ...drawing, gridSymbols: [] };
  let bounds = drawing.bounds;
  for (const symbol of symbols) {
    for (const point of gridSymbolPath(symbol)) bounds = boundsExtendPoint(bounds, point);
    for (const { center, radius } of symbol.bubbles) {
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
    svg += `    <g${entityIdAttr(symbol.entityId)} data-ifc-type="IfcGridAxis" data-grid-tag="${escapeXml(symbol.tag)}">\n`;
    const path = gridSymbolPath(symbol).map(map);
    const [a, b] = path;
    svg += path.length === 2
      ? `      <line x1="${svgNum(a.x, 4)}" y1="${svgNum(a.y, 4)}" x2="${svgNum(b.x, 4)}" y2="${svgNum(b.y, 4)}" stroke-dasharray="${dash}"/>\n`
      : `      <polyline points="${path.map((p) => `${svgNum(p.x, 4)},${svgNum(p.y, 4)}`).join(' ')}" stroke-dasharray="${dash}"/>\n`;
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
