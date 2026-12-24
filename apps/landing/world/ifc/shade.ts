/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shading normals for the mesh the kernel returns. Its triangles stay as they are; each corner takes the average of the faces
 * around it that turn less than the crease angle, weighted by area, so a flat plate stays flat right up to its rolled fillet.
 */

/** Corners closer than this are one point. */
const GRID = 2e-6;

export interface Shaded { positions: Float32Array<ArrayBuffer>; normals: Float32Array<ArrayBuffer>; indices: Uint32Array<ArrayBuffer> }

export function shade(p: readonly number[], triangles: readonly number[], crease: number): Shaded {
  const limit = Math.cos((crease * Math.PI) / 180);
  const pointOf = new Map<string, number>();
  const point = Array.from({ length: p.length / 3 }, (_, i) => {
    const key = `${Math.round(p[i * 3] / GRID)},${Math.round(p[i * 3 + 1] / GRID)},${Math.round(p[i * 3 + 2] / GRID)}`;
    let id = pointOf.get(key);
    if (id === undefined) pointOf.set(key, id = pointOf.size);
    return id;
  });
  const faces: { corners: [number, number, number]; n: [number, number, number]; area: number }[] = [];
  const around: number[][] = Array.from({ length: pointOf.size }, () => []);
  for (let t = 0; t < triangles.length; t += 3) {
    const corners: [number, number, number] = [triangles[t], triangles[t + 1], triangles[t + 2]];
    const [a, b, c] = corners.map((i) => i * 3);
    const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const area = Math.hypot(...n);
    if (area < 1e-14) continue;
    for (const corner of corners) around[point[corner]].push(faces.length);
    faces.push({ corners, n: [n[0] / area, n[1] / area, n[2] / area], area });
  }
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const written = new Map<string, number>();
  for (const { corners, n } of faces) for (const corner of corners) {
    const sum = [0, 0, 0];
    for (const other of around[point[corner]]) {
      const f = faces[other];
      if (f.n[0] * n[0] + f.n[1] * n[1] + f.n[2] * n[2] > limit) for (let k = 0; k < 3; k++) sum[k] += f.n[k] * f.area;
    }
    const length = Math.hypot(...sum);
    const normal = sum.map((value) => value / length);
    const key = `${point[corner]},${normal.map((value) => Math.round(value * 2000)).join()}`;
    let vertex = written.get(key);
    if (vertex === undefined) {
      written.set(key, vertex = positions.length / 3);
      positions.push(p[corner * 3], p[corner * 3 + 1], p[corner * 3 + 2]);
      normals.push(...normal);
    }
    indices.push(vertex);
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) };
}
