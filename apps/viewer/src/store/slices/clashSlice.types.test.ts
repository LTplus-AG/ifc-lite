/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `CLASH_FOCUS_MODES` (in the slice's contract module, `clashSlice.types.ts`)
 * lists the ways the rest of the model can be shown around a focused clash:
 * `ClashFocusMode` is derived from it, the clash agent tools' schemas spread it
 * and the clash tour indexes it. The slice's default mode must be one of them,
 * or agents could not set the mode a fresh session starts on.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createClashSlice } from './clashSlice.js';
import { CLASH_FOCUS_MODES, type ClashSlice } from './clashSlice.types.js';

describe('clash slice focus modes', () => {
  it('starts on a listed mode', () => {
    const state: ClashSlice = createClashSlice(() => {}, () => state, {} as never);
    assert.ok(CLASH_FOCUS_MODES.includes(state.clashFocusMode));
  });
});
