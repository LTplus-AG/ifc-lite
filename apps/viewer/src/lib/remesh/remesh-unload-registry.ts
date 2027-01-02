/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tiny zero-dependency unload-watch registry for the lazy re-mesh worker.
 *
 * `useMeshEditDrain` (mounted inside `Viewport.tsx`) subscribes to model unloads
 * so an active re-mesh worker does not retain closed-model WASM memory. Keeping
 * the disposer slot separate from `remesh-service.ts` prevents `Viewport.tsx`
 * from statically pulling `@ifc-lite/export`'s `serializeEntitySubgraph` and
 * `schema-tables` on cold first-model open before any edit has ever run.
 */

import type { StoreApi } from 'zustand';
import type { ViewerState } from '@/store';

let disposer: (() => void) | null = null;

/** Called by `remesh-service.ts` on load to bind its worker disposer. */
export function registerRemeshDisposer(fn: () => void): void {
  disposer = fn;
}

/**
 * Terminate the re-mesh worker (if it has ever been loaded) whenever a model
 * is unloaded or reloaded. Returns the unsubscribe function.
 */
export function watchModelUnloads(subscribe: StoreApi<ViewerState>['subscribe']): () => void {
  return subscribe((state, previous) => {
    if (state.models === previous.models || !disposer) return;
    for (const [id, model] of previous.models) {
      if (model.ifcDataStore && state.models.get(id)?.ifcDataStore !== model.ifcDataStore) {
        disposer();
        return;
      }
    }
  });
}
