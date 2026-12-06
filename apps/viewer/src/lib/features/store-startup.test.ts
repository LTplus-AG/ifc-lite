/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyFeatureSelection } from './index';

test('initializes the viewer store before the host applies its feature selection (#12439)', async () => {
  // Import the store for the first time with a fresh feature configuration.
  // runtime-start imports the store, so importing it here would mask this check.
  const { getViewerStoreApi } = await import('@/store');
  getViewerStoreApi();
  assert.doesNotThrow(() => applyFeatureSelection({ default: 'none' }));
});
