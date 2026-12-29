/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
export function validateFootprintRequest(bounds: readonly number[], targetCrs: string): void {
  if (bounds.length !== 4 || bounds.some(value => !Number.isFinite(value)) || bounds[0] < -180 || bounds[0] > 180
    || bounds[2] < -180 || bounds[2] > 180 || bounds[1] < -90 || bounds[3] > 90 || bounds[1] > bounds[3]
    || Math.abs(bounds[2] - bounds[0]) >= 360 || ((bounds[2] - bounds[0]) % 360 + 360) % 360 > 0.25
    || bounds[3] - bounds[1] > 0.25 || !/^EPSG:[1-9]\d{0,8}$/.test(targetCrs)) {
    throw new Error('Prepared footprint preview requires bounded geographic site bounds and an explicit projected EPSG target');
  }
}
