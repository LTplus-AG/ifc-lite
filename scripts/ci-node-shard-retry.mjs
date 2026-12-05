#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Retry a failed `Node tests (shard n/4)` package run ONCE, inside the same
 * job, when every failure in it was a vitest timeout.
 *
 * WHY. About a quarter of queue failures were `Test timed out in 5000ms` on a
 * loaded runner, 9 of 11 in shard 4, and each cost a whole queue cycle plus
 * the restart of every PR behind it. The viewer shards already retry in the
 * job (scripts/ci-shard-retry.mjs); this is the same switch and the same
 * fail-closed shape for the package shards, narrowed to timeouts: an
 * assertion failure is never retried.
 *
 * THE SWITCH is the repo variable `CI_SHARD_RETRY`, shared with the viewer
 * retry (scripts/lib/shard-retry.mjs `decideMode`): unset/`off` the retry
 * step is skipped; `shadow` the retry runs and is reported but the job keeps
 * the first attempt's verdict; `on` the first attempt is `continue-on-error`
 * and this script's exit code is the verdict.
 *
 * WHAT IS RETRIED. turbo stops at the first failed task, so the retry runs the
 * shard's own filters minus every package the first attempt's turbo run
 * summary (`--summarize`) records as passed: the failed package, and every
 * package the stopped run never reached.
 *
 * FAIL CLOSED. Exit 0 only when the first attempt failed on timeouts alone
 * (scripts/lib/node-shard-retry.mjs `classifyNodeShardLog`), the retry ran
 * within the job's remaining time, exited 0, and its own run summary shows
 * every failed package ran again and passed. Anything else exits 1. Never
 * more than one retry: this script does not loop.
 *
 *   node scripts/ci-node-shard-retry.mjs
 *     CI_SHARD_RETRY, SHARD (1-4), LOG_FILE (the first attempt's output),
 *     REPORT_DIR, JOB_STARTED_AT, JOB_TIMEOUT_MINUTES
 *
 * Writes `<REPORT_DIR>/node-retry.json`, appends to GITHUB_STEP_SUMMARY, and
 * prints a `::warning::` per timed-out test whenever a retry is attempted.
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainEntry } from './lib/is-main-entry.mjs';
import { shardFilters } from './ci-node-test-shards.mjs';
import { decideMode, oneLine, summaryLines } from './lib/shard-retry.mjs';
import { classifyNodeShardLog, judgeNodeRetry, passedPackages, retryBudgetMs, retryFilters } from './lib/node-shard-retry.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The most a retry may take; a full shard 4 run is about 8 minutes. */
export const RETRY_CAP_MS = 12 * 60_000;
/** Job time kept back for the steps after the retry (shard 4's root suites, uploads). */
export const RESERVE_MS = 4 * 60_000;
/** Less than this left is not worth starting a retry for. */
export const MIN_RETRY_MS = 60_000;

/** The run summaries turbo wrote under `<root>/.turbo/runs`, newest first. */
export function runSummaries(root) {
  const dir = join(root, '.turbo/runs');
  let names;
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names.map((n) => join(dir, n)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    console.log(`::warning::${path} is unreadable (${err.message})`);
    return null;
  }
}

