/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PlanPoint } from './streetscape-plan';

type Vertex = [number, number, number];
type Triangle = [Vertex, Vertex, Vertex];
interface Mesh {
  positions: Float32Array;
  indices: Uint32Array;
  origin?: readonly number[];
}
const CELL = 8;
const MAX_TRIANGLES = 200_000;
const MAX_GRID_ENTRIES = 400_000;
const MAX_TESTS = 300_000;
const MAX_SEGMENTS = 30_000;
const MAX_CELLS_PER_ITEM = 256;

function cellRange(points: PlanPoint[]) {
  const xs = points.map(p => p[0] / CELL), zs = points.map(p => p[1] / CELL);
  return [Math.floor(Math.min(...xs)), Math.floor(Math.min(...zs)), Math.floor(Math.max(...xs)), Math.floor(Math.max(...zs))] as const;
}

function clipToFace(a: PlanPoint, b: PlanPoint, triangle: Triangle): Vertex[] {
  const [p, q, r] = triangle;
  const x1 = q[0] - p[0], z1 = q[2] - p[2], x2 = r[0] - p[0], z2 = r[2] - p[2];
  const determinant = x1 * z2 - z1 * x2;
  if (Math.abs(determinant) < 1e-8) return [];
  const weights = ([x, z]: PlanPoint) => {
    const dx = x - p[0], dz = z - p[2];
    const u = (dx * z2 - dz * x2) / determinant;
    const v = (x1 * dz - z1 * dx) / determinant;
    return [1 - u - v, u, v];
  };
  const left = weights(a), right = weights(b);
  let start = 0, end = 1;
  for (let i = 0; i < 3; i++) {
    if (left[i] < 0 && right[i] < 0) return [];
    if (left[i] < 0) start = Math.max(start, left[i] / (left[i] - right[i]));
    if (right[i] < 0) end = Math.min(end, left[i] / (left[i] - right[i]));
  }
  if (end - start < 1e-8) return [];
  return [start, end].map(t => {
    const height = triangle.reduce((sum, vertex, i) => sum + vertex[1] * (left[i] + t * (right[i] - left[i])), 0);
    // 2 cm display offset avoids coplanar depth fighting. It is never used as a measured height.
    return [a[0] + t * (b[0] - a[0]), height + 0.02, a[1] + t * (b[1] - a[1])];
  });
}

/** Every output segment belongs to one admitted terrain face. Open gaps remain open. */
export function drapeTerrainLines(meshes: readonly Mesh[], lines: readonly PlanPoint[][]): number[] {
  const buckets = new Map<string, Triangle[]>();
  let triangles = 0, entries = 0;
  for (const { positions, indices, origin = [0, 0, 0] } of meshes) {
    for (let i = 0; i < indices.length; i += 3) {
      if (++triangles > MAX_TRIANGLES) return [];
      const vertex = (at: number): Vertex => {
        const index = indices[at] * 3;
        return [positions[index] + origin[0], positions[index + 1] + origin[1], positions[index + 2] + origin[2]];
      };
      const face: Triangle = [vertex(i), vertex(i + 1), vertex(i + 2)];
      if (!face.every(point => point.every(Number.isFinite))) continue;
      const [x0, z0, x1, z1] = cellRange(face.map(([x, , z]) => [x, z]));
      const cells = (x1 - x0 + 1) * (z1 - z0 + 1);
      if (cells > MAX_CELLS_PER_ITEM) continue;
      entries += cells;
      if (entries > MAX_GRID_ENTRIES) return [];
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const key = `${x},${z}`;
          const bucket = buckets.get(key);
          if (bucket) bucket.push(face);
          else buckets.set(key, [face]);
        }
      }
    }
  }
  const vertices: number[] = [];
  let tests = 0;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const [x0, z0, x1, z1] = cellRange([a, b]);
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > MAX_CELLS_PER_ITEM) continue;
      const checked = new Set<Triangle>();
      const emitted = new Set<string>();
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          for (const face of buckets.get(`${x},${z}`) ?? []) {
            if (checked.has(face)) continue;
            if (++tests > MAX_TESTS || vertices.length >= MAX_SEGMENTS * 6) return [];
            checked.add(face);
            const clipped = clipToFace(a, b, face);
            if (clipped.length !== 2) continue;
            const key = clipped.flat().map(value => Math.round(value * 1e6)).join(',');
            if (emitted.has(key)) continue;
            emitted.add(key);
            vertices.push(...clipped[0], ...clipped[1]);
          }
        }
      }
    }
  }
  return vertices;
}
