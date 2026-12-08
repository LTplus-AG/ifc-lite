/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Clash results and decisions to the host: a run submitted on request, and
 * each review decision (open / resolved / accepted / ignored) handed over
 * with the findings of the run document the host stored, so the host can file
 * it. Decisions the host gives back are shown without being echoed.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clashReviewKey, validateAnyClashRunDocument, validateClashRunDocument, type Clash, type ClashResult, type AnyClashRunDocument } from '@ifc-lite/clash';
import { useViewerStore } from '@/store';
import { onClashRunComplete, clashRunSubmitAvailable, type ClashRunCompleteEvent, type ClashRunListenerOptions } from './host-run-listeners.js';
import { notifyClashRunComplete, type ClashRunHostContext } from './host-run-document.js';
import { setRunDocumentLoaderForTests } from './host-run-publish.js';
import { onClashDecision, resetClashDecisionsForTests, type ClashDecisionEvent } from './host-decisions.js';
import { applyClashDecisions } from './host-decisions-apply.js';
import { submitClashRunToHost } from './host-run-submit.js';
import { reviewOfChoice } from './review-choice.js';

const clash: Clash = {
  id: 'r1:m-arch:m-struct',
  a: { key: '0K7w7JN4X3Ae9wq8z_zF2v', ref: 10, model: 'm-arch', tag: 'IfcWall' },
  b: { key: '1hOSvn6df7F8_7GcBWlRGQ', ref: 20, model: 'm-struct', tag: 'IfcBeam' },
  rule: 'r1', status: 'hard', distance: -0.02, distanceKind: 'estimate',
  point: [0, 0, 0], bounds: { min: [0, 0, 0], max: [1, 1, 1] }, severity: 'major',
};
const result: ClashResult = {
  clashes: [clash],
  summary: { total: 1, byRule: {}, byTypePair: {}, bySeverity: { critical: 0, major: 1, minor: 0, info: 0 } },
  rulesRun: [{ id: 'r1', name: 'Walls vs beams', a: 'IfcWall*', b: 'IfcBeam*', mode: 'hard' }],
  settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
};
const models = new Map([['m-arch', { id: 'm-arch', name: 'arch.ifc' }], ['m-struct', { id: 'm-struct', name: 'struct.ifc' }]]);
const context: ClashRunHostContext = { models, presets: [], exclusions: new Set(), exclusionRules: [], tagInputs: null, rules: [], elementTypes: [] };
const SLOTS: ClashRunListenerOptions = {
  resolveSlot: (model) => ({ slot: model.id === 'm-arch' ? 'architecture' : 'structure', sha256: null }),
};
const LEGACY_KEY = clashReviewKey(clash);

const offs: Array<() => void> = [];
const documentOf = (event: ClashRunCompleteEvent | undefined): AnyClashRunDocument => {
  assert.ok(event?.ok, 'a document was delivered');
  return event.document;
};

beforeEach(() => {
  useViewerStore.setState({ clashReviews: new Map(), clashResult: null, clashRawResult: null, clashExclusions: [] });
});

afterEach(() => {
  for (const off of offs.splice(0)) off();
  resetClashDecisionsForTests();
});

