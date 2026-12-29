/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { federationRegistry } from '@ifc-lite/renderer/core';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { StoreApi } from 'zustand';
import type { ViewerState } from './index.js';
import type { FederatedModel } from './types.js';
import { discardOverlappingRetainedEdits, modelExpressIdFloor } from '@/utils/mutation-view-bookkeeping';
import { sourceWatermark } from '@/utils/source-watermark';
import { resolve } from '@/i18n/registry';
import { getToasts, toast } from '@/components/ui/toast-store';

let deferred = 0;
const refreshers = new Set<() => void>();

/** Hydration publishes ownership and its model record in one store commit. */
export function withDeferredOverlayCapacity<T>(action: () => T): T {
  deferred++;
  try { return action(); }
  finally {
    if (--deferred === 0) for (const refresh of refreshers) refresh();
  }
}

/** Evaluate the source watermark at ingestion/binding, outside permission selectors. */
export function minNextOverlayExpressId(modelId: string, source: IfcDataStore | null): number {
  return modelExpressIdFloor(modelId, source)();
}

/** Capacity uses only the registry's range fields and the allocator's next ID. */
export function overlayCapacity(modelId: string, nextId: number): boolean {
  return !federationRegistry.hasModel(modelId) || federationRegistry.hasOverlayCapacity(modelId, nextId);
}

const outOfIds = (): string => resolve('mutationPermission.idSpaceExhausted');
/** For whoever started the edit without catching its error: most tools and dialogs show the text of it themselves. */
const sayOutOfIds = (): void => queueMicrotask(() => {
  if (!getToasts().some(({ message }) => message === outOfIds())) toast.error(outOfIds());
});

/** Whether a number is this model's own, given out already or still to come, and not one of the next model's. */
export function ownsExpressId(modelId: string, id: number): boolean {
  const published = federationRegistry.getGlobalIdRange(modelId), offset = federationRegistry.getOffset(modelId) ?? 0;
  return !published || offset + id <= published.end || federationRegistry.hasOverlayCapacity(modelId, id);
}

/** Also used before source updates commit, so subscribers never see stale capacity. */
export function refreshModelOverlayCapacity(model: FederatedModel, view?: MutablePropertyView): FederatedModel {
  const nextId = Math.max(view?.peekNextExpressId() ?? 1, minNextOverlayExpressId(model.id, model.ifcDataStore));
  const hasOverlayCapacity = overlayCapacity(model.id, nextId);
  // Unset counts as capacity, so an unchanged answer keeps the model's identity.
  if ((model.hasOverlayCapacity !== false) === hasOverlayCapacity) return model;
  return { ...model, hasOverlayCapacity };
}

/** Keep selectors on reactive model data, including lazy and direct overlay clients. */
export function registerOverlayCapacity(store: Pick<StoreApi<ViewerState>, 'getState' | 'setState' | 'subscribe'>): () => void {
  let refreshing = false;
  const dirty = new Set<string>();
  const bound = new Map<string, { view: MutablePropertyView; source: IfcDataStore | null; maxExpressId: number; floor: () => number }>();
  const refresh = () => {
    if (deferred || refreshing) return;
    refreshing = true;
    try {
      let iteration = 0;
      while (dirty.size && iteration++ < 16) {
        const ids = [...dirty];
        dirty.clear();
        for (const modelId of ids) {
          const state = store.getState();
          const model = state.models.get(modelId);
          const view = state.mutationViews.get(modelId);
          const binding = bound.get(modelId);
          if (binding && (view !== binding.view || !model)) {
            binding.view.configureExpressIdAllocator(() => 1);
            bound.delete(modelId);
          }
          if (!model) continue;
          if (view && (view !== binding?.view || model.ifcDataStore !== binding.source || model.maxExpressId !== binding.maxExpressId)) {
            // Only a new view, source or source max can create an overlap; allocator ticks skip this scan.
            const watermark = sourceWatermark(model.ifcDataStore);
            discardOverlappingRetainedEdits(state, modelId, Math.max(model.maxExpressId, watermark));
            // A discarded view re-marks this model through the store subscription.
            if (store.getState().mutationViews.get(modelId) !== view) continue;
            bound.set(modelId, { view, source: model.ifcDataStore, maxExpressId: model.maxExpressId,
              floor: modelExpressIdFloor(modelId, model.ifcDataStore, watermark) });
          }
          if (view) view.configureExpressIdAllocator(bound.get(modelId)!.floor, () => mark(modelId), {
            mayGive: (id) => ownsExpressId(modelId, id),
            message: outOfIds,
            onDraftRefused: sayOutOfIds,
          });
          const updated = refreshModelOverlayCapacity(model, view);
          if (updated !== model) {
            const models = new Map(store.getState().models);
            models.set(modelId, updated);
            store.setState({ models });
          }
        }
      }
      if (dirty.size) console.error('[Overlay capacity] Refresh did not stabilize after 16 iterations', [...dirty]);
    } finally { refreshing = false; }
  };
  const mark = (modelId?: string) => {
    if (modelId !== undefined) dirty.add(modelId);
    else {
      for (const id of store.getState().models.keys()) dirty.add(id);
      for (const id of bound.keys()) dirty.add(id);
    }
    refresh();
  };
  refreshers.add(refresh);
  const stopRegistry = federationRegistry.subscribe(mark);
  const stopStore = store.subscribe((state, previous) => {
    if (state.models === previous.models && state.mutationViews === previous.mutationViews) return;
    for (const [id, model] of state.models) {
      if (model !== previous.models.get(id) || state.mutationViews.get(id) !== previous.mutationViews.get(id)) dirty.add(id);
    }
    for (const id of bound.keys()) if (!state.models.has(id)) dirty.add(id);
    refresh();
  });
  mark();
  return () => { refreshers.delete(refresh); stopRegistry(); stopStore(); };
}
