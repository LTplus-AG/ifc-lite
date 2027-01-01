/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StreetscapeBounds, StreetscapeLayer } from './streetscape-plan';
import type { DrapeMesh } from './terrain-line-drape';
import type { TerrainProjection } from './terrain-roads';

/** Limit the number of input records too, even if none of them fall on a triangle. */
const MAX_RECORDS = 4096;
const GRID = 64;
// Count triangles, visited grid cells and point tests, including misses.
const MAX_WORK = 24_000_000;
const PAUSE_EVERY = 16_384;
// Barycentric slack, so that rounding cannot drop a point on an edge out of both triangles that share it.
const EDGE_EPSILON = 1e-9;

export interface TreeCounts {
  drawn: number;
  assumed: number;
  offGround: number;
  gaps: number;
  excluded: number;
  limited: number;
}

interface Tree {
  x: number;
  z: number;
  assumed: boolean;
  /** Undefined until hit, null if different surfaces give conflicting answers. */
  height?: number | null;
  low?: number;
  high?: number;
}

/**
 * Index the small set of points instead of building another copy of a large terrain.
 * A hit needs a triangle containing the point, up to rounding, including at a shared edge.
 * An unfinished scan has not ruled out a second surface, so discard it in full.
 */
async function sampleTrees(trees: Tree[], meshes: readonly DrapeMesh[], pause: () => Promise<void>): Promise<boolean> {
  if (!trees.length) return true;
  let west = Infinity, east = -Infinity, north = Infinity, south = -Infinity;
  for (const { x, z } of trees) {
    west = Math.min(west, x); east = Math.max(east, x);
    north = Math.min(north, z); south = Math.max(south, z);
  }
  const cell = (v: number, start: number, end: number) =>
    Math.max(0, Math.min(GRID - 1, Math.floor((v - start) * GRID / Math.max(1, end - start))));
  const column = (x: number) => cell(x, west, east);
  const row = (z: number) => cell(z, north, south);
  const bins: Tree[][] = Array.from({ length: GRID * GRID }, () => []);
  for (const tree of trees) bins[row(tree.z) * GRID + column(tree.x)].push(tree);

  let work = 0;
  for (const { positions: p, indices, origin: [ox, oy, oz] = [0, 0, 0] } of meshes) {
    for (let i = 0; i + 2 < indices.length; i += 3) {
      if (++work > MAX_WORK) return false;
      if (work % PAUSE_EVERY === 0) await pause();
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      const ax = ox + p[a], az = oz + p[a + 2], bx = ox + p[b], bz = oz + p[b + 2], cx = ox + p[c], cz = oz + p[c + 2];
      const left = Math.min(ax, bx, cx), right = Math.max(ax, bx, cx), top = Math.min(az, bz, cz), bottom = Math.max(az, bz, cz);
      if (right < west || left > east || bottom < north || top > south) continue;
      const dx = bx - ax, dz = bz - az, ex = cx - ax, ez = cz - az, area = dx * ez - dz * ex;
      if (!Number.isFinite(area) || Math.abs(area) <= 1e-4 * Math.max(right - left, bottom - top)) continue;
      const lastRow = row(bottom), lastColumn = column(right);
      for (let r = row(top); r <= lastRow; r++) for (let k = column(left); k <= lastColumn; k++) {
        if (++work > MAX_WORK) return false;
        if (work % PAUSE_EVERY === 0) await pause();
        for (const tree of bins[r * GRID + k]) {
          if (++work > MAX_WORK) return false;
          if (work % PAUSE_EVERY === 0) await pause();
          const x = tree.x - ax, z = tree.z - az;
          const u = (x * ez - z * ex) / area, v = (dx * z - dz * x) / area;
          if (u < -EDGE_EPSILON || v < -EDGE_EPSILON || u + v > 1 + EDGE_EPSILON) continue;
          const y = oy + (1 - u - v) * p[a + 1] + u * p[b + 1] + v * p[c + 1];
          if (!Number.isFinite(y) || tree.height === null) continue;
          // At a shared edge allow a millimetre of numerical noise. Never average two surfaces.
          if (tree.low === undefined || tree.high === undefined) {
            tree.low = y;
            tree.high = y;
            tree.height = y;
          } else {
            if (y < tree.low) tree.low = y;
            if (y > tree.high) tree.high = y;
            tree.height = tree.high - tree.low >= 0.001 ? null : tree.low;
          }
        }
      }
    }
  }
  return true;
}

/** One trunk and three intersecting crown rings. All sizes are cartographic symbols in metres. */
function symbol(): number[] {
  const lines = [0, 0, 0, 0, 2, 0];
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4, b = (i + 1) * Math.PI / 4;
    const r0 = 1.5 * Math.cos(a), r1 = 1.5 * Math.cos(b);
    const y0 = 4 + 2 * Math.sin(a), y1 = 4 + 2 * Math.sin(b);
    lines.push(r0, y0, 0, r1, y1, 0);
    lines.push(0, y0, r0, 0, y1, r1);
    lines.push(r0, 4, 1.5 * Math.sin(a), r1, 4, 1.5 * Math.sin(b));
  }
  return lines;
}

const SYMBOL = symbol();

export async function layTreesOnTerrain(layer: StreetscapeLayer, bounds: StreetscapeBounds, terrain: readonly DrapeMesh[],
  { toViewer, pause }: TerrainProjection) {
  const [west, south, east, north] = bounds;
  const counts: TreeCounts = { drawn: 0, assumed: 0, offGround: 0, gaps: 0, excluded: 0, limited: Math.max(0, layer.features.length - MAX_RECORDS) };
  const trees: Tree[] = [];
  const seen = new Set<string>();
  for (const [i, { geometry, id, onGround }] of layer.features.slice(0, MAX_RECORDS).entries()) {
    if (i % 256 === 0) await pause();
    if (geometry.type !== 'Point' || !id || seen.has(id)) { counts.excluded++; continue; }
    seen.add(id);
    if (onGround === false) { counts.offGround++; continue; }
    const [lon, lat] = geometry.coordinates;
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90
      || lon < west || lon > east || lat < south || lat > north) { counts.excluded++; continue; }
    const [x, z] = toViewer(geometry.coordinates);
    trees.push({ x, z, assumed: onGround === undefined });
  }
  if (!await sampleTrees(trees, terrain, pause)) {
    counts.limited += trees.length;
    trees.length = 0;
  }
  const origin: [number, number, number] = [0, 0, 0];
  const vertices = new Float32Array(trees.length * SYMBOL.length);
  let at = 0;
  for (const [i, { x, z, height, assumed }] of trees.entries()) {
    if (i % 256 === 0) await pause();
    if (height == null) { counts.gaps++; continue; }
    if (!counts.drawn) { origin[0] = x; origin[1] = height; origin[2] = z; }
    counts.drawn++;
    if (assumed) counts.assumed++;
    for (let j = 0; j < SYMBOL.length; j += 3) {
      vertices[at++] = x - origin[0] + SYMBOL[j];
      vertices[at++] = height - origin[1] + SYMBOL[j + 1];
      vertices[at++] = z - origin[2] + SYMBOL[j + 2];
    }
  }
  return { counts, origin, localVertices: vertices.subarray(0, at) };
}