describe('clash decisions to the host', () => {
  it('hands each decision over with the findings of the run document the host received', async () => {
    const runs: ClashRunCompleteEvent[] = [];
    const decisions: ClashDecisionEvent[] = [];
    offs.push(onClashRunComplete((event) => { runs.push(event); }, SLOTS));
    offs.push(onClashDecision((event) => { decisions.push(event); }, SLOTS));
    await notifyClashRunComplete(result, context);
    const document = documentOf(runs[0]);
    assert.equal(validateClashRunDocument(JSON.parse(JSON.stringify(document))).ok, true, 'document validates');

    const store = useViewerStore.getState();
    store.setClashReview(LEGACY_KEY, { status: 'resolved' });
    store.setClashReview(LEGACY_KEY, { status: 'accepted' });
    store.setClashReview(LEGACY_KEY, { status: 'accepted', disposition: 'ignored', comment: 'duplicate of a sleeve' }); // "Ignored" in the panel
    store.setClashReview(LEGACY_KEY, { status: 'open', comment: '' });
    assert.deepEqual(decisions.map((d) => [d.review.status, d.review.disposition]), [['resolved', undefined], ['accepted', undefined], ['accepted', 'ignored'], ['open', undefined]]);
    const ignored = decisions[2];
    assert.equal(ignored.legacyKey, LEGACY_KEY);
    assert.equal(ignored.review.comment, 'duplicate of a sleeve');
    assert.deepEqual(ignored.findings, [{ id: document.findings[0].id, key: document.findings[0].key }]);
    assert.ok(ignored.findings[0].key?.includes('architecture'), 'the slot-qualified key the host stored');
    assert.deepEqual(ignored.run, { runId: document.runId, createdAt: document.createdAt });
    assert.ok(Object.isFrozen(ignored));
    // A withdrawn decision (open, no comment) is still handed over, so the host can clear its copy.
    assert.equal(useViewerStore.getState().clashReviews.has(LEGACY_KEY), false);
  });

  it('names no run after a run whose document could not be built, rather than the older one', async () => {
    let fail = false;
    const options: ClashRunListenerOptions = { resolveSlot: (model) => { if (fail) throw new Error('resolver bug'); return SLOTS.resolveSlot!(model); } };
    const decisions: ClashDecisionEvent[] = [];
    offs.push(onClashRunComplete(() => {}, options));
    offs.push(onClashDecision((event) => { decisions.push(event); }, options));
    await notifyClashRunComplete(result, context);
    fail = true;
    await notifyClashRunComplete(result, context);
    useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'resolved' });
    assert.deepEqual(decisions[0].findings, []);
    assert.equal(decisions[0].run, null);
  });

  it('hands each listener its own copy of the findings, so edits never reach later decisions', async () => {
    const runs: ClashRunCompleteEvent[] = [];
    const decisions: ClashDecisionEvent[] = [];
    offs.push(onClashRunComplete((event) => { runs.push(event); }, SLOTS));
    // The host edits only the first event it gets, after noting the id it was given; the second must carry that id.
    let before = '';
    offs.push(onClashDecision((event) => {
      if (decisions.length === 0) { before = event.findings[0].id; (event.findings[0] as { id: string }).id = 'edited-by-host'; }
      decisions.push(event);
    }, SLOTS));
    await notifyClashRunComplete(result, context);
    useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'resolved' });
    useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'accepted' });
    assert.ok(before.length > 0 && before !== 'edited-by-host');
    assert.equal(decisions[1].findings[0].id, before, 'the id the host saw before its edit');
    assert.equal(before, documentOf(runs[0]).findings[0].id);
  });

  it('names no run after a run whose document builder failed to load, rather than the older one', async () => {
    const runs: ClashRunCompleteEvent[] = [];
    const decisions: ClashDecisionEvent[] = [];
    offs.push(onClashRunComplete((event) => { runs.push(event); }, SLOTS));
    offs.push(onClashDecision((event) => { decisions.push(event); }, SLOTS));
    await notifyClashRunComplete(result, context); // remembered
    setRunDocumentLoaderForTests(() => Promise.reject(new Error('chunk failed to load')));
    try {
      await notifyClashRunComplete(result, context);
    } finally {
      setRunDocumentLoaderForTests(null);
    }
    assert.equal(runs[1].ok, false);
    useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'resolved' });
    assert.deepEqual(decisions[0].findings, []);
    assert.equal(decisions[0].run, null);
  });

  it('never lets a builder chunk that loads late restore an older run over a newer one', async () => {
    const decisions: ClashDecisionEvent[] = [];
    offs.push(onClashRunComplete(() => {}, SLOTS));
    offs.push(onClashDecision((event) => { decisions.push(event); }, SLOTS));
    const real = () => import('./host-run-document.js');
    let releaseA: () => void = () => {};
    const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
    let calls = 0;
    setRunDocumentLoaderForTests(() => (++calls === 1 ? gateA.then(real) : real()));
    try {
      const clean: ClashResult = { ...result, clashes: [], summary: { ...result.summary, total: 0 } };
      const runA = notifyClashRunComplete(clean, context); // its chunk loads late
      await notifyClashRunComplete(result, context); // run B, delivered and remembered first
      releaseA();
      await runA; // run A's document arrives after run B started: delivered, but must not be remembered
    } finally {
      setRunDocumentLoaderForTests(null);
    }
    useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'resolved' });
    assert.equal(decisions[0].findings.length, 1, 'run B (one finding), not run A (a clean run)');
  });

  it('names no run while a newer run\'s document is still on its way', async () => {
    const decisions: ClashDecisionEvent[] = [];
    offs.push(onClashRunComplete(() => {}, SLOTS));
    offs.push(onClashDecision((event) => { decisions.push(event); }, SLOTS));
    await notifyClashRunComplete(result, context); // run A, remembered
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setRunDocumentLoaderForTests(() => gate.then(() => import('./host-run-document.js')));
    let runB: Promise<void> = Promise.resolve();
    try {
      runB = notifyClashRunComplete(result, context); // run B started, its builder not loaded yet
      useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'resolved' });
    } finally {
      release();
      await runB;
      setRunDocumentLoaderForTests(null);
    }
    assert.deepEqual([decisions[0].findings, decisions[0].run], [[], null], 'not run A');
    useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'accepted' });
    assert.equal(decisions[1].findings.length, 1, 'run B once its document arrived');
  });

  it('names no findings when no run document went to listeners with those options', () => {
    const decisions: ClashDecisionEvent[] = [];
    offs.push(onClashDecision((event) => { decisions.push(event); }, {}));
    useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'accepted' });
    assert.equal(decisions.length, 1);
    assert.deepEqual(decisions[0].findings, []);
    assert.equal(decisions[0].run, null);
  });

  it('shows the decisions the host gives back without echoing them', () => {
    const decisions: ClashDecisionEvent[] = [];
    offs.push(onClashDecision((event) => { decisions.push(event); }));
    assert.equal(applyClashDecisions([{ legacyKey: LEGACY_KEY, status: 'accepted', disposition: 'ignored', comment: 'not a clash' }]), 1);
    assert.deepEqual(decisions, []);
    const review = useViewerStore.getState().clashReviews.get(LEGACY_KEY);
    assert.deepEqual([review?.status, review?.disposition], ['accepted', 'ignored']);
    assert.equal(review?.comment, 'not a clash');
    // The user's own next decision is handed over again.
    useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'resolved' });
    assert.equal(decisions.length, 1);
  });

  for (const [label, input, reason] of [
    ['not a list', { legacyKey: 'x', status: 'open' }, /expects a list/],
    ['an entry that is not an object', ['x'], /\[0\] not an object/],
    ['a missing legacyKey', [{ status: 'open' }], /\[0\] legacyKey/],
    ['an empty legacyKey', [{ legacyKey: ' ', status: 'open' }], /\[0\] legacyKey/],
    ['an unknown status', [{ legacyKey: 'r a b', status: 'dismissed' }], /\[0\] status must be one of open, resolved, accepted/],
    ['the retired ignored status (send accepted + disposition)', [{ legacyKey: 'r a b', status: 'ignored' }], /\[0\] status must be one of open, resolved, accepted/],
    ['a disposition on a status other than accepted', [{ legacyKey: 'r a b', status: 'resolved', disposition: 'ignored' }], /\[0\] disposition must be 'ignored', with status 'accepted'/],
    ['an unknown disposition', [{ legacyKey: 'r a b', status: 'accepted', disposition: 'dismissed' }], /\[0\] disposition/],
    ['a comment that is not text', [{ legacyKey: 'r a b', status: 'open', comment: 3 }], /\[0\] comment/],
    ['one bad entry among good ones', [{ legacyKey: LEGACY_KEY, status: 'accepted' }, { legacyKey: 'r a b' }], /\[1\] status/],
  ] as const) {
    it(`refuses the whole list, writing nothing, for ${label}`, () => {
      assert.throws(() => applyClashDecisions(input as never), reason);
      assert.equal(useViewerStore.getState().clashReviews.size, 0, 'nothing written');
    });
  }

  it('counts a legacyKey and a comment in code points, as the published schema does (#12110)', () => {
    const emoji = '\u{1F600}';
    // 1024 emoji are 2048 UTF-16 code units, but 1024 code points: within the schema's maxLength, so taken.
    assert.equal(applyClashDecisions([{ legacyKey: emoji.repeat(1024), status: 'resolved', comment: emoji.repeat(2000) }]), 1);
    assert.throws(() => applyClashDecisions([{ legacyKey: emoji.repeat(1025), status: 'resolved' }]), /\[0\] legacyKey/);
    assert.throws(() => applyClashDecisions([{ legacyKey: 'r a b', status: 'open', comment: emoji.repeat(2001) }]), /\[0\] comment/);
  });

  it('a listener that throws does not stop the decision or the other listeners', () => {
    const decisions: ClashDecisionEvent[] = [];
    offs.push(onClashDecision(() => { throw new Error('host bug'); }));
    offs.push(onClashDecision((event) => { decisions.push(event); }));
    const saved = useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'resolved' });
    assert.equal(saved.ok, true);
    assert.equal(decisions.length, 1);
  });
});

