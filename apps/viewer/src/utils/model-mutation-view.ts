/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { configureMutationView } from './configureMutationView.js';
import {
  discardOverlappingRetainedEdits,
  discardUnchangedMutationViews,
  modelExpressIdFloor,
  registerModelWithRetainedEdits,
} from './mutation-view-bookkeeping.js';

export {
  discardOverlappingRetainedEdits,
  discardUnchangedMutationViews,
  modelExpressIdFloor,
  registerModelWithRetainedEdits,
};

export function createModelMutationView(dataStore: IfcDataStore, modelId: string): MutablePropertyView {
  const view = new MutablePropertyView(dataStore.properties ?? null, modelId);
  view.configureExpressIdAllocator(modelExpressIdFloor(modelId, dataStore));
  configureMutationView(view, dataStore);
  return view;
}
