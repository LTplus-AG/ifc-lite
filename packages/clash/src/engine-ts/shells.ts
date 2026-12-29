/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-shell burial detection for disconnected multi-shell meshes (#15596).
 * Mirrors `rust/clash/src/shells.rs` bit-for-bit: union-find order, exact
 * coordinate welding, probe order, and AABB bounds match identically.
 */

import type { AABB, Vec3 } from '../types.js';
import { aabbContains } from '../math/aabb.js';
import { clearlyInside, surfaceClearance } from './depth.js';
import type { TriMesh } from './tri-mesh.js';

interface ShellComponent {
  bounds: AABB;
  sum: Vec3;
  vertices: number[];
}

/**
 * The shells of each mesh, split on first use and kept as long as the mesh, so
 * a mesh that meets many hosts is welded once. Mirrors the Rust `ShellCache`.
 */
const shellCache = new WeakMap<TriMesh, ShellComponent[]>();

function pointInAabb(b: AABB, p: Vec3): boolean {
  return (
    p[0] >= b.min[0] && p[0] <= b.max[0] &&
    p[1] >= b.min[1] && p[1] <= b.max[1] &&
    p[2] >= b.min[2] && p[2] <= b.max[2]
  );
}

function ufFind(parent: Uint32Array, x: number): number {
  let curr = x;
  while (parent[curr] !== curr) {
    const gp = parent[parent[curr]];
    parent[curr] = gp;
    curr = gp;
  }
  return curr;
}

function ufUnion(parent: Uint32Array, a: number, b: number): void {
  const ra = ufFind(parent, a);
  const rb = ufFind(parent, b);
  if (ra < rb) {
    parent[rb] = ra;
  } else if (ra > rb) {
    parent[ra] = rb;
  }
}

function extractShells(mesh: TriMesh): ShellComponent[] {
  const nVerts = mesh.vertexCount();
  const parent = new Uint32Array(nVerts);
  for (let i = 0; i < nVerts; i += 1) parent[i] = i;

  const byPos = new Map<string, number>();
  for (let i = 0; i < nVerts; i += 1) {
    const v = mesh.vertex(i);
    if (Number.isNaN(v[0]) || Number.isNaN(v[1]) || Number.isNaN(v[2])) continue;
    const x = v[0] === 0 ? 0 : v[0];
    const y = v[1] === 0 ? 0 : v[1];
    const z = v[2] === 0 ? 0 : v[2];
    const key = `${x},${y},${z}`;
    const first = byPos.get(key);
    if (first !== undefined) {
      ufUnion(parent, first, i);
    } else {
      byPos.set(key, i);
    }
  }

  const used = new Uint8Array(nVerts);
  for (let t = 0; t < mesh.count; t += 1) {
    const [i0, i1, i2] = mesh.triIndices(t);
    if (i0 < nVerts && i1 < nVerts && i2 < nVerts) {
      used[i0] = 1;
      used[i1] = 1;
      used[i2] = 1;
      ufUnion(parent, i0, i1);
      ufUnion(parent, i1, i2);
    }
  }

  const rootToShell = new Map<number, number>();
  const shells: ShellComponent[] = [];
  for (let i = 0; i < nVerts; i += 1) {
    if (used[i] === 0) continue;
    const v = mesh.vertex(i);
    const root = ufFind(parent, i);
    let idx = rootToShell.get(root);
    if (idx === undefined) {
      idx = shells.length;
      rootToShell.set(root, idx);
      shells.push({
        bounds: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
        sum: [0, 0, 0],
        vertices: [],
      });
    }
    const shell = shells[idx];
    for (let axis = 0; axis < 3; axis += 1) {
      if (v[axis] < shell.bounds.min[axis]) shell.bounds.min[axis] = v[axis];
      if (v[axis] > shell.bounds.max[axis]) shell.bounds.max[axis] = v[axis];
      shell.sum[axis] += v[axis];
    }
    shell.vertices.push(i);
  }
  return shells;
}

function shellIsBuried(
  shell: ShellComponent,
  inner: TriMesh,
  outer: TriMesh,
  a: AABB,
  b: AABB,
): boolean {
  const n = shell.vertices.length;
  if (n === 0) return false;
  const centroid: Vec3 = [shell.sum[0] / n, shell.sum[1] / n, shell.sum[2] / n];
  const useCentroid = inner.containsPoint(centroid);

  if (useCentroid && clearlyInside(outer, centroid, a, b)) return true;
  for (const vi of shell.vertices) {
    if (clearlyInside(outer, inner.vertex(vi), a, b)) return true;
  }

  // All-on-surface fallback: only a centroid that lies inside `inner` may
  // decide when no candidate is clearly inside `outer`, never an on-surface
  // vertex whose ray parity is a coin flip (e.g. a hollow host's inner cavity
  // shell matching a solid that exactly fills the cavity).
  if (!useCentroid) return false;
  if (surfaceClearance(outer, centroid, a, b)[1]) return false;
  for (const vi of shell.vertices) {
    if (surfaceClearance(outer, inner.vertex(vi), a, b)[1]) return false;
  }
  return outer.containsPoint(centroid);
}

/**
 * The shells of `mesh`, or none when no vertex lies in `outerBounds`: then no
 * shell fits inside either, and the split is not worth running. Once the split
 * exists, the per-shell AABB test alone decides and no vertex is read.
 */
function shellsNear(mesh: TriMesh, outerBounds: AABB): readonly ShellComponent[] {
  const cached = shellCache.get(mesh);
  if (cached !== undefined) return cached;
  const nVerts = mesh.vertexCount();
  for (let i = 0; i < nVerts; i += 1) {
    if (pointInAabb(outerBounds, mesh.vertex(i))) {
      const shells = extractShells(mesh);
      shellCache.set(mesh, shells);
      return shells;
    }
  }
  return [];
}

/**
 * Find the combined AABB of any disconnected shell of `inner` whose own AABB
 * lies inside `outerBounds` and whose solid is buried inside `outer` (#15596).
 */
export function findBuriedShellBounds(
  inner: TriMesh,
  outer: TriMesh,
  outerBounds: AABB,
  a: AABB,
  b: AABB,
): AABB | null {
  if (inner.count === 0 || outer.count === 0) return null;
  let buried: AABB | null = null;
  for (const shell of shellsNear(inner, outerBounds)) {
    if (!aabbContains(outerBounds, shell.bounds)) continue;
    if (!shellIsBuried(shell, inner, outer, a, b)) continue;
    if (buried === null) {
      // A copy: the caller keeps this box, and the cached shell must not change.
      buried = { min: [...shell.bounds.min], max: [...shell.bounds.max] };
    } else {
      buried = {
        min: [
          Math.min(buried.min[0], shell.bounds.min[0]),
          Math.min(buried.min[1], shell.bounds.min[1]),
          Math.min(buried.min[2], shell.bounds.min[2]),
        ],
        max: [
          Math.max(buried.max[0], shell.bounds.max[0]),
          Math.max(buried.max[1], shell.bounds.max[1]),
          Math.max(buried.max[2], shell.bounds.max[2]),
        ],
      };
    }
  }
  return buried;
}
