/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Spatial f32-safe batching for LandXML terrain faces. */

import { MAX_RENDER_FRAME_LOCAL_EXTENT_METRES } from './landXmlRenderFrame.js';
import type { LandXmlTinSurface } from './landXmlSemantics.js';
import { buildLandXmlSurfacePointIndex, type LandXmlWorldPoint } from './landXmlSurfaceMesh.js';

/**
 * Split connected terrain faces into f32-safe draw batches before choosing a
 * render frame. Frame admission remains separate: a model spanning
 * [-750 km, +750 km] is valid when geometry can be partitioned, while one
 * giant unpartitioned triangle is not.
 */
export function precisionFaceBatches(
  surface: LandXmlTinSurface,
  faces: LandXmlTinSurface['faces'],
  linearScale: number,
  elevationScale: number,
  worldById?: ReadonlyMap<string, LandXmlWorldPoint>,
): Array<LandXmlTinSurface['faces']> {
  const points = worldById ?? buildLandXmlSurfacePointIndex(surface, linearScale, elevationScale).worldById;
  const batches: Array<LandXmlTinSurface['faces']> = [];
  let batch: LandXmlTinSurface['faces'] = [];
  let hasBounds = false;
  let bMinX = 0, bMinY = 0, bMinZ = 0;
  let bMaxX = 0, bMaxY = 0, bMaxZ = 0;
  for (let i = 0; i < faces.length; i++) {
    const face = faces[i]!;
    const a = points.get(face[0]);
    const b = points.get(face[1]);
    const c = points.get(face[2]);
    if (
      a === undefined || b === undefined || c === undefined
      || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(a.z)
      || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.z)
      || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)
    ) {
      if (batch.length) batches.push(batch);
      batches.push([face]);
      batch = [];
      hasBounds = false;
      continue;
    }
    const fMinX = Math.min(a.x, b.x, c.x);
    const fMinY = Math.min(a.y, b.y, c.y);
    const fMinZ = Math.min(a.z, b.z, c.z);
    const fMaxX = Math.max(a.x, b.x, c.x);
    const fMaxY = Math.max(a.y, b.y, c.y);
    const fMaxZ = Math.max(a.z, b.z, c.z);
    const mMinX = hasBounds ? Math.min(bMinX, fMinX) : fMinX;
    const mMinY = hasBounds ? Math.min(bMinY, fMinY) : fMinY;
    const mMinZ = hasBounds ? Math.min(bMinZ, fMinZ) : fMinZ;
    const mMaxX = hasBounds ? Math.max(bMaxX, fMaxX) : fMaxX;
    const mMaxY = hasBounds ? Math.max(bMaxY, fMaxY) : fMaxY;
    const mMaxZ = hasBounds ? Math.max(bMaxZ, fMaxZ) : fMaxZ;
    if (batch.length > 0 && !(Math.max(mMaxX - mMinX, mMaxY - mMinY, mMaxZ - mMinZ) <= MAX_RENDER_FRAME_LOCAL_EXTENT_METRES)) {
      batches.push(batch);
      batch = [face];
      bMinX = fMinX; bMinY = fMinY; bMinZ = fMinZ;
      bMaxX = fMaxX; bMaxY = fMaxY; bMaxZ = fMaxZ;
      hasBounds = true;
    } else {
      batch.push(face);
      bMinX = mMinX; bMinY = mMinY; bMinZ = mMinZ;
      bMaxX = mMaxX; bMaxY = mMaxY; bMaxZ = mMaxZ;
      hasBounds = true;
    }
  }
  if (batch.length) batches.push(batch);
  return batches;
}
