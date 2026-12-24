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
import { toGlobalIdFromModels } from '@/store/globalId';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { INSTANCE_ALIGNMENT_TOLERANCE_M, type ModelInstanceAlignment } from './instance-alignment';

const MAX_ATTEMPTS = 3;
/** Alignments whose oversized parts were already asked for. */
const requested = new WeakSet<ModelInstanceAlignment>();

/** Ask once per alignment, and only when no shard could still bring the old occurrences back. */
export function remeshOversizedInstances(modelId: string): void {
  const alignment = useViewerStore.getState().models.get(modelId)?.instanceAlignment;
  if (!alignment?.oversized.size || requested.has(alignment) || hasPendingInstancedShards(modelId)) return;
  requested.add(alignment);
  void remesh(modelId, alignment).catch((error) => console.warn('[ifc-lite] Re-meshing oversized repeated parts failed:', error));
}

async function remesh(modelId: string, alignment: ModelInstanceAlignment): Promise<void> {
  const { requestRemesh } = await import('@/lib/remesh/remesh-service');
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const state = useViewerStore.getState(), scene = getGlobalRenderer()?.getScene();
    if (state.models.get(modelId)?.instanceAlignment !== alignment) return; // the next alignment asks for its own
    const view = state.mutationViews.get(modelId);
    const ids = [...alignment.oversized].filter((id) => !view?.isDeleted(id)
      && scene?.isInstancedEntity(toGlobalIdFromModels(state.models, modelId, id)) !== false);
    if (ids.length === 0) return;
    const { status } = await requestRemesh(useViewerStore.getState, modelId, ids, 'gpu-fallback');
    if (status === 'applied') return;
    // One of them was edited or deleted meanwhile, which refuses them all: ask again for the others.
    if (status === 'stale' && attempt < MAX_ATTEMPTS - 1) continue;
    console.warn(`[ifc-lite] ${ids.length} repeated part(s) of ${modelId} are too large for one transform `
      + `and could not be re-meshed (${status}); they may be more than ${INSTANCE_ALIGNMENT_TOLERANCE_M * 1000} mm off.`);
  }
}
