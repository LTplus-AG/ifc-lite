/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * review-lane-canary.yml, RUN: what its steps hand the canary, and what they do
 * with its verdict. The canary itself is tested in lane-canary.test.mjs, which
 * that workflow runs without installing packages and so cannot parse YAML.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { flags, loadWorkflow, on, runJob, scriptCalls } from './test-fixtures/workflow-lane.mjs';

const CANARY = 'scripts/review/lane-canary.mjs';
const LANE = 'scripts/review/run-reviewer.mjs';
const canaryWorkflow = loadWorkflow('review-lane-canary.yml');

/** Every secret and variable any step here could name, each with its own value. */
const echo = (kind) => new Proxy({}, { get: (_, name) => `${kind}:${String(name)}` });
const context = {
  github: { repository: 'acme/ifc', token: 't', ref: 'refs/heads/main' },
  secrets: echo('secret'),
  vars: echo('var'),
};

const runCanary = (exit, issues = []) =>
  runJob(canaryWorkflow, 'canary', {
    context,
    rules: [
      on('node', ['--test', 'scripts/review/lane-canary.test.mjs']),
      on('node', CANARY, { stdout: 'what the canary said\n', exit }),
      on('npm', ['install', '-g', '@anthropic-ai/claude-code@']),
      on('gh', ['issue', 'list'], { json: issues }),
      on('gh', ['label', 'create']),
      on('gh', ['issue', 'create']),
      on('gh', ['issue', 'comment']),
      on('gh', ['issue', 'close']),
    ],
  });
const issueCalls = (result) => result.calls.filter((c) => c.command === 'gh' && c.argv[0] === 'issue').map((c) => c.argv.slice(0, 2).join(' '));

/** The model settings a process was started with, by name. */
const settings = (call) =>
  Object.fromEntries(Object.entries(call.env).filter(([, v]) => v.split(':')[0] === 'secret' || v.split(':')[0] === 'var'));

test('#3808: the live canary reaches the model exactly as the lane does: every credential, fallback and ensemble variable', () => {
  const [canary] = scriptCalls(runCanary(0).calls, CANARY);
  const [reviewer] = scriptCalls(
    runJob(loadWorkflow('claude-review.yml'), 'review', {
      context: { ...context, steps: { head: { outputs: { proceed: 'true' } }, rubric: { outputs: { path: '/rubric.md' } } } },
      only: ['Run the reviewer'],
      rules: [on('node', LANE, { writes: { '--out': 'raw' } })],
    }).calls,
    LANE,
  );
  assert.deepEqual(settings(canary), settings(reviewer));
  for (const secret of ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_2', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY']) {
    assert.equal(canary.env[secret], `secret:${secret}`);
  }
  for (const name of ['OPENROUTER_REVIEW_MODELS', 'REVIEW_ENSEMBLE_MODELS', 'REVIEW_ENSEMBLE_STRONG_ON_RISK']) {
    assert.equal(canary.env[name], `var:${name}`);
  }
});

test('a failing canary raises the ops issue with its output, and fails the run', () => {
  const down = runCanary(1);
  assert.equal(down.status, 'failure', 'the canary step tolerates the failure, so a later step has to report it');
  assert.deepEqual(issueCalls(down), ['issue list', 'issue create']);
  const created = down.calls.find((c) => c.argv[1] === 'create' && c.argv[0] === 'issue');
  assert.match(flags(created)['--body'], /what the canary said/);
  assert.deepEqual(issueCalls(runCanary(1, [{ number: 9 }])), ['issue list', 'issue comment'], 'an open issue is updated, not duplicated');
});

test('a passing canary closes the open ops issue', () => {
  const up = runCanary(0, [{ number: 9 }]);
  assert.equal(up.status, 'success');
  assert.deepEqual(issueCalls(up), ['issue list', 'issue close']);
});
