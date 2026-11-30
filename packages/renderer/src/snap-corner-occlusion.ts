/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which screen-corner candidates the surface under the cursor hides (#12130).
 *
 * The depth rule compares a candidate's depth along the cursor ray with the hit
 * depth plus a slack. It errs both ways: at a flat angle a corner of the same
 * floor a few pixels away lies metres farther along the ray, and a wall thinner
 * than the slack hides nothing. The plane of the hit surface gives a second
 * verdict: a candidate of another element behind it and farther along the ray
 * looks hidden, one on it looks visible. The plane is local (the surface may end
 * at a nosing or a building corner) and the depth rule is blind to thin
 * occluders, so where the two disagree a ray through the candidate's own screen
 * point decides. Those rays are few, capped per pick and cached; without a
 * clear answer from one, the depth rule stands, as before.
 */

import type { Ray, Vec3 } from './raycaster.js';

/** True when the candidate at (x, y, z) of element `expressId` is hidden; null hides nothing. */
export type CornerOccluded = ((x: number, y: number, z: number, expressId: number) => boolean) | null;

/** The surface the cursor ray hit first. */
export interface CursorHit {
  distance: number;
  normal?: Vec3 | null;
  expressId?: number;
}

export interface CornerOcclusionOptions {
  ignoreOcclusion?: boolean;
  /**
   * Slack along the ray, in world units (default 0.05 + 1 % of the hit distance).
   * Off the hit plane it can only widen the floor of 0.005 + 0.1 % of the hit
   * distance that float error needs: a smaller value, even 0, leaves that floor.
   */
  occlusionTolerance?: number;
}

/**
 * Distance along a ray through `point`'s screen position to the first visible
 * surface, and the point's own distance along that ray; null when it cannot be cast.
 */
export type VisibilityProbe = (point: Vec3) => { hit: number | null; depth: number } | null;

/** A plane seen this close to edge-on gives no reliable side: the base rule alone decides. */
const MIN_FACING = 1e-3;
/** Most visibility rays one pick (and its markers) may cast. */
export const MAX_PROBES = 4;

export function cornerOcclusion(ray: Ray, hit: CursorHit | null | undefined, options: CornerOcclusionOptions,
  probe?: VisibilityProbe): CornerOccluded {
  const distance = hit?.distance;
  if (options.ignoreOcclusion || distance == null || !Number.isFinite(distance)) return null;
  const given = options.occlusionTolerance;
  const explicit = given !== undefined && Number.isFinite(given) && given >= 0;
  const maxDepth = distance + (explicit ? given : 0.05 + 0.01 * distance);
  // Off the plane only float error and finish layers need room; an explicit slack can only widen that floor.
  const planeSlack = Math.max(explicit ? given : 0, 0.005 + 0.001 * distance);
  const o = ray.origin, d = ray.direction;
  const depth = (x: number, y: number, z: number) => (x - o.x) * d.x + (y - o.y) * d.y + (z - o.z) * d.z;
  const plane = facingPlane(ray, distance, hit?.normal);
  if (!plane) return (x, y, z) => depth(x, y, z) > maxDepth;
  const [nx, ny, nz, w] = plane;
  const reaches = probeCache(probe, planeSlack);
  return (x, y, z, expressId) => {
    const along = depth(x, y, z);
    const byDepth = along > maxDepth;
    const side = nx * x + ny * y + nz * z + w;
    // The hit element's own vertices behind its facet are a curved or folded surface, not something it covers.
    const byPlane = side < -planeSlack ? along > distance && expressId !== hit?.expressId
      : side <= planeSlack ? false : byDepth;
    return byPlane === byDepth ? byDepth : !(reaches(x, y, z) ?? !byDepth);
  };
}

/**
 * Whether a ray through the point's screen position reaches it; undefined when
 * that is unknown (no ray left, it cannot be cast, or it hit nothing: a released
 * scene's readback serves only the cursor's own ray). At most MAX_PROBES casts, each point once.
 */
function probeCache(probe: VisibilityProbe | undefined, slack: number): (x: number, y: number, z: number) => boolean | undefined {
  if (!probe) return () => undefined;
  const seen = new Map<string, boolean | undefined>();
  let left = MAX_PROBES;
  return (x, y, z) => {
    const key = `${x},${y},${z}`;
    if (seen.has(key)) return seen.get(key);
    if (left <= 0) return undefined;
    left--;
    const cast = probe({ x, y, z });
    const visible = cast?.hit == null ? undefined : cast.hit >= cast.depth - slack;
    seen.set(key, visible);
    return visible;
  };
}

/** The hit surface's plane as (n, w) with n·p + w the signed distance, n toward the viewer; null when unusable. */
function facingPlane(ray: Ray, distance: number, normal: Vec3 | null | undefined): [number, number, number, number] | null {
  if (!normal) return null;
  const len = Math.hypot(normal.x, normal.y, normal.z);
  if (!(len > 0) || !Number.isFinite(len)) return null;
  const d = ray.direction;
  let nx = normal.x / len, ny = normal.y / len, nz = normal.z / len;
  const facing = nx * d.x + ny * d.y + nz * d.z;
  if (Math.abs(facing) < MIN_FACING) return null;
  if (facing > 0) { nx = -nx; ny = -ny; nz = -nz; }
  const px = ray.origin.x + d.x * distance, py = ray.origin.y + d.y * distance, pz = ray.origin.z + d.z * distance;
  return [nx, ny, nz, -(nx * px + ny * py + nz * pz)];
}
