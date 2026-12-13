/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import {
  HOVER_OUTLINE_COLOR,
  HOVER_VISIBLE_ALPHA,
  OUTLINE_UNIFORM_BYTES,
  OUTLINE_UNIFORM_LAYOUT,
  SELECTION_OUTLINE_COLOR,
  SELECTION_VISIBLE_ALPHA,
  packOutlineUniforms,
} from './outline-params.js';

const { selectionColor, hoverColor } = OUTLINE_UNIFORM_LAYOUT;

it('packs themed outline RGB with the renderer’s own alphas (#12042)', () => {
  const out = new Float32Array(OUTLINE_UNIFORM_BYTES / 4);
  packOutlineUniforms(out, {
    width: 800,
    height: 500,
    selectionColor: [0.1, 0.2, 0.3, 0.25],
    hoverColor: [0.4, 0.5, 0.6, 0.25],
  });
  assert.deepEqual(out.subarray(selectionColor, selectionColor + 4), Float32Array.of(0.1, 0.2, 0.3, SELECTION_VISIBLE_ALPHA));
  assert.deepEqual(out.subarray(hoverColor, hoverColor + 4), Float32Array.of(0.4, 0.5, 0.6, HOVER_VISIBLE_ALPHA));
});

it('uses the default outline when the theme does not supply a full RGB triple (#12042)', () => {
  const out = new Float32Array(OUTLINE_UNIFORM_BYTES / 4);
  packOutlineUniforms(out, { width: 800, height: 500, selectionColor: [], hoverColor: [0.4, 0.5] });
  assert.deepEqual(out.subarray(selectionColor, selectionColor + 4), Float32Array.of(...SELECTION_OUTLINE_COLOR, SELECTION_VISIBLE_ALPHA));
  assert.deepEqual(out.subarray(hoverColor, hoverColor + 4), Float32Array.of(...HOVER_OUTLINE_COLOR, HOVER_VISIBLE_ALPHA));
});
