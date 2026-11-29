/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The stale-run invariant (lib/clash/host-run-state.ts), as a matrix: for
 * both listener modes and every timing of a decision around a new run, a
 * decision is attributed to the run whose document is current, or to none,
 * and never to an earlier run.
 *
 * Run A has no findings (a clean run); run B has one. A decision attributed
 * to A therefore names no finding but run A; one attributed to B names B's.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clashReviewKey, type Clash, type ClashResult } from '@ifc-lite/clash';
import { useViewerStore } from '@/store';
import { onClashRunComplete, type ClashRunCompleteEvent, type ClashRunListenerOptions } from './host-run-listeners.js';
import { notifyClashRunComplete, type ClashRunHostContext } from './host-run-document.js';
import { setRunDocumentLoaderForTests } from './host-run-publish.js';
import { onClashDecision, resetClashDecisionsForTests, type ClashDecisionEvent } from './host-decisions.js';
import { submitClashRunToHost } from './host-run-submit.js';

const clash: Clash = {
  id: 'r1:arch:struct',
  a: { key: '0K7w7JN4X3Ae9wq8z_zF2v', ref: 10, model: 'arch', tag: 'IfcWall' },
  b: { key: '1hOSvn6df7F8_7GcBWlRGQ', ref: 20, model: 'struct', tag: 'IfcBeam' },
  rule: 'r1', status: 'hard', distance: -0.02, distanceKind: 'estimate',
  point: [0, 0, 0], bounds: { min: [0, 0, 0], max: [1, 1, 1] }, severity: 'major',
};
const base: ClashResult = {
  clashes: [clash],
  summary: { total: 1, byRule: {}, byTypePair: {}, bySeverity: { critical: 0, major: 1, minor: 0, info: 0 } },
  rulesRun: [{ id: 'r1', name: 'Walls vs beams', a: 'IfcWall*', b: 'IfcBeam*', mode: 'hard' }],
  settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
};
const runA: ClashResult = { ...base, clashes: [], summary: { ...base.summary, total: 0 } };
const runB: ClashResult = { ...base };
const models = new Map([['arch', { id: 'arch', name: 'arch.ifc' }], ['struct', { id: 'struct', name: 'struct.ifc' }]]);
const context: ClashRunHostContext = { models, presets: [], exclusions: new Set(), exclusionRules: [], tagInputs: null, rules: [], elementTypes: [] };
const KEY = clashReviewKey(clash);

type Mode = 'every-run' | 'on-submit';
type Expect = 'A' | 'B' | 'pending';

const offs: Array<() => void> = [];
let decisions: ClashDecisionEvent[];
let runs: ClashRunCompleteEvent[];
let options: ClashRunListenerOptions;
let decideFromResolver = false;

function decide(): void {
  useViewerStore.getState().setClashReview(KEY, { status: decisions.length % 2 ? 'accepted' : 'resolved' });
}

/** Publish a run and, for an on-submit listener, submit it: what "the host was handed it" means in each mode. */
async function hand(mode: Mode, result: ClashResult): Promise<void> {
  await notifyClashRunComplete(result, context);
  useViewerStore.setState({ clashRawResult: result, clashResult: result });
  if (mode === 'on-submit') assert.equal(await submitClashRunToHost(), 'submitted');
}

function gatedLoader(): { release: () => void } {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  setRunDocumentLoaderForTests(() => gate.then(() => import('./host-run-document.js')));
  return { release };
}

const TIMINGS: Array<{ name: string; expect: Expect; run: (mode: Mode) => Promise<void> }> = [
  {
    name: 'a decision before the new run names the run the host has',
    expect: 'A',
    run: async (mode) => { await hand(mode, runA); decide(); },
  },
  {
    name: 'a decision while the new run\'s builder chunk loads names no run',
    expect: 'pending',
    run: async (mode) => {
      await hand(mode, runA);
      const { release } = gatedLoader();
      let handing: Promise<void> = Promise.resolve();
      try {
        handing = hand(mode, runB);
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
        decide();
      } finally { release(); await handing; setRunDocumentLoaderForTests(null); }
    },
  },
  {
    name: 'a decision while the new run\'s document is built names no run',
    expect: 'pending',
    // The slot resolver runs while the new run's document is prepared: a decision taken there.
    run: async (mode) => { await hand(mode, runA); decideFromResolver = true; await hand(mode, runB); },
  },
  {
    name: 'a decision after the new run\'s document is built names the new run',
    expect: 'B',
    run: async (mode) => { await hand(mode, runA); await hand(mode, runB); decide(); },
  },
  {
    name: 'a builder chunk that loads late for the old run never restores it',
    expect: 'B',
    run: async (mode) => {
      await notifyClashRunComplete(runA, context);
      useViewerStore.setState({ clashRawResult: runA, clashResult: runA });
      const { release } = gatedLoader();
      const lateA = mode === 'on-submit' ? submitClashRunToHost().then(() => undefined) : notifyClashRunComplete(runA, context);
      setRunDocumentLoaderForTests(null);
      await hand(mode, runB);
      release();
      await lateA;
      decide();
    },
  },
];

beforeEach(() => {
  decisions = [];
  runs = [];
  decideFromResolver = false;
  useViewerStore.setState({ clashReviews: new Map(), clashResult: null, clashRawResult: null, clashExclusions: [] });
});

