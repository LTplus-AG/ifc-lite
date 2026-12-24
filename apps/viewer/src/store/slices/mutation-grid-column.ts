/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Record the complete grid placement and column graph as one modelling edit
 * (#6232), using the same live target and Undo/Redo path as authored grids. */
import { editRefusalError } from '@/lib/edit-refusals';
import { failedEdit, refusalFrom, type FailedEdit } from '@/lib/refusal';
import {
  addColumnOnGridToStore, applyNewElementTop, resolveSpatialAnchor, type TopConstraint,
  type ColumnInStoreParams, type ProfiledColumnInStoreParams, type GridColumnBinding,
} from '@ifc-lite/create';
import { readAttachedTop } from '../../../../../packages/create/src/in-store/storey/storey-attached.js';
import { registerAuthoredElement } from '@/utils/spatialHierarchy.js';
import { modelUnavailable, mutationRefusal } from '../mutation-permission.js';
import { modelEditTarget, recordModellingEdit, type ModellingStore } from './mutation-modelling-records.js';
import { completeAuthoredGeometry } from './authoredGeometryCompletion.js';

export function addGridColumnIn(
  store: ModellingStore,
  modelId: string,
  storeyId: number,
  params: ColumnInStoreParams | ProfiledColumnInStoreParams,
  binding: GridColumnBinding,
  /** `bim.store`'s top constraint, applied in the same edit as headless does; the Model workspace passes none. */
  top?: TopConstraint | 'auto',
): { expressId: number } | FailedEdit {
  const denial = mutationRefusal(store.getState(), modelId);
  if (denial) return failedEdit(denial);
  const target = modelEditTarget(store.getState(), modelId);
  if (!target) return failedEdit(modelUnavailable(modelId));
  try {
    const build = recordModellingEdit(store, modelId, (_methods, draft) => {
      const column = addColumnOnGridToStore(draft, target.dataStore, resolveSpatialAnchor(target.dataStore, storeyId, draft.getMutationView()), params, binding);
      if (top !== undefined) applyNewElementTop(target.dataStore, draft, column.columnId, top, storeyId);
      const height = readAttachedTop({ dataStore: target.dataStore, view: draft.getMutationView(), editor: draft }, column.columnId, 'column');
      if (height === null) throw editRefusalError('editRefusal.gridColumnHeight');
      return { ...column, height };
    });
    if (target.dataStore.spatialHierarchy) {
      const name = target.view.getNewEntity(build.columnId)?.attributes[2];
      registerAuthoredElement(target.dataStore.spatialHierarchy, storeyId, build.columnId, 'IFCCOLUMN', typeof name === 'string' ? name : '');
    }
    completeAuthoredGeometry(store.getState, modelId, target.dataStore, storeyId, build.columnId, { kind: 'column', params: { ...params, Height: build.height } });
    return { expressId: build.columnId };
  } catch (error) {
    return failedEdit(refusalFrom(error));
  }
}
