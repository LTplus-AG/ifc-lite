/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The edges of the head's triangles, sorted into what each one means. */
import type { HeadFile } from '../bolt/head.js';

export type Triple = [number, number, number];

/** 0 lies inside a flat face, 1 is a real edge, 2 is where the hexagon prism and the chamfer cone cut each other. */
type EdgeKind = 0 | 1 | 2;

export interface Edge {
  a: Triple;
  b: Triple;
  /** The same two ends on the exact, uncut surfaces. Only an intersection edge has ends that differ. */
  smoothA: Triple;
  smoothB: Triple;
  kind: EdgeKind;
}

const TAN_30 = Math.tan(Math.PI / 6);
const PIECES = 12;

const normalOf = ([a, b, c]: Triple[]): Triple => {
  const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n: Triple = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const l = Math.hypot(...n) || 1;
  return [n[0] / l, n[1] / l, n[2] / l];
};

const between = (a: Triple, b: Triple, k: number): Triple => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
  a[2] + (b[2] - a[2]) * k,
];

/** A flat of the prism cuts the cone in a hyperbola; this is its point straight above or below p. */
const onCone = ([x, y]: Triple): Triple => [x, y, 12.5 - (Math.hypot(x, y) - 14.25) * TAN_30];

export function headEdges({ head }: HeadFile): Edge[] {
  const sides = new Map<string, { ends: [number, number]; normals: Triple[] }>();
  for (const triangle of head.triangles) {
    const normal = normalOf(triangle.map((i) => head.vertices[i]));
    triangle.forEach((a, k) => {
      const b = triangle[(k + 1) % 3];
      const ends: [number, number] = a < b ? [a, b] : [b, a];
      const key = ends.join(' ');
      const side = sides.get(key);
      if (side) side.normals.push(normal);
      else sides.set(key, { ends, normals: [normal] });
    });
  }
  const edges: Edge[] = [];
  for (const { ends, normals } of sides.values()) {
    const [a, b] = ends.map((i) => head.vertices[i]);
    const [m, n] = [normals[0], normals[1] ?? normals[0]];
    const leans = m[0] * n[0] + m[1] * n[1] + m[2] * n[2];
    const flat = (v: Triple): boolean => Math.abs(v[2]) < 0.05;
    const cone = (v: Triple): boolean => v[2] > 0.7 && v[2] < 0.95;
    if ((flat(m) && cone(n)) || (flat(n) && cone(m))) {
      for (let i = 0; i < PIECES; i += 1) {
        const [p, q] = [between(a, b, i / PIECES), between(a, b, (i + 1) / PIECES)];
        edges.push({ a: p, b: q, smoothA: onCone(p), smoothB: onCone(q), kind: 2 });
      }
    } else {
      edges.push({ a, b, smoothA: a, smoothB: b, kind: leans > 0.9999 ? 0 : 1 });
    }
  }
  return edges;
}
