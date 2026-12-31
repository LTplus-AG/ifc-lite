/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How much of a tile the picture shows. A tile can be kilometres long and reach the picture with one corner, or only
 * with the sphere around it. Rated as a whole it would take the GPU memory of small tiles that are entirely in the
 * picture (#14545).
 */

import type { DemandLens } from './unbounded-demand-scheduler.js';
import { FAR_M } from './unbounded-drawn-bounds.js';
import { PRODUCT_HALF_EXTENT_M } from './unbounded-tile-binning.js';

type Vec = readonly [number, number, number];

/** The box of a tile holds the placements of its products and this much around them. What they draw reaches a little farther. */
const OVERHANG_M = FAR_M - PRODUCT_HALF_EXTENT_M;
/** The sphere around the box grows by this much when the box grows by that on every side. */
const OVERHANG_RADIUS_M = OVERHANG_M * Math.sqrt(3);
/** Each pass cuts the box by every edge of the picture. More of them hardly make it smaller. */
const CUTS = 4;

export interface PictureAxes {
  readonly right: Vec;
  readonly up: Vec;
  /** Half the width and height of the picture at one metre, 0 in an orthographic view. */
  readonly tanX: number;
  readonly tanY: number;
  /** Half the height in metres, in an orthographic view only. */
  readonly half?: number;
}

/** `undefined` when lens and direction give no picture. `forward` has length 1. */
export function pictureAxes([fx, fy, fz]: Vec, lens: DemandLens | undefined): PictureAxes | undefined {
  if (!lens || !lens.up.every(Number.isFinite) || !(lens.aspect > 0) || !Number.isFinite(lens.aspect)) return undefined;
  const [ux, uy, uz] = lens.up;
  let rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
  const length = Math.hypot(rx, ry, rz);
  // Looking along `up`: no horizontal direction to measure from.
  if (!(length >= 1e-6 && Number.isFinite(length))) return undefined;
  rx /= length; ry /= length; rz /= length;
  const half = lens.orthoHalfHeight, ortho = half !== undefined;
  if (ortho ? !(half > 0 && Number.isFinite(half)) : !(lens.fovY > 0 && lens.fovY < Math.PI)) return undefined;
  const tanY = ortho ? 0 : Math.tan(lens.fovY / 2);
  // Right by forward: the upward direction in the picture.
  return { right: [rx, ry, rz], up: [ry * fz - rz * fy, rz * fx - rx * fz, rx * fy - ry * fx], tanX: tanY * lens.aspect, tanY, half };
}

/** A tile seen from the eye: the middle of its box, half its size, and the radius of the sphere around it. */
export interface SeenTile { readonly middle: Vec; readonly half: Vec; readonly radius: number }

/**
 * Tells the share of a tile that is in the picture, with what its products can draw around its box, or `undefined` when nothing
 * of it is. The share is never too small, but can be a little too large. `widen` moves the edges out by that many picture heights.
 */
export function pictureShare(forward: Vec, lens: DemandLens | undefined, widen = 0) {
  const axes = pictureAxes(forward, lens);
  if (!axes || !lens) return undefined;
  const { right, up, half } = axes, wider = 1 + 2 * widen, tanY = axes.tanY * wider, tanX = axes.tanX + 2 * widen * axes.tanY;
  const limitY = (half ?? 0) * wider, limitX = (half ?? 0) * (lens.aspect + 2 * widen);
  /** `normal` points out of the picture, which ends at `limit`. */
  const edges: { normal: Vec; limit: number }[] = half === undefined ? [{ normal: [-forward[0], -forward[1], -forward[2]], limit: 0 }] : [];
  for (const [axis, tan, limit] of [[up, tanY, limitY], [right, tanX, limitX]] as const) {
    const slant = Math.hypot(1, tan);
    for (const side of [1, -1]) {
      const along = (i: 0 | 1 | 2) => (side * axis[i] - tan * forward[i]) / slant;
      edges.push({ normal: [along(0), along(1), along(2)], limit });
    }
  }
  return ({ middle, half: size, radius }: SeenTile): number | undefined => {
    const [mx, my, mz] = middle;
    if (edges.some(({ normal: [x, y, z], limit }) => x * mx + y * my + z * mz - radius - OVERHANG_RADIUS_M > limit)) return undefined;
    const min = middle.map((v, i) => v - size[i]! - OVERHANG_M), max = middle.map((v, i) => v + size[i]! + OVERHANG_M);
    for (let pass = 0; pass < CUTS; pass++) {
      for (const { normal, limit } of edges) {
        const least = normal.map((n, i) => Math.min(n * min[i]!, n * max[i]!)), sum = least[0]! + least[1]! + least[2]!;
        if (sum > limit) return undefined;
        for (let i = 0; i < 3; i++) {
          const n = normal[i]!;
          if (Math.abs(n) < 1e-9) continue;
          const end = (limit - (sum - least[i]!)) / n;
          if (n > 0) max[i] = Math.min(max[i]!, end); else min[i] = Math.max(min[i]!, end);
        }
      }
    }
    // An edge that only touches the box can leave a hair less than nothing by rounding.
    return size.reduce((share, v, i) => share * Math.min(1, Math.max(0, max[i]! - min[i]!) / (2 * (v + OVERHANG_M))), 1);
  };
}

/** The tile as `pictureShare` takes it. */
export function seenFrom([x, y, z]: Vec, { min, max }: { min: Vec; max: Vec }): SeenTile {
  const middle: Vec = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const half: Vec = [max[0] - middle[0], max[1] - middle[1], max[2] - middle[2]];
  return { middle: [middle[0] - x, middle[1] - y, middle[2] - z], half, radius: Math.max(2, Math.hypot(...half)) };
}
