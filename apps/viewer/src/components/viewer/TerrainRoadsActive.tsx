/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useTerrainRoads } from '@/hooks/useTerrainRoads';
import type { ViewportModelOverlaysActiveProps } from './ViewportModelOverlaysActive';

/** The site plan's roads on the terrain. A chunk of its own, so that opening a model without a site plan does not load the projection code. */
export function TerrainRoadsActive({ rendererRef, isInitialized, gpuRecoveryEpoch, hiddenEntities, isolatedEntities }:
  Pick<ViewportModelOverlaysActiveProps, 'rendererRef' | 'isInitialized' | 'gpuRecoveryEpoch' | 'hiddenEntities' | 'isolatedEntities'>): null {
  useTerrainRoads(rendererRef, isInitialized, gpuRecoveryEpoch, hiddenEntities, isolatedEntities);
  return null;
}
