/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { StoreApi } from 'zustand';
import type { ViewerState } from '@/store';
import type { ModelChangeReceipt } from './model-change-commit';
import type { GroupReview } from './group-lifecycle-review';
import { commitReviewedGraphReceipt } from './graph-review-shared';

export function commitReviewedGroup(store: StoreApi<ViewerState>, review: GroupReview, origin: string): ModelChangeReceipt {
  return commitReviewedGraphReceipt(store, review, 'group.lifecycle', origin, ({ row }) => row.GlobalId);
}
