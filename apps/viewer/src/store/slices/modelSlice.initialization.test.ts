/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';

// Keep this file isolated: importing the store first hides the cycle seen by
// collaboration and appearance consumers that load the model slice directly.
test('model slice can load before the store and release a session synchronously', async () => {
  await assert.doesNotReject(async () => {
    const { createModelSlice } = await import('./modelSlice.js');
    assert.equal(typeof createModelSlice, 'function');
  });
  const { useViewerStore } = await import('../index.js');
  const { releaseAllModelSessions } = await import('./modelSlice.sessionRelease.js');
  const { applySiteContextVisualStyle } = await import('../../lib/site-context/apply-lookdev-style.js');
  const original = useViewerStore.getState();
  try {
    useViewerStore.setState({ envSunTimeEnabled: true, envSunTime: 9, envShadowsEnabled: false });
    applySiteContextVisualStyle('shadow-study');
    assert.equal(useViewerStore.getState().envShadowsEnabled, true);
    releaseAllModelSessions();
    assert.equal(useViewerStore.getState().envShadowsEnabled, false);
  } finally {
    useViewerStore.setState(original, true);
  }
});