describe('clash runs submitted on request: failures', () => {
  it('reports a submission whose document could not be built as failed, not submitted', async () => {
    const submitted: ClashRunCompleteEvent[] = [];
    offs.push(onClashRunComplete((event) => { submitted.push(event); }, { delivery: 'on-submit', resolveSlot: () => { throw new Error('host resolver bug'); } }));
    await notifyClashRunComplete(result, context);
    useViewerStore.setState({ clashRawResult: result, clashResult: result });
    assert.equal(await submitClashRunToHost(), 'failed');
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].ok, false);
  });
});

describe('clash runs submitted on request: with an exclusion enabled', () => {
  it('submits the run on screen, with the findings the exclusions leave', async () => {
    const submitted: ClashRunCompleteEvent[] = [];
    offs.push(onClashRunComplete((event) => { submitted.push(event); }, { ...SLOTS, delivery: 'on-submit' }));
    await notifyClashRunComplete(result, context);
    // The panel shows the raw run filtered by an exclusion: a new object, the same run.
    const exclusion = { id: 'x1', kind: 'elementPair' as const, a: clash.a.key, b: clash.b.key, label: 'pair', enabled: true, createdAt: 1 };
    useViewerStore.setState({ clashRawResult: result, clashResult: { ...result, clashes: [] }, clashExclusions: [exclusion] });
    assert.equal(await submitClashRunToHost(), 'submitted');
    const document = documentOf(submitted[0]);
    assert.deepEqual(document.findings, [], 'the excluded finding is left out, as on screen');
    assert.equal(document.manifest.exclusionRules?.length, 1, 'the exclusion in force at submit is recorded');
  });
});

