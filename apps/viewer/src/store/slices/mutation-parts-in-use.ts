/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { effectiveReferencers } from '@ifc-lite/export';
import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { getModelForRef } from '@/sdk/adapters/model-compat';
import { attributeNamesForStore } from '@/lib/collab/schema-attribute-names.js';
import type { ViewerState } from '../index.js';

/** Whether a live record names `id`, an added one. Only added records and edited slots can, and the view indexes
 * both, so the file is searched for none that nothing could name. */
function isNamed(store: IfcDataStore, view: MutablePropertyView, id: number): boolean {
  if (view.getNewEntitiesReferencing(id).next().done && view.getAttributeOverrideReferenceCandidates(id).length === 0) return false;
  return effectiveReferencers(store, view)(id).length > 0;
}

/**
 * Whether undoing the creation of this record must leave it: a placement, shape or other part (a record without a
 * GlobalId) that something outside the undone step uses, as a copy does whose own step is gone from the history (#14700).
 */
export function isPartInUse(state: ViewerState, modelId: string, view: MutablePropertyView, id: number): boolean {
  const store = getModelForRef(state, modelId)?.ifcDataStore, type = view.getNewEntityType(id);
  return !!store && !!type && attributeNamesForStore(store, type)[0] !== 'GlobalId' && isNamed(store, view, id);
}

/** Whether a record these reversals removed is still named by a live one (#14700): a newer copy shares its source's
 * shape, a newer element stands on the placement an older add gave its storey, a newer group holds the element. */
export function leavesRecordInUse(state: ViewerState, reverted: readonly Mutation[]): boolean {
  return reverted.some(({ type, modelId, entityId }) => {
    const store = getModelForRef(state, modelId)?.ifcDataStore, view = state.mutationViews.get(modelId);
    return type === 'CREATE_ENTITY' && !!store && !!view && !view.hasNewEntity(entityId) && isNamed(store, view, entityId);
  });
}
