/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import clipping from 'polygon-clipping';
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

export function clipStreetscapeGeometry(geometry: { type: string; coordinates?: unknown }, bounds: ContextBounds,
  tile: ContextBounds): StreetscapeGeometry | null {
  const { type, coordinates } = geometry;
  const [west, south, east, north] = bounds;
  const [x0, y0, x1, y1] = tile;
  const window: ContextBounds = [Math.max(west, x0), Math.max(south, y0), Math.min(east, x1), Math.min(north, y1)];
  const [w, s, e, n] = window;
  if (type === 'Point' && xy(coordinates)) {
    const [x, y] = coordinates;
    return x >= w && x <= e && y >= s && y <= n && x < x1 && y > y0 ? { type, coordinates } : null;
  }
  const lines = type === 'LineString' && line(coordinates) ? [coordinates]
    : type === 'MultiLineString' && Array.isArray(coordinates) && coordinates.every(line) ? coordinates : null;
  if (lines) {
    const parts = clipLines(lines, window, tile);
    return parts.length === 1 ? { type: 'LineString', coordinates: parts[0] }
      : parts.length ? { type: 'MultiLineString', coordinates: parts } : null;
  }
  const polygons = type === 'Polygon' && rings(coordinates) ? [coordinates]
    : type === 'MultiPolygon' && Array.isArray(coordinates) && coordinates.every(rings) ? coordinates : null;
  if (!polygons) return null;
  const parts = clipping.intersection(polygons, [[[w, s], [e, s], [e, n], [w, n], [w, s]]]);
  return parts.length === 1 ? { type: 'Polygon', coordinates: parts[0] }
    : parts.length ? { type: 'MultiPolygon', coordinates: parts } : null;
}
