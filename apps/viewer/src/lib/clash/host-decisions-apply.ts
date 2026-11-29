/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `ViewerHandle.applyClashDecisions`: the host's stored decisions, written through the clash slice. */

import { CLASH_REVIEW_STATUSES } from '@ifc-lite/clash';
import { useViewerStore } from '@/store';
import { applyHostDecisions, type ClashDecisionInput } from './host-decisions';

/** All or nothing: throws, naming every malformed entry, and writes nothing when any is malformed. */
export function applyClashDecisions(decisions: readonly ClashDecisionInput[]): number {
  return applyHostDecisions(decisions, (key, patch) => {
    const saved = useViewerStore.getState().setClashReview(key, patch);
    if (!saved.ok) console.warn('[clash] a host decision is shown but could not be stored in this browser', saved.message);
  }, CLASH_REVIEW_STATUSES);
}
