/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Matching logic of the queue shadow comparison (scripts/queue/shadow-compare.mjs).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MINUTE,
  botTimeline,
  candidateQueries,
  classifyTitle,
  compare,
  excludeForeign,
  inQueueSince,
  mergifyEpisodes,
  parseDecisionDetail,
  parseMergifyPayload,
  stateAt,
  summarize,
} from './lib/shadow-compare.mjs';

const T0 = Date.parse('2026-12-03T22:00:00Z');
const at = (min) => T0 + min * MINUTE;
const isoAt = (min) => new Date(at(min)).toISOString();
const payload = (p) => `<!---\nDO NOT EDIT\n-*- Mergify Payload -*-\n${JSON.stringify({ version: 1, ...p })}\n-*- Mergify Payload End -*-\n-->\n\n### status`;

test('classifyTitle maps every Queue check title the planner writes', () => {
  assert.equal(classifyTitle('Queued (report-only): position 3 of 8').state, 'queued');
  assert.equal(classifyTitle('Queued: position 1 of 2 (queue paused: x)').state, 'queued');
  assert.equal(classifyTitle('Testing in queue/main/b-0001 (1 ahead)').state, 'testing');
  assert.equal(classifyTitle('Building queue/main/b-0002').state, 'testing');
  assert.deepEqual(classifyTitle('Waiting: CLA pending'), { state: 'waiting', reason: 'CLA pending' });
  assert.equal(classifyTitle('Workflow change: waiting for maintainer confirmation (/queue approve-workflows)').state, 'held');
  assert.equal(classifyTitle('Held: admission decision says hold').state, 'held');
  assert.equal(classifyTitle('Ejected (pr). Push a fix to requeue').state, 'ejected');
  assert.deepEqual(classifyTitle('Not queued: removed from the queue'), { state: 'out', reason: 'removed from the queue' });
  assert.equal(classifyTitle('something new').state, 'other');
});

test('parseDecisionDetail reads D1 queueCheck rows', () => {
  assert.deepEqual(parseDecisionDetail('#12410: Waiting: CLA pending'), { pr: 12410, title: 'Waiting: CLA pending' });
  assert.equal(parseDecisionDetail('shadow buildBatch'), null);
});

test('mergifyEpisodes keeps comments that entered the queue, with the dequeue reason', () => {
  assert.equal(parseMergifyPayload('no payload'), null);
  assert.equal(parseMergifyPayload('-*- Mergify Payload -*- {broken -*- Mergify Payload End -*-'), null);
  const eps = mergifyEpisodes(1, [
    { id: 2, body: payload({ state: 'merged', queued_at: isoAt(60), left_at: isoAt(120) }) },
    { id: 1, body: payload({ state: 'dequeued', queued_at: isoAt(0), left_at: isoAt(30), dequeue_reason: { code: 'CHECKS_FAILED', label: 'checks failed', checks: ['Build + WASM + Rust + Node'] } }) },
    { id: 3, body: 'Queue requested — the merge queue status continues in this comment' },
    { id: 4, body: payload({ state: 'waiting', queued_at: null }) },
  ]);
  assert.equal(eps.length, 2);
  assert.deepEqual(eps.map((e) => e.commentId), [1, 2], 'sorted by queued_at');
  assert.equal(eps[0].reason, 'CHECKS_FAILED');
  assert.equal(eps[0].reasonText, 'checks failed: Build + WASM + Rust + Node');
  assert.equal(eps[1].leftAt, at(120));
});

test('excludeForeign removes the second Worker\'s posts, one check per D1 row, only after the row\'s tick start', () => {
  const checks = [
    { pr: 1, at: at(0) + 30_000, title: 'Queued (report-only): position 5 of 5' }, // foreign, 30 s after its tick
    { pr: 1, at: at(0) + 40_000, title: 'Queued (report-only): position 5 of 5' }, // same title, ours
    { pr: 1, at: at(10), title: 'Queued (report-only): position 1 of 12' }, // ours
    { pr: 2, at: at(0) - 5_000, title: 'Waiting: CLA pending' }, // before the foreign tick: ours
  ];
  const foreign = [
    { pr: 1, at: at(0), title: 'Queued (report-only): position 5 of 5' },
    { pr: 2, at: at(0), title: 'Waiting: CLA pending' },
    { pr: 3, at: at(0), title: 'Queued (report-only): position 1 of 1' }, // nothing to claim
  ];
  const r = excludeForeign(checks, foreign);
  assert.equal(r.dropped, 1);
  assert.deepEqual(r.kept.map((c) => c.at), [at(0) - 5_000, at(0) + 40_000, at(10)]);
});

