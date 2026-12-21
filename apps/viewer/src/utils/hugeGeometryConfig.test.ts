/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { configureDrawStream, getDrawStreamConfig, HUGE_GEOMETRY_DRAW_STREAM } from './drawStreamConfig.js';
import { configureGpuInstancing, isGpuInstancingEnabled } from './gpuInstancingConfig.js';
import { activePerfFlags, recordAppliedPerfFlag } from '../lib/perf/flags-applied.js';
import { forgetAppliedRenderPaths, isHugeGeometryEnabled } from './hugeGeometryConfig.js';

const g = globalThis as Record<string, unknown>;

function setSearch(search: string): void {
  Object.defineProperty(globalThis, 'location', { value: { search }, configurable: true, writable: true });
}

afterEach(() => {
  for (const name of ['__IFC_LITE_HUGE', '__IFC_LITE_GPU_INSTANCING']) delete g[name];
  recordAppliedPerfFlag('gpuInstancing', undefined);
  Reflect.deleteProperty(globalThis, 'location');
});

describe('huge-geometry umbrella', () => {
  it('is off with no flag set and leaves arenas and HLOD off while adaptive GPU instancing is on', () => {
    assert.equal(isHugeGeometryEnabled(), false);
    assert.deepEqual([getDrawStreamConfig().arena, getDrawStreamConfig().hlod], [false, false]);
    assert.equal(isGpuInstancingEnabled(), true);
  });

  it('turns on the stream\'s arenas and HLOD and keeps GPU instancing on, not the frame budget', () => {
    setSearch('?perf.huge=1');
    const config = getDrawStreamConfig();
    assert.deepEqual(config, { ...HUGE_GEOMETRY_DRAW_STREAM });
    assert.deepEqual([config.arena, config.hlod, config.bundles, config.budgetMs], [true, true, true, 0]);
    assert.equal(isGpuInstancingEnabled(), true);
  });

  it('lets each path flag turn one part off under the umbrella', () => {
    g.__IFC_LITE_HUGE = 1;
    setSearch('?m6.hlod=0&perf.gpuInstancing=0');
    const config = getDrawStreamConfig();
    assert.deepEqual([config.arena, config.hlod], [true, false]);
    assert.equal(isGpuInstancingEnabled(), false);
  });
});

describe('kill switch for GPU instancing under the umbrella', () => {
  const posthog = (values: Record<string, unknown>) => (key: string) => values[key];

  it('keeps adaptive GPU instancing on by default regardless of the retained PostHog binding', () => {
    assert.equal(isGpuInstancingEnabled(posthog({ 'perf-gpu-instancing': true })), true);
    assert.equal(isGpuInstancingEnabled(posthog({ 'perf-gpu-instancing': false })), true);
    assert.equal(isGpuInstancingEnabled(posthog({})), true);
  });

  it('lets the umbrella keep the path on', () => {
    setSearch('?perf.huge=1');
    assert.equal(isGpuInstancingEnabled(posthog({ 'perf-gpu-instancing': false })), true);
  });

  it('lets an explicit kill-switch flag disable the path', () => {
    setSearch('?perf.gpuInstancing=0');
    assert.equal(isGpuInstancingEnabled(posthog({ 'perf-gpu-instancing': true })), false);
  });
});

describe('telemetry arms report what the renderer applied', () => {
  const renderer = { setDrawStreamConfig() {}, setGpuInstancing: () => true };
  const log = console.log;

  it('reports no arm for a session that ran the default paths', () => {
    console.log = () => {};
    try { configureDrawStream(renderer); configureGpuInstancing(renderer); } finally { console.log = log; }
    assert.equal(activePerfFlags().gpuInstancing, undefined);
  });

  it('reports non-default umbrella and kill-switch paths', () => {
    setSearch('?perf.huge=1&perf.gpuInstancing=0');
    console.log = () => {};
    try { configureDrawStream(renderer); configureGpuInstancing(renderer); } finally { console.log = log; }
    const arms = activePerfFlags();
    assert.deepEqual([arms.gpuInstancing, arms.hugeGeometry], ['false', 'true']);
    assert.equal('drawStream' in arms, false, 'the always-on stream has no arm');
  });

  it('reports a refused switch as false (non-default)', () => {
    configureGpuInstancing({ setGpuInstancing: () => false });
    assert.equal(activePerfFlags().gpuInstancing, 'false');
  });

  it('forgets a torn-down renderer\'s paths, so a dead session\'s arm is not reported', () => {
    setSearch('?perf.gpuInstancing=0');
    console.log = () => {};
    try { configureDrawStream(renderer); configureGpuInstancing(renderer); } finally { console.log = log; }
    setSearch('');
    assert.equal(activePerfFlags().gpuInstancing, 'false', 'still the applied value while the renderer lives');
    forgetAppliedRenderPaths(); // Viewport teardown
    assert.equal(activePerfFlags().gpuInstancing, undefined);
  });

  it('keeps the default on for an unrecognised explicit value', () => {
    setSearch('?perf.huge=1&perf.gpuInstancing=maybe');
    assert.equal(isGpuInstancingEnabled(), true);
  });
});
