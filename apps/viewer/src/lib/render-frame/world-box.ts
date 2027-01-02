/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityWorldAabb, GeometryResult } from '@ifc-lite/geometry';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';

/**
 * An absolute Y-up box (`instancedGeometryAabbs`, `geometryAabb`) in the frame of the model's mesh positions.
 * A caller that adds the model's offset to a box afterwards must start from this one, or the offset counts twice.
 */
export function worldBoxToRenderFrame(box: EntityWorldAabb, geometry: Partial<Pick<GeometryResult, 'coordinateInfo'>> | null | undefined): EntityWorldAabb {
  const { x, y, z } = totalYupOffset(geometry?.coordinateInfo);
  return { min: [box.min[0] - x, box.min[1] - y, box.min[2] - z], max: [box.max[0] - x, box.max[1] - y, box.max[2] - z] };
}
