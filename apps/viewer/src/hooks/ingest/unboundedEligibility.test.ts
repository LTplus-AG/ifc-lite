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

it('automatically streams standalone local STEP at the exact whole-source limit (#13165)', () => {
  const file = new File(['ISO-10303-21;'], 'Site.IFC');
  const input = { file, primary: true, exact: true, merging: false, overlays: false };
  for (const size of [2 ** 31 - 1, 2 ** 31, 2 ** 31 + 1, 100 * 2 ** 30]) {
    Object.defineProperty(file, 'size', { configurable: true, value: size });
    for (const off of [false, '0', 'false', null]) {
      assert.equal(wantsLocalStreaming(input, off), size >= 2 ** 31);
    }
    assert.equal(wantsLocalStreaming(input, true), true);
    for (const patch of [{ primary: false }, { exact: false }, { merging: true }, { overlays: true }]) {
      assert.equal(wantsLocalStreaming({ ...input, ...patch }, false), false);
    }
  }
  for (const name of ['site.ifcZIP', 'site.ifcx', 'site.ifc.bak']) {
    Object.defineProperty(file, 'name', { configurable: true, value: name });
    assert.equal(wantsLocalStreaming(input, false), false);
  }
});

it('gates the optional 500 MiB PostHog rollout variant strictly to 500 MiB..2 GiB (#13627)', () => {
  const file = new File(['ISO-10303-21;'], 'Campus.ifc');
  const input = { file, primary: true, exact: true, merging: false, overlays: false };
  const minPosthogBytes = 500 * 1024 * 1024;
  const below = minPosthogBytes - 1;
  const atMin = minPosthogBytes;
  const mid = 1024 * 1024 * 1024;
  const belowGa = 2 ** 31 - 1;

  for (const variant of ['500mib', '500MiB', '500mb', '500m']) {
    Object.defineProperty(file, 'size', { configurable: true, value: below });
    assert.equal(wantsLocalStreaming(input, variant), false, `${variant} must not stream files under 500 MiB`);

    for (const size of [atMin, mid, belowGa]) {
      Object.defineProperty(file, 'size', { configurable: true, value: size });
      assert.equal(wantsLocalStreaming(input, variant), true, `${variant} must opt in ${size} bytes`);
      assert.equal(wantsLocalStreaming(input, false), false, `default off must remain unchanged at ${size} bytes`);
      assert.equal(wantsLocalStreaming(input, undefined), false, `default unset must remain unchanged at ${size} bytes`);
    }
  }

  Object.defineProperty(file, 'size', { configurable: true, value: atMin });
  for (const patch of [{ primary: false }, { exact: false }, { merging: true }, { overlays: true }]) {
    assert.equal(wantsLocalStreaming({ ...input, ...patch }, '500mib'), false);
  }
});
