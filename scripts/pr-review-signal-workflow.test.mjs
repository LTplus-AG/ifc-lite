/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * pr-review-signal.yml, and the workflows whose lanes it requires: when each
 * one fires, and what the gate's step hands the gate. The gate's own policy is
 * tested in check-pr-review-signal.test.mjs, which that workflow runs without
 * installing packages and so cannot parse YAML.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { flags, jobRuns, loadWorkflow, on, runJob, scriptCalls } from './review/test-fixtures/workflow-lane.mjs';
import { referencesIn } from './review/test-fixtures/workflow-expressions.mjs';
import { shippedLanes } from './review/test-fixtures/shipped-inputs.mjs';

const SIGNAL = loadWorkflow('pr-review-signal.yml');
const TEST = loadWorkflow('test.yml');
const GATE = 'scripts/check-pr-review-signal.mjs';

const context = (event = {}) => ({
  github: {
    repository: 'acme/ifc', token: 't', head_ref: 'fix/thing',
    event: { action: 'synchronize', pull_request: { number: 7, user: { login: 'someone' } }, ...event },
  },
  secrets: {}, vars: {}, needs: {},
});

test('the gate runs after its harness, and names itself so it never waits on its own lane', () => {
  // It derives names from test.yml and lives in another file, so it cannot
  // require itself; `--self-name` is what drops its own running lane from the
  // rollup, and a name that is not this job's drops nothing.
  const { calls, status } = runJob(SIGNAL, 'review-signal', { context: context(), rules: [on('node', [])] });
  assert.equal(status, 'success');
  const [harness, gate] = calls;
  assert.ok(new Set(harness.argv).has('scripts/check-pr-review-signal.test.mjs'));
  assert.deepEqual(scriptCalls(calls, GATE), [gate]);
  const selfName = SIGNAL.jobs['review-signal'].name;
  assert.equal(flags(gate)['--self-name'], selfName);
  assert.equal(flags(gate)['--pr'], '7');
  assert.ok(!new Set(shippedLanes({ exclude: [] })).has(selfName), `"${selfName}" must not also be a job in test.yml`);
});

test('the gate workflow carries NO filter, so a PR cannot dodge the job that judges it', () => {
  // #3305's gate could not fire on the file it guarded, because that file was
  // in no path filter. A presence check that can be filtered out has the same
  // defect one level up.
  assert.deepEqual(Object.keys(SIGNAL.on.pull_request), ['types']);
});

test('the gate workflow does NOT fire on `edited`: no run beats a skipped run, and a re-poll beats nothing', () => {
  // `edited` is the retarget event. Since #3429 the gate runs on every base, so
  // a stacked PR is already red (MISSING_LANES) before it is retargeted, and
  // that verdict stands until the next push. 40% of Test runs were same-SHA
  // re-runs from `edited` waves.
  const declared = new Set(SIGNAL.on.pull_request.types);
  assert.ok(!declared.has('edited'), `declared: ${[...declared].join(', ')}`);
  for (const t of ['opened', 'synchronize', 'reopened', 'ready_for_review']) assert.ok(declared.has(t), `the gate must fire on \`${t}\``);
  // And it must not become an `if:` instead. A skipped job still publishes a
  // check run, GitHub reads the LATEST run per name, and `skipped` is a pass: a
  // body edit on a red PR would go green.
  for (const id of Object.keys(SIGNAL.jobs)) {
    for (const event of [{ action: 'synchronize' }, { action: 'edited', changes: { body: {} } }, { action: 'edited', changes: { base: {} } }]) {
      assert.equal(jobRuns(SIGNAL, id, context(event)), true, `${id} on ${JSON.stringify(event)}`);
    }
  }
});

test('test.yml fires on `edited` too, so a retargeted PR gets the lanes this gate requires', () => {
  // #3772. The gate derives its required lanes from test.yml, so a lane that
  // workflow cannot be triggered to produce is permanently absent, not failing:
  // #3695/#3699/#3701 sat that way after being retargeted onto `main`.
  const declared = new Set(TEST.on.pull_request.types);
  for (const t of ['opened', 'synchronize', 'reopened', 'edited']) assert.ok(declared.has(t), `test.yml must fire on \`${t}\``);
  // No job may tell a retarget from another edit: the skipped run would report
  // as a pass, and a description edit would turn a red PR green.
  const read = referencesIn(TEST);
  assert.ok(read.some((path) => path === 'github.event.action'), 'the walk must see the expressions of test.yml');
  assert.deepEqual(read.filter((path) => path.split('.').slice(0, 3).join('.') === 'github.event.changes'), []);
});

test('required checks have no skipped merge_group twin on pull requests', () => {
  // A merge_group-only job in a workflow that also runs on pull_request
  // publishes a SKIPPED run of the same name on every PR. Mergify reads the
  // later run, so `check-success=PR review signal` never held and no PR could
  // enter the queue (2026-11-17). The merge_group reporters live in a workflow
  // that triggers on nothing else.
  const queue = loadWorkflow('issue-queue.yml');
  for (const [file, wf] of [['pr-review-signal.yml', SIGNAL], ['issue-queue.yml', queue]]) {
    assert.ok(!Object.hasOwn(wf.on, 'merge_group'), `${file} must not trigger on merge_group`);
  }
  const group = loadWorkflow('merge-group-required-checks.yml');
  assert.deepEqual(Object.keys(group.on), ['merge_group']);
  const reported = new Set(Object.values(group.jobs).map((job) => job.name));
  for (const name of [SIGNAL.jobs['review-signal'].name, queue.jobs['issue-queue'].name, 'CLA']) {
    assert.ok(reported.has(name), `nothing reports '${name}' for a merge-queue group`);
  }
  for (const id of Object.keys(group.jobs)) {
    assert.equal(jobRuns(group, id, context()), true);
    assert.equal(runJob(group, id, { context: context(), rules: [] }).status, 'success', `${id} must report success`);
  }
});
