/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `review` job of claude-review.yml, RUN. Each script it calls has its own
 * tests; this covers what only the workflow decides: which scripts run, in what
 * order, with which arguments and which credentials, on every route through it.
 *
 * Every one of these has been wrong in production while each script's own suite
 * was green: a lane that never asked for the context pack, a checkout too
 * shallow to build one, a retry reason the workflow's grep did not know.
 *
 * `node` and `gh` are stand-ins (test-fixtures/workflow-lane.mjs), so no model and no
 * network. The small decision scripts (`classify-review-target`,
 * `retry-outcome`) are the real ones.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { flags, jobRuns, loadWorkflow, loadWorkflows, on, REAL, ROOT, runJob, scriptCalls } from './test-fixtures/workflow-lane.mjs';
import { shippedJson } from './test-fixtures/shipped-inputs.mjs';
import { REASONS } from './validate-findings.mjs';
import { RETRYABLE_VALIDATION_REASONS } from './retry-prompt.mjs';

const WORKFLOW = loadWorkflow('claude-review.yml');
const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);

/** A distinct value per secret and variable, so a swapped pair cannot pass. */
const named = (kind, names) => Object.fromEntries(names.map((n) => [n, `${kind}:${n}`]));
const SECRETS = named('secret', ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_2', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'TYPESAFE_API_KEY']);
const VARS = {
  ...named('var', [
    'OPENROUTER_REVIEW_MODELS', 'OPENROUTER_JUDGE_MODELS', 'REVIEW_ENSEMBLE_MODELS', 'REVIEW_ENSEMBLE_STRONG_ON_RISK',
    'REVIEW_ENSEMBLE_STRONG_MODEL', 'REVIEW_ENSEMBLE_REASONING_PROFILE', 'REVIEW_CLAUDE_EFFORT', 'JUDGE_CLAUDE_EFFORT',
    'OPENAI_REVIEW_MODEL', 'OPENAI_JUDGE_MODEL',
  ]),
  CLAUDE_REVIEW_ENABLED: 'true',
};

const pullRequest = (patch = {}) => ({
  number: 7, draft: false, title: 'fix: a thing', body: 'What it does.',
  head: { sha: HEAD, ref: 'fix/thing', repo: { full_name: 'acme/ifc' } },
  base: { sha: BASE },
  ...patch,
});
const context = (pr = pullRequest(), vars = VARS) => ({
  github: { repository: 'acme/ifc', token: 'gh-token', run_id: 1, run_attempt: 1, event: { action: 'synchronize', pull_request: pr } },
  secrets: SECRETS,
  vars,
  needs: {},
});

const S = {
  posted: 'scripts/check-review-posted.mjs',
  input: 'scripts/review/build-review-input.mjs',
  reviewer: 'scripts/review/run-reviewer.mjs',
  validator: 'scripts/review/validate-findings.mjs',
  dedup: 'scripts/review/dedup-findings.mjs',
  judge: 'scripts/review/run-judge.mjs',
  post: 'scripts/review/post-review.mjs',
};
const base64 = (text) => ({ content: Buffer.from(text).toString('base64') });

/** Answers for a lane where everything works. `overrides` are matched first. */
const answers = (...overrides) => [
  ...overrides,
  on('gh', ['pulls/7', '.head.sha'], { json: { head: { sha: HEAD } } }),
  on('gh', ['pulls/7', '.body'], { json: { body: 'What it does.' } }),
  on('gh', [`contents/scripts/review-posted.config.json?ref=${BASE}`], { json: base64('{"from":"base"}') }),
  on('gh', [`contents/scripts/review/rubric.md?ref=${BASE}`], { json: base64('base rubric') }),
  on('gh', [`contents/scripts/review/judge.md?ref=${BASE}`], { json: base64('base judge rubric') }),
  on('npm', ['install', '-g', '@anthropic-ai/claude-code@']),
  on('node', S.posted, { outputs: { covered: 'false', full: 'false' }, exit: 1 }),
  on('node', 'scripts/review/classify-review-target.mjs', REAL),
  on('node', S.input, { writes: { '--out': '{}' } }),
  on('node', S.reviewer, { writes: { '--out': 'raw answer' } }),
  on('node', S.validator, { writes: { '--out': '{"findings":["validated"]}' } }),
  on('node', 'scripts/review/lib/retry-outcome.mjs', REAL),
  on('node', S.dedup, { writes: { '--out': '{"findings":["deduped"]}' } }),
  on('node', S.judge, { writes: { '--out': '{"findings":["judged"]}' } }),
  on('node', S.post),
];
const lane = (opts = {}) => runJob(WORKFLOW, 'review', { context: opts.context ?? context(), rules: answers(...(opts.overrides ?? [])) });
const only = (result, script) => {
  const found = scriptCalls(result.calls, script);
  assert.equal(found.length, 1, `${script} must run exactly once, ran ${found.length} time(s)`);
  return found[0];
};
const refusal = (reason) => ({ stderr: `❌ ${reason}: why it was refused\n`, exit: 1 });

const HAPPY = lane();

test('the ordinary route reviews, validates, merges, judges and posts what the judge returned', () => {
  assert.equal(HAPPY.status, 'success', HAPPY.steps.map((s) => `${s.name}: ${s.outcome}\n${s.output}`).join('\n'));
  const order = HAPPY.calls.flatMap((c) => Object.entries(S).filter(([, s]) => scriptCalls([c], s).length > 0).map(([name]) => name));
  assert.deepEqual(order, ['posted', 'input', 'reviewer', 'validator', 'dedup', 'judge', 'post']);
  const post = flags(only(HAPPY, S.post));
  assert.deepEqual(JSON.parse(HAPPY.temp['judged.json']), { findings: ['judged'] });
  assert.equal(post['--sha'], HEAD);
  assert.equal(post['--pr'], '7');
  assert.equal(post['--nothing-to-review'], undefined);
  assert.equal(post['--all-findings-dropped'], undefined);
});

test('the reviewer is asked with a context pack and the PR description, or the pack is dead in production', () => {
  // `build-review-input.mjs` builds a pack only when given `--base`, and fails
  // soft without one. The lane once passed neither flag, so the pack was
  // written, tested, measured at 7% -> 20% recall, and never used.
  const asked = flags(only(HAPPY, S.input));
  assert.equal(asked['--base'], BASE, 'without --base the lane builds no pack at all');
  assert.equal(asked['--sha'], HEAD);
  assert.equal(HAPPY.temp['pr-body.md'], 'What it does.\n', 'the body file must carry the PR description');
  assert.equal(asked['--body-file'].split('/').pop(), 'pr-body.md');
  // And what it builds is what the reviewer and the validator both read.
  assert.equal(flags(only(HAPPY, S.reviewer))['--input'], asked['--out']);
  assert.equal(flags(only(HAPPY, S.validator))['--input'], asked['--out']);
});

test('every workflow that builds a review input checks out FULL HISTORY, or the pack is silently empty', () => {
  // actions/checkout defaults to depth 1, which holds neither base.sha nor
  // head.sha: `git grep <base.sha>` exits 128, both callers catch, and the pack
  // logs "0 sibling excerpt(s)", exactly what a PR with no siblings logs. Every
  // checkout of such a workflow, since a shallow one in the job that builds the
  // pack is the one that counts.
  const builders = [...loadWorkflows()].filter(([, wf]) =>
    Object.values(wf.jobs).some((job) => (job.steps ?? []).some((step) => shellRuns(step.run, 'build-review-input.mjs'))));
  assert.ok(builders.some(([file]) => file === 'claude-review.yml'), 'the review lane itself must be among them');
  for (const [file, wf] of builders) {
    const checkouts = Object.values(wf.jobs).flatMap((job) => job.steps ?? []).filter((s) => s.uses?.split('@')[0] === 'actions/checkout');
    assert.ok(checkouts.length > 0, `${file} must check out the repository`);
    for (const step of checkouts) assert.equal(step.with?.['fetch-depth'], 0, `${file}: a shallow checkout empties the context pack`);
  }
});

/** Whether a shell script runs `script`: a word of it, outside comment lines. */
function shellRuns(run, script) {
  const words = (run ?? '').split('\n').filter((l) => l.trim()[0] !== '#').join('\n').split(/[\s"'$(){};|&]+/);
  return words.some((w) => w.split('/').pop() === script);
}

const envOf = (call, names) => Object.fromEntries(names.map((n) => [n, call.env[n]]));
const REVIEW_CREDENTIALS = ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_2', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY'];
const REVIEW_VARS = [
  'OPENROUTER_REVIEW_MODELS', 'REVIEW_ENSEMBLE_MODELS', 'REVIEW_ENSEMBLE_STRONG_ON_RISK', 'REVIEW_ENSEMBLE_STRONG_MODEL',
  'REVIEW_ENSEMBLE_REASONING_PROFILE', 'REVIEW_CLAUDE_EFFORT', 'OPENAI_REVIEW_MODEL',
];
const pick = (from, names) => Object.fromEntries(names.map((n) => [n, from[n]]));

test('the first attempt and the retry reach the model with the same credentials, fallbacks and ensemble', () => {
  // Without this the failover is dead code that tests green: `resolveTokens`
  // reads the environment, and only the workflow builds the environment.
  const retried = lane({ overrides: [on('node', S.validator, refusal('RAW_UNPARSEABLE'), { writes: { '--out': '{}' } })] });
  const attempts = scriptCalls(retried.calls, S.reviewer);
  assert.equal(attempts.length, 2);
  for (const attempt of attempts) {
    assert.deepEqual(envOf(attempt, REVIEW_CREDENTIALS), pick(SECRETS, REVIEW_CREDENTIALS), attempt.step);
    assert.deepEqual(envOf(attempt, REVIEW_VARS), pick(VARS, REVIEW_VARS), attempt.step);
  }
});

test('the judge has its own provider chain and model list', () => {
  const judge = only(HAPPY, S.judge);
  assert.deepEqual(envOf(judge, REVIEW_CREDENTIALS), pick(SECRETS, REVIEW_CREDENTIALS));
  const names = ['OPENROUTER_JUDGE_MODELS', 'JUDGE_CLAUDE_EFFORT', 'OPENAI_JUDGE_MODEL'];
  assert.deepEqual(envOf(judge, names), pick(VARS, names));
});

test('a refused answer is retried ONCE, for exactly the reasons RETRYABLE_VALIDATION_REASONS names', () => {
  // The list exists twice: that Set, which writes the retry prompt, and a grep
  // in the workflow, which decides whether to retry at all. A reason in one and
  // not the other is a retry that never fires, or prose that lies.
  assert.ok(REASONS.size > RETRYABLE_VALIDATION_REASONS.size, 'some reasons must not be retryable, or half of this proves nothing');
  for (const reason of REASONS) {
    const result = runJob(WORKFLOW, 'review', {
      context: { ...context(), steps: { head: { outputs: { proceed: 'true' } }, rubric: { outputs: { path: '/rubric.md' } } } },
      only: ['Validate the findings'],
      files: { 'raw-review.txt': 'raw', 'review-input.json': '{}' },
      // Refused every time: a second retry would show up as a third validation.
      rules: answers(on('node', S.validator, refusal(reason))),
    });
    const retryable = RETRYABLE_VALIDATION_REASONS.has(reason);
    const retries = scriptCalls(result.calls, S.reviewer);
    assert.equal(retries.length, retryable ? 1 : 0, `${reason}: retried ${retries.length} time(s)`);
    assert.equal(scriptCalls(result.calls, S.validator).length, retryable ? 2 : 1, `${reason}: validations`);
    if (retryable) {
      const asked = flags(retries[0]);
      assert.equal(asked['--retry-reason'], reason, 'the prompt must be told which reason it is answering');
      assert.equal(asked['--retry-note'].split('/').pop(), 'validate.log');
    }
    // Refused twice is a failure, except for the one shape that leaves a marker.
    assert.equal(result.status, reason === 'VALIDATION_EMPTY' ? 'success' : 'failure', reason);
  }
});

const REVIEWING = [S.reviewer, S.validator, S.dedup, S.judge];

for (const reason of ['NO_FILES', 'NOTHING_FITS']) {
  test(`${reason}: nothing is reviewed, and the head still gets a nothing-to-review marker`, () => {
    // Without the marker the gate reads NOT_POSTED on a head no re-run can fix.
    const result = lane({ overrides: [on('node', S.input, refusal(reason))] });
    assert.equal(result.status, 'success');
    for (const script of REVIEWING) assert.deepEqual(scriptCalls(result.calls, script), [], `${script} has nothing to read`);
    assert.deepEqual(result.calls.filter((c) => c.command === 'npm'), [], 'no reviewer CLI is needed');
    const post = flags(only(result, S.post));
    assert.equal(post['--nothing-to-review'], true);
    assert.equal(post['--all-findings-dropped'], undefined);
    assert.equal(post['--findings'], undefined);
  });
}

test('an input that fails for any other reason fails the lane and posts nothing', () => {
  const result = lane({ overrides: [on('node', S.input, refusal('REVIEW_TOO_LARGE'))] });
  assert.equal(result.status, 'failure');
  for (const script of [...REVIEWING, S.post]) assert.deepEqual(scriptCalls(result.calls, script), []);
});

test('#3775: findings dropped twice leave a `dropped` marker, which does not claim the model never ran', () => {
  const dropped = { stderr: '⚠️  DROPPED findings[0]: never sent\n❌ VALIDATION_EMPTY: NONE survived.\n', exit: 1 };
  const result = lane({ overrides: [on('node', S.validator, dropped)] });
  assert.equal(result.status, 'success');
  assert.deepEqual(scriptCalls(result.calls, S.judge), [], 'there is no findings.json to judge');
  assert.deepEqual(scriptCalls(result.calls, S.dedup), []);
  const post = flags(only(result, S.post));
  assert.equal(post['--all-findings-dropped'], true);
  assert.equal(post['--nothing-to-review'], undefined, 'that marker would seal the head as covered');
  assert.equal(post['--findings'], undefined);
});

test('#3775: a retry whose reviewer crashed posts no marker at all', () => {
  // validate.log still holds the FIRST attempt's VALIDATION_EMPTY here.
  const result = lane({
    overrides: [
      on('node', [S.reviewer, '--retry-note'], { exit: 1 }),
      on('node', S.validator, refusal('VALIDATION_EMPTY')),
    ],
  });
  assert.equal(result.status, 'failure');
  assert.deepEqual(scriptCalls(result.calls, S.post), []);
});

test('THE MATCHED PAIR: every identity the lane posts as is one the GATE accepts', () => {
  // The lane names the identity it posts as; review-posted.config.json names the
  // ones whose marker counts. Changing one alone makes every marker invisible
  // and the gate reads NOT_POSTED on every PR. Change both or neither.
  const accepted = new Set(shippedJson('scripts/review-posted.config.json').expectedAuthors.map((a) => a.toLowerCase()));
  const skipped = lane({ overrides: [on('node', S.input, refusal('NO_FILES'))] });
  for (const result of [HAPPY, skipped]) {
    const author = flags(only(result, S.post))['--author'];
    assert.ok(accepted.has(author.toLowerCase()), `the gate does not accept \`${author}\` (${[...accepted].join(', ')})`);
  }
});

test('a head that already has a verdict is not reviewed again: the lane dedups on `covered`, not `full`', () => {
  // A partial review is covered but not full. Deduping on `full` would review
  // such a head on every re-trigger and post its comments again.
  const partial = lane({ overrides: [on('node', S.posted, { outputs: { covered: 'true', full: 'false' } })] });
  assert.equal(partial.status, 'success');
  for (const script of [S.input, ...REVIEWING, S.post]) assert.deepEqual(scriptCalls(partial.calls, script), []);
  // The other way round must review, or the lane reads `full`.
  const uncovered = lane({ overrides: [on('node', S.posted, { outputs: { covered: 'false', full: 'true' } })] });
  only(uncovered, S.post);
});

test('the allowlist and the rubric come from the base branch, so a PR cannot edit its own reviewer', () => {
  assert.equal(HAPPY.temp['rubric.md'], 'base rubric');
  assert.equal(HAPPY.temp['review-posted.base.json'], '{"from":"base"}');
  assert.equal(flags(only(HAPPY, S.reviewer))['--rubric'].split('/').pop(), 'rubric.md');
  assert.notEqual(flags(only(HAPPY, S.reviewer))['--rubric'], join(ROOT, 'scripts/review/rubric.md'));
  assert.equal(flags(only(HAPPY, S.post))['--config'].split('/').pop(), 'review-posted.base.json');
});

test('the lane runs on a ready same-repo PR and on the draft release PR, and stands down elsewhere', () => {
  const runs = (pr, vars) => jobRuns(WORKFLOW, 'review', context(pullRequest(pr), vars));
  const head = pullRequest().head;
  assert.equal(runs({}), true);
  assert.equal(runs({ draft: true }), false);
  assert.equal(runs({ draft: true, title: 'chore: version packages', head: { ...head, ref: 'changeset-release/main' } }), true);
  assert.equal(runs({ head: { ...head, repo: { full_name: 'someone/ifc' } } }), false, 'a fork has no secrets');
  assert.equal(runs({ head: { ...head, ref: 'mergify/merge-queue/abc' } }), false);
  assert.equal(runs({}, { ...VARS, CLAUDE_REVIEW_ENABLED: 'false' }), false);
});
