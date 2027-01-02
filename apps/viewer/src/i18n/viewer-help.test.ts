/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { en } from './en';

test('Locate explains how to reopen an uncached file without guessing why it is absent', () => {
  // Cache eviction and a file that was never cached present the same action.
  const hint = en['viewportLighting.container.emptyState.recentFiles.locateHint'];
  assert.doesNotMatch(hint, /too large|size limit|too big/i);
  assert.match(hint, /original file/i);
  assert.match(en['viewportLighting.container.emptyState.lead.returning'], /locate/i);
});

test('gesture help identifies the mode and modifier for alternative controls', () => {
  const pan = en['commands.gesture.panDrag'];
  assert.match(pan, /select/i);
  assert.match(pan, /shift.*left.*drag/i);
  const zoom = en['commands.gesture.fineZoom'];
  assert.match(zoom, /trackpad/i);
  assert.match(zoom, /(?:ctrl|control).*wheel/i);
});
