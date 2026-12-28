/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Budget and checkout-retry tests for `scripts/lib/viewer-select-run.mjs` and
 * `.github/workflows/test.yml` (#15256).
 *
 * Run: node --test scripts/lib/viewer-select-run.test.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parse } from 'yaml';

import { REPORT_RESERVE_MS, childSeconds, firstAttemptSeconds } from './viewer-select-run.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const START_S = 1_700_000_000;
const env20 = { JOB_STARTED_AT: String(START_S), JOB_TIMEOUT_MINUTES: '20' };
const at = (elapsedSec) => (START_S + elapsedSec) * 1000;
const POST_FAILURE_IF =
  "always() && (steps.checkout.outcome == 'cancelled' || (steps.checkout.outcome == 'failure' && steps.checkout_retry.outcome != 'success'))";

test('firstAttemptSeconds does not throw away first-attempt time for speculative retry room after a slow checkout (#15256)', () => {
  // Reproduces #15228 (run 51816012748): 510 s checkout + 70 s setup = 580 s elapsed
  // in a 20 min (1200 s) job. Hard room before the 180 s report reserve + 30 s kill-after
  // is 410 s. Reserving 5 min (300 s) cut the first attempt to 320 s (< 420 s budget),
  // causing a timeout that cannot be retried anyway.
  assert.equal(firstAttemptSeconds(env20, at(580)), 410);
  // At 450 s elapsed, hard room is 540 s and 5-min reserve would cut to 450 s;
  // protect the 480 s (8 min) first-attempt floor while still leaving 60 s retry room.
  assert.equal(firstAttemptSeconds(env20, at(450)), 480);
});

test('firstAttemptSeconds preserves retry room on normal and single-retry checkouts and never breaches REPORT_RESERVE_MS', () => {
  // Normal run (~90 s setup): full 5 min end reserve (2 min retry + 3 min report reserve).
  assert.equal(firstAttemptSeconds(env20, at(90)), 810);
  // Bounded 3 min checkout timeout + 15 s retry + 75 s setup = 270 s elapsed:
  // still 630 s (10.5 min) for first attempt plus full retry and reporting reserves.
  assert.equal(firstAttemptSeconds(env20, at(270)), 630);
  // Near the reporting reserve: hard cap still leaves REPORT_RESERVE_MS + 30 s kill-after.
  assert.equal(firstAttemptSeconds(env20, at(960)), 30);
  assert.equal(firstAttemptSeconds(env20, at(990)), 0);
  assert.equal(firstAttemptSeconds(env20, at(995)), 0);
  // Unknown job start/limit falls back to 12 min.
  assert.equal(firstAttemptSeconds({}, at(0)), 12 * 60);
  // Direct childSeconds check: hard cap always stops REPORT_RESERVE_MS + 30 s before job end.
  assert.equal(childSeconds(env20, 10_000_000, at(580)), Math.floor((1200_000 - REPORT_RESERVE_MS - 30_000 - 580_000) / 1000));
});

