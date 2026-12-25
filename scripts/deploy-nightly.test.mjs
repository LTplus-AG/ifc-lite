/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13326: the embed finished 160 seconds after the old 20-minute window. On
// 2026-12-23 it took about 34 minutes and outlasted the 25-minute one.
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
    // The simulated 45 minutes fork a few thousand processes: 28 s on a busy Mac.
    encoding: 'utf8', timeout: 120000,
    env: { PATH: process.env.PATH, ...env },
  });
  if (result.error) throw result.error;
  return result;
}

function simulate(state, readyAfter, advanceSeconds = 0) {
  // curl runs inside command substitutions. Share the fake clock across shells.
  return run(`
    set -eu
    dir=$(mktemp -d)
    GITHUB_ENV=$dir/env
    GITHUB_OUTPUT=$dir/output
    clock=$dir/clock
    echo 0 > "$clock"
    date() { cat "$clock"; }
    sleep() { echo "$(( $(date) + $1 ))" > "$clock"; }
    trap 'cat "$GITHUB_OUTPUT"; echo elapsed=$(date); rm -rf "$dir"' EXIT
    ${job.steps.find(step => step.id === 'budget').run}
    source "$GITHUB_ENV"
    sleep "$ADVANCE"
    curl() {
      local state=READY now=$(date)
      if [[ $STATE == missing ]]; then
        state=QUEUED
        if (( now >= 2720 )); then
          # Four missing polls, then consume the final 20s in GET and recovery.
          if (( now >= 2800 )); then
            local method=GET
            if [[ $* == *"-X POST"* ]]; then method=POST; fi
            echo "request $method $now limit=$3" >> "$GITHUB_OUTPUT"
            sleep "$3"
          fi
          printf '{"deployments":[]}\\n200\\n'
          return
        fi
      elif [[ $* == *app=ifc-lite-viewer-embed* && $now -lt $READY_AFTER ]]; then
        state=$STATE
      fi
      printf '{"deployments":[{"target":"production","readyState":"%s"}]}\\n200\\n' "$state"
    }
    ${verify}
  `, {
    SHA: 'abc', TEAM_ID: 'test', VERCEL_TOKEN: 'test',
    STATE: state, READY_AFTER: String(readyAfter), ADVANCE: String(advanceSeconds),
  });
}

test('slow advance leaves time to report all pending projects, including recovery calls', () => {
  const ids = job.steps.map(step => step.id);
  assert.ok(ids.indexOf('budget') < ids.indexOf('advance'));
  assert.equal(job.steps.find(step => step.id === 'advance')['timeout-minutes'], 10);
  const result = simulate('missing', 0, 540);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(result.stdout.match(/^request .*$/gm), ['request GET 2800 limit=15', 'request POST 2815 limit=5']);
  assert.match(result.stdout, /elapsed=2820\b/);
  assert.match(result.stdout, /::error::.*on:ifc-lite ifc-lite-viewer-embed ifc-lite-dev/);
  assert.doesNotMatch(result.stdout, /verified=true/);
});

test('a 34-minute embed verifies within the 50-minute job', () => {
  assert.equal(job['timeout-minutes'], 50);
  const result = simulate('BUILDING', 2040);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /elapsed=2040\b/);
  assert.match(result.stdout, /verified=true/);
});

test('an unfinished embed fails verification at 45 minutes', () => {
  const result = simulate('QUEUED', 2800);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /elapsed=2700\b/);
  assert.match(result.stdout, /::error::.*ifc-lite-viewer-embed/);
  assert.doesNotMatch(result.stdout, /verified=true/);
});

test('a persistent build error still fails on poll three', () => {
  const result = simulate('ERROR', 2800);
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
  assert.match(result.stdout, /45 minutes/);
  assert.match(result.stdout, /builds can finish later/);
  assert.doesNotMatch(result.stdout, /frozen|Nothing has deployed|cannot advance production/);
});