test('excludeForeign gives each foreign row the post at its typical lag, not the earliest identical one (review r4801615967)', () => {
  // Production posted "position 2 of 9" 5 s after the foreign tick started;
  // the foreign Worker posted the same title at its usual 30 s. A greedy
  // earliest match would drop production's post and keep the foreign one.
  const title = 'Queued (report-only): position 2 of 9';
  const checks = [
    { pr: 7, at: at(0) + 5_000, title, who: 'prod' },
    { pr: 7, at: at(0) + 30_000, title, who: 'foreign' },
    // Rows with a single candidate set the typical lag (30 s).
    { pr: 8, at: at(5) + 30_000, title: 'Waiting: CLA pending', who: 'foreign' },
    { pr: 9, at: at(6) + 31_000, title: 'Waiting: CLA pending', who: 'foreign' },
  ];
  const foreign = [
    { pr: 7, at: at(0), title },
    { pr: 8, at: at(5), title: 'Waiting: CLA pending' },
    { pr: 9, at: at(6), title: 'Waiting: CLA pending' },
  ];
  const r = excludeForeign(checks, foreign);
  assert.equal(r.dropped, 3);
  assert.equal(r.typicalLagMs, 30_000);
  assert.deepEqual(r.kept.map((c) => c.who), ['prod']);
  // Same answer whatever the input order.
  const again = excludeForeign([...checks].reverse(), [...foreign].reverse());
  assert.deepEqual(again.kept.map((c) => c.at), r.kept.map((c) => c.at));
  // With no unambiguous row, expectedLagMs decides.
  const alone = excludeForeign(checks.slice(0, 2), foreign.slice(0, 1), { expectedLagMs: 30_000 });
  assert.deepEqual(alone.kept.map((c) => c.who), ['prod']);
});

test('candidateQueries also finds PRs that lost the queue label in the window (review r4801615757)', () => {
  const qs = candidateQueries({ repo: 'o/r', labels: ['queue', 'mergify-trial'], from: Date.parse('2026-12-03T21:48:00Z'), to: Date.parse('2026-12-04T12:00:00Z') });
  assert.ok(qs.includes('repo:o/r is:pr commenter:app/mergify updated:>=2026-12-03'));
  assert.ok(qs.includes('repo:o/r is:pr label:mergify-trial updated:>=2026-12-03'));
  assert.ok(qs.includes('repo:o/r is:pr is:merged merged:2026-12-03..2026-12-04'));
});

test('botTimeline drops the closing check of a tick that read the PR just after its merge, and mergeability blips', () => {
  // #12522: merged 23:39:17; the tick that started ~23:39:16 posted "removed" at 23:39:49.
  const closedAt = at(100);
  const tl = botTimeline(
    [
      { at: at(10), title: 'Queued (report-only): position 2 of 9' },
      { at: at(50), title: 'Waiting: GitHub is computing mergeability' },
      { at: closedAt - 1_000, title: 'Not queued: removed from the queue' },
      { at: closedAt + 30_000, title: 'Not queued: removed from the queue' },
    ],
    { mergedAt: closedAt },
  );
  assert.deepEqual(tl.map((d) => d.state), ['queued']);
  assert.equal(stateAt(tl, closedAt).state, 'queued');
  // An earlier "removed" (the PR really left the bot's queue) stays.
  const early = botTimeline([{ at: at(10), title: 'Queued (report-only): x' }, { at: at(20), title: 'Not queued: removed from the queue' }], { mergedAt: closedAt });
  assert.equal(stateAt(early, closedAt).state, 'out');
  // A PR closed without merging keeps a removal posted next to the closure (review r4801825351).
  const unmerged = botTimeline([{ at: at(10), title: 'Queued (report-only): x' }, { at: closedAt - 1_000, title: 'Not queued: removed from the queue' }], { mergedAt: null });
  assert.equal(stateAt(unmerged, closedAt).state, 'out');
});

