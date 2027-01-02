/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Refusal } from '@/lib/refusal';
import { elementUnitRefusal } from '@/lib/element-unit-guard.js';
import { opfsPlacementRefusal } from '@/lib/model-placement/opfs-edit-admission';
import type { ViewerState } from '../index.js';
import { mutationRefusal } from '../mutation-permission.js';

/**
 * Why an element cannot be moved or turned, or null. Asked before the placement
 * is read: without a STEP placement chain a move goes to the shared room, and an
 * element whose length unit is not the model's has none on purpose (#14634).
 */
export function placementEditRefusal(state: ViewerState, modelId: string, expressId: number): Refusal | null {
  const refusal = mutationRefusal(state, modelId) ?? opfsPlacementRefusal(state.models, modelId, expressId);
  if (refusal) return refusal;
  const store = state.models.get(modelId)?.ifcDataStore;
  const reason = store ? elementUnitRefusal(store, state.mutationViews.get(modelId), expressId) : null;
  return reason ? { reason } : null;
}
