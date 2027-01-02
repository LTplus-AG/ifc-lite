/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light footprint validation and bounding-box normalization for prism
 * zones, separated from `prism.ts` / `prism-clip.ts` so `zonesSlice` and
 * `persistence.ts` do not pull trapezoidal decomposition and 3D volume
 * clipping into the initial startup bundle.
 */

/** A point of a footprint: world `[x, z]` metres. Y is the extrusion axis. */
export type FootprintPoint = readonly [x: number, z: number];

/**
 * Is `poly` convex and non-self-intersecting, walked in one consistent turn
 * direction?
 *
 * Everything below (the chord being a single interval, exactly two edges
 * crossing each strip, the SAT overlap test) is true for convex polygons and
 * silently wrong for others, so this is a gate rather than a nicety. Collinear
 * vertices are allowed: they are common in a polygon traced off a plan and they
 * break nothing.
 */
export function isConvexFootprint(poly: readonly FootprintPoint[]): boolean {
  if (poly.length < 3) return false;
  if (!poly.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return false;
  let sign = 0;
  let turn = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const c = poly[(i + 2) % poly.length];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
    turn += Math.atan2(cross, dot);
    if (Math.abs(cross) < 1e-12) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return sign !== 0 && Math.abs(Math.abs(turn) - 2 * Math.PI) < 1e-6;
}

/** Axis-aligned bounds of a footprint, `[minX, minZ, maxX, maxZ]`. */
export function footprintBounds(poly: readonly FootprintPoint[]): [number, number, number, number] {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of poly) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return [minX, minZ, maxX, maxZ];
}

/**
 * The single place a prism zone's box fields are derived from its footprint.
 *
 * `Zone.center` / `Zone.size` stay the footprint's bounding box (see the type's
 * doc) so every bounds consumer keeps working.
 */
export function normalizePrismBounds<T extends {
  center: [number, number, number];
  size: [number, number, number];
  rotationY: number;
  footprint?: ReadonlyArray<FootprintPoint>;
}>(zone: T): T {
  if (!zone.footprint) return zone;
  const [minX, minZ, maxX, maxZ] = footprintBounds(zone.footprint);
  return {
    ...zone,
    center: [(minX + maxX) / 2, zone.center[1], (minZ + maxZ) / 2],
    size: [maxX - minX, zone.size[1], maxZ - minZ],
    rotationY: 0,
  };
}
