/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shapes an element is made of. Everything is in metres, local to the element's placement, Z up. */
import type { Vec2, Vec3 } from './step.ts';
import type { Style } from './styles.ts';

export type Profile =
  | { kind: 'rect'; x: number; y: number }
  | { kind: 'circle'; r: number }
  | { kind: 'tube'; r: number; wall: number }
  | { kind: 'i'; b: number; h: number; tw: number; tf: number; r: number }
  | { kind: 'poly'; outer: readonly Vec2[]; holes?: readonly (readonly Vec2[])[] };

export interface Extrusion {
  kind: 'extrude';
  profile: Profile;
  depth: number;
  at: Vec3;
  /** Extrusion direction and the profile's X axis. */
  axis?: Vec3;
  x?: Vec3;
  style: Style;
}

/** A closed triangle or polygon mesh; faces are wound counter-clockwise seen from outside. */
export interface Facets {
  kind: 'facets';
  points: readonly Vec3[];
  faces: readonly (readonly number[])[];
  style: Style;
}

export type Solid = Extrusion | Facets;

export function box(min: Vec3, max: Vec3, style: Style): Extrusion {
  const [x, y, z] = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  if (!(x > 0 && y > 0 && z > 0)) throw new Error(`Empty box ${JSON.stringify([min, max])}`);
  return { kind: 'extrude', profile: { kind: 'rect', x, y }, depth: z, at: [min[0] + x / 2, min[1] + y / 2, min[2]], style };
}

/** Thin vertical rod, six-sided: nobody sees its corners. */
export function rod(at: Vec3, length: number, r: number, style: Style): Extrusion {
  const outer = Array.from({ length: 6 }, (_, i): Vec2 => [r * Math.cos((i * Math.PI) / 3), r * Math.sin((i * Math.PI) / 3)]);
  return { kind: 'extrude', profile: { kind: 'poly', outer }, depth: length, at, style };
}

/** A straight bar between two points; `up` is where the profile's Y axis leans. */
export function bar(from: Vec3, to: Vec3, profile: Profile, style: Style, up: Vec3 = [0, 0, 1]): Extrusion {
  const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const depth = Math.hypot(...d);
  const axis: Vec3 = [d[0] / depth, d[1] / depth, d[2] / depth];
  const side = Math.abs(axis[0] * up[0] + axis[1] * up[1] + axis[2] * up[2]) > 0.99 ? ([1, 0, 0] as const) : up;
  // x = up × axis, so that y = axis × x points along up.
  const x: Vec3 = [
    side[1] * axis[2] - side[2] * axis[1],
    side[2] * axis[0] - side[0] * axis[2],
    side[0] * axis[1] - side[1] * axis[0],
  ];
  const length = Math.hypot(...x);
  return { kind: 'extrude', profile, depth, at: from, axis, x: [x[0] / length, x[1] / length, x[2] / length], style };
}

/** Sweeps a closed section around a rectangle with mitred corners. Section points are (distance inward, height). */
export function rim(min: Vec2, max: Vec2, section: readonly Vec2[], style: Style): Facets {
  const points: Vec3[] = [];
  for (const [inset, z] of section) {
    points.push(
      [min[0] + inset, min[1] + inset, z], [max[0] - inset, min[1] + inset, z],
      [max[0] - inset, max[1] - inset, z], [min[0] + inset, max[1] - inset, z],
    );
  }
  const n = section.length;
  let area = 0;
  section.forEach(([a, b], i) => { const [c, d] = section[(i + 1) % n]; area += a * d - c * b; });
  const faces: number[][] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    for (let k = 0; k < 4; k++) {
      const l = (k + 1) % 4;
      const quad = [i * 4 + k, i * 4 + l, j * 4 + l, j * 4 + k];
      faces.push(area > 0 ? quad.reverse() : quad);
    }
  }
  return { kind: 'facets', points, faces, style };
}

export const rectangle = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
