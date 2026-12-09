/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Flip-adjusted depth and 2D projection for a section plane: the small part of
 * the projection-band code that sheet rasters and PDF layout need at startup.
 */

import type { Point2D, SectionPlaneConfig, Vec3 } from './types.js';
import { projectTo2D, projectTo2DBasis } from './math.js';

// ═══════════════════════════════════════════════════════════════════════════
// AXIS HELPERS
// ═══════════════════════════════════════════════════════════════════════════

/** The canonical (unflipped) +axis unit normal for a cardinal section axis. */
function cardinalNormal(axis: 'x' | 'y' | 'z'): Vec3 {
  switch (axis) {
    case 'x':
      return { x: 1, y: 0, z: 0 };
    case 'y':
      return { x: 0, y: 1, z: 0 };
    case 'z':
      return { x: 0, y: 0, z: 1 };
  }
}

/**
 * The unit normal + plane offset used to measure depth. For a custom
 * (face-picked) plane the cutter uses `normal`/`distance` verbatim, so reuse
 * them; for cardinal axes the normal is the +axis unit and the offset is the
 * plane `position`.
 */
function planeNormalDistance(plane: SectionPlaneConfig): { normal: Vec3; offset: number } {
  if (plane.customPlane) {
    return { normal: plane.customPlane.normal, offset: plane.customPlane.distance };
  }
  return { normal: cardinalNormal(plane.axis), offset: plane.position };
}

/**
 * Flip-adjusted depth of a raw coordinate along the cut axis — the scalar
 * mirror of {@link signedDepth} for callers that only have an axis coordinate
 * (e.g. an element's `axisMin`/`axisMax`) rather than a full 3D point. Keeps
 * the `flipped ? -raw : raw` sign convention in a single place.
 */
export function signedAxisDepth(coord: number, position: number, flipped: boolean): number {
  const raw = coord - position;
  return flipped ? -raw : raw;
}

/**
 * Flip-adjusted signed depth of a world point from the cut plane.
 * `d < 0` ⇒ below (visible side); `d > 0` ⇒ above (overhead side).
 */
export function signedDepth(point: Vec3, plane: SectionPlaneConfig): number {
  const { normal, offset } = planeNormalDistance(plane);
  const raw = point.x * normal.x + point.y * normal.y + point.z * normal.z - offset;
  return plane.flipped ? -raw : raw;
}

/**
 * The camera viewing direction (unit, pointing away from the viewer into the
 * scene) for silhouette detection. For a cardinal axis it is the −axis (or
 * +axis when flipped); for a custom plane it follows the plane normal.
 */
export function getViewDirectionForPlane(plane: SectionPlaneConfig): Vec3 {
  const sign = plane.flipped ? 1 : -1;
  if (plane.customPlane) {
    const n = plane.customPlane.normal;
    return { x: n.x * sign, y: n.y * sign, z: n.z * sign };
  }
  switch (plane.axis) {
    case 'x':
      return { x: sign, y: 0, z: 0 };
    case 'y':
      return { x: 0, y: sign, z: 0 };
    case 'z':
      return { x: 0, y: 0, z: sign };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// PROJECTION (2D) — single entry point matching the section cutter
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Project a world point into the drawing's 2D space using the SAME basis the
 * section cutter uses, so projected construction lines coincide exactly with
 * the cut polygons. Cardinal axes → `projectTo2D`; custom plane → the
 * tangent/bitangent basis (`projectTo2DBasis`).
 */
export function projectPointForPlane(point: Vec3, plane: SectionPlaneConfig): Point2D {
  if (plane.customPlane) {
    const c = plane.customPlane;
    return projectTo2DBasis(point, c.origin, c.tangent, c.bitangent);
  }
  return projectTo2D(point, plane.axis, plane.flipped);
}
