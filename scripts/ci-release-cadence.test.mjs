/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The release PR cadence: the window and the scheduled decision, the CLI
 * against a fake `gh api`, and the wiring in version-packages.yml,
 * release-pr-freshness.yml and release-pr-cadence.yml.
 *
 * Run: node --test scripts/ci-release-cadence.test.mjs
 */

import test from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { QUEUE_LABELS } from './lib/base-stale.mjs';

import {
  KEEP_LABEL,
  QUEUE_LABEL,
  decideScheduled,
  redChecks,
  run as scheduledRun,
} from './ci-release-cadence.mjs';
import { recoveryFence } from './lib/release-recovery-fence.mjs';

const run = (argv, env, api, now) => scheduledRun(argv, env, api, now, () => null);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..');
const workflow = (name) => parse(readFileSync(join(REPO_ROOT, '.github/workflows', name), 'utf8'));
const POLICY = parse(readFileSync(join(REPO_ROOT, '.github/queue-bot.yml'), 'utf8'));
/** A GitHub Actions expression as the YAML spells it, without a template-looking string literal. */
const expr = (s) => '$' + '{{ ' + s + ' }}';

const TMP = mkdtempSync(join(tmpdir(), 'ci-release-cadence-'));
test.after(() => rmSync(TMP, { recursive: true, force: true }));

const HOLD_LABEL = 'queue:hold';
const ON = { lane: 'on', cadence: 'on' };
const PR = { number: 42, draft: false, sha: 'abc123', labels: [KEEP_LABEL] };
const green = { checkRuns: [{ name: 'Build + WASM + Rust + Node', status: 'completed', conclusion: 'success', app: 'github-actions' }], statuses: [{ context: 'CLA', state: 'success' }] };

// ------------------------------------------------------------ red checks

test('redChecks: failures, timeouts, cancels and failed statuses are red; success, skipped, neutral and pending are not', () => {
  const red = redChecks({
    checkRuns: [
      { name: 'ok', conclusion: 'success' },
      { name: 'skip', conclusion: 'skipped' },
      { name: 'neutral', conclusion: 'neutral' },
      { name: 'running', status: 'in_progress', conclusion: null },
      { name: 'boom', conclusion: 'failure' },
      { name: 'slow', conclusion: 'timed_out' },
      { name: 'gone', conclusion: 'cancelled' },
    ],
    statuses: [
      { context: 'CLA', state: 'success' },
      { context: 'PR viewer selection', state: 'pending' },
      { context: 'Version Packages freshness', state: 'failure' },
      { context: 'broken', state: 'error' },
    ],
  });
  assert.deepEqual(red, ['Version Packages freshness (failure)', 'boom (failure)', 'broken (error)', 'gone (cancelled)', 'slow (timed_out)']);
});

test('redChecks: Mergify\'s own check runs never count (a dequeue leaves one cancelled)', () => {
  assert.deepEqual(redChecks({ checkRuns: [{ name: 'Queue: Embarked in merge queue', conclusion: 'cancelled', app: 'mergify' }], statuses: [] }), []);
});

// ------------------------------------------------------------ scheduled slot

test('scheduled: skips when the cadence or the lane is not on', () => {
  for (const sw of [{ lane: 'on' }, { lane: 'on', cadence: 'off' }, { lane: 'shadow', cadence: 'on' }, { cadence: 'on' }]) {
    const d = decideScheduled({ ...sw, pr: PR, ...green });
    assert.equal(d.action, 'skip', JSON.stringify(sw));
  }
});