test('WIRING: test.yml bounds actions/checkout with one clean retry, cleans temp auth files before retry and after failed retry, and keeps JOB_STARTED_AT at job start (#15256)', (t) => {
  const jobs = parse(readFileSync(join(REPO_ROOT, '.github/workflows/test.yml'), 'utf8')).jobs;
  let cleanupScript = null;

  for (const jobId of ['viewer-tests-selected', 'viewer-tests', 'viewer-e2e', 'typecheck']) {
    const job = jobs[jobId];
    assert.ok(job, `missing job ${jobId}`);
    const checkouts = job.steps
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@'));
    assert.equal(checkouts.length, 2, `${jobId}: expected initial bounded checkout plus one retry`);

    const [first, retry] = checkouts;
    assert.equal(first.step.id, 'checkout', `${jobId}: first checkout needs id: checkout`);
    assert.equal(first.step['continue-on-error'], true, `${jobId}: first checkout must allow retry on timeout/failure`);
    assert.ok(
      Number.isInteger(first.step['timeout-minutes']) && first.step['timeout-minutes'] >= 2 && first.step['timeout-minutes'] <= 4,
      `${jobId}: first checkout timeout-minutes must be 2..4, got ${first.step['timeout-minutes']}`,
    );

    const preRetryCleanup = job.steps[first.index + 1];
    assert.equal(retry.index, first.index + 2, `${jobId}: retry checkout must follow pre-retry cleanup directly`);
    assert.equal(preRetryCleanup.if, "steps.checkout.outcome == 'failure'", `${jobId}: pre-retry cleanup runs only when checkout failed/timed out`);
    assert.equal(preRetryCleanup['continue-on-error'], undefined, `${jobId}: pre-retry cleanup must fail closed`);
    assert.equal(preRetryCleanup.shell, 'bash', `${jobId}: pre-retry cleanup must use bash`);
    assert.equal(typeof preRetryCleanup.run, 'string', `${jobId}: pre-retry cleanup must carry a run script`);

    assert.equal(retry.step.id, 'checkout_retry', `${jobId}: retry checkout needs id: checkout_retry`);
    assert.equal(retry.step.if, "steps.checkout.outcome == 'failure'", `${jobId}: retry runs only when checkout failed/timed out`);
    assert.equal(retry.step['continue-on-error'], undefined, `${jobId}: retry must fail closed if it fails too`);
    assert.equal(retry.step.uses, first.step.uses, `${jobId}: retry must pin the same actions/checkout SHA`);
    assert.deepEqual(retry.step.with, first.step.with, `${jobId}: retry must pass identical checkout options`);
    assert.ok(
      Number.isInteger(retry.step['timeout-minutes']) && retry.step['timeout-minutes'] >= 2 && retry.step['timeout-minutes'] <= 4,
      `${jobId}: retry checkout timeout-minutes must be 2..4, got ${retry.step['timeout-minutes']}`,
    );

    const postFailCleanup = job.steps[retry.index + 1];
    assert.ok(postFailCleanup, `${jobId}: missing post-failure auth cleanup step after retry checkout`);
    assert.equal(postFailCleanup.if, POST_FAILURE_IF, `${jobId}: post-failure cleanup must cover cancelled checkout and failed/cancelled retry before downstream steps`);
    assert.equal(postFailCleanup['continue-on-error'], undefined, `${jobId}: post-failure cleanup must fail closed`);
    assert.equal(postFailCleanup.shell, 'bash', `${jobId}: post-failure cleanup must use bash`);
    assert.equal(postFailCleanup.run, preRetryCleanup.run, `${jobId}: post-failure cleanup must run the same fail-closed auth cleanup as pre-retry`);

    if (cleanupScript === null) cleanupScript = preRetryCleanup.run;
    else assert.equal(preRetryCleanup.run, cleanupScript, `${jobId}: all bounded checkout jobs share the same cleanup script`);

    if (jobId !== 'typecheck') {
      const startIdx = job.steps.findIndex((s) => typeof s.run === 'string' && s.run.includes('JOB_STARTED_AT='));
      assert.ok(startIdx >= 0 && startIdx < first.index, `${jobId}: JOB_STARTED_AT must stay before checkout so timeout-minutes reporting reserve stays exact`);
    }
  }

  // Execute the shipped cleanup script against real temp directories to verify
  // it removes .git + actions/checkout git-credentials-*.config files, keeps
  // unrelated RUNNER_TEMP files, succeeds when empty, and fails closed on errors.
  const sandbox = mkdtempSync(join(tmpdir(), 'checkout-cleanup-'));
  const runnerTemp = join(sandbox, 'runner temp');
  const workspace = join(sandbox, 'workspace');
  mkdirSync(runnerTemp, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  t.after(() => {
    try { chmodSync(runnerTemp, 0o755); } catch { /* swallow-ok: restore test temp dir perms before rmSync */ }
    rmSync(sandbox, { recursive: true, force: true });
  });

  // 1. Populated: removes .git and all git-credentials-*.config, keeps unrelated files.
  mkdirSync(join(workspace, '.git'), { recursive: true });
  writeFileSync(join(workspace, '.git', 'index.lock'), 'locked');
  const cred1 = join(runnerTemp, 'git-credentials-11111111-2222-3333-4444-555555555555.config');
  const cred2 = join(runnerTemp, 'git-credentials-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.config');
  const unrelated = join(runnerTemp, 'keep-me.txt');
  writeFileSync(cred1, '[http "https://github.com/"]\n\textraheader = AUTHORIZATION: basic secret\n');
  writeFileSync(cred2, '[http "https://github.com/"]\n\textraheader = AUTHORIZATION: basic secret2\n');
  writeFileSync(unrelated, 'ok');

  const populated = spawnSync('bash', ['-c', cleanupScript], {
    cwd: workspace,
    env: { PATH: process.env.PATH, RUNNER_TEMP: runnerTemp },
    encoding: 'utf8',
  });
  assert.equal(populated.status, 0, `populated cleanup failed: ${populated.stderr}`);
  assert.equal(existsSync(join(workspace, '.git')), false, '.git must be removed');
  assert.equal(existsSync(cred1), false, 'first git-credentials-*.config must be removed');
  assert.equal(existsSync(cred2), false, 'second git-credentials-*.config must be removed');
  assert.equal(existsSync(unrelated), true, 'unrelated RUNNER_TEMP files must stay untouched');

  // 2. Empty: succeeds when neither .git nor any git-credentials-*.config exists.
  const empty = spawnSync('bash', ['-c', cleanupScript], {
    cwd: workspace,
    env: { PATH: process.env.PATH, RUNNER_TEMP: runnerTemp },
    encoding: 'utf8',
  });
  assert.equal(empty.status, 0, `empty cleanup failed: ${empty.stderr}`);

  // 3. Fail closed when RUNNER_TEMP is unset/empty.
  const missingEnv = spawnSync('bash', ['-c', cleanupScript], {
    cwd: workspace,
    env: { PATH: process.env.PATH, RUNNER_TEMP: '' },
    encoding: 'utf8',
  });
  assert.notEqual(missingEnv.status, 0, 'cleanup must fail closed when RUNNER_TEMP is empty');

  // 4. Fail closed when a credentials file cannot be removed (read-only parent dir, non-root).
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    const lockedCred = join(runnerTemp, 'git-credentials-locked.config');
    writeFileSync(lockedCred, 'secret');
    chmodSync(runnerTemp, 0o555);
    const failedRemove = spawnSync('bash', ['-c', cleanupScript], {
      cwd: workspace,
      env: { PATH: process.env.PATH, RUNNER_TEMP: runnerTemp },
      encoding: 'utf8',
    });
    chmodSync(runnerTemp, 0o755);
    assert.notEqual(failedRemove.status, 0, 'cleanup must fail closed if a credentials file cannot be deleted');
  }
});
