/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The release PR cadence: the two decisions, the CLI against a fake `gh api`,
 * and the wiring in release.yml, release-pr-freshness.yml and
 * release-pr-cadence.yml.
 *
 * Run: node --test scripts/ci-release-cadence.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

import {
  CADENCE_CRONS,
  DEQUEUE_COMMAND,
  KEEP_LABEL,
  QUEUE_COMMAND,
  QUEUE_LABEL,
  decideRegenerated,
  decideScheduled,
  redChecks,
  run,
} from './ci-release-cadence.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..');
const workflow = (name) => parse(readFileSync(join(REPO_ROOT, '.github/workflows', name), 'utf8'));
const MERGIFY = parse(readFileSync(join(REPO_ROOT, '.mergify.yml'), 'utf8'));

const TMP = mkdtempSync(join(tmpdir(), 'ci-release-cadence-'));
test.after(() => rmSync(TMP, { recursive: true, force: true }));

const ON = { lane: 'on', cadence: 'on' };
const PR = { number: 42, draft: false, sha: 'abc123', labels: [KEEP_LABEL] };
const green = { checkRuns: [{ name: 'Build + WASM + Rust + Node', status: 'completed', conclusion: 'success', app: 'github-actions' }], statuses: [{ context: 'CLA', state: 'success' }] };

// ------------------------------------------------------------ regeneration

test('regeneration: unset, off and any unknown cadence value do nothing (today\'s behaviour)', () => {
  for (const cadence of [undefined, '', 'off', 'OFF', 'yes', ' on']) {
    const d = decideRegenerated({ lane: 'on', cadence, labels: [QUEUE_LABEL] });
    assert.equal(d.action, 'none', JSON.stringify(cadence));
    assert.equal(d.dequeue, false);
  }
});

test('regeneration: with the lane not on, the cadence never touches the label (CI_RELEASE_LANE semantics kept)', () => {
  for (const lane of [undefined, 'off', 'shadow']) {
    assert.equal(decideRegenerated({ lane, cadence: 'on', labels: [QUEUE_LABEL] }).action, 'none', String(lane));
  }
});

test('regeneration: cadence on takes the label off and dequeues, case-insensitively as Actions compares', () => {
  for (const sw of [ON, { lane: 'ON', cadence: 'On' }]) {
    const d = decideRegenerated({ ...sw, labels: [KEEP_LABEL, QUEUE_LABEL] });
    assert.deepEqual([d.action, d.dequeue], ['remove', true]);
  }
});

test('regeneration: an unlabelled PR is left alone, so a second regeneration posts no second dequeue', () => {
  const d = decideRegenerated({ ...ON, labels: [KEEP_LABEL] });
  assert.deepEqual([d.action, d.dequeue], ['none', false]);
});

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

