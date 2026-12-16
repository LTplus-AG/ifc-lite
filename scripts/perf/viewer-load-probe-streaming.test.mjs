/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tsImport } from 'tsx/esm/api';
import { armLoadClock } from './viewer-load-probe-clock.mjs';
import { interactiveProbe } from './viewer-load-probe.mjs';

const { createLoadTracer } = await tsImport('../../packages/load-trace/src/load-trace.ts', import.meta.url);

function streamingTrace() {
  const tracer = createLoadTracer({ enabled: true, sink: null, counters: null });
  const load = tracer.startLoad('file');
  load.finish({ loadPath: 'wasm' }); // The loader finishes at publication, before the visible frame.
  const session = (visible, isPreviewValidated = () => true) => ({
    isPreviewValidated,
    getStats: () => ({ renderer: { visibleTriangles: visible() } }),
    recordFirstVisible(modelId, at) {
      assert.equal(modelId, load.loadId);
      load.milestone('streaming.firstVisible', at - load.start);
    },
  });
  return { loads: tracer.snapshots, session };
}

test('streaming preview waits for a visible tile and keeps full-index timings separate (#13165)', t => {
  const trace = streamingTrace();
  const frames = [];
  const state = { models: new Map(), loading: true };
  let update, visibleTriangles = 0;
  const globals = {
    __IFC_LITE_LOAD_TRACE__: trace,
    __benchSettle: undefined, __benchT0: undefined,
    document: { getElementById: () => null },
    requestAnimationFrame: cb => frames.push(cb),
    __ifc_lite_viewer_store__: { getState: () => state, subscribe: cb => { update = cb; } },
    __ifc_lite_unbounded__: trace.session(() => visibleTriangles),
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
  const [milestone] = trace.loads()[0].spans;
  assert.equal(milestone.name, 'streaming.firstVisible');
  assert.equal(milestone.milestone, true);
  assert.equal(result.firstFrameMs, milestone.end - result.originAbs);
  assert.equal(result.interactiveMs, Math.max(milestone.end, globalThis.__benchSettle.at) - result.originAbs);
  assert.equal(result.spans[0][0].name, milestone.name);
  assert.equal(result.trace[0].spans[0][4], 1);
  assert.equal(result.propsMs, null);
  assert.equal(result.geometryMs, null);
  model.isUnboundedStreaming = false;
  assert.equal(interactiveProbe(1), null);
});

test('streaming clock survives a warm-index rebuild and stops on unsubscribe (#13165)', t => {
  const trace = streamingTrace();
  const frames = [];
  const state = { models: new Map(), loading: false };
  let update;
  const globals = {
    __IFC_LITE_LOAD_TRACE__: trace,
    __benchSettle: undefined, __benchT0: undefined,
    document: { getElementById: () => null },
    requestAnimationFrame: cb => frames.push(cb),
    __ifc_lite_viewer_store__: { getState: () => state, subscribe: cb => { update = cb; } },
    __ifc_lite_unbounded__: trace.session(() => 10),
  };
  t.after(() => { for (const key of Object.keys(globals)) delete globalThis[key]; });
  Object.assign(globalThis, globals);
  const tick = () => { for (const cb of frames.splice(0)) cb(); };
  const model = { isUnboundedStreaming: true, interactiveReady: true, ifcDataStore: {} };
  armLoadClock({ count: 1 });
  state.models.set('file', model);
  update(state);
  delete globalThis.__ifc_lite_unbounded__;
  tick();
  tick();
  assert.equal(globalThis.__benchSettle.streamPaint, undefined);

  let visibleTriangles = 0;
  globalThis.__ifc_lite_unbounded__ = trace.session(() => visibleTriangles);
  state.models.set('file', { ...model, ifcDataStore: {} });
  update(state);
  tick();
  assert.equal(interactiveProbe(1), null);
  visibleTriangles = 3;
  tick();
  assert.ok(interactiveProbe(1)?.firstFrameMs >= 0);
  globalThis.__benchSettle.unsub();
  tick();
  assert.equal(frames.length, 0);

  armLoadClock({ count: 1 });
  update(state);
  delete globalThis.__ifc_lite_unbounded__;
  tick();
  globalThis.__benchSettle.unsub();
  globalThis.__ifc_lite_unbounded__ = globals.__ifc_lite_unbounded__;
  tick();
  assert.equal(globalThis.__benchSettle.streamPaint, undefined);
  assert.equal(frames.length, 0);
});

test('streaming metrics require the current model trace and use the change event as origin (#13165)', t => {
  const tracer = createLoadTracer({ enabled: true, sink: null, counters: null });
  const state = { models: new Map([['picked', { isUnboundedStreaming: true, interactiveReady: true }]]) };
  const session = { isPreviewValidated: () => true };
  const globals = {
    __benchT0: 100, __benchSettle: { change: 120, at: 210, streamPaint: 199, streamSession: session, streamModelId: 'picked' },
    __ifc_lite_viewer_store__: { getState: () => state }, __ifc_lite_unbounded__: session,
    __IFC_LITE_LOAD_TRACE__: { loads: tracer.snapshots },
  };
  t.after(() => { for (const key of Object.keys(globals)) delete globalThis[key]; });
  Object.assign(globalThis, globals);
  tracer.startLoad('other', {}, 125).milestone('streaming.firstVisible', 5);
  assert.match(interactiveProbe(1).error, /streaming.firstVisible/);
  const picked = tracer.startLoad('picked', {}, 130);
  assert.match(interactiveProbe(1).error, /streaming.firstVisible/);
  picked.milestone('streaming.firstVisible', 69);
  const result = interactiveProbe(1);
  assert.equal(result.firstFrameMs, 79);
  assert.equal(result.interactiveMs, 90);
  assert.deepEqual(result.spans, [[{ name: 'streaming.firstVisible', startMs: 10, ms: 69 }]]);
  globalThis.__benchSettle.streamPaint = 209;
  assert.match(interactiveProbe(1).error, /stale streaming.firstVisible/);
});

function previewClock(t, initialModels = []) {
  const trace = streamingTrace();
  const frames = [];
  const state = { models: new Map(initialModels), loading: false };
  let update;
  const globals = {
    __IFC_LITE_LOAD_TRACE__: trace,
    __benchSettle: undefined, __benchT0: undefined, __ifc_lite_unbounded__: undefined,
    document: { getElementById: () => null },
    requestAnimationFrame: cb => frames.push(cb),
    __ifc_lite_viewer_store__: { getState: () => state, subscribe: cb => { update = cb; } },
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    globalThis.__benchSettle.unsub();
    for (const key of Object.keys(globals)) delete globalThis[key];
  });
  armLoadClock({ count: 1 });
  return {
    trace,
    notify: () => update(state),
    tick: () => { for (const cb of frames.splice(0)) cb(); },
    publish(visible, validated) {
      globalThis.__ifc_lite_unbounded__ = trace.session(visible, validated);
      state.models = new Map([['file', { ifcDataStore: {}, isUnboundedStreaming: true, interactiveReady: true }]]);
      update(state);
    },
  };
}

