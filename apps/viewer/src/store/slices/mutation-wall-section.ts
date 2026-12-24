/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */



import { refusalFrom, refused, RefusalError, type Refused } from '@/lib/refusal';
import { setWallSectionInStore, type WallSection, type WallSectionOutcome as CoreWallSectionOutcome } from '../../../../../packages/create/src/in-store/wall-section-edit.js';
import { modelUnavailable, mutationRefusal } from '../mutation-permission.js';
import { modelEditTarget, recordModellingEdit, type ModellingStore } from './mutation-modelling-records.js';
export type { WallSection } from '../../../../../packages/create/src/in-store/wall-section-edit.js';
export type WallSectionOutcome = Extract<CoreWallSectionOutcome, { ok: true }> | Refused;

export function setWallSection(store: ModellingStore, modelId: string, expressId: number, section: WallSection): WallSectionOutcome {
  const denial = mutationRefusal(store.getState(), modelId);
  if (denial) return refused(denial);
  const target = modelEditTarget(store.getState(), modelId);
  if (!target) return refused(modelUnavailable(modelId));
  try {
    return recordModellingEdit(store, modelId, (_methods, draft) => {
      const result = setWallSectionInStore({ ...target, view: draft.getMutationView(), editor: draft }, expressId, section);
      if (!result.ok) throw new RefusalError(result);
      return result;
    });
  } catch (error) {
    return refused(refusalFrom(error));
  }
}