test('scheduled: skips with no open release PR, a draft, or red checks, and says which', () => {
  assert.match(decideScheduled({ ...ON, pr: null }).reason, /no open release PR/); // @source-text-assertion-ok subject is the decision's returned message
  assert.match(decideScheduled({ ...ON, pr: { ...PR, draft: true }, ...green }).reason, /#42 is a draft/); // @source-text-assertion-ok subject is the decision's returned message
  const red = decideScheduled({ ...ON, pr: PR, checkRuns: [{ name: 'Viewer tests (shard 0)', conclusion: 'failure' }], statuses: [] });
  assert.equal(red.action, 'skip');
  assert.match(red.reason, /red checks: Viewer tests \(shard 0\) \(failure\)/); // @source-text-assertion-ok subject is the decision's returned message
});

test('scheduled: a ready PR is queued; the label is added only if missing', () => {
  const d = decideScheduled({ ...ON, pr: PR, ...green });
  assert.deepEqual([d.action, d.addLabel], ['queue', true]);
  const again = decideScheduled({ ...ON, pr: { ...PR, labels: [KEEP_LABEL, QUEUE_LABEL] }, ...green });
  assert.deepEqual([again.action, again.addLabel], ['queue', false]);
  // Pending checks do not block: Mergify waits for its own conditions.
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

test('CLI --scheduled: labels mergify-trial, comments @mergifyio queue, writes the summary line', () => {
  const summary = join(TMP, 'summary-queue.md');
  const { api, calls } = fakeApi([
    [/^repos\/o\/r\/pulls\?state=open&base=main&head=o:changeset-release\/main /, prJson(PR)],
    [/check-runs/, `${JSON.stringify(green.checkRuns[0])}\n`],
    [/\/status\?/, `${JSON.stringify(green.statuses[0])}\n`],
  ]);
  const { line } = run(['--scheduled'], { ...ENV, GITHUB_STEP_SUMMARY: summary }, api);
  assert.match(line, /scheduled\): queued: #42: labelled mergify-trial/); // @source-text-assertion-ok subject is the CLI's summary line
  assert.equal(readFileSync(summary, 'utf8'), `${line}\n`);
  const writes = calls.filter((a) => a.includes('-f'));
  assert.deepEqual(writes, [
    ['repos/o/r/issues/42/labels', '-f', `labels[]=${QUEUE_LABEL}`],
    ['repos/o/r/issues/42/comments', '-f', `body=${QUEUE_COMMAND}`],
  ]);
  assert.ok(!calls.some((a) => a.includes('DELETE')), 'the slot never removes a label');
});

test('CLI --scheduled: a draft is skipped without reading its checks or writing anything', () => {
  const { api, calls } = fakeApi([[/pulls\?state=open/, prJson({ ...PR, draft: true })]]);
  const { line } = run(['--scheduled'], ENV, api);
  assert.match(line, /skipped: #42 is a draft/); // @source-text-assertion-ok subject is the CLI's summary line
  assert.equal(calls.length, 1);
});

test('CLI --scheduled: no open release PR is a skip, not an error', () => {
  const { api } = fakeApi([[/pulls\?state=open/, '']]);
  assert.match(run(['--scheduled'], ENV, api).line, /skipped: no open release PR/); // @source-text-assertion-ok subject is the CLI's summary line
});

test('CLI --scheduled: cadence off makes no API call that writes', () => {
  const { api, calls } = fakeApi([[/pulls\?state=open/, prJson(PR)]]);
  assert.match(run(['--scheduled'], { ...ENV, CI_RELEASE_CADENCE: '' }, api).line, /skipped: CI_RELEASE_CADENCE is not on/); // @source-text-assertion-ok subject is the CLI's summary line
  assert.ok(calls.every((a) => !a.includes('-f') && !a.includes('-X')));
});

test('CLI --regenerated: removes only mergify-trial and comments @mergifyio dequeue; `unqueued` is never named', () => {
  const { api, calls } = fakeApi([[/^repos\/o\/r\/pulls\/42 /, prJson({ ...PR, labels: [KEEP_LABEL, QUEUE_LABEL] })]]);
  const { line } = run(['--regenerated'], { ...ENV, PR: '42' }, api);
  assert.match(line, /#42: regenerated: mergify-trial removed and dequeued/); // @source-text-assertion-ok subject is the CLI's summary line
  assert.deepEqual(calls.slice(1), [
    ['-X', 'DELETE', `repos/o/r/issues/42/labels/${QUEUE_LABEL}`],
    ['repos/o/r/issues/42/comments', '-f', `body=${DEQUEUE_COMMAND}`],
  ]);
  assert.ok(!calls.flat().some((a) => a.includes(KEEP_LABEL)));
});

test('CLI --regenerated: a label already gone (404) is fine; any other failure is not', () => {
  const gone = Object.assign(new Error('gh: Label does not exist (HTTP 404)'), { stderr: 'gh: Label does not exist (HTTP 404)' });
  const pr = [/^repos\/o\/r\/pulls\/42 /, prJson({ ...PR, labels: [QUEUE_LABEL] })];
  const ok = fakeApi([pr, [/DELETE/, () => { throw gone; }]]);
  assert.doesNotThrow(() => run(['--regenerated'], { ...ENV, PR: '42' }, ok.api));
  const denied = Object.assign(new Error('HTTP 403'), { stderr: 'gh: Resource not accessible by integration (HTTP 403)' });
  const bad = fakeApi([pr, [/DELETE/, () => { throw denied; }]]);
  assert.throws(() => run(['--regenerated'], { ...ENV, PR: '42' }, bad.api), /403/);
});

test('CLI --regenerated: finds the PR by head ref when PR is unset; cadence off writes nothing', () => {
  const { api, calls } = fakeApi([[/pulls\?state=open/, prJson({ ...PR, labels: [QUEUE_LABEL] })]]);
  assert.match(run(['--regenerated'], { ...ENV, CI_RELEASE_CADENCE: 'off' }, api).line, /CI_RELEASE_CADENCE is not on/); // @source-text-assertion-ok subject is the CLI's summary line
  assert.equal(calls.length, 1);
});

test('CLI: needs REPO and a mode', () => {
  assert.throws(() => run(['--scheduled'], {}, () => ''), /REPO/);
  assert.throws(() => run([], ENV, () => ''), /one of --regenerated or --scheduled/);
});

// ------------------------------------------------------------ wiring

test('WIRING: QUEUE_LABEL is the label the release queue\'s entry rule requires', () => {
  const rule = MERGIFY.queue_rules.find((r) => r.name === 'release');
  assert.ok(rule.queue_conditions.includes(`label=${QUEUE_LABEL}`)); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
});

test('WIRING: release-pr-cadence.yml runs at 09:00 and 17:00 UTC and by hand, and calls --scheduled with both switches', () => {
  const wf = workflow('release-pr-cadence.yml');
  assert.deepEqual(wf.on.schedule.map((s) => s.cron), CADENCE_CRONS);
  assert.ok('workflow_dispatch' in wf.on); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  const step = wf.jobs.cadence.steps.find((s) => s.run === 'node scripts/ci-release-cadence.mjs --scheduled');
  assert.ok(step, 'the cadence step exists');
  assert.equal(step.env.CI_RELEASE_LANE, '${{ vars.CI_RELEASE_LANE }}');
  assert.equal(step.env.CI_RELEASE_CADENCE, '${{ vars.CI_RELEASE_CADENCE }}');
  for (const scope of ['pull-requests', 'issues']) assert.equal(wf.jobs.cadence.permissions[scope], 'write', scope);
});

test('WIRING: release.yml labels on regeneration only with the cadence off, and holds with it on', () => {
  const steps = workflow('release.yml').jobs.release.steps;
  const label = steps.find((s) => s.name === 'Queue the release PR (CI_RELEASE_LANE=on)');
  const hold = steps.find((s) => s.name === 'Hold the release PR for the cadence (CI_RELEASE_CADENCE=on)');
  assert.ok(label && hold);
  const base = "steps.changesets.outputs.pr-number != '' && vars.CI_RELEASE_LANE == 'on'";
  // Complementary: exactly one of the two runs for any variable value.
  assert.equal(label.if, `${base} && vars.CI_RELEASE_CADENCE != 'on'`);
  assert.equal(hold.if, `${base} && vars.CI_RELEASE_CADENCE == 'on'`);
  assert.equal(hold.run, 'node scripts/ci-release-cadence.mjs --regenerated');
  assert.equal(hold['continue-on-error'], true, 'a hold failure never fails a release run');
  assert.equal(hold.env.PR, '${{ steps.changesets.outputs.pr-number }}');
  assert.equal(steps.indexOf(hold), steps.indexOf(label) + 1);
});

test('WIRING: release-pr-freshness.yml holds a regenerated PR before it can mark it ready', () => {
  const steps = workflow('release-pr-freshness.yml').jobs.freshness.steps;
  const hold = steps.findIndex((s) => s.run === 'node scripts/ci-release-cadence.mjs --regenerated');
  const judge = steps.findIndex((s) => s.name === 'Squash the Version Packages PR onto main and judge it');
  assert.ok(hold >= 0 && judge >= 0 && hold < judge, 'hold runs before the step that may mark the PR ready');
  assert.equal(steps[hold].if, "github.event_name == 'push' && github.ref == 'refs/heads/changeset-release/main' && vars.CI_RELEASE_CADENCE == 'on'");
  assert.equal(steps[hold]['continue-on-error'], true, 'a hold failure never skips the freshness verdict');
});
