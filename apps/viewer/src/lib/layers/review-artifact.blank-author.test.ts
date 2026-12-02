/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A registry review topic with a blank author ('' or whitespace) exports like one with no author. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readBCF } from '@ifc-lite/bcf';
import { layerReviewArtifact } from './review-artifact';

for (const author of [undefined, '', '   ']) {
  test(`a review topic with author ${JSON.stringify(author)} exports as anonymous`, async () => {
    const { data } = await layerReviewArtifact({
      id: 'review-0001', layerId: 'blake3:abc', into: 'main', reviewers: [], status: 'open', openedAt: '2026-01-01T00:00:00Z',
      topics: [{ guid: '6a1f4a4e-5b3a-4c39-9a51-0d7f3c2b1a10', title: 'Wall clash', entity: 'site/wall-1', createdAt: '2026-01-01T00:00:00Z',
        ...(author !== undefined ? { author } : {}) }],
    });
    const project = await readBCF(data);
    assert.equal([...project.topics.values()][0]?.creationAuthor, 'anonymous');
  });
}
