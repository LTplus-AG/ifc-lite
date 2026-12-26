/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Vec3 } from './host-geometry-frame.js';
import type { Point2 } from './plan-outline.js';
import { simplifyCollinear } from './mesh-outline-geom.js';
import { MAX_POINTS, type PlanRing } from './wall-profile.js';

/** A closed shell that is not a vertical prism. Faces use welded vertex indices. */
export interface WallMesh {
  readonly vertices: readonly Vec3[];
  readonly faces: readonly number[][];
  readonly holes?: ReadonlyMap<number, readonly number[][]>;
}

const slices = new WeakMap<WallMesh, Map<number, PlanRing[] | null>>();

/** Slice the shell, pairing crossings in each face (including concavities and
 * windows). Stitch on the shared mesh edge, independent of triangle winding,
 * coordinate magnitude, or whether two solids lie very close together. */
function slice({ vertices, faces, holes }: WallMesh, z: number, tiny: number): PlanRing[] | null {
  const nodes = new Map<number, { point: Point2; next: number[] }>();
  for (const [index, face] of faces.entries()) {
    const hits: number[] = [];
    for (const loop of [face, ...holes?.get(index) ?? []]) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i], b = loop[(i + 1) % loop.length];
        const p = vertices[a], q = vertices[b];
        if ((p[2] > z) === (q[2] > z)) continue;
        const key = Math.min(a, b) * vertices.length + Math.max(a, b);
        if (!nodes.has(key)) {
          const t = (z - p[2]) / (q[2] - p[2]);
          nodes.set(key, { point: [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])], next: [] });
        }
        hits.push(key);
      }
    }
    if (hits.length % 2) return null;
    if (hits.length > 2) {
      const coords = hits.map(id => nodes.get(id)!.point);
      const extent = (axis: number) => {
        let lo = Infinity, hi = -Infinity;
        for (const p of coords) { lo = Math.min(lo, p[axis]); hi = Math.max(hi, p[axis]); }
        return hi - lo;
      };
      const axis = extent(0) >= extent(1) ? 0 : 1;
      hits.sort((a, b) => nodes.get(a)!.point[axis] - nodes.get(b)!.point[axis]);
    }
    for (let i = 0; i < hits.length; i += 2) {
      const a = hits[i], b = hits[i + 1];
      nodes.get(a)!.next.push(b);
      nodes.get(b)!.next.push(a);
    }
  }
  const rings: PlanRing[] = [];
  let count = 0;
  for (const start of nodes.keys()) {
    const points: Point2[] = [];
    let id = start, prev = -1;
    do {
      const node = nodes.get(id);
      if (!node || node.next.length !== 2) return null;
      nodes.delete(id);
      points.push(node.point);
      const next = node.next[0] === prev ? node.next[1] : node.next[0];
      prev = id;
      id = next;
    } while (id !== start);
    const ring = simplifyCollinear(points, tiny);
    count += ring.length;
    if (count > MAX_POINTS) return null;
    if (ring.length >= 3) rings.push(ring);
  }
  return rings;
}

/** A height change is infrequent. Pointer moves at one height never rescan faces. */
export function sliceAt(mesh: WallMesh, z: number, tiny: number): PlanRing[] | null {
  let cache = slices.get(mesh);
  if (!cache) slices.set(mesh, cache = new Map());
  if (cache.has(z)) return cache.get(z)!;
  if (cache.size >= 12) cache.delete(cache.keys().next().value!);
  const result = slice(mesh, z, tiny);
  cache.set(z, result);
  return result;
}

const reveals = new WeakMap<WallMesh, { tiny: number; faces: number[][] }>();

function horizontalFaces(mesh: WallMesh, tiny: number): number[][] {
  const known = reveals.get(mesh);
  if (known?.tiny === tiny) return known.faces;
  const faces = mesh.faces.filter(face => {
    const z = mesh.vertices[face[0]][2];
    return face.every(id => Math.abs(mesh.vertices[id][2] - z) <= tiny);
  });
  reveals.set(mesh, { tiny, faces });
  return faces;
}

/** A window already modelled into a wall can lie entirely between the three
 * sampling planes. Check for a horizontal sill or lintel inside the proposed
 * cut. Clip edges against the open rectangle so touching a jamb is allowed. */
export function crossesReveal(mesh: WallMesh, origin: readonly [number, number], axis: readonly [number, number],
  half: number, low: number, high: number, sill: number, head: number, tiny: number): boolean {
  const { vertices } = mesh;
  const inPlan = ([x, y]: Vec3): Point2 => {
    const dx = x - origin[0], dy = y - origin[1];
    return [dx * axis[0] + dy * axis[1], dy * axis[0] - dx * axis[1]];
  };
  const min = [-half + tiny, low + tiny], max = [half - tiny, high - tiny];
  const hits = (a: Point2, b: Point2) => {
    let start = 0, end = 1;
    for (const i of [0, 1]) {
      const d = b[i] - a[i];
      if (d === 0) {
        if (a[i] < min[i] || a[i] > max[i]) return false;
        continue;
      }
      const near = (min[i] - a[i]) / d, far = (max[i] - a[i]) / d;
      start = Math.max(start, Math.min(near, far));
      end = Math.min(end, Math.max(near, far));
    }
    return end > start;
  };
  for (const face of horizontalFaces(mesh, tiny)) {
    const z = vertices[face[0]][2];
    if (z <= sill + tiny || z >= head - tiny) continue;
    // A reveal may completely cover the rectangle. Count crossings from its centre too.
    let a = inPlan(vertices[face[face.length - 1]]), inside = false;
    const mid = (low + high) / 2;
    for (const id of face) {
      const b = inPlan(vertices[id]);
      if (hits(a, b)) return true;
      if ((a[1] > mid) !== (b[1] > mid) && a[0] + (b[0] - a[0]) * (mid - a[1]) / (b[1] - a[1]) > 0) inside = !inside;
      a = b;
    }
    if (inside) return true;
  }
  return false;
}
