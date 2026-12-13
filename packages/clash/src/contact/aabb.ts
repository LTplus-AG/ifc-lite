/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { AABB, Vec3 } from "./types.js";

/** An empty AABB (inverted bounds); union with any AABB yields that AABB. */
export const EMPTY_AABB: AABB = {
  min: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
  max: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
};

/** True when two AABBs overlap (closed intervals). */
export function intersects(a: AABB, b: AABB): boolean {
  return (
    a.min[0] <= b.max[0] &&
    a.max[0] >= b.min[0] &&
    a.min[1] <= b.max[1] &&
    a.max[1] >= b.min[1] &&
    a.min[2] <= b.max[2] &&
    a.max[2] >= b.min[2]
  );
}

/**
 * Smallest AABB containing both inputs.
 *
 * Per-axis, NaN-safe (`<`/`>`) rather than `Math.min`/`Math.max`: a `Math.min`
 * with either operand NaN returns NaN, and `Bvh.build` (`bvh.ts`) folds this
 * over every ancestor on the way up, so ONE degenerate/NaN triangle (a corrupt
 * mesh vertex) would NaN the aggregate bounds of every node containing it —
 * including the tree root, since the very first fold starts from `EMPTY_AABB`.
 * `Bvh.queryAABB`/`crossNode` (`mesh-bvh.ts`) then treat a NaN bound as "no
 * overlap" and prune the node, silently dropping every OTHER, perfectly valid
 * triangle in that subtree from contact clustering and min-distance queries —
 * up to and including the whole mesh, when the poisoned node is the root. A
 * `<`/`>` comparison instead leaves the non-NaN operand untouched, so a NaN
 * triangle is simply excluded from the aggregate rather than poisoning it
 * (matches `aabbFromPositions` in this same file, and `compute_bounds` in
 * `rust/clash/src/bvh.rs`).
 */
export function unionAabb(a: AABB, b: AABB): AABB {
  return {
    min: [
      nanSafeMin(a.min[0], b.min[0]),
      nanSafeMin(a.min[1], b.min[1]),
      nanSafeMin(a.min[2], b.min[2]),
    ],
    max: [
      nanSafeMax(a.max[0], b.max[0]),
      nanSafeMax(a.max[1], b.max[1]),
      nanSafeMax(a.max[2], b.max[2]),
    ],
  };
}

function nanSafeMin(a: number, b: number): number {
  if (Number.isNaN(a)) return b;
  if (Number.isNaN(b)) return a;
  return a < b ? a : b;
}

function nanSafeMax(a: number, b: number): number {
  if (Number.isNaN(a)) return b;
  if (Number.isNaN(b)) return a;
  return a > b ? a : b;
}

/** Geometric centre of an AABB. */
export function center(a: AABB): Vec3 {
  return [(a.min[0] + a.max[0]) / 2, (a.min[1] + a.max[1]) / 2, (a.min[2] + a.max[2]) / 2];
}

/** Size (extent) of an AABB along each axis. */
function size(a: AABB): Vec3 {
  return [a.max[0] - a.min[0], a.max[1] - a.min[1], a.max[2] - a.min[2]];
}

/** True when the AABB contains the point (closed intervals). */
export function contains(a: AABB, p: Vec3): boolean {
  return (
    p[0] >= a.min[0] &&
    p[0] <= a.max[0] &&
    p[1] >= a.min[1] &&
    p[1] <= a.max[1] &&
    p[2] >= a.min[2] &&
    p[2] <= a.max[2]
  );
}

/** Longest axis of the AABB: 0=x, 1=y, 2=z. */
export function longestAxis(a: AABB): 0 | 1 | 2 {
  const [dx, dy, dz] = size(a);
  if (dx >= dy && dx >= dz) return 0;
  if (dy >= dz) return 1;
  return 2;
}
