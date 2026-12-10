/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { StoreApi } from 'zustand';
import { liveEntityConforms } from '@ifc-lite/create';
import type { ViewerState } from '@/store';
import type { ModelChangeReceipt } from './model-change-commit';
import type { CostReview } from './cost-graph-review';
import { commitReviewedGraphReceipt } from './graph-review-shared';

/** A non-root value or quantity has no IFC GlobalId. Preserve its real model-bound expressId instead. */
export function commitReviewedCost(store: StoreApi<ViewerState>, review: CostReview, origin: string): ModelChangeReceipt {
  return commitReviewedGraphReceipt(store, review, 'cost.graph', origin, ({ expressId, after, prior, dataStore, view }) =>
    after && liveEntityConforms(dataStore, expressId, 'IfcRoot', view) ? after.attributes[0]
      : prior && /^Ifc(CostSchedule|CostItem)$/.test(prior.type) ? prior.attributes[0] : '');
}
