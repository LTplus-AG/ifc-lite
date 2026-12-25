/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Turned and hexagonal parts as closed meshes: bolt heads, nuts, threads, weld beads. Metres, axis along Z. */
import { readFileSync } from 'node:fs';
import type { Facets } from './shapes.ts';
import type { Vec2, Vec3 } from './step.ts';
import type { Style } from './styles.ts';

interface HeadMesh { unit: string; head: { vertices: [number, number, number][]; triangles: [number, number, number][] }; heroVertex: number }

const headMesh = JSON.parse(readFileSync(new URL('../../public/world/mesh/head.json', import.meta.url), 'utf8')) as HeadMesh;
if (headMesh.unit !== 'mm') throw new Error('head.json is not in millimetres');

const metres = (p: readonly number[]): Vec3 => [p[0] / 1000, p[1] / 1000, p[2] / 1000];

/** The head the `mesh` stop shows, triangle for triangle: cut by our kernel from a hexagon prism and a chamfer tool. */
export const boltHead = (style: Style): Facets => ({
  kind: 'facets', style, points: headMesh.head.vertices.map(metres), faces: headMesh.head.triangles,
});

/** Where the hexagon's corner edge meets the chamfer cone. */
export const headCorner: Vec3 = metres(headMesh.head.vertices[headMesh.heroVertex]);

/** Closed solid of revolution from an open (radius, height) profile that starts and ends on the axis, bottom to top. */
export function lathe(profile: readonly Vec2[], sides: number, style: Style): Facets {
  const points: Vec3[] = [];
  const rows = profile.map(([r, z]) => {
    if (r === 0) return [points.push([0, 0, z]) - 1];
    return Array.from({ length: sides }, (_, i) => {
      const a = (i * 2 * Math.PI) / sides;
      return points.push([r * Math.cos(a), r * Math.sin(a), z]) - 1;
    });
  });
  const faces: number[][] = [];
  for (let k = 0; k + 1 < rows.length; k++) stitch(rows[k], rows[k + 1], sides, faces);
  return { kind: 'facets', style, points, faces };
}

/** Triangles between two rings, outward when the second ring lies above the first. */
function stitch(low: readonly number[], high: readonly number[], sides: number, faces: number[][]): void {
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    if (low.length > 1) faces.push([low[i], low[j], high[high.length > 1 ? j : 0]]);
    if (high.length > 1) faces.push([low[low.length > 1 ? i : 0], high[j], high[i]]);
  }
}

/** Hexagon nut with a 30 degree chamfer on both faces, bored and threaded; z 0 to `height`. */
export function hexNut(acrossFlats: number, height: number, bore: number, style: Style): Facets {
  const sides = 48;
  const top = acrossFlats * 0.475;
  const slope = Math.tan(Math.PI / 6);
  const points: Vec3[] = [];
  const ring = (r: (a: number) => number, z: (radius: number) => number): number[] => Array.from({ length: sides }, (_, i) => {
    const a = (i * 2 * Math.PI) / sides;
    const radius = r(a);
    return points.push([radius * Math.cos(a), radius * Math.sin(a), z(radius)]) - 1;
  });
  const hex = (a: number): number => {
    const sector = Math.PI / 3;
    return acrossFlats / 2 / Math.cos(((a % sector) + sector) % sector - sector / 2);
  };
  const drop = (r: number): number => Math.max(0, r - top) * slope;
  const rings = [
    ring(() => bore, () => 0.0012), ring(() => bore + 0.0012, () => 0), ring(() => top, () => 0), ring(hex, drop),
    ring(hex, (r) => height - drop(r)), ring(() => top, () => height), ring(() => bore + 0.0012, () => height), ring(() => bore, () => height - 0.0012),
  ];
  const faces: number[][] = [];
  rings.forEach((low, k) => stitch(low, rings[(k + 1) % rings.length], sides, faces));
  return { kind: 'facets', style, points, faces };
}

/** Shank from z = `from` down to `to`, threaded below `thread`; the thread is cut as rings, without its helix. */
export function shank(diameter: number, pitch: number, from: number, thread: number, to: number, style: Style): Facets {
  const r = diameter / 2;
  const root = r - 0.6134 * pitch;
  const profile: Vec2[] = [[0, to], [r - 0.0018, to]];
  for (let z = to + 0.0012; z + pitch < thread; z += pitch) {
    profile.push([r, z + pitch * 0.06], [r, z + pitch * 0.18], [root, z + pitch * 0.56], [root, z + pitch * 0.68]);
  }
  profile.push([r, from], [0, from]);
  return lathe(profile, 32, style);
}

/** A fillet weld along an inner corner: `a` and `b` point along the two plates. The bead swells slightly at every ripple. */
export function fillet(from: Vec3, to: Vec3, a: Vec3, b: Vec3, leg: number, style: Style): Facets {
  const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const steps = Math.max(2, Math.round(Math.hypot(...d) / 0.003));
  const section: Vec2[] = [[0, 0], [1, 0], [0.74, 0.36], [0.55, 0.55], [0.36, 0.74], [0, 1]];
  const points: Vec3[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const size = leg * (1 + 0.025 * Math.sin(i * 1.9) + 0.03 * Math.sin(i * 0.37));
    for (const [u, v] of section) points.push([0, 1, 2].map((k) => from[k] + d[k] * t + (a[k] * u + b[k] * v) * size) as [number, number, number]);
  }
  const n = section.length;
  const cross = (a[1] * b[2] - a[2] * b[1]) * d[0] + (a[2] * b[0] - a[0] * b[2]) * d[1] + (a[0] * b[1] - a[1] * b[0]) * d[2];
  const faces: number[][] = [];
  const add = (face: number[]): void => { faces.push(cross > 0 ? face : face.reverse()); };
  for (let i = 0; i < steps; i++) for (let j = 0; j < n; j++) {
    const [p, q] = [i * n + j, i * n + ((j + 1) % n)];
    add([p, q, q + n]);
    add([p, q + n, p + n]);
  }
  for (let j = 1; j + 1 < n; j++) {
    add([0, j + 1, j]);
    add([steps * n, steps * n + j, steps * n + j + 1]);
  }
  return { kind: 'facets', style, points, faces };
}

/** Round duct along x with raised lock seams, as one skin: seams every `pitch`. */
export function spiralDuct(r: number, length: number, pitch: number, style: Style): Facets {
  const profile: Vec2[] = [[0, 0], [r, 0]];
  for (let u = pitch * 0.4; u < length - 0.02; u += pitch) profile.push([r, u], [r + 0.002, u + 0.003], [r, u + 0.006]);
  profile.push([r, length], [0, length]);
  const { points, faces } = lathe(profile, 24, style);
  // Axis z becomes x; the turn keeps the winding.
  return { kind: 'facets', style, points: points.map(([a, b, c]): Vec3 => [c, a, b]), faces };
}
