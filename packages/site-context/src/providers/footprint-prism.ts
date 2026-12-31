/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import earcut, { deviation } from 'earcut';
import type { ContextBounds } from '../catalog/types.js';
import type { SiteContextMesh } from '../types.js';

type Point = [number, number];
export type PrismPolygon = Point[][];
const MAX_FEATURE_VERTICES = 2048;

export interface FootprintSource {
  /** Names the source in errors. */
  label: string;
  /** Names the coordinate system in errors, and the extent its coordinates must lie in. */
  system: string;
  extent: ContextBounds;
}

/** Heights are relative to the origin of the feature. */
export interface Prism { polygons: PrismPolygon[]; bottom: number; top: number }

/** The rings of a GeoJSON polygon or multipolygon, open, exterior counter-clockwise, courtyards clockwise. */
export function footprintRings(geometry: unknown, { label, extent: [minX, minY, maxX, maxY], system }: FootprintSource): PrismPolygon[] {
  if (!geometry || typeof geometry !== 'object' || Array.isArray(geometry)) throw new TypeError(`Expected a ${label} object`);
  const g = geometry as Record<string, unknown>;
  const polygons = g.type === 'MultiPolygon' ? g.coordinates : g.type === 'Polygon' ? [g.coordinates] : null;
  if (!Array.isArray(polygons) || polygons.length === 0) throw new Error(`Expected polygonal ${label} geometry`);
  let vertices = 0;
  return polygons.map((polygon: unknown) => {
    if (!Array.isArray(polygon) || !polygon.length) throw new Error(`Missing ${label} exterior ring`);
    return polygon.map((ring: unknown, index: number) => {
      if (!Array.isArray(ring) || ring.length < 4 || (vertices += ring.length) > MAX_FEATURE_VERTICES) {
        throw new Error(`Invalid ring or ${label} footprint vertex budget exceeded`);
      }
      const points: Point[] = [];
      for (const point of ring) {
        if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1]) ||
          point[0] < minX || point[0] > maxX || point[1] < minY || point[1] > maxY) {
          throw new Error(`Invalid ${system} footprint coordinate`);
        }
        const previous = points[points.length - 1];
        if (previous?.[0] !== point[0] || previous[1] !== point[1]) points.push([point[0], point[1]]);
      }
      const [x, y] = points[0];
      const last = points.pop();
      if (last?.[0] !== x || last[1] !== y || points.length < 3) throw new Error(`Unclosed or degenerate ${label} footprint`);
      const area = points.reduce((sum, [px, py], i) => {
        const [nx, ny] = points[(i + 1) % points.length];
        return sum + (px - x) * (ny - y) - (nx - x) * (py - y);
      }, 0);
      if (Math.abs(area) < 1e-6) throw new Error(`Degenerate ${label} ring`);
      return (area > 0) === (index === 0) ? points : points.reverse();
    });
  });
}

/** One vertical block per part, with a flat top and bottom. Roof triangles come first, then walls and bottoms. */
export function prismMesh(blocks: readonly Prism[], [ox, oy]: Point, label: string): SiteContextMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  const caps: number[] = [];
  const walls: number[] = [];
  for (const { polygons, bottom, top } of blocks) for (const polygon of polygons) {
    const xy: number[] = [];
    const holes: number[] = [];
    for (const ring of polygon) {
      if (xy.length) holes.push(xy.length / 2);
      for (const [x, y] of ring) xy.push(x - ox, y - oy);
    }
    const triangles = earcut(xy, holes);
    if (!triangles.length || !(deviation(xy, holes, 2, triangles) < 1e-6)) throw new Error(`Could not triangulate ${label} footprint`);
    const n = xy.length / 2;
    const cap = positions.length / 3;
    for (const z of [top, bottom]) {
      for (let i = 0; i < xy.length; i += 2) {
        positions.push(xy[i], xy[i + 1], z);
        normals.push(0, 0, z === bottom ? -1 : 1);
      }
    }
    for (let i = 0; i < triangles.length; i += 3) {
      const [a, b, c] = triangles.slice(i, i + 3);
      caps.push(cap + a, cap + b, cap + c);
      walls.push(cap + n + a, cap + n + c, cap + n + b);
    }
    for (const ring of polygon) {
      for (let k = 0; k < ring.length; k++) {
        const [x, y] = ring[k];
        const [nextX, nextY] = ring[(k + 1) % ring.length];
        const nx = nextY - y;
        const ny = x - nextX;
        const length = Math.hypot(nx, ny);
        const start = positions.length / 3;
        positions.push(x - ox, y - oy, bottom, nextX - ox, nextY - oy, bottom,
          nextX - ox, nextY - oy, top, x - ox, y - oy, top);
        for (let i = 0; i < 4; i++) normals.push(nx / length, ny / length, 0);
        walls.push(start, start + 1, start + 2, start, start + 2, start + 3);
      }
    }
  }
  return {
    positions: Float32Array.from(positions), normals: Float32Array.from(normals),
    indices: Uint32Array.from([...caps, ...walls]),
    parts: [{ name: 'roof', firstIndex: 0, indexCount: caps.length },
      { name: 'wall', firstIndex: caps.length, indexCount: walls.length }],
  };
}
