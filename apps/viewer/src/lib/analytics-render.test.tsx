/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { useViewerStore } from '@/store';
import { getPhotorealSettings, updatePhotorealSettings } from './photoreal/photoreal-settings-store.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { cleanup, click, render } from '@/test/render.js';
import { useLiveRendering, useRasterLighting } from '@/components/viewer/useRasterLighting.js';
import { beforeSend, posthog, setAnalyticsOptOut } from './analytics.js';
import { cancelPhotorealStartRequest, holdPhotoreal, photorealActive, subscribePhotoreal, publishPhotorealStatus, requestPhotorealStart, stopPhotorealLazily } from './photoreal/photoreal-state.js';

afterEach(() => {
  cleanup();
  setAnalyticsOptOut(false);
  publishPhotorealStatus(false, false);
});

it('keeps only bounded render diagnostics and valid build attribution at before_send', () => {
  const safe = { mode: 'trace', outcome: 'empty', duration_ms: 120000, app_build_sha: '0420510ee4ab' };
  const extra = { model_id: 123, prompt: 'private', error: 'private', $current_url: 'private', token: 'private', image: 'private' };
  const transition = (properties: Record<string, unknown>) => beforeSend({ event: 'render_transition', properties });
  assert.deepEqual(transition({ ...safe, ...extra })?.properties, safe);
  for (const change of [{ mode: 'live' }, { outcome: 'private' }, { duration_ms: -1 }, { duration_ms: 120001 }]) {
    assert.equal(transition({ ...safe, ...change }), null);
  }
  const frame = { cpu_ms: 15, residency_miss: false };
  assert.deepEqual(beforeSend({ event: 'render_live_frame', properties: { ...frame, ...extra, app_build_sha: 'private' } })?.properties, frame);
  for (const cpu_ms of [NaN, 0.5, 1001, 'private']) {
    assert.equal(beforeSend({ event: 'render_live_frame', properties: { ...frame, cpu_ms } }), null);
  }
  setAnalyticsOptOut(true);
  assert.equal(transition(safe), null);
});

it('reports a cancelled Trace request once, even if controls load later', async t => {
  const capture = t.mock.method(posthog, 'capture', () => undefined);
  const pending = requestPhotorealStart();
  cancelPhotorealStartRequest();
  assert.equal(await pending, 'cancelled');
  const events = capture.mock.calls.filter(call => call.arguments[0] === 'render_transition');
  assert.equal(events.length, 1);
  assert.equal(events[0].arguments[1]?.mode, 'trace');
  assert.equal(events[0].arguments[1]?.outcome, 'cancelled');
});

function mountLive(setLiveRendering: (enabled: boolean, onExit?: () => void) => Promise<boolean>, blocked = false) {
  let timestamp = performance.now();
  const ref = { current: {
    setLiveRendering,
    getFrameStats: () => ({
      timestamp, cpuMs: 12.6, batchesNotResident: 1, drawCalls: 100, batchesDrawn: 2,
      batchesFrustumCulled: 0, batchesContributionCulled: 0, batchesAtLod1: 0,
      instancedDrawn: 0, instancedFrustumCulled: 0, instancedContributionCulled: 0,
    }),
  } };
  function Live() {
    const { realTime } = useLiveRendering(ref, true, blocked);
    return <span>{String(realTime)}</span>;
  }
  const release = holdPhotoreal();
  const ui = render(<Live />);
  return { ui, release, frame: () => { timestamp = performance.now(); } };
}

it('drops Live lighting when an incompatible layer arrives during or after activation (#13687)', async () => {
  for (const duringActivation of [false, true]) {
    let exit: (() => void) | undefined;
    const live = mountLive(async (enabled, onExit) => {
      if (enabled) exit = onExit;
      return true;
    });
    try {
      if (!duringActivation) {
        await act(async () => {});
        assert.equal(live.ui.textContent, 'true');
      }
      assert.ok(exit);
      act(exit);
      await act(async () => {});
      assert.equal(live.ui.textContent, 'false');
    } finally {
      cleanup();
      live.release();
    }
  }
});

it('Live teardown wins over a late setup and unsupported devices stay distinct', async t => {
  const capture = t.mock.method(posthog, 'capture', () => undefined);
  const live = mountLive(async () => true);
  cleanup();
  live.release();
  await Promise.resolve();
  const blocked = mountLive(async () => true, true);
  cleanup();
  blocked.release();
  const unsupported = mountLive(async () => false);
  await act(async () => {});
  cleanup();
  unsupported.release();
  assert.deepEqual(capture.mock.calls.map(call => call.arguments[1]?.outcome), ['cancelled', 'blocked', 'unsupported']);
});

