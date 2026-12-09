/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CesiumDataSource } from '@/store/slices/cesiumSlice';

export const MIN_GROUND_OPACITY = 15;
export const DEFAULT_GROUND_OPACITY = 35;
export const MAX_GROUND_OPACITY = 85;

export function supportsGroundXray(source: CesiumDataSource): boolean {
  return source === 'osm-map' || source === 'custom';
}
