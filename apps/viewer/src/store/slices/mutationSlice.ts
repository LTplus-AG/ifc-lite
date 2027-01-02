/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mutation slice - manages property/quantity mutations for IFC export
 */

import '@/lib/placement-edit.boot';
import { type StateCreator } from 'zustand';
import type { ViewerState } from '../index.js';
import type { AuthoredElement } from './authoredElement.js';

export type { AuthoredElement };
import { createCostUndoMutations } from './mutation-cost-undo.js';
import { createAuthoringActions } from './mutationSlice.authoringActions.js';
import { createDuplicateActions } from './mutationSlice.duplicate.js';
import { createHistoryActions } from './mutationSlice.historyActions.js';
import { createPlacementActions } from './mutationSlice.placementActions.js';
import { createDataActions } from './mutationSlice.dataActions.js';
import { rebuildKeepingEdits } from './mutation-room-rebuild.js';
import { restoreHeldCreations } from './mutation-held-hosted.js';
import { forgetGoneElements } from './mutation-room-gone.js';
import { createSplitActions } from './mutationSlice.splitActions.js';
import { createMutationSliceState, type MutationSlice } from './mutationSlice.types.js';

export type { GeorefMutationData, MutationSlice } from './mutationSlice.types.js';
export { DUPLICATE_DEFAULT_DIRECTION, type DuplicateDirection } from './mutationSlice.geometryTypes.js';

export const createMutationSlice: StateCreator<
  ViewerState,
  [],
  [],
  MutationSlice
> = (set, get, api) => ({
  // Initial state
  ...createMutationSliceState(),

  ...createCostUndoMutations(set),
  ...createDataActions(set, get),
  rebuildRoomModel: (modelId, install) => {
    const lost = rebuildKeepingEdits(api, modelId, install);
    forgetGoneElements(api, modelId);
    restoreHeldCreations(api, modelId);
    return lost;
  },

  ...createPlacementActions(set, get, api),

  ...createSplitActions(set, get, api),

  ...createAuthoringActions(set, get, api),

  ...createDuplicateActions(set, get, api),

  ...createHistoryActions(set, get, api),
});
