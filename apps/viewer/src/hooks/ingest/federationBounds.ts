/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What both ways of aligning a model share: its placement record and the bounds it is measured with. */

import type { CoordinateInfo, ModelSpatialReference } from '@ifc-lite/geometry';
import type { FederatedModel } from '../../store/index.js';

export type FederatedGeometryResult = NonNullable<FederatedModel['geometryResult']>;

/** One format-neutral model placement record used by every federation path. */
export interface ModelSpatialPlacement {
  spatialReference: ModelSpatialReference;
  coordinateInfo?: CoordinateInfo;
}

export function emptyBounds() {
  return {
    min: { x: Infinity, y: Infinity, z: Infinity },
    max: { x: -Infinity, y: -Infinity, z: -Infinity },
  };
}

export function zeroBounds() {
  return {
    min: { x: 0, y: 0, z: 0 },
    max: { x: 0, y: 0, z: 0 },
  };
}

export function updateBounds(bounds: ReturnType<typeof emptyBounds>, x: number, y: number, z: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
  bounds.min.x = Math.min(bounds.min.x, x);
  bounds.min.y = Math.min(bounds.min.y, y);
  bounds.min.z = Math.min(bounds.min.z, z);
  bounds.max.x = Math.max(bounds.max.x, x);
  bounds.max.y = Math.max(bounds.max.y, y);
  bounds.max.z = Math.max(bounds.max.z, z);
  return true;
}
