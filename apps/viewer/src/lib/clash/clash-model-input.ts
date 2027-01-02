/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerState } from '@/store';
import { assertParsedEntities, getModelNotEvaluated, IfcInputError, type NotEvaluatedEntry } from '@ifc-lite/parser';
import { captureValidationRefusal } from '@/lib/capture-validation-refusals';
import { shownRefusal } from '@/lib/refusal';
import { hasRetainedShapeOnlyModel } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_CLASH_REFUSAL_MESSAGE } from '@/store/unboundedStreaming';

const CLASH_SHAPE_ONLY = 'A model\'s retained geometry is still loading, incomplete or shape-only. Wait for it, or reload it with the exact kernel.';

// Check again after the frame wait so every runner sees the current models.
export const refusedShapeOnly = (state: ViewerState): boolean => {
  if (hasUnboundedStreamingModel(state.models)) {
    state.setClashError(UNBOUNDED_CLASH_REFUSAL_MESSAGE, 'unavailable');
    return true;
  }
  if (hasRetainedShapeOnlyModel(state.models)) {
    state.setClashError(CLASH_SHAPE_ONLY, 'unavailable');
    return true;
  }
  try {
    for (const { ifcDataStore } of state.models.values()) if (ifcDataStore) assertParsedEntities(ifcDataStore, 'check');
    return false;
  } catch (error) {
    if (!(error instanceof IfcInputError)) throw error;
    state.setClashError(shownRefusal(captureValidationRefusal('validation.modelInput')), 'parse-failed');
    return true;
  }
};

/** Collect unread-record `notEvaluated` entries across all loaded models in the clash run. */
export function collectClashNotEvaluated(models: ViewerState['models']): NotEvaluatedEntry[] {
  const out: NotEvaluatedEntry[] = [];
  for (const { ifcDataStore } of models.values()) {
    if (!ifcDataStore) continue;
    const entries = getModelNotEvaluated(ifcDataStore);
    if (entries.length > 0) out.push(...entries);
  }
  return out;
}
