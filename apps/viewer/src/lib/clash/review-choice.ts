/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The review choices the clash panel offers. "Ignored" is not a status of its
 * own: it is stored and sent as `accepted` with `disposition: 'ignored'`
 * (`ClashReview` in `@ifc-lite/clash`), so every reader that only knows the
 * three statuses still sees an accepted clash.
 */

import type { ClashReview, ClashReviewDisposition, ClashReviewStatus } from '@ifc-lite/clash';

export type ClashReviewChoice = ClashReviewStatus | 'ignored';

/** In the order the panel shows them. */
export const CLASH_REVIEW_CHOICES: readonly ClashReviewChoice[] = ['open', 'resolved', 'accepted', 'ignored'];

/** The choice a stored review shows as. */
export function choiceOf(review: Pick<ClashReview, 'status' | 'disposition'> | null | undefined): ClashReviewChoice {
  if (!review) return 'open';
  return review.status === 'accepted' && review.disposition === 'ignored' ? 'ignored' : review.status;
}

/** The status and disposition a choice is stored as; `disposition: null` clears one. */
export function reviewOfChoice(choice: ClashReviewChoice): { status: ClashReviewStatus; disposition: ClashReviewDisposition | null } {
  return choice === 'ignored' ? { status: 'accepted', disposition: 'ignored' } : { status: choice, disposition: null };
}