describe('clash runs submitted on request: decisions between runs', () => {
  it('never names the last submitted run once a newer run is on screen', async () => {
    const options = { ...SLOTS, delivery: 'on-submit' as const };
    const decisions: ClashDecisionEvent[] = [];
    offs.push(onClashRunComplete(() => {}, options));
    offs.push(onClashDecision((event) => { decisions.push(event); }, options));
    await notifyClashRunComplete(result, context); // run A
    useViewerStore.setState({ clashRawResult: result, clashResult: result });
    assert.equal(await submitClashRunToHost(), 'submitted');
    useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'resolved' });
    assert.equal(decisions[0].findings.length, 1, 'a decision on the submitted run names its finding');
    const runB = { ...result };
    await notifyClashRunComplete(runB, context); // run B, not submitted
    useViewerStore.setState({ clashRawResult: runB, clashResult: runB });
    useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'accepted' });
    assert.deepEqual([decisions[1].findings, decisions[1].run], [[], null], 'not run A');
    assert.equal(await submitClashRunToHost(), 'submitted');
    useViewerStore.getState().setClashReview(LEGACY_KEY, { status: 'open' });
    assert.equal(decisions[2].findings.length, 1, 'run B once it was submitted');
  });
});

describe('clash runs submitted on request: the review decisions ride along', () => {
  it('keeps event.document version 1 (Ignored reads as accepted) and adds event.documentV2 only for an Ignored decision', async () => {
    const submitted: ClashRunCompleteEvent[] = [];
    offs.push(onClashRunComplete((event) => { submitted.push(event); }, { ...SLOTS, delivery: 'on-submit' }));
    await notifyClashRunComplete(result, context);
    useViewerStore.setState({ clashRawResult: result, clashResult: result });
    // "Ignored" in the panel: accepted + disposition 'ignored'.
    useViewerStore.getState().setClashReview(LEGACY_KEY, { ...reviewOfChoice('ignored'), comment: 'sleeve' });
    // A clock that moves on every read, so two copies built from two readings would differ
    // (mock.timers would freeze it and hand both readings the same instant).
    const RealDate = Date;
    let tick = 0;
    globalThis.Date = class extends RealDate {
      constructor(...args: unknown[]) {
        if (args.length === 0) super(RealDate.UTC(2026, 10, 30) + tick++);
        else super(...(args as [string]));
      }
    } as unknown as DateConstructor;
    try {
      assert.equal(await submitClashRunToHost(), 'submitted');
    } finally {
      globalThis.Date = RealDate;
    }
    const ignored = submitted[0];
    assert.ok(ignored.ok);
    // Existing callbacks see the version 1 document they always got: the decision, as accepted.
    assert.equal(ignored.document.version, 1);
    assert.deepEqual(ignored.document.findings[0].review, { status: 'accepted', comment: 'sleeve', updatedAt: ignored.document.findings[0].review?.updatedAt });
    assert.equal(validateClashRunDocument(JSON.parse(JSON.stringify(ignored.document))).ok, true);
    // The Ignored decision is visible in documentV2 only.
    assert.ok(ignored.documentV2);
    assert.equal(ignored.documentV2.version, 2);
    assert.equal(ignored.documentV2.findings[0].review?.disposition, 'ignored');
    assert.equal(ignored.documentV2.findings[0].id, ignored.document.findings[0].id, 'the same run');
    assert.equal(ignored.documentV2.createdAt, ignored.document.createdAt, 'one creation time for both copies');
    assert.equal(validateAnyClashRunDocument(JSON.parse(JSON.stringify(ignored.documentV2))).ok, true);
    // Plain Accepted: the decision rides along in version 1, and there is no documentV2.
    useViewerStore.getState().setClashReview(LEGACY_KEY, reviewOfChoice('accepted'));
    assert.equal(await submitClashRunToHost(), 'submitted');
    const accepted = submitted[1];
    assert.ok(accepted.ok);
    assert.equal(accepted.document.version, 1);
    assert.equal(accepted.document.findings[0].review?.status, 'accepted');
    assert.equal(accepted.documentV2, undefined);
  });
});