test('a poll during revalidation keeps the original frame time if the preview survives (#13884)', t => {
  const clock = previewClock(t);
  let verified = false;
  clock.publish(() => 25, () => verified);
  clock.tick();
  const observed = globalThis.__benchSettle.streamPaint;
  assert.equal(interactiveProbe(1), null);
  assert.equal(clock.trace.loads()[0].spans.length, 0);
  verified = true;
  clock.tick();
  const result = interactiveProbe(1);
  assert.equal(result.firstFrameMs, observed - result.originAbs);
  assert.equal(clock.trace.loads()[0].spans.length, 1);
});

test('a discarded visible preview cannot supply the replacement first frame (#13884)', t => {
  const clock = previewClock(t);
  clock.publish(() => 25, () => false);
  clock.tick();
  assert.equal(interactiveProbe(1), null);
  assert.equal(clock.trace.loads()[0].spans.length, 0);
  const stale = globalThis.__benchSettle.streamPaint;
  assert.ok(Number.isFinite(stale));
  let triangles = 0;
  clock.publish(() => triangles); // Same model ID and load trace, new session between polls.
  assert.equal(interactiveProbe(1), null);
  clock.tick();
  assert.equal(interactiveProbe(1), null);
  assert.equal(clock.trace.loads()[0].spans.length, 0);
  const earliest = performance.now();
  triangles = 10;
  clock.tick();
  const result = interactiveProbe(1);
  assert.ok(result.firstFrameMs >= earliest - result.originAbs);
  assert.equal(clock.trace.loads()[0].spans.length, 1);
  assert.equal(result.firstFrameMs, clock.trace.loads()[0].spans[0].end - result.originAbs);
});

test('preflight publishing an old ordinary model cannot suppress the streaming clock (#13884)', t => {
  const clock = previewClock(t, [['ordinary', { ifcDataStore: {} }]]);
  clock.notify();
  clock.tick();
  clock.publish(() => 2);
  clock.tick();
  assert.ok(interactiveProbe(1)?.firstFrameMs >= 0);
});