it('keeps rejected setup details out of telemetry and caps start latency', async t => {
  const capture = t.mock.method(posthog, 'capture', () => undefined);
  t.mock.method(console, 'warn', () => undefined);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const live = mountLive(async enabled => {
    if (!enabled) return true;
    now = 150_000;
    throw new Error('private');
  });
  try {
    await act(async () => {});
    assert.equal(live.ui.textContent, 'false');
    assert.deepEqual(capture.mock.calls[0].arguments[1], { mode: 'live', outcome: 'failed', duration_ms: 120_000 });
  } finally {
    cleanup();
    live.release();
  }
});

it('reports returning from Trace without a second Live preparation', async t => {
  const capture = t.mock.method(posthog, 'capture', () => undefined);
  const live = mountLive(async () => true);
  try {
    await act(async () => {});
    act(() => publishPhotorealStatus(true, true));
    await act(async () => {
      const stopped = new Promise<void>(resolve => {
        const unsubscribe = subscribePhotoreal(() => {
          if (!photorealActive()) {
            unsubscribe();
            resolve();
          }
        });
      });
      stopPhotorealLazily();
      await stopped;
    });
    assert.deepEqual(capture.mock.calls.map(call => call.arguments[1]?.outcome), ['started', 'resumed']);
  } finally {
    cleanup();
    live.release();
  }
});

it('samples only fresh Live CPU snapshots, pauses for Trace and stops at the cap', async t => {
  const capture = t.mock.method(posthog, 'capture', () => undefined);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const live = mountLive(async () => true);
  try {
    await act(async () => {});
    assert.equal(live.ui.textContent, 'true');
    const tick = () => t.mock.timers.tick(10_000);
    tick();
    live.frame();
    tick();
    tick();
    act(() => publishPhotorealStatus(true, true));
    live.frame();
    tick();
    assert.deepEqual(capture.mock.calls.map(call => call.arguments[0]), ['render_transition', 'render_live_frame']);
    assert.deepEqual(capture.mock.calls[1].arguments[1], { cpu_ms: 13, residency_miss: true });
    act(() => publishPhotorealStatus(true, false));
    for (let i = 0; i < 14; i++) {
      live.frame();
      tick();
    }
    assert.equal(capture.mock.calls.length, 14);
  } finally {
    cleanup();
    live.release();
  }
});

it('reactivates Live and restores unchanged resolve options after device recovery', async () => {
  const activations: boolean[] = [];
  const options: object[] = [];
  const ref = { current: {
    getFrameStats: () => null,
    setLiveRendering: async (enabled: boolean) => { activations.push(enabled); return true; },
    setRasterResolveOptions: (value: object) => { options.push(value); },
  } };
  function RecoverableLive() {
    const [epoch, recover] = useState(0);
    const { realTime } = useLiveRendering(ref, true, false, epoch);
    useRasterLighting(ref, true, {}, epoch);
    return <button onClick={() => recover(epoch + 1)}>{realTime ? 'ready' : 'pending'}</button>;
  }
  const release = holdPhotoreal();
  try {
    const ui = render(<RecoverableLive />);
    await act(async () => {});
    assert.equal(ui.textContent, 'ready');
    click(ui.querySelector('button')!);
    await act(async () => {});
    assert.equal(ui.textContent, 'ready');
    assert.deepEqual(activations, [true, false, true]);
    assert.equal(options.length, 2);
    assert.deepEqual(options[1], options[0]);
  } finally {
    cleanup();
    release();
  }
});

it('#13846 keeps the Live manual sun until the study or time slider supplies a direction', () => {
  const settings = getPhotorealSettings();
  const { solarEnabled, solarSunDirection, envSunTimeEnabled } = useViewerStore.getState();
  function Probe() {
    const light = useRasterLighting({current:null}, true, {sunDirection:[0,1,0]});
    return <span>{JSON.stringify(light.sunDirection)}</span>;
  }
  try {
    updatePhotorealSettings({ sunSource: 'manual', sunElevationDeg: 30 });
    useViewerStore.setState({ solarEnabled: false, solarSunDirection: null, envSunTimeEnabled: false });
    const root = render(<Probe />);
    const manual = root.textContent;
    assert.notEqual(manual, '[0,1,0]');
    act(() => useViewerStore.setState({ solarEnabled: true }));
    assert.equal(root.textContent, manual);
    act(() => useViewerStore.setState({ envSunTimeEnabled: true }));
    assert.equal(root.textContent, '[0,1,0]');
    act(() => useViewerStore.setState({ envSunTimeEnabled: false }));
    assert.equal(root.textContent, manual);
    act(() => useViewerStore.setState({ solarSunDirection: [0, 1, 0] }));
    assert.equal(root.textContent, '[0,1,0]');
  } finally {
    cleanup();
    useViewerStore.setState({ solarEnabled, solarSunDirection, envSunTimeEnabled });
    updatePhotorealSettings(settings);
  }
});