describe('clash runs submitted on request: a finding without a slot-qualified key', () => {
  it('still carries its Ignored decision, looked up by the key the clash panel uses', async () => {
    // The same GlobalId twice in one model makes the pair ambiguous: the finding gets no slot-qualified key.
    const ambiguous: Clash = { ...clash, a: { ...clash.a, keyAmbiguous: true } };
    const run: ClashResult = { ...result, clashes: [ambiguous] };
    const submitted: ClashRunCompleteEvent[] = [];
    offs.push(onClashRunComplete((event) => { submitted.push(event); }, { ...SLOTS, delivery: 'on-submit' }));
    await notifyClashRunComplete(run, context);
    useViewerStore.setState({ clashRawResult: run, clashResult: run });
    useViewerStore.getState().setClashReview(clashReviewKey(ambiguous), { ...reviewOfChoice('ignored'), comment: 'duplicate' });
    assert.equal(await submitClashRunToHost(), 'submitted');
    const event = submitted[0];
    assert.ok(event.ok);
    assert.equal(event.document.findings[0].key, null, 'no slot-qualified key');
    assert.equal(event.document.findings[0].review?.status, 'accepted');
    assert.equal(event.documentV2?.findings[0].review?.disposition, 'ignored', 'the decision is not lost');
  });
});

describe('clash runs submitted on request: a host that registers late', () => {
  it('can be handed the run already on screen', async () => {
    await notifyClashRunComplete(result, context); // published before any host listened
    useViewerStore.setState({ clashRawResult: result, clashResult: result });
    const submitted: ClashRunCompleteEvent[] = [];
    offs.push(onClashRunComplete((event) => { submitted.push(event); }, { ...SLOTS, delivery: 'on-submit' }));
    assert.equal(await submitClashRunToHost(), 'submitted');
    assert.equal(documentOf(submitted[0]).findings.length, 1);
  });
});

describe('clash runs submitted on request', () => {
  it('delivers an on-submit listener nothing at publish, and the run on screen when the user submits', async () => {
    const everyRun: ClashRunCompleteEvent[] = [];
    const submitted: ClashRunCompleteEvent[] = [];
    assert.equal(clashRunSubmitAvailable(), false);
    offs.push(onClashRunComplete((event) => { everyRun.push(event); }));
    offs.push(onClashRunComplete((event) => { submitted.push(event); }, { ...SLOTS, delivery: 'on-submit' }));
    assert.equal(clashRunSubmitAvailable(), true);

    assert.equal(await submitClashRunToHost(), 'no-run', 'nothing published yet');
    await notifyClashRunComplete(result, context);
    assert.equal(everyRun.length, 1);
    assert.equal(submitted.length, 0);

    // The panel must show this run: a cleared result is not submitted.
    assert.equal(await submitClashRunToHost(), 'no-run');
    useViewerStore.setState({ clashRawResult: result, clashResult: result });
    assert.equal(await submitClashRunToHost(), 'submitted');
    assert.equal(everyRun.length, 1, 'the every-run listener is not called again');
    const document = documentOf(submitted[0]);
    assert.equal(validateClashRunDocument(JSON.parse(JSON.stringify(document))).ok, true, 'document validates');
    assert.deepEqual(document.manifest.slots.map((slot: { slot: string }) => slot.slot), ['architecture', 'structure']);
  });
});
