/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { AABB, SpatialFrustum, SpatialBackendMethods } from '@ifc-lite/sdk';
import type { StoreApi } from './types.js';
import { getModelForRef } from './model-compat.js';

/** The model's index; undefined when it has none yet. */
function indexOf(store: StoreApi, modelId: string) {
  return getModelForRef(store.getState(), modelId)?.ifcDataStore?.spatialIndex;
}

export function createSpatialAdapter(store: StoreApi): SpatialBackendMethods {
  return {
    queryBounds(modelId: string, bounds: AABB) {
      const index = indexOf(store, modelId);
      if (!index) return [];
      const expressIds = index.queryAABB(bounds);
      return expressIds.map(expressId => ({ modelId, expressId }));
    },
    raycast(modelId: string, origin: [number, number, number], direction: [number, number, number]) {
      const index = indexOf(store, modelId);
      if (!index) return [];
      const expressIds = index.raycast(origin, direction);
      return expressIds.map(expressId => ({ modelId, expressId }));
    },
    queryFrustum(modelId: string, frustum: SpatialFrustum) {
      const index = indexOf(store, modelId) as {
        queryFrustum?: (frustum: SpatialFrustum) => number[];
      } | undefined;
      if (!index?.queryFrustum) return [];
      const expressIds = index.queryFrustum(frustum);
      return expressIds.map((expressId: number) => ({ modelId, expressId }));
    },
  };
}
