/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { wantsLocalStreaming } from './unboundedEligibility.js';

it('opts in only eligible local STEP loads (#13165)', () => {
  const input = { file: new File(['ISO-10303-21;'], 'A.IFC'), primary: true, exact: true, merging: false, overlays: false };
  for (const on of [true, 'true', 1, '1']) assert.ok(wantsLocalStreaming(input, on));
  for (const off of [false, 'false', 0, '0', null, 'other']) assert.equal(wantsLocalStreaming(input, off), false);
  for (const patch of [{ primary: false }, { exact: false }, { merging: true }, { overlays: true },
    { file: new File(['test'], 'A.ifcZIP') }, { file: new File(['test'], 'A.ifcx') }, { file: new File([], 'A.ifc') }]) {
    assert.equal(wantsLocalStreaming({ ...input, ...patch }, true), false);
  }
});
