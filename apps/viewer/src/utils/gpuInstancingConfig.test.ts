/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { activePerfFlags, recordAppliedPerfFlag } from '../lib/perf/flags-applied.js';
import { configureGlobalInstancing, configureGpuInstancing, configureKeyedInstancing, isGpuInstancingEnabled, resetGlobalInstancingArm } from './gpuInstancingConfig.js';

const g = globalThis as Record<string, unknown>;

function setSearch(search: string): void {
  Object.defineProperty(globalThis, 'location', { value: { search }, configurable: true, writable: true });
}

afterEach(() => {
  delete g.__IFC_LITE_GPU_INSTANCING;
  delete g.__IFC_LITE_GLOBAL_INSTANCING;
  recordAppliedPerfFlag('globalInstancing', false); // the module's initial arm
  Reflect.deleteProperty(globalThis, 'location');
});

describe('GPU-driven instancing config', () => {
  it('is off with no flag set and leaves the renderer untouched', () => {
    assert.equal(isGpuInstancingEnabled(), false);
    const calls: [boolean, number | undefined][] = [];
    assert.equal(configureGpuInstancing({ setGpuInstancing: (on, minOccurrences) => { calls.push([on, minOccurrences]); return true; } }), false);
    assert.deepEqual(calls, []);
  });

  it('turns on from the URL param or the global', () => {
    setSearch('?perf.gpuInstancing=1');
    assert.equal(isGpuInstancingEnabled(), true);
    const calls: [boolean, number | undefined][] = [];
    assert.equal(configureGpuInstancing({ setGpuInstancing: (on, minOccurrences) => { calls.push([on, minOccurrences]); return true; } }), true);
    assert.deepEqual(calls, [[true, 16_384]]);
    Reflect.deleteProperty(globalThis, 'location');
    g.__IFC_LITE_GPU_INSTANCING = true;
    assert.equal(isGpuInstancingEnabled(), true);
  });

  it('reports a refused switch as off', () => {
    setSearch('?perf.gpuInstancing=1');
    assert.equal(configureGpuInstancing({ setGpuInstancing: () => false }), false);
  });

  it('lets an explicit global beat the URL param', () => {
    setSearch('?perf.gpuInstancing=1');
    g.__IFC_LITE_GPU_INSTANCING = 0;
    assert.equal(isGpuInstancingEnabled(), false);
  });
});

describe('keyed instancing config (#11390 follow-up)', () => {
  it('joins keyed records unless the global instance plan is explicitly killed', () => {
    for (const [search, on] of [['', true], ['?perf.globalInstancing=1', true], ['?perf.globalInstancing=0', false]] as const) {
      setSearch(search);
      const scene = { keyedInstancing: { enabled: !on } };
      assert.equal(configureKeyedInstancing(scene), on, search || 'unset');
      assert.equal(scene.keyedInstancing.enabled, on);
    }
  });
});

describe('global instance plan rollout', () => {
  const processor = () => ({} as { globalInstancing?: boolean; onGlobalInstancingDecision?: (applies: boolean) => void });

  it('uses the PostHog rollout with the plan off by default', () => {
    for (const value of [undefined, false, true]) {
      const p = processor();
      configureGlobalInstancing(p, { recordArm: true }, (key) => {
        assert.equal(key, 'perf-global-instancing');
        return value;
      });
      assert.equal(p.globalInstancing, value === true);
    }
  });

  it('respects an explicit URL param or global override', () => {
    const p = processor();
    setSearch('?perf.globalInstancing=0');
    configureGlobalInstancing(p, { recordArm: true }, () => { throw new Error('explicit override consulted PostHog'); });
    assert.equal(p.globalInstancing, false);
    Reflect.deleteProperty(globalThis, 'location');
    g.__IFC_LITE_GLOBAL_INSTANCING = 1;
    configureGlobalInstancing(p, { recordArm: true }, () => { throw new Error('explicit override consulted PostHog'); });
    assert.equal(p.globalInstancing, true);
  });

  it('reports the default arm before any load', () => {
    assert.equal(activePerfFlags().globalInstancing, undefined);
  });

  it('reports what the pool decided as the telemetry arm, from the default at each primary load', () => {
    const p = processor();
    setSearch('?perf.globalInstancing=1');
    configureGlobalInstancing(p, { recordArm: true });
    resetGlobalInstancingArm();
    assert.equal(activePerfFlags().globalInstancing, undefined, 'before a pool decision the load runs the default');
    p.onGlobalInstancingDecision?.(false);
    assert.equal(activePerfFlags().globalInstancing, undefined, 'a small file keeps the per-batch decision');
    p.onGlobalInstancingDecision?.(true);
    assert.equal(activePerfFlags().globalInstancing, 'true');
    resetGlobalInstancingArm();
    assert.equal(activePerfFlags().globalInstancing, undefined, 'a cache reopen or server load reports the default');
  });

  it('leaves the arm to the primary: a federated add plans but does not record', () => {
    const p = processor();
    setSearch('?perf.globalInstancing=1');
    configureGlobalInstancing(p, { recordArm: false });
    assert.equal(p.globalInstancing, true);
    assert.equal(p.onGlobalInstancingDecision, undefined);
  });

  it('never kills the keyed join from the switch: default users still join cached plan records', () => {
    const scene = { keyedInstancing: { enabled: false } };
    assert.equal(configureKeyedInstancing(scene), true);
  });
});
