/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { localIdInParseRange } from '@/store/globalId';

/** This model's global-id bracket, for scoping `getAllInstancedMeshData()`'s
 *  unfiltered (all-models) output down to just this model's occurrences. */
export interface InstancedModelRange {
  /** Known owner; ID ranges can overlap between collab and normally loaded models. */
  modelId?: string;
  /** `FederatedModel.idOffset` — global ids for this model start at `idOffset + 1`. */
  idOffset: number;
  /** `FederatedModel.maxExpressId` — the highest LOCAL id in this model, so the
   *  global-id upper bound is `idOffset + maxExpressId`. */
  maxExpressId: number;
  /**
   * This model's OWN renderer model index (`modelIndices(state.models).get(modelId)`),
   * when known. `getAllInstancedMeshData()`'s pieces each carry the renderer
   * `modelIndex` of the template they were materialized from (#4890 review):
   * a collab-joined model and a normally loaded model CAN share an
   * overlapping global-id range (the comment above already warns of this),
   * and the id-range filter alone would then leak one model's occurrences
   * into the other's export/index. Passing this narrows the filter with an
   * exact-owner check; omitting it leaves the id-range filter as the sole
   * check, exactly as before — never a behavior change for a caller with no
   * renderer index to give.
   */
  rendererModelIndex?: number;
}

/** Whether `id` is one of `range`'s parse-time renderer ids. Local id 0 is never an entity. */
export function inParseRange(range: InstancedModelRange, id: number): boolean {
  const local = localIdInParseRange(range, id);
  return local !== null && local > 0;
}
