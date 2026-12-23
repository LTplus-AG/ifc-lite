/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { toast } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import type { UnboundedDataStore } from '@/lib/unbounded/unbounded-data-store';
import { resolveEntityRef, useViewerStore } from '@/store';
import { getUnboundedStreamingModel } from '@/store/unboundedStreaming';
import type { BoundingBox3D } from '../../../utils/viewportUtils.js';

/** The streamed model's store and the Express IDs among `ids` that belong to it. */
function streamedTarget(ids: readonly number[]): { store: UnboundedDataStore; expressIds: number[] } | null {
  const model = getUnboundedStreamingModel(useViewerStore.getState().models);
  const store = model?.ifcDataStore;
  // Checked by property: importing the class would pull the streaming code into the start of the app.
  if (!model || !store || !('isUnboundedStore' in store)) return null;
  const expressIds: number[] = [];
  for (const id of ids) {
    const ref = resolveEntityRef(id);
    if (ref?.modelId === model.id) expressIds.push(ref.expressId);
  }
  return expressIds.length > 0 ? { store: store as UnboundedDataStore, expressIds } : null;
}

/**
 * Framing elements of a streamed model (#14750). Its scene holds no meshes to
 * measure, so the box is read from the file on request, also for elements whose
 * tile is not loaded. The newest request wins, and `cancel` drops a pending one.
 */
export function createStreamedFraming() {
  let pending: AbortController | null = null;
  const cancel = () => { pending?.abort(); pending = null; };

  const locate = async (
    { store, expressIds }: { store: UnboundedDataStore; expressIds: number[] },
    apply: (box: BoundingBox3D) => boolean | Promise<boolean>,
    signal: AbortSignal,
  ): Promise<boolean> => {
    if (!store.isIndexReady()) {
      toast.info(resolve('unboundedStreaming.frame.indexing'));
      return false;
    }
    try {
      if (!store.productBounds) throw new Error('The streamed model has no tile layer');
      const box = await store.productBounds(expressIds, signal);
      if (signal.aborted) return false;
      if (!box) {
        toast.info(resolve('unboundedStreaming.frame.noGeometry'));
        return false;
      }
      const [minX, minY, minZ] = box.min, [maxX, maxY, maxZ] = box.max;
      return await apply({ min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } });
    } catch (error) {
      if (signal.aborted) return false;
      console.error('[Viewport] Could not find the bounds of streamed elements:', error);
      toast.error(resolve('unboundedStreaming.frame.failed'));
      return false;
    }
  };

  return {
    cancel,
    /** Null when `ids` are not part of a streamed model. Otherwise resolves to whether `apply` framed them. */
    frame(ids: readonly number[], apply: (box: BoundingBox3D) => boolean | Promise<boolean>): Promise<boolean> | null {
      cancel();
      const target = streamedTarget(ids);
      if (!target) return null;
      pending = new AbortController();
      return locate(target, apply, pending.signal);
    },
  };
}
