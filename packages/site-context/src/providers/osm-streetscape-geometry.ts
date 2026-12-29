/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../catalog/types.js';

type XY = [longitude: number, latitude: number];
export type StreetscapeGeometry =
  | { type: 'Point'; coordinates: XY }
  | { type: 'LineString'; coordinates: XY[] }
  | { type: 'MultiLineString'; coordinates: XY[][] }
  | { type: 'Polygon'; coordinates: XY[][] }
  | { type: 'MultiPolygon'; coordinates: XY[][][] };

function xy(value: unknown): value is XY {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
}
function line(value: unknown): value is XY[] {
  return Array.isArray(value) && value.length >= 2 && value.every(xy);
}
function rings(value: unknown): value is XY[][] {
  return Array.isArray(value) && value.length > 0 && value.every(ring => line(ring) && ring.length >= 4
    && ring[0][0] === ring.at(-1)?.[0] && ring[0][1] === ring.at(-1)?.[1]);
}

function same(a: XY, b: XY): boolean { return a[0] === b[0] && a[1] === b[1]; }

/** Intersect an individual segment with a rectangle, leaving its direction intact. */
function segment(a: XY, b: XY, [west, south, east, north]: ContextBounds): [XY, XY] | null {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  let from = 0, to = 1;
  for (const [p, q] of [[-dx, a[0] - west], [dx, east - a[0]], [-dy, a[1] - south], [dy, north - a[1]]]) {
    if (p < 0) from = Math.max(from, q / p);
    else if (p > 0) to = Math.min(to, q / p);
    else if (q < 0) return null;
    if (from >= to) return null;
  }
  return [from === 0 ? a : [a[0] + from * dx, a[1] + from * dy], to === 1 ? b : [a[0] + to * dx, a[1] + to * dy]];
}

function clipLines(lines: XY[][], bounds: ContextBounds, tile: ContextBounds): XY[][] {
  const parts: XY[][] = [];
  for (const line of lines) {
    let current: XY[] | undefined;
    for (let i = 1; i < line.length; i++) {
      const clipped = segment(line[i - 1], line[i], bounds);
      // Discard centre lines coincident with a tile's exclusive east or south
      // edge. That line belongs to the adjacent sheet, as do boundary points.
      if (!clipped || same(...clipped) || clipped.every(vertex => vertex[0] === tile[2])
        || clipped.every(vertex => vertex[1] === tile[1])) {
        current = undefined;
        continue;
      }
      const [start, end] = clipped;
      if (!current || !same(current[current.length - 1], start)) {
        current = [start];
        parts.push(current);
      }
      current.push(end);
    }
  }
  return parts;
}

/** Cuts a ring along each side of a rectangle in turn, in time linear in its points. Null where nothing is left. */
function clipRing(ring: XY[], [west, south, east, north]: ContextBounds): XY[] | null {
  let points = ring.slice(1);
  for (const [axis, limit, sign] of [[0, west, 1], [0, east, -1], [1, south, 1], [1, north, -1]] as const) {
    const kept: XY[] = [];
    let from = points[points.length - 1];
    for (const to of points) {
      const inside = (to[axis] - limit) * sign >= 0;
      if (inside !== (from[axis] - limit) * sign >= 0) {
        const other = 1 - axis, crossing: XY = [limit, limit];
        crossing[other] = from[other] + (limit - from[axis]) / (to[axis] - from[axis]) * (to[other] - from[other]);
        kept.push(crossing);
      }
      if (inside) kept.push(to);
      from = to;
    }
    if (kept.length < 3) return null;
    points = kept;
  }
  return [...points, points[0]];
}

function area(ring: XY[]): number {
  let sum = 0;
  const [x, y] = ring[0];
  for (let i = 1; i < ring.length; i++) sum += (ring[i - 1][0] - x) * (ring[i][1] - y) - (ring[i][0] - x) * (ring[i - 1][1] - y);
  return Math.abs(sum) / 2;
}

function clipPolygon([outer, ...holes]: XY[][], bounds: ContextBounds): XY[][] | null {
  const ring = clipRing(outer, bounds);
  if (!ring) return null;
  const kept = holes.flatMap(hole => {
    const left = clipRing(hole, bounds);
    return left && area(left) > 0 ? [left] : [];
  });
  // Nothing is left of a shore line that only touches the window, or of a window inside an island.
  const covered = area(ring);
  return covered - kept.reduce((sum, hole) => sum + area(hole), 0) > covered * 1e-9 ? [ring, ...kept] : null;
}

/** Cuts to the bounds and the tile. `outline` is what is left of the border of an area that was cut. */
export function clipStreetscapeGeometry(geometry: { type: string; coordinates?: unknown }, bounds: ContextBounds,
  tile: ContextBounds): { geometry: StreetscapeGeometry; outline?: XY[][] } | null {
  const { type, coordinates } = geometry;
  const [west, south, east, north] = bounds;
  const [x0, y0, x1, y1] = tile;
  const window: ContextBounds = [Math.max(west, x0), Math.max(south, y0), Math.min(east, x1), Math.min(north, y1)];
  const [w, s, e, n] = window;
  if (type === 'Point' && xy(coordinates)) {
    const [x, y] = coordinates;
    return x >= w && x <= e && y >= s && y <= n && x < x1 && y > y0 ? { geometry: { type, coordinates } } : null;
  }
  const lines = type === 'LineString' && line(coordinates) ? [coordinates]
    : type === 'MultiLineString' && Array.isArray(coordinates) && coordinates.every(line) ? coordinates : null;
  if (lines) {
    const parts = clipLines(lines, window, tile);
    return parts.length === 1 ? { geometry: { type: 'LineString', coordinates: parts[0] } }
      : parts.length ? { geometry: { type: 'MultiLineString', coordinates: parts } } : null;
  }
  const polygons = type === 'Polygon' && rings(coordinates) ? [coordinates]
    : type === 'MultiPolygon' && Array.isArray(coordinates) && coordinates.every(rings) ? coordinates : null;
  if (!polygons) return null;
  const parts = polygons.map(polygon => clipPolygon(polygon, window)).filter(polygon => polygon !== null);
  if (!parts.length) return null;
  const cut = polygons.some(polygon => polygon.some(ring => ring.some(([x, y]) => x < w || x > e || y < s || y > n)));
  return {
    geometry: parts.length === 1 ? { type: 'Polygon', coordinates: parts[0] } : { type: 'MultiPolygon', coordinates: parts },
    // A border on the east or south edge is drawn here: nothing of the area reaches the next tile.
    ...(cut ? { outline: clipLines(polygons.flat(), window, [-Infinity, -Infinity, Infinity, Infinity]) } : {}),
  };
}
