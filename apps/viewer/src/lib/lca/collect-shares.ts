/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Material shares for every physical element of every loaded model, keyed by
 * federated global id, with live edits (retypes, creations) included.
 */

import { sharesFromVolumes, type MaterialQuantity } from '@ifc-lite/lca';
import type { MutablePropertyView } from '@ifc-lite/mutations';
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

/**
 * Every loaded model with its edits. A legacy single-model load keeps its
 * view under its own alias, so look it up the way the mutation slice stores it.
 */
type LcaSourceState = Pick<ViewerState, 'models' | 'ifcDataStore' | 'mutationViews'>;
let cached: { models: LcaSourceState['models']; ifcDataStore: LcaSourceState['ifcDataStore']; mutationViews: LcaSourceState['mutationViews']; inputs: LcaModelInput[] } | null = null;

export function lcaModelInputs(state: LcaSourceState): LcaModelInput[] {
  // The panel's selectors call this on every store update: recompute only when what it reads changed.
  if (cached?.models === state.models && cached.ifcDataStore === state.ifcDataStore && cached.mutationViews === state.mutationViews) return cached.inputs;
  const inputs = getAllModelEntries(state).flatMap(([modelId, model]): LcaModelInput[] => (model.ifcDataStore ? [{
    modelId,
    store: model.ifcDataStore,
    idOffset: model.idOffset,
    view: isLegacySourceRef(state, modelId) ? getLegacySourceMutationView(state) : state.mutationViews.get(modelId) ?? null,
  }] : []));
  cached = { models: state.models, ifcDataStore: state.ifcDataStore, mutationViews: state.mutationViews, inputs };
  return inputs;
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
    const volumes = Array.from(ids, (id) => read(model.store, id, model.view));
    const shares = sharesFromVolumes(volumes, (id) => effectiveListTypeName(model.store, model.view ?? undefined, id) || undefined, (id) => toGlobalIdFromModels(forward, model.modelId, id));
    for (const share of shares) out.push(share);
  }
  return out;
}
