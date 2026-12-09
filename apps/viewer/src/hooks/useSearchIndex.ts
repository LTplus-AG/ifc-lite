/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** One viewer-shell owner builds per-model search indexes (#3993).
 * Search interfaces consume the records and use Tier-0 while a build is pending.
 * Partial/final metadata wrappers retain their model's in-flight or ready index.
 */

import { useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { LazyByTypeMap } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { buildTier1Index } from '@/lib/search/tier1-index';
import { modelLoadTrace, tracePhaseOnce } from '@/lib/perf/activeLoadTrace';
import { runAfterModelSettled } from '@/lib/perf/afterLoad';

/**
 * What a tier-1 index is built from: the store's entity table (with its strings). A wrapper of the same
 * data (partial/final hydration, `{ ...store }`) shares it and keeps its index; a replaced store under
 * the same model id brings its own and is indexed again.
 */
function indexSourceOf(store: object): object {
  return (store as { entities?: object }).entities ?? store;
}

/** An out-of-core store (lazy type index) builds Tier-1 search when search opens: an eager build would materialise every type bucket. Tier-0 answers immediately. */
function defersTier1(store: { entityIndex?: { byType?: unknown } }): boolean {
  // @raw-entity-enumeration-ok reads only the index's kind (lazy out-of-core or eager), never its members
  return store.entityIndex?.byType instanceof LazyByTypeMap;
}

export function useSearchIndex(): void {
  const {
    models,
    searchIndexes,
    searchActive,
    setSearchIndexRecord,
    removeSearchIndexRecord,
    searchFilterSchema,
    removeFilterSchema,
  } = useViewerStore(
    useShallow((s) => ({
      models: s.models,
      searchIndexes: s.searchIndexes,
      searchActive: s.searchOpen || s.searchModalOpen || s.searchQuery.length > 0,
      setSearchIndexRecord: s.setSearchIndexRecord,
      removeSearchIndexRecord: s.removeSearchIndexRecord,
      searchFilterSchema: s.searchFilterSchema,
      removeFilterSchema: s.removeFilterSchema,
    })),
  );

  // One AbortController per in-flight build. Lets us cancel cleanly when a
  // model is removed mid-build or when the component unmounts.
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  // What each claim indexes (indexSourceOf): a store replaced under the same id replaces its claim.
  const claimStoresRef = useRef<WeakMap<AbortController, object>>(new WeakMap());

  useEffect(() => {
    const controllers = controllersRef.current;

    // Drop records / abort builds for models that no longer exist. A session reset can clear the
    // records first, so the claims are swept too: an unrecorded build must not outlive its model.
    for (const modelId of new Set([...searchIndexes.keys(), ...controllers.keys()])) {
      if (!models.has(modelId)) {
        controllers.get(modelId)?.abort();
        controllers.delete(modelId);
        removeSearchIndexRecord(modelId);
      }
    }

    // Drop the filter-schema cache for departed models too. Stale entries
    // would surface in the chip dropdowns the next time a model with the
    // same id loaded (e.g. user reopens a different file as model_0).
    for (const modelId of Array.from(searchFilterSchema.keys())) {
      if (!models.has(modelId)) removeFilterSchema(modelId);
    }

    // Kick off builds for models that are loaded but not yet indexed.
    for (const [modelId, model] of models) {
      if (!model.ifcDataStore) continue;
      const claimed = controllers.get(modelId);
      const record = useViewerStore.getState().searchIndexes.get(modelId);
      const builtFrom = claimed ? claimStoresRef.current.get(claimed) : record?.source;
      const current = indexSourceOf(model.ifcDataStore);
      if (builtFrom !== undefined && builtFrom !== current) {
        // The store was replaced under this id: while its build waited or ran (stop it: it can no longer
        // publish), or after its index was built (that index answers for the old store). Build the current one.
        if (claimed) { controllers.delete(modelId); claimed.abort(); }
        setSearchIndexRecord(modelId, { status: 'pending', progress: 0 });
      } else if (claimed) continue;
      const existing = useViewerStore.getState().searchIndexes.get(modelId);
      if (existing && existing.status !== 'pending') continue;
      if (!searchActive && defersTier1(model.ifcDataStore)) continue;

      const controller = new AbortController();
      controllers.set(modelId, controller);
      claimStoresRef.current.set(controller, current);

      setSearchIndexRecord(modelId, { status: 'building', progress: 0, source: current });

      // Fire-and-forget — the build is cancellable via the controller, and
      // the completion handlers update the store without needing a ref.
      // The first build after a load is its `search.tier1` span (#6979).
      // It is this model's 'search-index' after-load job (afterLoadIdle.ts):
      // it starts once the model has settled and the page is idle, after the
      // model's snapshot write, overlay parse and compaction. Tier-0 answers
      // meanwhile. It does not hold later jobs back (it yields per chunk).
      const store = model.ifcDataStore;
      const build = () => void tracePhaseOnce(modelLoadTrace(modelId), 'search.tier1').span('search.tier1', () => buildTier1Index(modelId, store, {
        signal: controller.signal,
        onProgress: (done, total) => {
          if (controller.signal.aborted) return;
          const progress = total > 0 ? done / total : 1;
          setSearchIndexRecord(modelId, { status: 'building', progress, source: current });
        },
      }))
        .then((index) => {
          if (controller.signal.aborted || controllers.get(modelId) !== controller) return;
          controllers.delete(modelId);
          setSearchIndexRecord(modelId, { status: 'ready', index, progress: 1, source: current });
        })
        .catch((err: unknown) => {
          if (controllers.get(modelId) !== controller) return;
          controllers.delete(modelId);
          if (err instanceof DOMException && err.name === 'AbortError') return;
          const message = err instanceof Error ? err.message : String(err);
          // Don't set a 'ready' record — Tier-0 fallback stays live.
          console.warn(`[useSearchIndex] build failed for ${modelId}:`, message);
          setSearchIndexRecord(modelId, { status: 'error', error: message, source: current });
        });
      // Dropped before it starts (the store was replaced): release the claim so the model is indexed again.
      const release = () => {
        if (controllers.get(modelId) !== controller) return;
        controllers.delete(modelId);
        controller.abort();
        if (useViewerStore.getState().models.has(modelId)) setSearchIndexRecord(modelId, { status: 'pending', progress: 0 });
      };
      controller.signal.addEventListener('abort', runAfterModelSettled({ job: 'search-index', modelId, store }, build, release), { once: true });
    }

  }, [models, searchIndexes, searchActive, setSearchIndexRecord, removeSearchIndexRecord, searchFilterSchema, removeFilterSchema]);

  // Cleanup must release claims, including StrictMode's setup/cleanup/setup.
  // Old promise handlers cannot delete a replacement controller or its result.
  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      const active = [...controllers];
      controllers.clear();
      for (const [modelId, controller] of active) {
        controller.abort();
        const state = useViewerStore.getState();
        if (state.models.has(modelId) && state.searchIndexes.get(modelId)?.status === 'building') {
          state.setSearchIndexRecord(modelId, { status: 'pending', progress: 0 });
        }
      }
    };
  }, []);
}
