/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  photorealActive, photorealAvailable, stopPhotoreal, subscribePhotoreal, togglePhotoreal,
} from './photoreal-host';

describe('Render mode toggle state (#12386)', () => {
  it('is off and unavailable until a viewer renderer registers', async () => {
    assert.equal(photorealAvailable(), false);
    assert.equal(photorealActive(), false);
    await assert.rejects(togglePhotoreal(), /no viewer renderer registered/);
    assert.equal(photorealActive(), false);
  });

  it('notifies subscribers on stop and stops notifying after unsubscribe', () => {
    let calls = 0;
    const unsubscribe = subscribePhotoreal(() => { calls++; });
    stopPhotoreal();
    assert.equal(calls, 1);
    unsubscribe();
    stopPhotoreal();
    assert.equal(calls, 1);
  });
});
