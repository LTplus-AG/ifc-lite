/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overlayColourAttachment } from './overlay.js';

test('#13856 transparent draws can load the scene after the solar pass resolves', () => {
  const scene = {}, resolved = {};
  for (const target of [resolved, undefined]) {
    const attachment = overlayColourAttachment(scene, target);
    assert.equal(attachment.view, scene);
    assert.equal(attachment.resolveTarget, target);
    assert.equal(attachment.loadOp, 'load');
    assert.equal(attachment.storeOp, 'store');
  }
});
