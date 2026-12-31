/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `review-posted` and `stand-down-clear` jobs of claude-review.yml, RUN:
 * when the gate polls, for how long, and what its answer does to the
 * `llm-reviewed` label. The gate itself is tested in
 * check-review-posted.test.mjs, which that job runs without installing packages
 * and so cannot parse YAML.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

import { flags, jobRuns, loadWorkflow, on, REAL, ROOT, runJob, scriptCalls } from './review/test-fixtures/workflow-lane.mjs';
import { REVIEW_LANE_TIMEOUT_SECONDS, REVIEW_POSTED_JOB_TIMEOUT_SECONDS, REVIEW_POSTED_POLL_SECONDS } from './review-lane-budget.mjs';

const WORKFLOW = loadWorkflow('claude-review.yml');
const GATE = 'scripts/check-review-posted.mjs';
const LABEL = 'llm-reviewed';
const HEAD = 'a'.repeat(40);

const context = ({ enabled = 'true', review = 'success', action = 'synchronize' } = {}) => ({
  github: {
    repository: 'acme/ifc', token: 't',
    event: { action, pull_request: { number: 7, head: { sha: HEAD }, base: { sha: 'b'.repeat(40) } } },
  },
  secrets: {},
  vars: { CLAUDE_REVIEW_ENABLED: enabled },
  needs: { review: { result: review } },
});

/** Run the gate job; `gate` is what check-review-posted.mjs answers. */
function gateJob(opts = {}, gate = { outputs: { covered: 'true', full: 'true' } }, present = [LABEL]) {
  return runJob(WORKFLOW, 'review-posted', {
    context: context(opts),
    rules: [
      on('node', '--test'),
      on('node', 'scripts/review-lane-budget.mjs', REAL),
      on('node', GATE, gate),
      on('gh', 'contents/scripts/review-posted.config.json', { json: { content: Buffer.from('{}').toString('base64') } }),
      on('gh', ['label', 'create']),
      on('gh', ['issues/7/labels', '--method POST']),
      on('gh', ['issues/7/labels?per_page=100'], { json: present.map((name) => ({ name })) }),
      on('gh', ['--method DELETE'], opts.deleteFails ? { exit: 1 } : {}),
    ],
  });
}

/** What a job did to labels, as `verb name` from the calls themselves. */
function labelEdits(calls) {
  return calls.filter((c) => c.command === 'gh').flatMap(({ argv }) => {
    if (argv[0] === 'label') return [`${argv[1]} ${argv[2]}`];
    const { '--method': method } = flags({ argv });
    const path = argv[1].split('/');
    if (method === 'DELETE') return [`clear ${path.at(-1)}`];
    if (method === 'POST') return argv.filter((a) => a.split('=')[0] === 'labels[]').map((a) => `apply ${a.split('=')[1]}`);
    return [];
  });
}
const APPLIED = [`create ${LABEL}`, `apply ${LABEL}`];
const CLEARED = [`clear ${LABEL}`];

test('the gate waits for the lane, runs whatever the lane did, and keeps its check name', () => {
  // `needs: review` is what makes a 60 s poll safe against a 20-minute lane
  // (#3593 lost that race by 29 seconds); `always()` is what makes a lane that
  // was skipped or failed visible instead of a silent pass.
  const { review, 'review-posted': gate } = WORKFLOW.jobs;
  assert.deepEqual([gate.needs].flat(), ['review']);
  assert.equal(review.needs, undefined, 'the lane must not wait on its own gate');
  assert.equal(gate.name, 'Review posted', 'the required check is known by this name');
  for (const result of ['success', 'failure', 'cancelled', 'skipped']) {
    assert.equal(jobRuns(WORKFLOW, 'review-posted', context({ review: result })), true, result);
  }
});

test('both jobs carry the caps the budget module assumes', () => {
  // GitHub reads `timeout-minutes:` before any step runs, so the workflow has to
  // hold a copy. A cap below the poll kills the gate before it prints a verdict.
  assert.equal(WORKFLOW.jobs.review['timeout-minutes'] * 60, REVIEW_LANE_TIMEOUT_SECONDS);
  assert.equal(WORKFLOW.jobs['review-posted']['timeout-minutes'] * 60, REVIEW_POSTED_JOB_TIMEOUT_SECONDS);
});