test('stateAt and inQueueSince use decisions posted before the window (the bot posts only on change)', () => {
  const tl = botTimeline([
    { at: at(-3000), title: 'Waiting: 1 unresolved review thread' },
    { at: at(-2000), title: 'Queued (report-only): position 4 of 9' },
    { at: at(-1000), title: 'Queued (report-only): position 1 of 9' },
  ]);
  assert.equal(stateAt(tl, at(0)).state, 'queued');
  assert.equal(inQueueSince(tl, at(0)), at(-2000));
  assert.equal(stateAt(tl, at(-4000)), null);
});

function scenario() {
  const prs = new Map([
    [1, { open: false, labelled: true, closedAt: at(120), mergedAt: at(120) }], // merged, bot queued: match
    [2, { open: false, labelled: true, closedAt: at(130), mergedAt: at(130) }], // merged, bot waiting on CLA: mismatch
    [3, { open: true, labelled: true, closedAt: null }], // CI dequeue, bot still queued: shadow-blind
    [4, { open: true, labelled: true, closedAt: null }], // bot queued, Mergify never: snapshot mismatch
    [5, { open: true, labelled: true, closedAt: null }], // label removed: dequeue, bot out: match
  ]);
  const episodes = [
    { pr: 1, state: 'merged', queuedAt: at(5), leftAt: at(120), reason: null, reasonText: null },
    { pr: 2, state: 'merged', queuedAt: at(10), leftAt: at(130), reason: null, reasonText: null },
    { pr: 3, state: 'dequeued', queuedAt: at(20), leftAt: at(90), reason: 'CHECKS_FAILED', reasonText: 'checks failed' },
    { pr: 5, state: 'dequeued', queuedAt: at(30), leftAt: at(60), reason: 'PR_UNQUEUED', reasonText: null },
  ];
  const bot = new Map([
    [1, [{ at: at(2), title: 'Queued (report-only): position 1 of 3' }, { at: at(120) + 30_000, title: 'Not queued: removed from the queue' }]],
    [2, [{ at: at(11), title: 'Waiting: CLA pending' }]],
    [3, [{ at: at(25), title: 'Queued (report-only): position 2 of 3' }]],
    [4, [{ at: at(40), title: 'Queued (report-only): position 3 of 3' }]],
    [5, [{ at: at(30), title: 'Queued (report-only): position 3 of 3' }, { at: at(61), title: 'Not queued: removed from the queue' }]],
  ]);
  return { prs, episodes, bot };
}

test('compare: merges, entries, dequeues and the end snapshot', () => {
  const { prs, episodes, bot } = scenario();
  const rows = compare({ episodes, bot, prs, from: at(0), to: at(200) });
  const pick = (kind, pr) => rows.find((r) => r.kind === kind && r.pr === pr);

  assert.equal(pick('merge', 1).verdict, 'match');
  assert.equal(pick('enter', 1).verdict, 'match');
  assert.equal(pick('enter', 1).lagMin, -3, 'the bot was ready 3 min before Mergify queued');

  assert.equal(pick('merge', 2).verdict, 'mismatch');
  assert.equal(pick('merge', 2).bot, 'waiting (CLA pending)');
  assert.equal(pick('enter', 2).verdict, 'mismatch');

  assert.equal(pick('dequeue', 3).verdict, 'shadow-blind');
  assert.equal(pick('snapshot', 3).verdict, 'shadow-blind');
  assert.equal(pick('snapshot', 4).verdict, 'mismatch');
  assert.equal(pick('dequeue', 5).verdict, 'match');
  assert.equal(pick('snapshot', 5).verdict, 'match');

  const s = summarize(rows, [at(100)]);
  assert.equal(s.cohorts.length, 2);
  assert.equal(s.cohorts[0].mismatches, 1, 'enter #2 before the split');
  assert.equal(s.cohorts[1].mismatches, 1, 'merge #2 after the split');
  assert.deepEqual(s.cohorts[1].count.merge, { match: 1, mismatch: 1, 'shadow-blind': 0, 'no-data': 0 });
  assert.deepEqual(s.snapshot, { total: 3, mismatches: 1, noData: 0, blind: 1 });
});

