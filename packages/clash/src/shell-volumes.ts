/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BVH, type AABB } from '@ifc-lite/spatial';
import { clearlyInside } from './engine-ts/depth.js';
import { TriMesh } from './engine-ts/tri-mesh.js';
import { triTriDistance } from './math/triangle-distance.js';
import { triTriIntersect } from './math/triangle-intersect.js';
import type { Vec3 } from './types.js';

/** One connected, nonzero shell assembled from matched multipart boundaries.
 * The positions are shared with other shells in the same boundary group. */
export interface MatchedShell {
  signed: bigint;
  positions: Float32Array;
  triangles: number[];
}

function magnitude(value: bigint): bigint {
  return value < 0n ? -value : value;
}

// Only called for an edge-balanced component whose exact determinant sum
// is zero. Test its plane on the same f32 integer lattice. For a doubled
// planar sheet, the absolute terms are additive across retriangulation.
// This is an origin-dependent comparison with open sheets, never solid volume.
export function planarSheetTerm(positions: Float32Array, terms: bigint[], triangles: number[]): bigint | null {
  const coord = (i: number) => BigInt(positions[i] * 2 ** 149);
  const first = triangles[0];
  const a = first * 9;
  const ux = coord(a + 3) - coord(a);
  const uy = coord(a + 4) - coord(a + 1);
  const uz = coord(a + 5) - coord(a + 2);
  const vx = coord(a + 6) - coord(a);
  const vy = coord(a + 7) - coord(a + 1);
  const vz = coord(a + 8) - coord(a + 2);
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  if (nx === 0n && ny === 0n && nz === 0n) return null;

  let term = 0n;
  for (const t of triangles) {
    for (let i = t * 9; i < t * 9 + 9; i += 3) {
      if (nx * coord(i) + ny * coord(i + 1) + nz * coord(i + 2) !== terms[first]) return null;
    }
    term += magnitude(terms[t]);
  }
  return term;
}

// Choose the same two surface probes regardless of part or triangle order.
function precedes(a: Vec3, b: Vec3): boolean {
  return a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])));
}

class Shell {
  readonly bounds: AABB = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  readonly first: Vec3 = [...this.bounds.min];
  readonly last: Vec3 = [...this.bounds.max];
  private mesh?: TriMesh;

  constructor(readonly source: MatchedShell) {
    const p = source.positions;
    const v: Vec3 = [0, 0, 0];
    for (const t of source.triangles) {
      for (let i = t * 9; i < t * 9 + 9; i += 3) {
        for (let k = 0; k < 3; k++) {
          v[k] = p[i + k];
          this.bounds.min[k] = Math.min(this.bounds.min[k], v[k]);
          this.bounds.max[k] = Math.max(this.bounds.max[k], v[k]);
        }
        if (precedes(v, this.first)) [this.first[0], this.first[1], this.first[2]] = v;
        if (precedes(this.last, v)) [this.last[0], this.last[1], this.last[2]] = v;
      }
    }
  }

  // Build a triangle BVH only for a possible containment.
  surface(): TriMesh {
    if (!this.mesh) {
      const { positions, triangles } = this.source;
      const indices = new Uint32Array(triangles.length * 3);
      for (let i = 0; i < indices.length; i++) indices[i] = 3 * triangles[Math.floor(i / 3)] + i % 3;
      this.mesh = new TriMesh(positions, indices);
    }
    return this.mesh;
  }
}

function strictlyContains(outer: Shell, inner: Shell): boolean {
  const a = outer.bounds;
  const b = inner.bounds;
  for (let k = 0; k < 3; k++) {
    if (a.min[k] >= b.min[k] || a.max[k] <= b.max[k]) return false;
  }
  const container = outer.surface();
  if (!clearlyInside(container, inner.first, a, b) || !clearlyInside(container, inner.last, a, b)) return false;

  // A connected surface with no contact stays on one side of the container.
  // In particular, a concave container can cut through an otherwise buried box.
  const contents = inner.surface();
  const [small, large] = contents.count < container.count ? [contents, container] : [container, contents];
  for (let t = 0; t < small.count; t++) {
    const hits = large.queryTris(small.triBounds(t));
    if (!hits.length) continue;
    const tri = small.tri(t);
    for (const hit of hits) {
      const other = large.tri(hit);
      if (triTriIntersect(...tri, ...other) || !(triTriDistance(...tri, ...other).dist > 0)) return false;
    }
  }
  return true;
}

/**
 * Sum signed terms within each enclosing solid, then take its magnitude.
 * Strict containment implies a smaller minimum X for the parent. Walking
 * in that order lets nested islands inherit their outermost solid in one
 * pass. Multiple unrelated containers give no unambiguous parent.
 *
 * Storage is linear in shells and triangles. The two BVH levels prune
 * disjoint bounds, but dense overlapping bounds can still require quadratic
 * work. Only the current query's hits are materialized.
 */
export function enclosedVolume(shells: MatchedShell[]): bigint {
  if (!shells.some(s => s.signed < 0n) || !shells.some(s => s.signed > 0n)) {
    return shells.reduce((sum, s) => sum + magnitude(s.signed), 0n);
  }
  const ordered = shells.map(s => new Shell(s)).sort((a, b) => a.bounds.min[0] - b.bounds.min[0]);
  const index = BVH.build(ordered.map(({ bounds }, expressId) => ({ bounds, expressId })));
  const roots: number[] = [];
  const totals = new Array<bigint>(ordered.length).fill(0n);
  for (const [i, inner] of ordered.entries()) {
    let root = i;
    const min = inner.bounds.min;
    for (const j of index.queryAABB({ min, max: min })) {
      if (j >= i || !strictlyContains(ordered[j], inner)) continue;
      if (root !== i && root !== roots[j]) {
        root = i;
        break;
      }
      root = roots[j];
    }
    roots.push(root);
    totals[root] += inner.source.signed;
  }
  return totals.reduce((sum, n) => sum + magnitude(n), 0n);
}