test('the gate is asked about this head, with the poll budget the module prints', () => {
  const [gate] = scriptCalls(gateJob().calls, GATE);
  const asked = flags(gate);
  assert.equal(asked['--timeout-seconds'], String(REVIEW_POSTED_POLL_SECONDS));
  assert.equal(asked['--sha'], HEAD);
  assert.equal(asked['--pr'], '7');
});

test('a fully reviewed head gets the label; one that is not loses it; the gate verdict stays the job verdict', () => {
  const full = gateJob();
  assert.equal(full.status, 'success');
  assert.deepEqual(labelEdits(full.calls), APPLIED);
  // Covered but not full: some files were never shown to the reviewer, so
  // CodeRabbit must not stand down on it.
  const partial = gateJob({}, { outputs: { covered: 'true', full: 'false' } });
  assert.equal(partial.status, 'success');
  assert.deepEqual(labelEdits(partial.calls), CLEARED);
  const none = gateJob({}, { outputs: { covered: 'false', full: 'false' }, exit: 1 });
  assert.equal(none.status, 'failure');
  assert.deepEqual(labelEdits(none.calls), CLEARED, 'the label is cleared although the gate step failed');
});

test('the label step reports what is ON the PR, not what it asked for', () => {
  const step = (result) => result.steps.find((s) => s.name === 'Mark covered so CodeRabbit can stand down').output;
  assert.match(step(gateJob()), /is ON the PR/);
  // A longer name that contains the label is not the label.
  assert.match(step(gateJob({}, undefined, [`not-${LABEL}`])), /NOT ON THE PR/);
});

test('#14089: only a disabled, skipped lane bypasses polling, and it clears the label without a verdict', () => {
  const off = gateJob({ enabled: 'false', review: 'skipped' });
  assert.equal(off.status, 'success');
  assert.deepEqual(scriptCalls(off.calls, GATE), []);
  assert.deepEqual(labelEdits(off.calls), CLEARED);
  assert.ok(off.calls.some((c) => c.command === 'node' && c.argv[0] === '--test'), 'the harness of the gate still runs');
  assert.match(off.steps.map((s) => s.output).join(''), /::notice::Claude review lane is disabled .*skipping review-posted polling/);
  // Enabled fork and draft skips, and failed reviews, must still reach the gate.
  for (const opts of [{ review: 'skipped' }, { review: 'failure' }, { enabled: 'false', review: 'success' }]) {
    assert.equal(scriptCalls(gateJob(opts).calls, GATE).length, 1, JSON.stringify(opts));
  }
  // Clearing is best effort: a fork token that cannot write must not redden the check.
  assert.equal(gateJob({ enabled: 'false', review: 'skipped', deleteFails: true }).status, 'success');
});

test('a new head clears the label up front, before any review of it exists', () => {
  assert.equal(jobRuns(WORKFLOW, 'stand-down-clear', context({ action: 'synchronize' })), true);
  assert.equal(jobRuns(WORKFLOW, 'stand-down-clear', context({ action: 'reopened' })), true);
  assert.equal(jobRuns(WORKFLOW, 'stand-down-clear', context({ action: 'opened' })), false);
  for (const exit of [0, 1]) {
    const r = runJob(WORKFLOW, 'stand-down-clear', { context: context(), rules: [on('gh', '--method DELETE', { exit })] });
    assert.equal(r.status, 'success');
    assert.deepEqual(labelEdits(r.calls), CLEARED);
  }
});

test('THE LABEL NAME IS ONE NAME: .coderabbit.yaml excludes what the workflow applies', () => {
  const coderabbit = readFileSync(join(ROOT, '.coderabbit.yaml'), 'utf8');
  // The rule is commented out while the stand-down is suspended, so no parser
  // sees it. The name still has to match, or re-enabling it matches nothing.
  // @source-text-assertion-ok the rule is a YAML comment while the stand-down is suspended; no parsed value carries it
  assert.ok(coderabbit.includes(`#   - '!${LABEL}'`), `.coderabbit.yaml has no \`!${LABEL}\` rule to re-enable`);
  const activeRules = new Set(parse(coderabbit).reviews.auto_review.labels);
  assert.ok(!activeRules.has('!claude-reviewed'), 'a vendor-named label survives in the CodeRabbit config');
});
