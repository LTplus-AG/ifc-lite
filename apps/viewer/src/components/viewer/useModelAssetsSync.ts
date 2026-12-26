/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { usePointCloudSync, type UsePointCloudSyncParams } from './usePointCloudSync.js';
import { usePointCloudLifecycle } from './usePointCloudLifecycle.js';
import { useModelPlacementPersistence } from './useModelPlacementPersistence.js';
import { useModelPlacementSync } from './useModelPlacementSync.js';
import { subscribeModelRotationSync } from './useModelRotationSync.js';
import { useGaussianRendererBinding } from '@/hooks/ingest/gaussianAssets';

/** Upload assets, reconcile streamed ownership, then compose placement. The order
 * matters: a replacement upload must not wipe the placement applied beforehand. */
export function useModelAssetsSync(params: UsePointCloudSyncParams & {
  modelIdToIndex?: ReadonlyMap<string, number>;
  geometry: unknown;
}): void {
  // Before the placement sync: a rotation rewrites vertices, and the offsets the
  // placement sync hands the renderer sit on top of whatever those vertices are.
  useModelPlacementPersistence(subscribeModelRotationSync);
  usePointCloudSync(params);
  usePointCloudLifecycle(params);
  useGaussianRendererBinding(params.rendererRef, params.isInitialized); // #8566: no handle crosses renderers
  useModelPlacementSync(params.rendererRef, params.isInitialized, params.modelIdToIndex, params.geometry);
}