afterEach(() => {
  for (const off of offs.splice(0)) off();
  resetClashDecisionsForTests();
  setRunDocumentLoaderForTests(null);
});

describe('a decision is never attributed to an earlier run', () => {
  for (const mode of ['every-run', 'on-submit'] as const) {
    for (const timing of TIMINGS) {
      it(`${mode}: ${timing.name}`, async () => {
        options = {
          delivery: mode,
          resolveSlot: (model) => {
            if (decideFromResolver) { decideFromResolver = false; decide(); }
            return { slot: model.id, sha256: null };
          },
        };
        offs.push(onClashRunComplete((event) => { runs.push(event); }, options));
        offs.push(onClashDecision((event) => { decisions.push(event); }, options));
        await timing.run(mode);
        const decision = decisions.at(-1);
        assert.ok(decision, 'a decision was delivered');
        const delivered = runs.filter((event) => event.ok).map((event) => (event.ok ? event.document : null)!);
        const documentA = delivered.find((doc) => doc.findings.length === 0);
        const documentB = delivered.find((doc) => doc.findings.length === 1);
        if (timing.expect === 'pending') {
          assert.equal(decision.attribution, 'run-pending');
          assert.deepEqual([decision.findings, decision.run], [[], null]);
        } else if (timing.expect === 'A') {
          assert.equal(decision.attribution, 'run');
          assert.deepEqual(decision.findings, [], 'run A has no finding for it');
          assert.deepEqual(decision.run, { runId: documentA!.runId, createdAt: documentA!.createdAt });
        } else {
          assert.equal(decision.attribution, 'run');
          assert.deepEqual(decision.findings, [{ id: documentB!.findings[0].id, key: documentB!.findings[0].key }], 'run B\'s finding');
        }
      });
    }
  }

  it('on-submit: a decision on a published run that is not submitted yet names no run', async () => {
    options = { delivery: 'on-submit', resolveSlot: (model) => ({ slot: model.id, sha256: null }) };
    offs.push(onClashRunComplete(() => {}, options));
    offs.push(onClashDecision((event) => { decisions.push(event); }, options));
    await hand('on-submit', runA);
    await notifyClashRunComplete(runB, context); // published, not submitted
    decide();
    assert.equal(decisions.at(-1)?.attribution, 'run-pending');
  });

  it('a decision listener whose run listener has gone never names the earlier run', async () => {
    options = { resolveSlot: (model) => ({ slot: model.id, sha256: null }) };
    const offRun = onClashRunComplete(() => {}, options);
    offs.push(onClashDecision((event) => { decisions.push(event); }, options));
    await notifyClashRunComplete(runA, context); // run A delivered while the run listener was there
    offRun(); // the host keeps only its decision listener
    await notifyClashRunComplete(runB, context); // run B published: nothing starts a run for these options
    decide();
    assert.deepEqual([decisions.at(-1)?.attribution, decisions.at(-1)?.run], ['run-pending', null]);
  });

  describe('whichever listeners exist', () => {
    const LISTENER_ROWS: Array<{ name: string; run: () => Promise<{ attribution: string; findings: number }> }> = [
      {
        name: 'a decision listener only (no run listener ever): no run, before and after a publish',
        run: async () => {
          options = {};
          offs.push(onClashDecision((event) => { decisions.push(event); }, options));
          await notifyClashRunComplete(runB, context);
          decide();
          return { attribution: decisions.at(-1)!.attribution, findings: decisions.at(-1)!.findings.length };
        },
      },
      {
        name: 'the run listener removed mid-session: the next run is pending, never the earlier one',
        run: async () => {
          options = {};
          const offRun = onClashRunComplete(() => {}, options);
          offs.push(onClashDecision((event) => { decisions.push(event); }, options));
          await notifyClashRunComplete(runB, context);
          offRun();
          await notifyClashRunComplete(runA, context);
          decide();
          return { attribution: decisions.at(-1)!.attribution, findings: decisions.at(-1)!.findings.length };
        },
      },
      {
        name: 'listeners added after a run: no run until one is delivered to them, then that run',
        run: async () => {
          await notifyClashRunComplete(runA, context); // nobody listening
          options = {};
          offs.push(onClashRunComplete(() => {}, options));
          offs.push(onClashDecision((event) => { decisions.push(event); }, options));
          decide();
          assert.equal(decisions.at(-1)!.attribution, 'no-run');
          await notifyClashRunComplete(runB, context);
          decide();
          return { attribution: decisions.at(-1)!.attribution, findings: decisions.at(-1)!.findings.length };
        },
      },
    ];
    const EXPECTED = [{ attribution: 'no-run', findings: 0 }, { attribution: 'run-pending', findings: 0 }, { attribution: 'run', findings: 1 }];
    LISTENER_ROWS.forEach((row, i) => {
      it(row.name, async () => { assert.deepEqual(await row.run(), EXPECTED[i]); });
    });
  });

  it('a decision with no run ever delivered says so', () => {
    offs.push(onClashDecision((event) => { decisions.push(event); }, {}));
    decide();
    assert.deepEqual([decisions[0].attribution, decisions[0].findings, decisions[0].run], ['no-run', [], null]);
  });
});