test('compare: an entry the bot reaches within the tolerance matches, later does not', () => {
  const prs = new Map([[9, { open: true, labelled: true, closedAt: null }]]);
  const episodes = [{ pr: 9, state: 'queued', queuedAt: at(0), leftAt: null, reason: null, reasonText: null }];
  const late = (min) => new Map([[9, [{ at: at(-5), title: 'Waiting: PR review signal pending' }, { at: at(min), title: 'Queued (report-only): position 1 of 1' }]]]);
  const row = (min) => compare({ episodes, bot: late(min), prs, from: at(-60), to: at(200), toleranceMs: 15 * MINUTE }).find((r) => r.kind === 'enter');
  assert.equal(row(10).verdict, 'match');
  assert.equal(row(10).lagMin, 10);
  assert.equal(row(20).verdict, 'mismatch');
  assert.equal(row(20).bot, 'waiting (PR review signal pending)');
});

test('a Mergify removal with no bot decision at all is no-data, not a match (review r4801734839)', () => {
  const prs = new Map([[11, { open: true, labelled: true, closedAt: null }]]);
  const episodes = [{ pr: 11, state: 'dequeued', queuedAt: at(0), leftAt: at(30), reason: 'PR_UNQUEUED', reasonText: null }];
  const rows = compare({ episodes, bot: new Map(), prs, from: at(-10), to: at(200), snapshot: false });
  const row = rows.find((r) => r.kind === 'dequeue');
  assert.equal(row.verdict, 'no-data');
  const s = summarize(rows);
  assert.equal(s.cohorts[0].count.dequeue['no-data'], 1);
  assert.equal(s.cohorts[0].mismatches, 2, 'the entry (no decision) and the no-data removal are both unexplained');
});

test('a removal matches when the bot left within the window, even if both queued it again later (review r4801825370)', () => {
  const prs = new Map([[12, { open: true, labelled: true, closedAt: null, mergedAt: null }]]);
  const episodes = [
    { pr: 12, state: 'dequeued', queuedAt: at(0), leftAt: at(30), reason: 'PR_UNQUEUED', reasonText: null },
    { pr: 12, state: 'queued', queuedAt: at(35), leftAt: null, reason: null, reasonText: null },
  ];
  const tl = (exits) => new Map([[12, [
    { at: at(-1), title: 'Queued (report-only): position 1 of 1' },
    ...(exits ? [{ at: at(31), title: 'Waiting: 1 unresolved review thread' }] : []),
    { at: at(36), title: 'Queued (report-only): position 1 of 1' },
  ]]]);
  const row = (exits) => compare({ episodes, bot: tl(exits), prs, from: at(-10), to: at(200), snapshot: false }).find((r) => r.kind === 'dequeue');
  assert.equal(row(true).verdict, 'match');
  assert.equal(row(false).verdict, 'mismatch', 'the bot never left');
});

test('an open labelled PR that neither side ever handled is no-data in the snapshot (review r4801948264)', () => {
  const prs = new Map([[13, { open: true, labelled: true, closedAt: null, mergedAt: null }]]);
  const rows = compare({ episodes: [], bot: new Map(), prs, from: at(0), to: at(200) });
  assert.equal(rows.find((r) => r.kind === 'snapshot').verdict, 'no-data');
  assert.deepEqual(summarize(rows).snapshot, { total: 1, mismatches: 1, noData: 1, blind: 0 });
});

test('only the closing check is dropped near a merge, other out-of-queue decisions stay (review r4801948041)', () => {
  const mergedAt = at(100);
  const tl = botTimeline([
    { at: at(10), title: 'Queued (report-only): x' },
    { at: mergedAt - 30_000, title: 'Not queued: queue label removed' }, // any other out-of-queue text stays
    { at: mergedAt + 30_000, title: 'Not queued: removed from the queue' },
  ], { mergedAt });
  assert.deepEqual(tl.map((d) => d.title), ['Queued (report-only): x', 'Not queued: queue label removed']);
});

test('compare skips the end snapshot when asked (a past --to: labels are read as of now)', () => {
  const { prs, episodes, bot } = scenario();
  const rows = compare({ episodes, bot, prs, from: at(0), to: at(200), snapshot: false });
  assert.equal(rows.filter((r) => r.kind === 'snapshot').length, 0);
  assert.ok(rows.some((r) => r.kind === 'merge'));
});

test('compare ignores events outside the window', () => {
  const { prs, episodes, bot } = scenario();
  const rows = compare({ episodes, bot, prs, from: at(140), to: at(200) });
  assert.deepEqual(rows.filter((r) => r.kind !== 'snapshot'), []);
});
