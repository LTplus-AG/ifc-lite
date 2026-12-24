/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Repeated parts too large for one transform after a reprojection (#14862).
 *
 * The error of an affine image grows with the square of the part's size, so a
 * very large part can leave the tolerance. Its element is re-meshed and drawn
 * as an ordinary mesh, whose vertices are reprojected one by one. Until that
 * mesh arrives the element stays visible with its one transform.
 */

import { useViewerStore } from '@/store';
import { hasPendingInstancedShards } from '@/store/instancedShardQueue';
import { INSTANCE_ALIGNMENT_TOLERANCE_M, type ModelInstanceAlignment } from './instance-alignment';

/** Alignments whose oversized parts were already asked for. */
const requested = new WeakSet<ModelInstanceAlignment>();

/** Ask once per alignment, and only when no shard could still bring the old occurrences back. */
export function remeshOversizedInstances(modelId: string): void {
  const alignment = useViewerStore.getState().models.get(modelId)?.instanceAlignment;
  if (!alignment?.oversized.size || requested.has(alignment) || hasPendingInstancedShards(modelId)) return;
  requested.add(alignment);
  void import('@/lib/remesh/remesh-service')
    .then(({ requestRemesh }) => requestRemesh(useViewerStore.getState, modelId, alignment.oversized, 'gpu-fallback'))
    .then((outcome) => {
      if (outcome.status === 'applied' || outcome.status === 'stale') return;
      console.warn(`[ifc-lite] ${alignment.oversized.size} repeated part(s) of ${modelId} are too large for one transform `
        + `and could not be re-meshed (${outcome.status}); they may be more than ${INSTANCE_ALIGNMENT_TOLERANCE_M * 1000} mm off.`);
    }, (error) => console.warn('[ifc-lite] Re-meshing oversized repeated parts failed:', error));
}
