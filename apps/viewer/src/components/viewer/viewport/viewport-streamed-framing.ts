/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { toast } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import type { UnboundedDataStore } from '@/lib/unbounded/unbounded-data-store';
import { resolveEntityRef, useViewerStore } from '@/store';
import { getUnboundedStreamingModel } from '@/store/unboundedStreaming';
import type { BoundingBox3D } from '../../../utils/viewportUtils.js';

/** A box that takes longer than this gets a notice that it is being looked for. */
const NOTICE_AFTER_MS = 1000;
/** About a frame: a move already running ends in one frame, and the pose it ends in is the one to compare with. */
const WATCH_EVERY_MS = 16;

type Point = { x: number; y: number; z: number };
export interface FramedCamera {
  getPosition(): Point;
  getTarget(): Point;
  getUp(): Point;
  getFOV(): number;
  getOrthoSize(): number;
  getProjectionMode(): string;
  isTweening(): boolean;
}

/** The pose alone. The aspect ratio is left out: opening a panel is not a move. */
const poseOf = (camera: FramedCamera): string => JSON.stringify([
  camera.getPosition(), camera.getTarget(), camera.getUp(), camera.getFOV(), camera.getOrthoSize(), camera.getProjectionMode(),
]);

/**
 * Tells whether the camera has moved since now. Reading the pose covers every
 * input (mouse, wheel, touch, keys, walk mode, toolbar) without a hook in each.
 * A move still running, such as Home just before, is waited for and does not count.
 */
function watchMoves(camera: FramedCamera): () => boolean {
  let start = camera.isTweening() ? null : poseOf(camera);
  return () => {
    if (start !== null) return camera.isTweening() || poseOf(camera) !== start;
    if (!camera.isTweening()) start = poseOf(camera);
    return false;
  };
}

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

type Frame = (box: BoundingBox3D) => boolean | Promise<boolean>;

/**
 * Framing elements of a streamed model (#14750). Its scene holds no meshes to
 * measure, so the box is read from the file on request, also for elements whose
 * tile is not loaded. A request ends without a word when a newer one, a move of
 * the camera, another selection or the end of the model or its 3D view overtakes it.
 */
export function createStreamedFraming(camera: FramedCamera, isViewOpen: () => boolean) {
  let pending: AbortController | null = null;

  const locate = async (
    { store, expressIds }: { store: UnboundedDataStore; expressIds: number[] },
    apply: Frame, isWanted: () => boolean, request: AbortController,
  ): Promise<boolean> => {
    if (!store.isIndexReady()) {
      toast.info(resolve('unboundedStreaming.frame.indexing'));
      return false;
    }
    const source = store.productBounds;
    if (!source) {
      toast.error(resolve('unboundedStreaming.frame.failed'));
      return false;
    }
    const { signal } = request;
    const moved = watchMoves(camera);
    const overtaken = () => {
      if (!signal.aborted && (!isViewOpen() || moved() || !isWanted() || store.productBounds !== source)) request.abort();
      return signal.aborted;
    };
    const watch = setInterval(overtaken, WATCH_EVERY_MS);
    const notice = setTimeout(() => {
      if (!overtaken()) toast.info(resolve('unboundedStreaming.frame.locating'));
    }, NOTICE_AFTER_MS);
    // Both end with the measuring: at once when the request does, and before the flight to the box.
    const stop = () => {
      clearInterval(watch);
      clearTimeout(notice);
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      const { box, unread } = await source(expressIds, signal).finally(stop);
      if (overtaken()) return false;
      if (!box) {
        if (unread) toast.error(resolve('unboundedStreaming.frame.failed'));
        else toast.info(resolve('unboundedStreaming.frame.noGeometry'));
        return false;
      }
      if (unread) toast.info(resolve('unboundedStreaming.frame.incomplete'));
      const [minX, minY, minZ] = box.min, [maxX, maxY, maxZ] = box.max;
      return await apply({ min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } });
    } catch (error) {
      if (overtaken()) return false;
      console.error('[Viewport] Could not find the bounds of streamed elements:', error);
      toast.error(resolve('unboundedStreaming.frame.failed'));
      return false;
    }
  };

  return {
    /** Null when `ids` are not part of a streamed model. Otherwise resolves to whether `apply` framed them. */
    frame(ids: readonly number[], apply: Frame, isWanted: () => boolean = () => true): Promise<boolean> | null {
      pending?.abort();
      pending = null;
      const target = streamedTarget(ids);
      if (!target) return null;
      pending = new AbortController();
      return locate(target, apply, isWanted, pending);
    },
  };
}
