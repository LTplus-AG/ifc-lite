/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { openIfcRender, takeOpeningAction, useRenderDialog } from './launch.js';

afterEach(() => useRenderDialog.setState(useRenderDialog.getInitialState()));

it('consumes a Render request once, including when the model changes with the dialog open (#13353)', () => {
  openIfcRender(true);
  assert.equal(takeOpeningAction(false), 'trace');
  assert.equal(takeOpeningAction(false), 'viewport', 'a fresh session does not repeat the old trace');
  openIfcRender(true);
  assert.equal(takeOpeningAction(true), 'trace', 'an explicit request replaces a draft');
  openIfcRender();
  assert.equal(takeOpeningAction(true), 'resume', 'the ribbon keeps the current draft');
  assert.equal(takeOpeningAction(false), 'viewport', 'the ribbon starts a new model from the viewport');
});
