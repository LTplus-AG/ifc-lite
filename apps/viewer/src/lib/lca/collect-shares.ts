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
import { sharedEffectivePhysicalEntityIds } from '@/lib/physical-objects';
import { readElementVolumes, type ReadElementVolumes } from './volumes-reader';

export interface LcaModelInput {
  modelId: string;
  store: IfcDataStore;
  view: MutablePropertyView | null;
}

function typeName(model: LcaModelInput, id: number): string | undefined {
  const { view, store } = model;
  return view?.getEntityTypeMutation(id)?.newType ?? view?.getNewEntity(id)?.type ?? (store.entities?.getTypeName(id) || undefined);
}

export function collectShares(
  models: Iterable<LcaModelInput>,
  toGlobalId: (modelId: string, expressId: number) => number,
  mutationVersion: number,
  read: ReadElementVolumes = readElementVolumes,
): MaterialQuantity[] {
  const out: MaterialQuantity[] = [];
  for (const model of models) {
    const ids = sharedEffectivePhysicalEntityIds(model.store, model.view, mutationVersion);
    const volumes = Array.from(ids, (id) => read(model.store, id, model.view));
    const shares = sharesFromVolumes(volumes, (id) => typeName(model, id), (id) => toGlobalId(model.modelId, id));
    for (const share of shares) out.push(share);
  }
  return out;
}
