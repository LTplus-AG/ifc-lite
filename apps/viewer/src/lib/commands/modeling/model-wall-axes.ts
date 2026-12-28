/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import { storeyWallAxes } from '@/lib/snap/sources/semantic-walls';
import type { WallAxis } from '@/lib/snap/sources/semantic';

const EMPTY: ReadonlyMap<number, WallAxis> = new Map();
let cache: {
  modelId: string; storeyId: number; version: number;
  store: WeakRef<object>; view: WeakRef<object> | null;
  axes: ReadonlyMap<number, WallAxis>;
} | null = null;

/** Share one canonical read between semantic targets and body-target resolution.
 * Weak identities avoid keeping a closed model's source buffer alive. */
export function modelWallAxes(modelId: string, storeyId: number): ReadonlyMap<number, WallAxis> {
  const s = useViewerStore.getState();
  const store = s.models.get(modelId)?.ifcDataStore;
  if (!store) return EMPTY;
  const view = s.mutationViews.get(modelId);
  const sameView = view ? cache?.view?.deref() === view : cache?.view === null;
  if (!cache || cache.modelId !== modelId || cache.storeyId !== storeyId
    || cache.version !== s.mutationVersion || cache.store.deref() !== store || !sameView) {
    cache = {
      modelId, storeyId, version: s.mutationVersion,
      store: new WeakRef(store), view: view ? new WeakRef(view) : null,
      axes: new Map(storeyWallAxes(store, view, storeyId).map((axis) => [axis.expressId, axis])),
    };
  }
  return cache.axes;
}
