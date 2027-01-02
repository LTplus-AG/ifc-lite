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
import { editsCanReachMaterials } from '@/lib/material-edits';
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

/**
 * Parts of a store that can be replaced in place, including the class overrides
 * and the inputs of the parser's own relationship cache.
 */
function shareInputs(store: IfcDataStore): readonly unknown[] {
  return [
    store.entities, store.entities.typeRevision, store.source, store.entityIndex, store.deferredEntityIndex,
    store.relationships, store.selectionRelationshipIndex, store.onDemandQuantityMap, store.onDemandMaterialMap,
  ];
}

/** Snapshot the parts that can change while the panel yields, including in-place edits. */
export function lcaShareKey(state: LcaSourceState & Pick<ViewerState, 'mutationVersion'>): unknown[] {
  const key: unknown[] = [state.mutationVersion];
  for (const { modelId, store, idOffset, view } of lcaModelInputs(state)) {
    key.push(modelId, store, idOffset, view, view?.getMutationRevision(), store.relationshipsPending, ...shareInputs(store));
  }
  return key;
}

/** The shares of each model as its file has them, without edits (#15259). Weakly keyed, so they go with the store. */
const fileShares = new WeakMap<IfcDataStore, { inputs: readonly unknown[]; shares: readonly MaterialQuantity[] }>();

/**
 * Whether checking and reading the edited elements costs less than reading them all.
 * After a bulk edit it does not, least of all when the file has to be read as well.
 */
function fewEdited(edited: number, all: number, fileKept: boolean): boolean {
  return edited <= Math.max(10, all / (fileKept ? 4 : 20));
}

export function collectShares(
  models: readonly LcaModelInput[],
  mutationVersion: number,
  read: ReadElementVolumes = readElementVolumes,
): MaterialQuantity[] {
  const pass = collectShareSlices(models, mutationVersion, read, Infinity);
  let result = pass.next();
  while (!result.done) result = pass.next();
  return result.value;
}

/** One pass for both the synchronous callers and the panel's interruptible first assessment. */
export function* collectShareSlices(
  models: readonly LcaModelInput[],
  mutationVersion: number,
  read: ReadElementVolumes,
  budgetMs = 12,
): Generator<void, MaterialQuantity[]> {
  let start = performance.now();
  const forward = new Map(models.map((m) => [m.modelId, m]));
  const out: MaterialQuantity[] = [];
  for (const { modelId, store, view } of models) {
    const settled = cachesRelationships(store);
    const sharesOf = function* (ids: Iterable<number>, from: MutablePropertyView | null): Generator<void, MaterialQuantity[]> {
      // The parser caches shared relationships per view and never for a null one, so
      // an unedited model would decode a shared material or type once per element.
      // One empty view for the pass keeps the read linear where the parser can
      // cache; elsewhere null keeps its source-only path.
      const readView = from ?? (settled ? new MutablePropertyView(null, modelId) : null);
      const volumes: ReturnType<ReadElementVolumes>[] = [];
      for (const id of ids) {
        volumes.push(read(store, id, readView));
        if (budgetMs !== Infinity && performance.now() - start >= budgetMs) {
          yield;
          start = performance.now();
        }
      }
      return sharesFromVolumes(volumes, (id) => effectiveListTypeName(store, from ?? undefined, id) || undefined, (id) => toGlobalIdFromModels(forward, modelId, id));
    };
    const inputs = [read, toGlobalIdFromModels(forward, modelId, 0), ...shareInputs(store)];
    let file = fileShares.get(store);
    if (file && !(settled && file.inputs.every((input, i) => input === inputs[i]))) {
      fileShares.delete(store);
      file = undefined;
    }
    const ids = sharedEffectivePhysicalEntityIds(store, view, mutationVersion);
    const editedIds = view?.getEditedEntityIds() ?? new Set<number>();
    if (!settled || (view && (!fewEdited(editedIds.size, ids.size, Boolean(file)) || editsCanReachMaterials(store, view)))) {
      for (const share of yield* sharesOf(ids, view)) out.push(share);
      continue;
    }
    if (!file) {
      file = { inputs, shares: yield* sharesOf(sharedEffectivePhysicalEntityIds(store, null, mutationVersion), null) };
      fileShares.set(store, file);
    }
    // The edits left reach no other element, but an edited one is read again: the
    // check compares quantities as shown, where a missing volume and one set to
    // zero look the same.
    const edited = new Map<number, MaterialQuantity[]>();
    for (const share of yield* sharesOf(editedIds, view)) {
      const own = edited.get(share.elementId);
      if (own) own.push(share);
      else edited.set(share.elementId, [share]);
    }
    for (const share of file.shares) {
      const own = edited.get(share.elementId);
      if (!own) out.push(share);
      // All of the element's shares take the place of its first one.
      else for (const current of own.splice(0)) out.push(current);
    }
  }
  return out;
}
