/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The box and screen-axis arithmetic the framing fits share: the box type, its
 * centre, the eight corner offsets and the view axes a fit projects into.
 * Split from `camera-framing.ts` to keep that module under the size ceiling;
 * it re-exports the public pieces, so importers do not change.
 */

import type { Vec3 } from './types.js';
import type { CameraInternalState } from './camera-state.js';
import { CAMERA_CONSTANTS } from './constants.js';
import { usableOrthoSize } from './camera-guards.js';
import { viewBasis } from './math.js';

const FIT_SAFETY_MARGIN = 1.05;
const MIN_PERSPECTIVE_NEAR = 0.01;
const WORLD_UP: Vec3 = { x: 0, y: 1, z: 0 };
const ORIGIN: Vec3 = { x: 0, y: 0, z: 0 };

/** An axis-aligned box. */
export interface FramingBounds {
  min: Vec3;
  max: Vec3;
}

/** Centre of a box. */
export function centerOf(min: Vec3, max: Vec3): Vec3 {
  return {
    x: (min.x + max.x) / 2,
    y: (min.y + max.y) / 2,
    z: (min.z + max.z) / 2,
  };
}

/**
 * The viewport's width-to-height ratio, or 1 when it carries no usable one.
 *
 * `setAspect` is the only writer and already rejects a non-positive or
 * non-finite ratio, so the substitute is only for a hand-built state — but
 * both fits below key on it, and an `Infinity` would silently drop the
 * horizontal constraint from one while the other substituted.
 */
export function usableAspect(state: CameraInternalState): number {
  const aspect = state.camera.aspect;
  return Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
}

/**
 * The screen axes a fit projects into: unit length and mutually perpendicular.
 *
 * A structural subset of what {@link viewBasis} returns, and the direction
 * convention is its one: `forward` points from the eye TOWARDS the target,
 * which is the negation of `lookAt`'s third row. Handing in the backward axis
 * type-checks and would frame the box from the wrong side.
 */
export interface ViewAxes {
  right: Vec3;
  up: Vec3;
  forward: Vec3;
}

/**
 * The eight corners of a box, as offsets from its own centre.
 *
 * Both fits below need exactly this, and the offset form is what makes the
 * corner arithmetic independent of where the box sits in the world. (The
 * package has other corner walks — `shadow-light-matrix.ts`,
 * `render-section-plane.ts` — but they take tuples and return world points.)
 */
export function cornerOffsets(bounds: FramingBounds): Vec3[] {
  const center = centerOf(bounds.min, bounds.max);
  const offsets: Vec3[] = [];
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        offsets.push({ x: x - center.x, y: y - center.y, z: z - center.z });
      }
    }
  }
  return offsets;
}

/**
 * Smallest orthographic half-height, in model units, that shows every corner
 * of the box from a view with these axes: each corner's vertical offset, and
 * its horizontal offset over `aspect`, since the frame is `aspect` times as
 * wide as it is tall. Shared by `frameBounds` and the fit policy.
 */
export function orthoHalfHeightFor(bounds: FramingBounds, axes: ViewAxes, aspect: number): number {
  let half = 0;
  for (const c of cornerOffsets(bounds)) {
    const h = Math.abs(c.x * axes.right.x + c.y * axes.right.y + c.z * axes.right.z);
    const v = Math.abs(c.x * axes.up.x + c.y * axes.up.y + c.z * axes.up.z);
    half = Math.max(half, v, h / aspect);
  }
  return half;
}

const makeFixedOffset = (dir: Vec3) => ({
  dir, len: Math.hypot(dir.x, dir.y, dir.z), defaultBasis: viewBasis(dir, ORIGIN, WORLD_UP),
});

/** Precomputed fixed offsets for `CameraProjection.fitToBounds` and `fitRendererCameraToView`. */
export const FIT_TO_BOUNDS_OFFSET = makeFixedOffset({ x: 0.6, y: 0.5, z: 0.6 });
export const FIT_TO_VIEW_OFFSET = makeFixedOffset({ x: 0.5, y: 0.5, z: 1.0 });

