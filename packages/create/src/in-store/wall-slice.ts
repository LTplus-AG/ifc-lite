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
