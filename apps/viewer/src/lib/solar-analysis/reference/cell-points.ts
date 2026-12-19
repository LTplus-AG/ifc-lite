/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import type { Face, Vec3 } from '../types.js';

import { clipCell, polygonArea, type UV } from './polygon-union.js';

function contains(a: UV, b: UV, c: UV, x: number, y: number): boolean {
  let left = false, right = false;
  for (const [p, q] of [[a, b], [b, c], [c, a]]) {
    const side = (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
    // A centre on the seam between two triangles may round to the outside of both.
    const rounding = 16 * Number.EPSILON * (Math.abs((q[0] - p[0]) * (y - p[1])) + Math.abs((q[1] - p[1]) * (x - p[0])));
    left ||= side > rounding;
    right ||= side < -rounding;
  }
  return !(left && right);
}

/** Choose a point on the face even for cells cut by holes or disconnected pieces. */
export function cellPoints(face: Face, step: number): Float64Array {
  const { nx, ny, width, height, areas, triangles } = face;
  const points = new Float64Array(areas.length * 2).fill(NaN);
  const largest = new Float64Array(areas.length);

  for (let i = 0; i < triangles.length; i += 6) {
    const a: UV = [triangles[i], triangles[i + 1]];
    const b: UV = [triangles[i + 2], triangles[i + 3]];
    const c: UV = [triangles[i + 4], triangles[i + 5]];
    const firstCol = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]) / step));
    const lastCol = Math.min(nx - 1, Math.floor(Math.max(a[0], b[0], c[0]) / step));
    const firstRow = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]) / step));
    const lastRow = Math.min(ny - 1, Math.floor(Math.max(a[1], b[1], c[1]) / step));
    for (let row = firstRow; row <= lastRow; row++) {
      for (let col = firstCol; col <= lastCol; col++) {
        const cell = row * nx + col;
        if (areas[cell] <= 0 || largest[cell] === Infinity) continue;
        const w = Math.min(step, width - col * step);
        const h = Math.min(step, height - row * step);
        // Prefer the centre of a covered cell, unless a small opening lies exactly there.
        if (areas[cell] >= w * h * (1 - 1e-10) && contains(a, b, c, col * step + w / 2, row * step + h / 2)) {
          points[cell * 2] = col * step + w / 2;
          points[cell * 2 + 1] = row * step + h / 2;
          largest[cell] = Infinity;
          continue;
        }
        const polygon = clipCell([a, b, c], col, row, step);
        const area = polygonArea(polygon);
        if (area <= largest[cell]) continue;
        // The mean of the clipped polygon's vertices lies inside this convex piece.
        largest[cell] = area;
        points[cell * 2] = polygon.reduce((sum, point) => sum + point[0], 0) / polygon.length;
        points[cell * 2 + 1] = polygon.reduce((sum, point) => sum + point[1], 0) / polygon.length;
      }
    }
  }
  return points;
}

export function cellOrigin(face: Face, x: number, y: number): Vec3 {
  const { origin, u, v, normal } = face;
  const offset = 1e-5;
  return [
    origin[0] + u[0] * x + v[0] * y + normal[0] * offset,
    origin[1] + u[1] * x + v[1] * y + normal[1] * offset,
    origin[2] + u[2] * x + v[2] * y + normal[2] * offset,
  ];
}
