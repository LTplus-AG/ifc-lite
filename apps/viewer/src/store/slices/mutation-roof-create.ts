/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Roof creation publishes its body and footprint before committing (#9356 review). */
import { failedEdit, refusalFrom, type FailedEdit } from '@/lib/refusal';
import { addOrdinaryElementInStore, resolveSpatialAnchor, type RoofInStoreParams } from '@ifc-lite/create';
import { modelUnavailable, mutationRefusal } from '../mutation-permission.js';
import { modelEditTarget, recordResolvedModellingCommit, type ModellingStore } from './mutation-modelling-records.js';
import { mirrorNewRoofDefinition } from './mutation-roof.js';
import { ensureStoreyPlacement } from './storeyPlacement.js';

export function createRoofIn(store: ModellingStore, modelId: string, storeyExpressId: number,
  params: RoofInStoreParams): { expressId: number } | FailedEdit {
  const refusal = mutationRefusal(store.getState(), modelId);
  if (refusal) return failedEdit(refusal);
  const target = modelEditTarget(store.getState(), modelId);
  if (!target) return failedEdit(modelUnavailable(modelId));
  const element = { kind: 'roof' as const, params };
  let entityId: number;
  try {
    entityId = recordResolvedModellingCommit(store, target, draft =>
      addOrdinaryElementInStore(draft, editor => {
        ensureStoreyPlacement(target.dataStore, editor, storeyExpressId, store.getState().models.get(modelId));
        return resolveSpatialAnchor(target.dataStore, storeyExpressId, editor.getMutationView());
      }, element), undefined, true,
    (id, view) => mirrorNewRoofDefinition(store, modelId, id, view));
  } catch (error) {
    return failedEdit(refusalFrom(error));
  }
  store.getState().recordAuthoredElement(modelId, storeyExpressId, entityId, element, { historyRecorded: true });
  return { expressId: entityId };
}
