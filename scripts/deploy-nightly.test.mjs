/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13326: the embed finished 160 seconds after the old 20-minute window.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../.github/workflows/deploy-nightly.yml', import.meta.url), 'utf8'));
const job = workflow.jobs['advance-production'];
const verify = job.steps.find(step => step.id === 'verify').run;

function run(script, env = {}) {
  const result = spawnSync('bash', ['-c', script], {
    encoding: 'utf8', timeout: 30000,
    env: { PATH: process.env.PATH, ...env },
  });
  if (result.error) throw result.error;
  return result;
}

function simulate(state, readyAfter) {
  // Unsetting Bash's SECONDS removes its special clock behavior. Advance only on sleep.
  return run(`
    unset SECONDS
    SECONDS=0
    sleep() { SECONDS=$((SECONDS + $1)); }
    GITHUB_OUTPUT=$(mktemp)
    trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"; echo elapsed=$SECONDS' EXIT
    curl() {
      local state=READY
      if [[ $* == *app=ifc-lite-viewer-embed* && $SECONDS -lt $READY_AFTER ]]; then
        state=$STATE
      fi
      printf '{"deployments":[{"target":"production","readyState":"%s"}]}\\n200\\n' "$state"
    }
    ${verify}
  `, {
    SHA: 'abc', TEAM_ID: 'test', VERCEL_TOKEN: 'test',
    STATE: state, READY_AFTER: String(readyAfter),
  });
}

test('late embed verifies within the 30-minute job', () => {
  assert.equal(job['timeout-minutes'], 30);
  const result = simulate('BUILDING', 1360);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /elapsed=1360\b/);
  assert.match(result.stdout, /verified=true/);
});

test('an unfinished embed fails verification at 25 minutes', () => {
  const result = simulate('QUEUED', 1600);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /elapsed=1500\b/);
  assert.match(result.stdout, /::error::.*ifc-lite-viewer-embed/);
  assert.doesNotMatch(result.stdout, /verified=true/);
});

test('a persistent build error still fails on poll three', () => {
  const result = simulate('ERROR', 1600);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /elapsed=40\b/);
  assert.match(result.stdout, /ifc-lite-viewer-embed\(ERROR\)/);
});

test('the alert distinguishes incomplete verification from a failed deployment', () => {
  const report = job.steps.find(step => step.if?.includes("job.status != 'success'"));
  const result = run(`
    gh() {
      if [[ $1 == issue && $2 == create ]]; then printf '%s\\n' "$@"; fi
    }
    ${report.run.replace(/\$\{\{ job\.status }}/, 'failure')}
  `, {
    GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'test/repo', GITHUB_RUN_ID: '123',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /test\/repo\/actions\/runs\/123/);
  assert.match(result.stdout, /25 minutes/);
  assert.match(result.stdout, /builds can finish later/);
  assert.doesNotMatch(result.stdout, /frozen|Nothing has deployed|cannot advance production/);
});
