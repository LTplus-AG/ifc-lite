/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { subdividedBox } from './clash-bench-meshes.mjs';
import { generateClashBenchIfc } from './gen-clash-bench-ifc.mjs';
import { memDelta, updatePeak, withPeakTracking } from './clash-1gb-probe-env.mjs';
import { evaluateRenderer, evaluateTargetChecks, publishedCompleteResult } from './clash-1gb-probe-scenarios.mjs';
import { diffClashLists } from './clash-parity-probe.mjs';

describe('gen-clash-bench-ifc and clash probes', () => {
  it('generates deterministic IFC4 with expected flat, instanced, duplicate, and broad-pair counts', () => {
    const out1 = [], out2 = [];
    const s1 = generateClashBenchIfc((s) => out1.push(s), { bays: 20, seed: 42, psetsPerFlat: 1 });
    const s2 = generateClashBenchIfc((s) => out2.push(s), { bays: 20, seed: 42, psetsPerFlat: 1 });
    const text1 = out1.join('');
    assert.equal(text1, out2.join(''));
    assert.deepEqual(s1, s2);
    assert.equal(s1.flatElements, 80);
    assert.equal(s1.instancedElements, 181);
    assert.equal(s1.duplicateElements, 1);
    assert.equal(s1.prototypes, 9);
    assert.ok(s1.sampleBayBroadPairs >= 20, `expected >= 20 broad pairs/bay, got ${s1.sampleBayBroadPairs}`);
    const products = text1.split('\n').filter(line => /^#\d+=IFC(?:BEAM|WALL|SLAB|COLUMN|FLOWTERMINAL|PIPESEGMENT|PIPEFITTING|DUCTSEGMENT|DUCTFITTING|CABLECARRIERSEGMENT)\(/.test(line));
    assert.equal(products.length, s1.totalElements);
    for (const line of products) {
      const attrs = line.slice(line.indexOf('(') + 1, -2).split(',');
      assert.equal(attrs.length, line.includes('IFCFLOWTERMINAL') ? 8 : 9);
      assert.equal(attrs.at(-1), '$');
    }
    assert.ok(text1.startsWith('ISO-10303-21;\n'));
    assert.ok(text1.endsWith('ENDSEC;\nEND-ISO-10303-21;\n'));
  });

  it('#13287 closes each box edge with opposite orientations', () => {
    const { tris } = subdividedBox(0, 0, 0, 1, 1, 1, 3, 0);
    const edges = tris.flatMap(t => t.map((a, i) => [a, t[(i + 1) % 3]]));
    const directed = new Set(edges.map(([a, b]) => `${a}:${b}`));
    assert.equal(directed.size, edges.length);
    for (const [a, b] of edges) assert.ok(directed.has(`${b}:${a}`));
  });

  it('tracks high-water OS memory peaks and computes deltas', () => {
    let cur = { pssBytes: 100 * 2 ** 20, privateBytes: 90 * 2 ** 20, workingSetBytes: 110 * 2 ** 20, procCount: 2 };
    const tracker = withPeakTracking({ latest: () => cur, sampleNow: () => cur, stop: () => {} }, 60_000);
    try {
      tracker.resetPeak({ pssMiB: 100, privateMiB: 90, workingSetMiB: 110 });
      cur = { pssBytes: 340 * 2 ** 20, privateBytes: 310 * 2 ** 20, workingSetBytes: 350 * 2 ** 20, procCount: 4 };
      tracker.sampleNow();
      cur = { pssBytes: 120 * 2 ** 20, privateBytes: 100 * 2 ** 20, workingSetBytes: 130 * 2 ** 20, procCount: 2 };
      tracker.sampleNow();
      const peak = tracker.getPeak();
      updatePeak(peak, { pssMiB: 120, privateMiB: 100, workingSetMiB: 130 });
      assert.deepEqual(memDelta(peak, { pssMiB: 100, privateMiB: 90, workingSetMiB: 110 }), { pssMiB: 240, privateMiB: 220, workingSetMiB: 240 });
    } finally {
      tracker.stop();
    }
  });

  it('enforces all hard-target gates in evaluateTargetChecks', () => {
    const passResult = {
      env: { crossOriginIsolated: true, adapter: { vendor: 'nvidia' }, isSoftwareGpu: false },
      loadedBaselineOs: { pssMiB: 1500, privateMiB: 1400 },
      scenarios: {
        all: { ok: true, wallMs: 11_000, peakDeltaMiB: { pssMiB: 380 }, orbit: { elapsedMs: 11_000, fps: 58.2, medianCbMs: 0.2, maxDtMs: 18 } },
        cancel: { ok: true, cancelLatencyMs: 3.1, cancelWorkerSettleMs: 3.1 },
        leak3: { ok: true, run3MinusRun1MiB: { pssMiB: -12 } },
      },
    };
    const pass = evaluateTargetChecks(passResult, { coi: true, browser: 'chromium-hw' });
    assert.equal(Object.values(pass).every(Boolean), true);

    const failPeak = evaluateTargetChecks(
      { ...passResult, scenarios: { ...passResult.scenarios, all: { ...passResult.scenarios.all, peakDeltaMiB: { pssMiB: 600 } } } },
      { coi: true, browser: 'chromium-hw' },
    );
    assert.equal(failPeak.peakDeltaLe512MiB, false);
    assert.equal(evaluateTargetChecks({ ...passResult, scenarios: {} }, {}).scenariosRunOk, false);
    passResult.scenarios.cancel.cancelWorkerSettleMs = null;
    assert.equal(evaluateTargetChecks(passResult, {}).cancelLt100ms, false);
  });

  it('#13287 bounds a stalled renderer read', () =>
    assert.rejects(evaluateRenderer({ evaluate: () => new Promise(() => {}) }, () => 0, undefined, 5), /Renderer evaluation timed out/));
  it('#13287 requires fresh, complete publication even when both routes return no clashes', () => {
    const zero = { hasResult: true, seq: 2, clashCount: 0 };
    assert.equal(publishedCompleteResult(zero, 1), true);
    assert.equal(publishedCompleteResult(zero, 2), false);
    for (const invalid of [{ hasResult: false }, { error: 'unavailable' }, { truncated: { reason: 'limit' } }]) {
      assert.equal(publishedCompleteResult({ ...zero, ...invalid }, 1), false);
    }
  });

  it('detects signed-zero and ordering differences in diffClashLists', () => {
    const base = { id: 'c1', status: 'hard', severity: 'major', distanceKind: 'mesh', distance: -0, depthFloor: null, point: [0, 0, 0], bounds: null };
    for (const side of ['a', 'b']) {
      const tagged = { ...base, [side]: { tag: 'original' } };
      assert.equal(diffClashLists([tagged], [{ ...base, [side]: { tag: 'changed' } }]).length, 1);
    }
    const other = { ...base, id: 'c2' };
    assert.ok(diffClashLists([base, other], [other, base]).length > 0);
    assert.deepEqual(diffClashLists([base], [{ ...base }]), []);
    assert.equal(diffClashLists([base], [{ ...base, distance: 0 }]).length, 1);
  });
});
