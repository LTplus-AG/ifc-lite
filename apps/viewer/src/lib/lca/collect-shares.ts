/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Material shares for every physical element of every loaded model, keyed by
 * federated global id, with live edits (retypes, creations) included.
 */

import { sharesFromVolumes, type MaterialQuantity } from '@ifc-lite/lca';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { effectiveListTypeName } from '@/lib/lists/effective-provider-entities';
import { sharedEffectivePhysicalEntityIds } from '@/lib/physical-objects';
import { getAllModelEntries, getLegacySourceMutationView, isLegacySourceRef } from '@/sdk/adapters/model-compat';
import { toGlobalIdFromModels } from '@/store/globalId';
import type { ViewerState } from '@/store';
import { readElementVolumes, type ReadElementVolumes } from './volumes-reader';

export interface LcaModelInput {
  modelId: string;
  store: IfcDataStore;
  idOffset: number;
  view: MutablePropertyView | null;
}

type LcaSourceState = Pick<ViewerState, 'models' | 'ifcDataStore' | 'mutationViews'>;
// Weakly keyed on all three fields, so a removed or replaced model is not kept alive by the cache.
const NO_STORE = {};
const cache = new WeakMap<LcaSourceState['models'], WeakMap<LcaSourceState['mutationViews'], WeakMap<object, LcaModelInput[]>>>();

/**
 * Every loaded model with its edits. A legacy single-model load keeps its
 * view under its own alias, so look it up the way the mutation slice stores it.
 */
export function lcaModelInputs(state: LcaSourceState): LcaModelInput[] {
  // The panel's selectors call this on every store update: recompute only when what it reads changed.
  let byViews = cache.get(state.models);
  if (!byViews) cache.set(state.models, (byViews = new WeakMap()));
  let byStore = byViews.get(state.mutationViews);
  if (!byStore) byViews.set(state.mutationViews, (byStore = new WeakMap()));
  const storeKey = state.ifcDataStore ?? NO_STORE;
  const hit = byStore.get(storeKey);
  if (hit) return hit;
  const inputs = getAllModelEntries(state).flatMap(([modelId, model]): LcaModelInput[] => (model.ifcDataStore ? [{
    modelId,
    store: model.ifcDataStore,
    idOffset: model.idOffset,
    view: isLegacySourceRef(state, modelId) ? getLegacySourceMutationView(state) : state.mutationViews.get(modelId) ?? null,
  }] : []));
  byStore.set(storeKey, inputs);
  return inputs;
}

/** The parser's own condition for caching a view's relationship overlay (`selectionRelationshipCacheKey`). */
function cachesRelationships(store: IfcDataStore): boolean {
  return Boolean(store.source?.length) && !store.relationshipsPending
    && Boolean(store.relationships?.forward?.edgeRelIds) && typeof store.relationships?.inverse?.getEdges === 'function';
}

export function collectShares(
  models: readonly LcaModelInput[],
  mutationVersion: number,
  read: ReadElementVolumes = readElementVolumes,
): MaterialQuantity[] {
  const forward = new Map(models.map((m) => [m.modelId, m]));
  const out: MaterialQuantity[] = [];
  for (const model of models) {
    const ids = sharedEffectivePhysicalEntityIds(model.store, model.view, mutationVersion);
    // The parser caches shared relationships per view and never for a null one, so
    // an unedited model would decode a shared material or type once per element.
    // One empty view for the pass keeps the read linear where the parser can
    // cache; elsewhere null keeps its source-only path.
    const readView = model.view ?? (cachesRelationships(model.store) ? new MutablePropertyView(null, model.modelId) : null);
    const volumes = Array.from(ids, (id) => read(model.store, id, readView));
    const shares = sharesFromVolumes(volumes, (id) => effectiveListTypeName(model.store, model.view ?? undefined, id) || undefined, (id) => toGlobalIdFromModels(forward, model.modelId, id));
    for (const share of shares) out.push(share);
  }
  return out;
}
