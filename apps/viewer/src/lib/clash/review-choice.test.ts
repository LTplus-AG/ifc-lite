/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Ignored" in the clash panel is stored as accepted + disposition 'ignored':
 * chosen in the panel, kept in the store, written to and read back from the
 * browser's storage, and shown as Ignored again. Every reader that knows only
 * the three statuses sees accepted.
 */

import '@/test/setup-dom.js';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateReviewStatus, reviewStatusToBcfTopicStatus } from '@ifc-lite/clash';
import { useViewerStore } from '@/store';
import { CLASH_REVIEW_CHOICES, choiceOf, reviewOfChoice } from './review-choice';
import { decodeStoredReviews, encodeStoredReviews } from './persistence-codecs';

const KEY = 'r1 0K7w7JN4X3Ae9wq8z_zF2v 1hOSvn6df7F8_7GcBWlRGQ';

beforeEach(() => { useViewerStore.setState({ clashReviews: new Map() }); });

describe('the Ignored review choice', () => {
  it('round-trips every choice through the store', () => {
    for (const choice of CLASH_REVIEW_CHOICES) {
      useViewerStore.getState().setClashReview(KEY, { ...reviewOfChoice(choice), comment: 'why' });
      assert.equal(choiceOf(useViewerStore.getState().clashReviews.get(KEY)), choice);
    }
  });

  it('is accepted to every status-based reader', () => {
    useViewerStore.getState().setClashReview(KEY, reviewOfChoice('ignored'));
    const review = useViewerStore.getState().clashReviews.get(KEY)!;
    assert.deepEqual([review.status, review.disposition], ['accepted', 'ignored']);
    assert.equal(aggregateReviewStatus([review.status]), 'accepted');
    assert.equal(reviewStatusToBcfTopicStatus(review.status), 'Closed');
  });

  it('clears the disposition when another status is chosen', () => {
    useViewerStore.getState().setClashReview(KEY, reviewOfChoice('ignored'));
    useViewerStore.getState().setClashReview(KEY, reviewOfChoice('accepted'));
    assert.equal(useViewerStore.getState().clashReviews.get(KEY)?.disposition, undefined);
    useViewerStore.getState().setClashReview(KEY, reviewOfChoice('ignored'));
    useViewerStore.getState().setClashReview(KEY, { comment: 'still ignored' }); // a comment edit keeps it
    assert.equal(choiceOf(useViewerStore.getState().clashReviews.get(KEY)), 'ignored');
    useViewerStore.getState().setClashReview(KEY, { status: 'accepted', comment: 'same status' }); // the same status, disposition omitted
    assert.equal(choiceOf(useViewerStore.getState().clashReviews.get(KEY)), 'ignored', 'an omitted disposition is kept while the status stays');
    useViewerStore.getState().setClashReview(KEY, { status: 'accepted', disposition: null }); // cleared explicitly
    assert.equal(choiceOf(useViewerStore.getState().clashReviews.get(KEY)), 'accepted');
  });

  it('survives the browser storage codec, and an old stored review still reads', () => {
    const encoded = JSON.parse(encodeStoredReviews([[KEY, { status: 'accepted', disposition: 'ignored', comment: 'c' }], ['k2', { status: 'resolved' }]]));
    const decoded = decodeStoredReviews(encoded);
    assert.equal(choiceOf(decoded.get(KEY)), 'ignored');
    assert.equal(choiceOf(decoded.get('k2')), 'resolved');
    // A disposition on anything but accepted is dropped, never read as ignored.
    const odd = decodeStoredReviews({ ...encoded, reviews: { k3: { status: 'resolved', disposition: 'ignored' } } });
    assert.equal(odd.get('k3')?.disposition, undefined);
  });
});
