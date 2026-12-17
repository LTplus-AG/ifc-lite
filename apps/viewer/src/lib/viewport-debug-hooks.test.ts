/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Renderer } from '@ifc-lite/renderer/core';
import { clearViewportDebugHooks, installViewportDebugHooks } from './viewport-debug-hooks.js';

it('only the frame rig can request immediate pipeline validation before loading (#13694)', async (t) => {
  const renderer = new Renderer(document.createElement('canvas'));
  const host = globalThis as {
    __ifc_lite_frame_probe__?: object;
    __ifc_lite_prepare_frame_pipelines__?: () => Promise<boolean>;
    __IFC_LITE_QUANTIZED?: number;
  };
  const probe = host.__ifc_lite_frame_probe__;
  const quantized = host.__IFC_LITE_QUANTIZED;
  t.after(() => {
    clearViewportDebugHooks();
    if (probe === undefined) delete host.__ifc_lite_frame_probe__;
    else host.__ifc_lite_frame_probe__ = probe;
    if (quantized === undefined) delete host.__IFC_LITE_QUANTIZED;
    else host.__IFC_LITE_QUANTIZED = quantized;
    renderer.destroy();
  });

  const install = () => {
    installViewportDebugHooks(renderer, () => ({ hiddenIds: new Set<number>(), isolatedIds: null }), () => 0);
    return host.__ifc_lite_prepare_frame_pipelines__;
  };
  const calls: unknown[][] = [];
  let finish!: (valid: boolean) => void;
  const validation = new Promise<boolean>((resolve) => { finish = resolve; });
  t.mock.method(renderer, 'enableQuantizedBatches', (...args: unknown[]) => {
    calls.push(args);
    return validation;
  });

  delete host.__ifc_lite_frame_probe__;
  assert.equal(install(), undefined);
  clearViewportDebugHooks();
  host.__ifc_lite_frame_probe__ = {};
  const prepare = install();
  assert.ok(prepare, 'a mounted frame probe must be able to prepare before file selection');
  host.__IFC_LITE_QUANTIZED = 0;
  assert.equal(await prepare(), false);
  assert.equal(calls.length, 0, 'installation and disabled scenes must not start validation');

  host.__IFC_LITE_QUANTIZED = 1;
  let settled = false;
  const ready = prepare().then((value) => { settled = true; return value; });
  assert.deepEqual(calls, [[]], 'validation must not defer until the first rendered model frame');
  await Promise.resolve();
  assert.equal(settled, false, 'file selection must wait for validation');
  finish(false);
  assert.equal(await ready, false, 'failed validation must not admit the load');
  clearViewportDebugHooks();
  assert.equal(host.__ifc_lite_prepare_frame_pipelines__, undefined);
});
