/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { armLoadClock } from './viewer-load-probe-clock.mjs';
import { interactiveProbe } from './viewer-load-probe.mjs';

test('streaming preview waits for a visible tile and keeps full-index timings separate (#13165)', t => {
  const frames = [];
  const state = { models: new Map(), loading: true };
  let update, visibleTriangles = 0;
  const globals = {
    __benchSettle: undefined, __benchT0: undefined,
    document: { getElementById: () => null },
    requestAnimationFrame: cb => frames.push(cb),
    __IFC_LITE_LOAD_TRACE__: undefined,
    __ifc_lite_viewer_store__: { getState: () => state, subscribe: cb => { update = cb; } },
    __ifc_lite_unbounded__: { getStats: () => ({ renderer: { visibleTriangles } }) },
  };
  t.after(() => { for (const key of Object.keys(globals)) delete globalThis[key]; });
  Object.assign(globalThis, globals);
  armLoadClock({ count: 1 });
  const model = { loadState: 'complete', interactiveReady: true, ifcDataStore: {}, isUnboundedStreaming: true };
  state.models.set('file', model);
  state.loading = false;
  update(state);
  for (const frame of frames.splice(0)) frame();
  assert.equal(interactiveProbe(1), null);
  visibleTriangles = 2;
  for (const frame of frames.splice(0)) frame();
  const result = interactiveProbe(1);
  assert.ok(result.firstFrameMs >= 0);
  assert.equal(result.propsMs, null);
  assert.equal(result.geometryMs, null);
  model.isUnboundedStreaming = false;
  assert.equal(interactiveProbe(1), null);
});
