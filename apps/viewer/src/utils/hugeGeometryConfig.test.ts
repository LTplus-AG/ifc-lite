/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { configureDrawStream, getDrawStreamConfig, HUGE_GEOMETRY_DRAW_STREAM } from './drawStreamConfig.js';
import { configureGpuInstancing, isGpuInstancingEnabled } from './gpuInstancingConfig.js';
import { activePerfFlags, recordAppliedPerfFlag } from '../lib/perf/flags-applied.js';
import { forgetAppliedRenderPaths, isHugeGeometryEnabled } from './hugeGeometryConfig.js';
import * as renderPaths from './hugeGeometryConfig.js';

const g = globalThis as Record<string, unknown>;

function setSearch(search: string): void {
  Object.defineProperty(globalThis, 'location', { value: { search }, configurable: true, writable: true });
}

afterEach(() => {
  for (const name of ['__IFC_LITE_HUGE', '__IFC_LITE_GPU_INSTANCING']) delete g[name];
  recordAppliedPerfFlag('gpuInstancing', undefined);
  recordAppliedPerfFlag('rasterHdr', false); // the seeded default: no renderer has initialised
  Reflect.deleteProperty(globalThis, 'location');
});

describe('huge-geometry umbrella', () => {
  it('is off with no flag set and leaves arenas, HLOD and GPU instancing off', () => {
    assert.equal(isHugeGeometryEnabled(), false);
    assert.deepEqual([getDrawStreamConfig().arena, getDrawStreamConfig().hlod], [false, false]);
    assert.equal(isGpuInstancingEnabled(), false);
  });

  it('turns on the stream\'s arenas and HLOD and GPU instancing, not the frame budget', () => {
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

  it('keeps the path off by default even when the retained PostHog binding has a value', () => {
    assert.equal(isGpuInstancingEnabled(posthog({ 'perf-gpu-instancing': true })), false);
  });

  it('keeps the path off when the retained PostHog binding is false or unset', () => {
    assert.equal(isGpuInstancingEnabled(posthog({ 'perf-gpu-instancing': false })), false);
    assert.equal(isGpuInstancingEnabled(posthog({})), false);
  });

  it('lets the umbrella turn on the path', () => {
    setSearch('?perf.huge=1');
    assert.equal(isGpuInstancingEnabled(posthog({ 'perf-gpu-instancing': false })), true);
  });

  it('lets an explicit flag beat the ramp', () => {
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

  it('reports the umbrella-applied paths as on (no PostHog re-read)', () => {
    setSearch('?perf.huge=1');
    console.log = () => {};
    try { configureDrawStream(renderer); configureGpuInstancing(renderer); } finally { console.log = log; }
    const arms = activePerfFlags();
    assert.deepEqual([arms.gpuInstancing, arms.hugeGeometry], ['true', 'true']);
    assert.equal('drawStream' in arms, false, 'the always-on stream has no arm');
  });

  it('reports a refused switch as off', () => {
    setSearch('?perf.gpuInstancing=1');
    configureGpuInstancing({ setGpuInstancing: () => false });
    assert.equal(activePerfFlags().gpuInstancing, undefined);
  });

  it('forgets a torn-down renderer\'s paths, so a dead session\'s arm is not reported', () => {
    setSearch('?perf.huge=1');
    console.log = () => {};
    try { configureDrawStream(renderer); configureGpuInstancing(renderer); } finally { console.log = log; }
    setSearch('');
    assert.equal(activePerfFlags().gpuInstancing, 'true', 'still the applied value while the renderer lives');
    forgetAppliedRenderPaths(); // Viewport teardown
    assert.equal(activePerfFlags().gpuInstancing, undefined);
  });

  it('keeps the umbrella for an unrecognised explicit value', () => {
    setSearch('?perf.huge=1&perf.gpuInstancing=maybe');
    assert.equal(isGpuInstancingEnabled(), true);
  });
});

describe('raster HDR viewport option (#12435)', () => {
  const options = () => renderPaths.viewportRendererOptions();

  it('builds the viewport renderer without the HDR target by default', () => {
    assert.deepEqual(options(), { rasterHdr: false });
    assert.equal(activePerfFlags().rasterHdr, undefined);
  });

  it('builds it with the HDR target under ?perf.rasterHdr=1 and reports the arm from init until teardown', () => {
    setSearch('?perf.rasterHdr=1');
    const built = options();
    assert.deepEqual(built, { rasterHdr: true });
    assert.equal(activePerfFlags().rasterHdr, undefined, 'no arm before init succeeds, so a failed init reports none despite the URL');
    renderPaths.recordAppliedRendererOptions(built); // Viewport, after renderer.init() resolves
    assert.equal(activePerfFlags().rasterHdr, 'true');
    forgetAppliedRenderPaths(); // Viewport teardown, URL unchanged
    assert.equal(activePerfFlags().rasterHdr, undefined, 'a torn-down renderer reports no arm');
  });

  it('keeps the direct canvas path for an unrecognised value', () => {
    setSearch('?perf.rasterHdr=maybe');
    assert.deepEqual(options(), { rasterHdr: false });
  });
});
