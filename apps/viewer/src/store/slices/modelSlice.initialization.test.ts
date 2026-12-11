/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';

// Importing the store first hides the cycle seen by direct model-slice consumers.
test('model slice can load before the viewer store', async () => {
  await assert.doesNotReject(async () => {
    const { createModelSlice } = await import('./modelSlice.js');
    assert.equal(typeof createModelSlice, 'function');
  });
});
