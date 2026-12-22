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

it('automatically streams standalone local STEP at >= 500 MiB by default and honors explicit kill switch below 2 GiB (#13165, #13627)', () => {
  const file = new File(['ISO-10303-21;'], 'Site.IFC');
  const input = { file, primary: true, exact: true, merging: false, overlays: false };
  const minDefaultBytes = 500 * 1024 * 1024;

  // Below 500 MiB stays on full-edit loader by default and under 500mib variants.
  Object.defineProperty(file, 'size', { configurable: true, value: minDefaultBytes - 1 });
  for (const flag of [undefined, null, '', '500mib', '500MiB', '500mb', '500m', false, '0', 'false']) {
    assert.equal(wantsLocalStreaming(input, flag), false, `flag=${String(flag)} must not stream below 500 MiB`);
  }
  assert.equal(wantsLocalStreaming(input, true), true);

  // 500 MiB .. < 2 GiB streams by default (unset/null/500mib), with explicit 0/false kill switch.
  for (const size of [minDefaultBytes, 1024 * 1024 * 1024, 2 ** 31 - 1]) {
    Object.defineProperty(file, 'size', { configurable: true, value: size });
    for (const on of [undefined, null, '', '500mib', '500MiB', '500mb', '500m', true, '1']) {
      assert.equal(wantsLocalStreaming(input, on), true, `flag=${String(on)} must stream ${size} bytes`);
    }
    for (const off of [false, '0', 'false', 0]) {
      assert.equal(wantsLocalStreaming(input, off), false, `explicit kill switch ${String(off)} must opt out below 2 GiB`);
    }
    for (const patch of [{ primary: false }, { exact: false }, { merging: true }, { overlays: true }]) {
      assert.equal(wantsLocalStreaming({ ...input, ...patch }, undefined), false);
    }
  }

  // >= 2 GiB streams unconditionally even when explicit kill switch is set.
  for (const size of [2 ** 31, 2 ** 31 + 1, 100 * 2 ** 30]) {
    Object.defineProperty(file, 'size', { configurable: true, value: size });
    for (const off of [false, '0', 'false', 0, null, undefined]) {
      assert.equal(wantsLocalStreaming(input, off), true, `>= 2 GiB (${size}) must always stream`);
    }
    for (const patch of [{ primary: false }, { exact: false }, { merging: true }, { overlays: true }]) {
      assert.equal(wantsLocalStreaming({ ...input, ...patch }, false), false);
    }
  }
  for (const name of ['site.ifcZIP', 'site.ifcx', 'site.ifc.bak']) {
    Object.defineProperty(file, 'name', { configurable: true, value: name });
    assert.equal(wantsLocalStreaming(input, undefined), false);
  }
});

it('skips optional 500 MiB..<2 GiB streaming when allowOptional is false (federated scene restoration) while keeping mandatory >=2 GiB', async () => {
  const mod = await import('./unboundedEligibility.js');
  assert.equal(typeof mod.localStreamingMode, 'function', 'localStreamingMode must be exported');
  const file = new File(['ISO-10303-21;'], 'FirstInFederation.ifc');
  const input = { file, primary: true, exact: true, merging: false, overlays: false };

  Object.defineProperty(file, 'size', { configurable: true, value: 600 * 1024 * 1024 });
  assert.equal(mod.localStreamingMode(input, undefined), 'optional');
  assert.equal(mod.localStreamingMode({ ...input, allowOptional: false }, undefined), 'off');
  assert.equal(wantsLocalStreaming({ ...input, allowOptional: false }, undefined), false);
  assert.equal(mod.localStreamingMode({ ...input, allowOptional: false }, true), 'mandatory');

  Object.defineProperty(file, 'size', { configurable: true, value: 2 ** 31 });
  assert.equal(mod.localStreamingMode({ ...input, allowOptional: false }, undefined), 'mandatory');
  assert.equal(wantsLocalStreaming({ ...input, allowOptional: false }, false), true);
});