function readLog(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Workflow-command escaping: %, CR and LF. */
const esc = (v) => oneLine(v).replace(/%/g, '%25');

/**
 * The retry's turbo command. In `shadow` the retry stays out of Mergify's
 * record (no token reaches the vitest reporter), like the E2E retry.
 */
export function nodeRetryCommand({ mode, filters, env, budgetMs }) {
  const { MERGIFY_TOKEN: _token, ...rest } = env;
  return {
    args: ['--kill-after=30s', `${Math.floor(budgetMs / 1000)}s`, 'pnpm', 'exec', 'turbo', 'test', '--only', '--concurrency=1', '--summarize', ...filters],
    env: {
      ...(mode === 'on' ? env : rest),
      // node:test packages' JUnit, kept apart from the first attempt's, which
      // test.yml has already uploaded.
      NODE_OPTIONS: '--test-reporter=tap --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=mergify-junit-retry.xml',
    },
  };
}

/**
 * @param {string[]} argv unused
 * @param {Record<string, string | undefined>} env
 * @param {{ root?: string, spawn?: typeof spawnSync, now?: () => number }} [deps]
 */
export function run(argv, env = process.env, deps = {}) {
  const root = deps.root ?? REPO_ROOT;
  const spawn = deps.spawn ?? spawnSync;
  const now = deps.now ?? Date.now;
  const { mode, warning } = decideMode(env.CI_SHARD_RETRY);
  if (warning) console.log(`::warning::${warning}`);
  if (!env.REPORT_DIR) throw new Error('REPORT_DIR is not set');
  if (!env.LOG_FILE) throw new Error('LOG_FILE is not set');
  const shard = Number(env.SHARD);
  const filters = shardFilters(shard);
  const reportDir = resolve(env.REPORT_DIR);
  mkdirSync(reportDir, { recursive: true });

  const log = readLog(resolve(env.LOG_FILE));
  const first = log === null
    ? { timeoutOnly: false, reason: 'the first attempt left no log', packages: [], timeouts: [] }
    : classifyNodeShardLog(log);
  const record = {
    kind: 'node',
    shard: String(shard),
    mode,
    plan: { retry: false, reason: '' },
    failedPackages: first.packages,
    tests: first.timeouts.map((t) => ({ file: `${t.pkg}: ${t.file}`, title: t.title, error: t.error })),
  };

  const summaries = runSummaries(root);
  const passed = summaries.length > 0 ? passedPackages(readJson(summaries[0])) : null;
  const budget = retryBudgetMs(env, { capMs: RETRY_CAP_MS, reserveMs: RESERVE_MS }, now());
  if (mode === 'off') record.plan.reason = 'CI_SHARD_RETRY is off';
  else if (!first.timeoutOnly) record.plan.reason = first.reason;
  else if (passed === null) record.plan.reason = "the first attempt left no readable turbo run summary, so which packages passed is unknown";
  else if (budget === null) record.plan.reason = 'JOB_STARTED_AT or JOB_TIMEOUT_MINUTES is not set, so the job time left is unknown';
  else if (budget < MIN_RETRY_MS) record.plan.reason = `only ${Math.max(0, Math.round(budget / 1000))} s of the job's time is left for a retry`;
  else record.plan = { retry: true, reason: first.reason };

  if (record.plan.retry) {
    // Visible on the run page whatever the retry's outcome.
    for (const t of record.tests) console.log(`::warning title=Timed out (node shard ${shard}), retrying::${esc(t.file)} › ${esc(t.title)}: ${esc(t.error)}`);
    const before = new Set(summaries);
    record.retryFilters = retryFilters(filters, passed);
    console.log(`[ci-node-shard-retry] rerunning: turbo test ${record.retryFilters.join(' ')}`);
    const cmd = nodeRetryCommand({ mode, filters: record.retryFilters, env, budgetMs: budget });
    const r = spawn('timeout', cmd.args, { cwd: root, stdio: 'inherit', env: cmd.env });
    const fresh = runSummaries(root).find((p) => !before.has(p));
    record.result = judgeNodeRetry({ exitCode: r.status, summary: fresh ? readJson(fresh) : null, failed: first.packages });
  }

  const ok = record.plan.retry && record.result?.passed === true;
  const outcome = { ...record, passed: ok };
  writeFileSync(join(reportDir, 'node-retry.json'), `${JSON.stringify(outcome, null, 2)}\n`);
  const lines = summaryLines(outcome);
  for (const l of lines) console.log(l);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  if (ok) {
    const verb = mode === 'on' ? 'timed out and passed on retry' : 'timed out and would have passed on retry';
    for (const t of record.tests) console.log(`::warning title=Flaky test (node shard ${shard})::${esc(t.file)} › ${esc(t.title)} ${verb}`);
  }
  return ok ? 0 : 1;
}

if (isMainEntry(import.meta.url)) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (err) {
    console.error(`[ci-node-shard-retry] ERROR: ${err.message}`);
    process.exitCode = 1;
  }
}