/**
 * Fit `bounds` along a fixed offset with a legacy `maxSize * multiplier` distance.
 * Keeps the legacy pose (and orthographic zoom) bit-for-bit identical whenever every
 * corner fits; moves back or widens `orthoSize` only when clipped (including lens shift).
 */
export function fitBoundsAlongOffset(
  bounds: FramingBounds,
  offset: { readonly dir: Vec3; readonly len: number; readonly defaultBasis: ViewAxes },
  multiplier: number,
  view: { up: Vec3; aspect: number; fov: number; orthographic: boolean; orthoSize: number; lensShift?: Readonly<{ x: number; y: number }> },
): { position: Vec3; target: Vec3; orthoSize?: number } {
  const center = centerOf(bounds.min, bounds.max);
  const dx = bounds.max.x - bounds.min.x, dy = bounds.max.y - bounds.min.y, dz = bounds.max.z - bounds.min.z;
  const maxSize = Math.max(dx, dy, dz);
  const legacyDistance = maxSize * multiplier;
  let distance = legacyDistance;
  let orthoSize: number | undefined;

  if (maxSize > 0 && Number.isFinite(view.aspect) && view.aspect > 0) {
    const basis = view.up.x === 0 && view.up.y === 1 && view.up.z === 0
      ? offset.defaultBasis
      : viewBasis(offset.dir, ORIGIN, view.up);
    if (view.orthographic) {
      const needed = orthoHalfHeightFor(bounds, basis, view.aspect);
      const current = usableOrthoSize(view.orthoSize);
      if (Number.isFinite(needed) && (current === null || needed > current)) {
        orthoSize = usableOrthoSize(needed * FIT_SAFETY_MARGIN) ?? undefined;
      }
    } else if (Number.isFinite(view.fov) && view.fov > 0 && offset.len > 0) {
      const tanV = Math.tan(view.fov / 2), tanH = view.aspect * tanV;
      if (Number.isFinite(tanV) && tanV > 0 && Number.isFinite(tanH) && tanH > 0) {
        const hx = dx * 0.5, hy = dy * 0.5, hz = dz * 0.5;
        const { x: fx, y: fy, z: fz } = basis.forward;
        const { x: rx, y: ry, z: rz } = basis.right;
        const { x: ux, y: uy, z: uz } = basis.up;
        const maxDepth = hx * Math.abs(fx) + hy * Math.abs(fy) + hz * Math.abs(fz);
        const nearDenom = 1 - CAMERA_CONSTANTS.NEAR_DISTANCE_FACTOR;
        const bound = (ax: number, ay: number, az: number, s: number) =>
          hx * Math.abs(ax * s - fx) + hy * Math.abs(ay * s - fy) + hz * Math.abs(az * s - fz);
        const sx = view.lensShift && Number.isFinite(view.lensShift.x) ? view.lensShift.x : 0;
        const sy = view.lensShift && Number.isFinite(view.lensShift.y) ? view.lensShift.y : 0;
        const rLim = 1 - sx, lLim = 1 + sx, tLim = 1 - sy, bLim = 1 + sy;
        const required = (m: number): number => {
          let req = Math.max(MIN_PERSPECTIVE_NEAR * m + maxDepth, (maxDepth * m) / nearDenom);
          if (rLim > 0) req = Math.max(req, bound(rx, ry, rz, m / (tanH * rLim)));
          if (lLim > 0) req = Math.max(req, bound(rx, ry, rz, -m / (tanH * lLim)));
          if (tLim > 0) req = Math.max(req, bound(ux, uy, uz, m / (tanV * tLim)));
          if (bLim > 0) req = Math.max(req, bound(ux, uy, uz, -m / (tanV * bLim)));
          return req;
        };
        const legacyStandoff = legacyDistance * offset.len;
        const exact = required(1);
        if (Number.isFinite(exact) && legacyStandoff < exact) {
          const safe = required(FIT_SAFETY_MARGIN);
          if (Number.isFinite(safe)) distance = safe / offset.len;
        }
      }
    }
  }

  return {
    position: { x: center.x + distance * offset.dir.x, y: center.y + distance * offset.dir.y, z: center.z + distance * offset.dir.z },
    target: center,
    ...(orthoSize !== undefined ? { orthoSize } : {}),
  };
}
