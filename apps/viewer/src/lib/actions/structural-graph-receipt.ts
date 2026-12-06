/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { StoreApi } from 'zustand';
import { liveEntityConforms } from '@ifc-lite/create';
import type { ViewerState } from '@/store';
import type { ModelChangeReceipt } from './model-change-commit';
import type { StructuralReview } from './structural-graph-review';
import { commitReviewedGraphReceipt } from './graph-review-shared';

/** The native factories return rooted owner/relationship records; preserve their actual model-bound expressIds and GlobalIds. */
export function commitReviewedStructural(store: StoreApi<ViewerState>, review: StructuralReview, origin: string): ModelChangeReceipt {
  return commitReviewedGraphReceipt(store, review, 'structural.graph', origin, ({ expressId, after, dataStore, view }) =>
    after && liveEntityConforms(dataStore, expressId, 'IfcRoot', view) ? after.attributes[0] : '');
}