test('scheduled: skips with no open release PR, a draft, or red checks, says which, and warns on red checks only', () => {
  const none = decideScheduled({ ...ON, pr: null });
  assert.match(none.reason, /no open release PR/);
  assert.equal(none.warn, false);
  const draft = decideScheduled({ ...ON, pr: { ...PR, draft: true }, ...green });
  assert.match(draft.reason, /#42 is a draft.*the next run retries/);
  assert.equal(draft.warn, false, 'a draft is routine and retried every run');
  const red = decideScheduled({ ...ON, pr: PR, checkRuns: [{ name: 'Viewer tests (shard 0)', conclusion: 'failure' }], statuses: [] });
  assert.equal(red.action, 'skip');
  assert.equal(red.warn, true);
  assert.match(red.reason, /red checks: Viewer tests \(shard 0\) \(failure\)/);
  assert.equal(decideScheduled({ lane: 'on', cadence: 'off', pr: { ...PR, draft: true } }).warn, false, 'switch-off skips do not warn');
});

test('scheduled: a ready PR is queued; the label is added only if missing', () => {
  const d = decideScheduled({ ...ON, pr: PR, ...green });
  assert.deepEqual([d.action, d.addLabel], ['queue', true]);
  const again = decideScheduled({ ...ON, pr: { ...PR, labels: [KEEP_LABEL, QUEUE_LABEL] }, ...green });
  assert.deepEqual([again.action, again.addLabel], ['queue', false]);
  // Labelled is queued until it lands: a regenerated draft head, or a served window, changes nothing.
  const regen = decideScheduled({ ...ON, pr: { ...PR, draft: true, labels: [QUEUE_LABEL] }, served: 'x' });
  assert.deepEqual([regen.action, regen.addLabel, regen.warn], ['queue', false, undefined]);
  assert.match(regen.reason, /keeps the label until it lands/);
  // The production queue checks readiness separately.
  assert.equal(decideScheduled({ ...ON, pr: PR, checkRuns: [{ name: 'x', status: 'queued', conclusion: null }], statuses: [] }).action, 'queue');
});

// ------------------------------------------------------------ the CLI

/** A fake `gh api`: records every call, answers from `routes` (first regex match wins). */
function fakeApi(routes) {
  const calls = [];
  const api = (args) => {
    calls.push(args);
    const key = args.join(' ');
    for (const [re, answer] of routes) if (re.test(key)) return typeof answer === 'function' ? answer(args) : answer;
    return '';
  };
  return { api, calls };
}

const prJson = (pr) => JSON.stringify(pr);
const ENV = { REPO: 'o/r', CI_RELEASE_LANE: 'on', CI_RELEASE_CADENCE: 'on' };

/** 2026-12-02 09:15 UTC: inside the window that opened at 09:00. */
const AT_0915 = new Date('2026-12-02T09:15:00Z');

/** QUEUE_LABEL events as `gh api --jq` prints them, one JSON object per line; removals only when the query asks for them. */
const labelEvents = (labelledAt = [], removedAt = []) => (args) =>
  [...labelledAt.map((at) => ({ event: 'labeled', at })), ...(args.at(-1).includes('unlabeled') ? removedAt : []).map((at) => ({ event: 'unlabeled', at }))].map((e) => `${JSON.stringify(e)}\n`).join('');

/** `merged`: the last merged release PR #41 ({mergedAt, labelledAt}); `labelledAt`/`removedAt`: QUEUE_LABEL events on the open #42. */
const scheduledRoutes = (now = PR, { merged = null, labelledAt = [], removedAt = [] } = {}) => [
  [/^repos\/o\/r\/pulls\?state=open&base=main&head=o:changeset-release\/main /, prJson(PR)],
  [/^repos\/o\/r\/pulls\?state=closed&base=main&head=o:changeset-release\/main&/, merged ? JSON.stringify({ number: 41, mergedAt: merged.mergedAt }) : ''],
  [/repos\/o\/r\/issues\/41\/events\?/, labelEvents(merged?.labelledAt, merged?.removedAt)],
  [/repos\/o\/r\/issues\/42\/events\?/, labelEvents(labelledAt, removedAt)],
  [/^repos\/o\/r\/pulls\/42 /, prJson(now)],
  [/check-runs/, `${JSON.stringify(green.checkRuns[0])}\n`],
  [/\/status\?/, `${JSON.stringify(green.statuses[0])}\n`],
];

/** Captures console.log for one call. */
function logsOf(fn) {
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try {
    return { result: fn(), lines };
  } finally {
    console.log = orig;
  }
}

test('CLI --scheduled: labels queue (the only write, no comment), writes the summary line', () => {
  const summary = join(TMP, 'summary-queue.md');
  const { api, calls } = fakeApi(scheduledRoutes());
  const { line } = run(['--scheduled'], { ...ENV, GITHUB_STEP_SUMMARY: summary }, api, AT_0915);
  assert.match(line, /scheduled\): queued: #42: labelled queue/);
  assert.equal(readFileSync(summary, 'utf8'), `${line}\n`);
  const writes = calls.filter((a) => a.includes('-f') || a.includes('-X'));
  assert.deepEqual(writes, [['repos/o/r/issues/42/labels', '-f', `labels[]=${QUEUE_LABEL}`]]);
  assert.ok(!calls.some((a) => a[0].includes('/comments')), 'no @mergifyio comment');
  // The head is re-read after the checks and before the label.
  const reread = calls.findIndex((a) => a[0] === 'repos/o/r/pulls/42');
  const checks = calls.findIndex((a) => a.some((x) => x.includes('check-runs')));
  const label = calls.findIndex((a) => a[0] === 'repos/o/r/issues/42/labels');
  assert.ok(checks < reread && reread < label, JSON.stringify(calls));
});

test('CLI --scheduled: a head that moved after its checks were read is not labelled', () => {
  for (const now of [{ ...PR, sha: 'def456' }, { ...PR, draft: true }]) {
    const { api, calls } = fakeApi(scheduledRoutes(now));
    const { line } = run(['--scheduled'], ENV, api, AT_0915);
    assert.match(line, /skipped: #42 moved while its checks were read/);
    assert.ok(!calls.some((a) => a.includes('-f')), 'nothing written');
  }
});

test('CLI --scheduled: an already labelled PR needs no write and no re-read', () => {
  const labelled = { ...PR, labels: [KEEP_LABEL, QUEUE_LABEL] };
  const { api, calls } = fakeApi([[/pulls\?state=open/, prJson(labelled)], ...scheduledRoutes(labelled).slice(1)]);
  assert.match(run(['--scheduled'], ENV, api, AT_0915).line, /queued: #42: already labelled/);
  assert.ok(!calls.some((a) => a.includes('-f') || a[0] === 'repos/o/r/pulls/42'));
});

test('CLI --scheduled: a draft is skipped without a warning (routine, retried next run), its checks unread, nothing written', () => {
  const { api, calls } = fakeApi([[/pulls\?state=open/, prJson({ ...PR, draft: true })], ...scheduledRoutes().slice(1)]);
  const { result, lines } = logsOf(() => run(['--scheduled'], ENV, api, AT_0915));
  assert.match(result.line, /skipped: #42 is a draft/);
  assert.ok(!calls.some((a) => a.includes('-f') || a.some((x) => x.includes('check-runs'))), JSON.stringify(calls));
  assert.equal(lines.filter((l) => l.startsWith('::warning')).length, 0, lines.join('\n'));
});

test('CLI --scheduled: red checks skip with a ::warning', () => {
  const routes = scheduledRoutes();
  routes[2] = [/check-runs/, `${JSON.stringify({ name: 'Viewer tests (shard 0)', status: 'completed', conclusion: 'failure', app: 'github-actions' })}\n`];
  const { api, calls } = fakeApi(routes);
  const { result, lines } = logsOf(() => run(['--scheduled'], ENV, api, AT_0915));
  assert.match(result.line, /skipped: #42 has red checks/);
  assert.ok(lines.some((l) => l.startsWith('::warning ')));
  assert.ok(!calls.some((a) => a.includes('-f')));
});

test('CLI --scheduled: no open release PR is a skip, not an error', () => {
  const { api } = fakeApi([[/pulls\?state=open/, '']]);
  assert.match(run(['--scheduled'], ENV, api, AT_0915).line, /skipped: no open release PR/);
});

test('CLI: with either switch off, no API call at all, and no warning (off = the old behaviour)', () => {
  for (const sw of [{ CI_RELEASE_CADENCE: '' }, { CI_RELEASE_CADENCE: 'off' }, { CI_RELEASE_LANE: 'shadow' }]) {
    for (const event of ['schedule', 'workflow_dispatch']) {
      const { api, calls } = fakeApi([[/./, prJson(PR)]]);
      const { result, lines } = logsOf(() => run(['--scheduled'], { ...ENV, ...sw, GITHUB_EVENT_NAME: event }, api, AT_0915));
      assert.match(result.line, /nothing done: CI_RELEASE_(CADENCE|LANE) is not on/);
      assert.equal(calls.length, 0, `${event} ${JSON.stringify(sw)}`);
      assert.ok(!lines.some((l) => l.startsWith('::warning')));
    }
  }
});

// ------------------------------------------------------------ windows

/** Runs once with these merge/label histories at `at`; returns the line and whether it labelled. */
function runAt(at, history = {}, env = ENV, argv = ['--scheduled']) {
  const { api, calls } = fakeApi(scheduledRoutes(PR, history));
  const { line } = run(argv, env, api, new Date(at));
  return { line, labelled: calls.some((a) => a[0] === 'repos/o/r/issues/42/labels' && a.includes('-f')), calls };
}

test('WINDOW (#12205): a dropped run is made up by the next one; the window is served once, then left alone', () => {
  // The 09:00 run never came; the first run that does arrive (09:52) queues.
  assert.equal(runAt('2026-12-02T09:52:00Z').labelled, true);
  // A human took the label off at 10:30: later runs in the same window do not put it back.
  const again = runAt('2026-12-02T11:07:00Z', { labelledAt: ['2026-12-02T09:52:04Z'] });
  assert.equal(again.labelled, false);
  assert.match(again.line, /skipped: #42: window served: #42 was labelled queue at 2026-12-02T09:52:04Z, in the window that opened 2026-12-02 09:00 UTC/);
  // The 17:00 window is a new one, whatever happened at 09:52.
  assert.equal(runAt('2026-12-02T17:07:00Z', { labelledAt: ['2026-12-02T09:52:04Z'] }).labelled, true);
});

test('WINDOW (#12205): a run hours late still queues for its window, the 17:00 one included past midnight', () => {
  // As on 2026-12-02: the only run in 24 h came at 06:24, inside the window opened 12-01 17:00.
  const late = runAt('2026-12-02T06:24:00Z', { labelledAt: ['2026-12-01T09:20:00Z'], merged: { mergedAt: '2026-12-01T12:00:00Z', labelledAt: ['2026-12-01T09:05:00Z'] } });
  assert.equal(late.labelled, true, late.line);
  assert.equal(runAt('2026-12-02T16:52:00Z', { labelledAt: ['2026-12-01T17:30:00Z'] }).labelled, true, 'yesterday\'s 17:00 label does not serve today\'s 09:00 window');
});

test('WINDOW: a release labelled in this window that already landed serves it; its successor waits for the next window', () => {
  const merged = { mergedAt: '2026-12-02T12:40:11Z', labelledAt: ['2026-12-02T09:07:30Z'] };
  const r = runAt('2026-12-02T13:22:00Z', { merged });
  assert.equal(r.labelled, false);
  assert.match(r.line, /window served: #41 was labelled queue at 2026-12-02T09:07:30Z/);
  assert.ok(!r.calls.some((a) => a.some((x) => x.includes('check-runs'))), 'a served window reads no checks');
  assert.equal(runAt('2026-12-02T17:22:00Z', { merged }).labelled, true);
});

test('WINDOW (review): a release labelled in an EARLIER window that lands in this one does not serve it', () => {
  // Labelled 12-01 17:05, landed 12-02 09:10 after a slow queue: the 09:00 window has had no entry yet.
  const r = runAt('2026-12-02T09:22:00Z', { merged: { mergedAt: '2026-12-02T09:10:00Z', labelledAt: ['2026-12-01T17:05:00Z'] } });
  assert.equal(r.labelled, true, r.line);
  // A merge before the window opened is not even read for label history.
  const before = runAt('2026-12-02T09:07:00Z', { merged: { mergedAt: '2026-12-02T08:59:59Z', labelledAt: ['2026-12-02T09:00:00Z'] } });
  assert.equal(before.labelled, true);
  assert.ok(!before.calls.some((a) => a[1]?.includes('issues/41/events')));
});

test('WINDOW (review): a label added in an EARLIER window and taken off by hand in this one holds the scheduled runs', () => {
  // Labelled 12-01 17:05, removed by a person 12-02 09:10: the 09:22 run must not put it back.
  const history = { labelledAt: ['2026-12-01T17:05:00Z'], removedAt: ['2026-12-02T09:10:00Z'] };
  const r = runAt('2026-12-02T09:22:00Z', history);
  assert.equal(r.labelled, false, r.line);
  assert.match(r.line, /window served: #42 had queue removed at 2026-12-02T09:10:00Z, in the window that opened 2026-12-02 09:00 UTC/);
  // The next window queues again; a run by hand queues at once.
  assert.equal(runAt('2026-12-02T17:07:00Z', history).labelled, true);
  assert.equal(runAt('2026-12-02T09:22:00Z', history, { ...ENV, GITHUB_EVENT_NAME: 'workflow_dispatch' }).labelled, true);
  // A removal in an earlier window holds nothing.
  assert.equal(runAt('2026-12-02T09:22:00Z', { labelledAt: ['2026-12-01T17:05:00Z'], removedAt: ['2026-12-01T18:00:00Z'] }).labelled, true);
  // Removals are read for the open PR only, and only a person's count (bots are filtered in the query).
  const events = r.calls.filter((a) => a.some((x) => x.includes('/events?'))).map((a) => [a[1], a.at(-1)]);
  assert.match(events.find(([path]) => path.includes('issues/42/'))[1], /\.event == "unlabeled" and \.actor\.type != "Bot"/);
});

test('WINDOW (review): taking the label off the release that already landed does not hold its successor', () => {
  // #41 labelled 12-01 17:05, landed 12-02 09:10, label tidied off it at 09:12: #42 is queued at 09:22.
  const r = runAt('2026-12-02T09:22:00Z', { merged: { mergedAt: '2026-12-02T09:10:00Z', labelledAt: ['2026-12-01T17:05:00Z'], removedAt: ['2026-12-02T09:12:00Z'] } });
  assert.equal(r.labelled, true, r.line);
});

test('WINDOW: a draft or red head does not serve the window; the next run retries it', () => {
  const draft = fakeApi([[/pulls\?state=open/, prJson({ ...PR, draft: true })], ...scheduledRoutes().slice(1)]);
  assert.match(run(['--scheduled'], ENV, draft.api, AT_0915).line, /is a draft/);
  // 15 minutes later it is fresh and nothing in the history marks the window served.
  assert.equal(runAt('2026-12-02T09:30:00Z').labelled, true);
});

test('WINDOW: a run by hand (workflow_dispatch) queues even in a served window, and reads no history', () => {
  const r = runAt('2026-12-02T13:22:00Z', { merged: { mergedAt: '2026-12-02T12:40:11Z', labelledAt: ['2026-12-02T09:07:30Z'] } }, { ...ENV, GITHUB_EVENT_NAME: 'workflow_dispatch' });
  assert.equal(r.labelled, true, r.line);
  assert.match(r.line, /scheduled, by hand\): queued/);
  assert.ok(!r.calls.some((a) => a.some((x) => x.includes('/events') || x.includes('state=closed'))));
});

test('REFRESH: even a manually dispatched Version Packages run respects the current window', () => {
  const env = { ...ENV, GITHUB_EVENT_NAME: 'workflow_dispatch' };
  const argv = ['--scheduled', '--automatic'];
  const history = { removedAt: ['2026-12-02T09:10:00Z'] };
  const held = runAt('2026-12-02T13:22:00Z', history, env, argv);
  assert.equal(held.labelled, false, held.line);
  assert.match(held.line, /window served/);
  assert.equal(runAt('2026-12-02T17:22:00Z', history, env, argv).labelled, true);
  const predecessor = { merged: { mergedAt: '2026-12-02T12:40:11Z', labelledAt: ['2026-12-02T09:07:30Z'] } };
  assert.equal(runAt('2026-12-02T13:22:00Z', predecessor, env, argv).labelled, false);
  assert.equal(runAt('2026-12-02T13:22:00Z', predecessor, env).labelled, true, 'only the explicit cadence dispatch bypasses the window');
});

test('REFRESH: an automatic check skips a held PR, including a hold applied while reading checks; never removes labels', () => {
  const argv = ['--scheduled', '--automatic'];
  const env = { ...ENV, GITHUB_EVENT_NAME: 'workflow_dispatch' };
  const held = { ...PR, labels: [KEEP_LABEL, HOLD_LABEL] };
  for (const routes of [
    [[/pulls\?state=open/, prJson(held)], ...scheduledRoutes(held).slice(1)],
    scheduledRoutes(held),
  ]) {
    const { api, calls } = fakeApi(routes);
    assert.match(run(argv, env, api, AT_0915).line, /is on hold/);
    assert.ok(!calls.some((a) => a.includes('-f') || a.includes('-X')));
  }
  // A previously labelled held PR is left untouched, and only queue-bot can admit it.
  const labelled = { ...held, labels: [...held.labels, QUEUE_LABEL] };
  const { api, calls } = fakeApi([[/pulls\?state=open/, prJson(labelled)]]);
  assert.match(run(argv, env, api, AT_0915).line, /already labelled/);
  assert.ok(!calls.some((a) => a.includes('-f') || a.includes('-X')));
});

test('REFRESH: checks both switches, recovery, draft, red and changed heads in automatic mode', () => {
  const argv = ['--scheduled', '--automatic'];
  const env = { ...ENV, GITHUB_EVENT_NAME: 'workflow_dispatch' };
  for (const sw of [{ CI_RELEASE_CADENCE: 'off' }, { CI_RELEASE_LANE: 'shadow' }]) {
    const { api, calls } = fakeApi(scheduledRoutes());
    assert.match(run(argv, { ...env, ...sw }, api, AT_0915).line, /not on/);
    assert.equal(calls.length, 0);
  }
  const fenced = fakeApi(scheduledRoutes());
  assert.match(scheduledRun(argv, env, fenced.api, AT_0915, () => 'recovery fence active').line, /recovery fence active/);
  assert.equal(fenced.calls.length, 0);
  for (const routes of [
    [[/pulls\?state=open/, prJson({ ...PR, draft: true })], ...scheduledRoutes().slice(1)],
    [[/check-runs/, JSON.stringify({ name: 'ci', conclusion: 'failure' })], ...scheduledRoutes()],
    scheduledRoutes({ ...PR, sha: 'moved' }),
  ]) {
    const { api, calls } = fakeApi(routes);
    assert.match(run(argv, env, api, AT_0915).line, /skipped/);
    assert.ok(!calls.some((a) => a.includes('-f') || a.includes('-X')));
  }
  const ready = fakeApi(scheduledRoutes());
  assert.match(run(argv, env, ready.api, AT_0915).line, /labelled queue/);
  assert.deepEqual(ready.calls.filter((a) => a.includes('-f') || a.includes('-X')), [['repos/o/r/issues/42/labels', '-f', `labels[]=${QUEUE_LABEL}`]]);
});

test('OVERLAP: history served during checks or a label visible on the final read suppresses a second add', () => {
  let reads = 0;
  const routes = scheduledRoutes();
  const history = labelEvents([], ['2026-12-02T09:13:00Z']);
  routes.unshift([/repos\/o\/r\/issues\/42\/events\?/, (args) => ++reads === 1 ? '' : history(args)]);
  const event = fakeApi(routes);
  assert.match(run(['--scheduled', '--automatic'], ENV, event.api, AT_0915).line, /window served.*removed/);
  assert.equal(reads, 2);
  assert.ok(!event.calls.some((a) => a.includes('-f') || a.includes('-X')));
  const label = fakeApi(scheduledRoutes({ ...PR, labels: [KEEP_LABEL, QUEUE_LABEL] }));
  assert.match(run(['--scheduled'], ENV, label.api, AT_0915).line, /already labelled/);
  assert.ok(!label.calls.some((a) => a.includes('-f') || a.includes('-X')));
});

test('CLI: needs REPO and a mode', () => {
  assert.throws(() => run(['--scheduled'], {}, () => ''), /REPO/);
  assert.throws(() => run([], ENV, () => ''), /--scheduled is required/);
  assert.throws(() => run(['--regenerated'], ENV, () => ''), /--scheduled is required/, 'the strip-on-regeneration mode is gone');
  assert.throws(() => run(['--scheduled', '--unexpected'], ENV, () => ''), /expected --scheduled/);
});

// ------------------------------------------------------------ wiring

test('queue admission, release cadence and base checks use one label', () => {
  assert.deepEqual(POLICY.labels.queue, ['queue']);
  assert.deepEqual([QUEUE_LABEL], POLICY.labels.queue);
  assert.equal(HOLD_LABEL, POLICY.labels.hold);
  assert.deepEqual(QUEUE_LABELS, POLICY.labels.queue);
  const stale = workflow('base-stale.yml');
  const trigger = `github.event.label.name == '${QUEUE_LABEL}'`;
  assert.equal(stale.jobs.judge.if, `github.event_name != 'pull_request_target' || ${trigger}`);
  for (const key of ['group', 'cancel-in-progress']) {
    assert.ok(stale.concurrency[key].includes(trigger), key);
  }
  const sweep = workflow('oracle-file-sweep.yml').jobs.sweep.steps.find(s => s.name === 'Open or update the sweep PR');
  const labels = [...sweep.run.matchAll(/--label (\S+)/g)].map(match => match[1]);
  assert.deepEqual(labels, ['unqueued', 'revert-oracle-exempt', QUEUE_LABEL]);
});

test('WIRING: release-pr-cadence.yml runs every 15 minutes and by hand, and calls --scheduled with both switches', () => {
  const wf = workflow('release-pr-cadence.yml');
  // Off the top of the hour, where GitHub drops the most scheduled runs.
  assert.deepEqual(wf.on.schedule.map((s) => s.cron), ['7,22,37,52 * * * *']);
  assert.ok('workflow_dispatch' in wf.on);
  const step = wf.jobs.cadence.steps.find((s) => s.run === 'node scripts/ci-release-cadence.mjs --scheduled');
  assert.ok(step, 'the cadence step exists');
  assert.equal(step.env.CI_RELEASE_LANE, expr('vars.CI_RELEASE_LANE'));
  assert.equal(step.env.CI_RELEASE_CADENCE, expr('vars.CI_RELEASE_CADENCE'));
  assert.equal(wf.jobs.cadence.permissions['pull-requests'], 'write');
  // The served-window check reads the release PR's label events (issues/{n}/events): read-only, never write.
  assert.equal(wf.jobs.cadence.permissions.issues, 'read');
  // Off: no runner at all on the schedule, and a skipped job is not reported as a scheduled failure.
  assert.equal(wf.jobs.cadence.if, "(vars.CI_RELEASE_CADENCE == 'on' && vars.CI_RELEASE_LANE == 'on') || github.event_name == 'workflow_dispatch'");
  assert.equal(wf.jobs['report-scheduled-failure'].if, "always() && github.event_name == 'schedule' && (needs.cadence.result == 'failure' || needs.cadence.result == 'cancelled')");
});

test('WIRING: version-packages.yml uses the guarded cadence on its existing refresh runner and retains the off path', () => {
  const wf = workflow('version-packages.yml');
  const { steps, permissions, concurrency } = wf.jobs.refresh;
  const label = steps.find((s) => s.name === 'Queue the release PR (CI_RELEASE_LANE=on)');
  assert.ok(label);
  assert.equal(label.if, "steps.current.outputs.number != '' && needs.prepare.outputs.fenced == 'false' && vars.CI_RELEASE_LANE == 'on' && vars.CI_RELEASE_CADENCE != 'on'");
  const cadence = steps.find((s) => s.name === 'Check release cadence after version refresh');
  assert.ok(cadence);
  assert.equal(cadence.if, "steps.current.outputs.number != '' && needs.prepare.outputs.fenced == 'false' && vars.CI_RELEASE_LANE == 'on' && vars.CI_RELEASE_CADENCE == 'on'");
  assert.equal(cadence.env.GH_TOKEN, expr('github.token'));
  assert.equal(cadence.env.CI_RELEASE_LANE, expr('vars.CI_RELEASE_LANE'));
  assert.equal(cadence.env.CI_RELEASE_CADENCE, expr('vars.CI_RELEASE_CADENCE'));
  assert.match(cadence.run, /"\$head" != "\$GITHUB_SHA" \|\| "\$tip" != "\$GITHUB_SHA"/);
  assert.match(cadence.run, /node scripts\/ci-release-cadence\.mjs --scheduled --automatic/);
  assert.equal(cadence['continue-on-error'], true);
  assert.equal(permissions['pull-requests'], 'write');
  for (const name of ['issues', 'checks', 'statuses']) assert.equal(permissions[name], 'read');
  assert.equal(concurrency, undefined, 'no lock delays the refresh runner behind cron');
  assert.deepEqual(wf.concurrency, { group: 'version-packages-main', queue: 'max' });
});

test('#13830 the retired fence holds nothing: the production command reports fenced=false', () => {
  assert.equal(recoveryFence(), null);
  const step = workflow('version-packages.yml').jobs.prepare.steps.find(s => s.id === 'fence');
  const [node, script] = step.run.split(' ');
  assert.equal(node, 'node');
  const output = join(TMP, 'fence-output');
  const result = spawnSync(process.execPath, [join(REPO_ROOT, script)], { cwd: TMP, encoding: 'utf8', env: { GITHUB_OUTPUT: output } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(output, 'utf8'), 'fenced=false\n');
});

test('FENCE: an active fence skips decisions that would otherwise queue or keep a label', () => {
  for (const pr of [PR, { ...PR, labels: [QUEUE_LABEL] }]) {
    const d = decideScheduled({ ...ON, fence: 'a recovery fence holds main', pr, ...green });
    assert.equal(d.action, 'skip');
    assert.equal(d.warn, false);
    assert.match(d.reason, /recovery fence/);
  }
});

test('CLI FENCE: scheduled and manual runs skip with no API call while a fence holds', () => {
  for (const event of ['schedule', 'workflow_dispatch']) {
    const { api, calls } = fakeApi(scheduledRoutes());
    const { line } = scheduledRun(['--scheduled'], { ...ENV, GITHUB_EVENT_NAME: event }, api, AT_0915, () => 'a recovery fence holds main');
    assert.match(line, /skipped: a recovery fence holds main/);
    assert.equal(calls.length, 0, event);
  }
});

test('WIRING (#12205): only the guarded version refresh may invoke cadence; no path takes queue off', () => {
  for (const [name, job] of [['release.yml', 'release'], ['version-packages.yml', 'refresh'], ['release-pr-freshness.yml', 'freshness']]) {
    const runs = workflow(name).jobs[job].steps.map((step) => step.run ?? '');
    const invocations = runs.flatMap((script) => script.split('\n')).filter((line) => line.includes('node scripts/ci-release-cadence.mjs'));
    assert.deepEqual(invocations, name === 'version-packages.yml' ? ['node scripts/ci-release-cadence.mjs --scheduled --automatic'] : [], name);
  }
});

test('WIRING: release-pr-freshness drafts without a label, so the queue can still read the label history', () => {
  // A label toggled on every push to main left #13017 with 281 label events,
  // past what queue-bot's label provenance can read.
  const script = workflow('release-pr-freshness.yml').jobs.freshness.steps.map((s) => s.run ?? '').join('\n');
  assert.doesNotMatch(script, /version-pr-stale|\/labels/);
  assert.match(script, /gh pr ready "\$\{PR\}" --repo "\$\{REPO\}" --undo/);
});

test('ghApiWithRetry retries transient gh errors and rethrows others at once', async () => {
  const { ghApiWithRetry, isTransientGhError } = await import('./ci-release-cadence.mjs');
  const failing = (stderr) => Object.assign(new Error('Command failed: gh api'), { stderr });
  let calls = 0;
  const slept = [];
  const flaky = () => { calls++; if (calls < 3) throw failing('gh: Server Error (HTTP 502)'); return 'ok'; };
  assert.equal(ghApiWithRetry(['x'], flaky, (ms) => slept.push(ms)), 'ok');
  assert.equal(calls, 3);
  assert.deepEqual(slept, [2000, 5000]);

  calls = 0;
  const always = () => { calls++; throw failing('gh: Server Error (HTTP 503)'); };
  assert.throws(() => ghApiWithRetry(['x'], always, () => {}), /Command failed/);
  assert.equal(calls, 3);

  calls = 0;
  const forbidden = () => { calls++; throw failing('gh: Resource not accessible by integration (HTTP 403)'); };
  assert.throws(() => ghApiWithRetry(['x'], forbidden, () => {}), /Command failed/);
  assert.equal(calls, 1);
  assert.equal(isTransientGhError(failing('read tcp: connection reset by peer')), true);
  assert.equal(isTransientGhError(failing('HTTP 404: Not Found')), false);
});
