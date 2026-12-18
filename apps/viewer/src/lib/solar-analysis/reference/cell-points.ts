/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import type { Face, Vec3 } from '../types.js';

import { clip, polygonArea, type UV } from './polygon-union.js';

/** Choose a point on the face even for cells cut by holes or disconnected pieces. */
export function cellPoints(face: Face, step: number): Float64Array {
  const { nx, ny, width, height, areas, triangles } = face;
  const points = new Float64Array(areas.length * 2).fill(NaN);
  const largest = new Float64Array(areas.length);
  for (let row = 0; row < ny; row++) {
    for (let col = 0; col < nx; col++) {
      const cell = row * nx + col;
      if (areas[cell] <= 0) continue;
      const w = Math.min(step, width - col * step);
      const h = Math.min(step, height - row * step);
      if (areas[cell] >= w * h * (1 - 1e-10)) {
        points[cell * 2] = col * step + w / 2;
        points[cell * 2 + 1] = row * step + h / 2;
        largest[cell] = Infinity;
      }
    }
  }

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
        let polygon = clip([a, b, c], 0, col * step, 1);
        polygon = clip(polygon, 0, Math.min(width, (col + 1) * step), -1);
        polygon = clip(polygon, 1, row * step, 1);
        polygon = clip(polygon, 1, Math.min(height, (row + 1) * step), -1);
        if (polygon.length < 3) continue;

        // The mean of the clipped polygon's vertices lies inside this convex piece.
        const area = polygonArea(polygon);
        let x = 0;
        let y = 0;
        for (const point of polygon) {
          x += point[0];
          y += point[1];
        }
        if (area > largest[cell]) {
          largest[cell] = area;
          points[cell * 2] = x / polygon.length;
          points[cell * 2 + 1] = y / polygon.length;
        }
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
