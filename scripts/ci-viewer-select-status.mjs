#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `PR viewer selection` commit status: the selected viewer tests'
 * verdict (scripts/ci-viewer-select.mjs), posted on the PR HEAD sha so
 * Mergify can hold a failing PR out of the merge queue without the Test run
 * turning red (a red run is never push-replayed, scripts/ci-push-replay.mjs).
 *
 * .mergify.yml's auto_merge_conditions require the status to be neither
 * failing nor pending. A status is per sha, so a push starts clean and a
 * failure on an older head can never hold the new one. An ABSENT status
 * passes (a fork PR, a run whose `changes` job died before posting).
 *
 *   --entry     the last step of the `changes` job, on every same-repo PR run
 *               that decides anything (not a no-op `edited` replay, which
 *               keeps the earlier verdict; not a Mergify batch PR):
 *                 fast lane, gated (switch `on`, frontend or Rust touched:
 *                 exactly the tests job's `if:`)  -> `pending`, closed from
 *                 the first job of the run, before the build;
 *                 full lane, same switch and paths (exactly the viewer
 *                 shards' `if:`)  -> `pending` too, until --shards;
 *                 otherwise (switch not `on`, no frontend/Rust change)
 *                 -> `success`, "Not gated on this run (<why>)".
 *               A later run on the same sha therefore REPLACES a hold an
 *               earlier run left: `ci:full` plus close/reopen resolves it
 *               through the shards' result, and flipping CI_PR_VIEWER_SELECT
 *               off is an emergency rollback that frees every held PR on its
 *               next run. Also the tests job's first status step, so a re-run
 *               of that job alone turns an old verdict back to pending.
 *               Exits 0 even when the post fails (logged as a warning): that
 *               FAILS OPEN for the run (no pending, so the gate stays open
 *               until the verdict), which is deliberate: a status API blip
 *               must not turn the `changes` job, and so every lane, red.
 *   --final <dir>
 *               the tests job's last-but-one step, on always(): success when
 *               the selected files passed (a file that passed on the
 *               CI_SHARD_RETRY=on retry counts) or nothing was selected;
 *               failure when one failed, or the job produced no verdict (a
 *               step broke, the build artifacts expired: they are kept one
 *               day, so a re-run of this job alone after that cannot work).
 *               A cancelled job leaves its status to --cancelled.
 *               Exits 1 when the post fails, which shows on the advisory
 *               job; the pending status then still holds the gate.
 *   --shards    the full-lane verdict, from `viewer-shards-status` (needs
 *               changes + viewer-tests): success when every viewer shard
 *               passed, failure when one failed, nothing when they were
 *               cancelled or skipped.
 *   --cancelled-head resolves the cancelled attempt's historical PR head.
 *   --cancelled the trusted completion workflow reports failure with a
 *               rerun remedy if the cancelled attempt is still newest and
 *               its status is pending, missing, or a superseded success.
 *               An existing failure or the latest attempt's success stands.
 *               A recorded no-op edit keeps the earlier verdict, and so does a
 *               run cancelled before its first job was created. Mergify
 *               queue drafts can receive failure on their own SHA, which
 *               the queue's merge conditions do not consult.
 *
 * Every pending says "if stuck: re-run all jobs": a pending is stuck only
 * when its run was cancelled, timed out or broke before its verdict.
 *
 * ORDERING on one sha (the status is last-write-wins): within a run, entry
 * precedes the verdict (the tests job and viewer-shards-status need
 * `changes`). The status-writing jobs and the cancellation reporter share
 * a per-sha concurrency group, so the reporter's reads and POST cannot
 * straddle another writer's POST. test.yml's workflow group cancels an older
 * non-`edited` run when a newer one starts, and a cancelled run posts nothing,
 * so its verdict cannot land after the newer run's entry. An `edited` run is
 * not cancelling: it queues behind the running one, so it starts after that
 * verdict is posted, and a no-op edit posts nothing. A verdict POST already in
 * flight at the instant of cancellation is the one residue (sub-second,
 * against the newer run's runner pickup, checkout and lane steps). No run
 * posts `success` before the tests that justify it have passed, except where
 * the gate does not apply at all (switch not `on`, no frontend/Rust change).
 *
 * Posts nothing for a fork PR: its token cannot write statuses, so there the
 * queue's full run stays the only gate. `--final` posts only in `on`.
 *
 * Env: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL, GITHUB_SERVER_URL,
 * GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, HEAD_SHA, HEAD_REPO, CI_PR_VIEWER_SELECT;
 * for --entry and --shards also EVENT, LANE, BATCH, NOOP, FRONTEND, RUST, and
 * SHARDS_RESULT for --shards; for --final JOB_STATUS, SELECT_OUTCOME,
 * SELECT_RUN, DOWNLOAD_OUTCOME, RUN_OUTCOME. JOB_NAME (any phase) links that
 * job's page instead of the run's. Cancellation uses CANCELLED_RUN_ID and
 * CANCELLED_RUN_ATTEMPT. --cancelled-head writes the sha to GITHUB_OUTPUT.
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { isMainEntry } from './lib/is-main-entry.mjs';

export const STATUS_CONTEXT = 'PR viewer selection';
/** GitHub truncates nothing: a longer description is a 422. */
const MAX_DESCRIPTION = 140;

const clip = (s) => (s.length <= MAX_DESCRIPTION ? s : `${s.slice(0, MAX_DESCRIPTION - 3)}...`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const isOn = (mode) => String(mode ?? '').toLowerCase() === 'on';

/** The remedy a stale pending needs, in the status text itself. */
export const STUCK = 'if stuck: re-run all jobs';
/** A missing verdict: the build artifacts a re-run downloads live one day. */
const RERUN = 're-run all jobs or push';

/**
 * Which verdict gates queue entry on this run. `selected`: the tests job's
 * `if:` with the switch at `on`; `shards`: the viewer shards' `if:` with the
 * switch at `on` (both pinned in the test). Lowercased and not trimmed, like
 * Actions' `==`.
 * @returns {{ gated: 'selected'|'shards' } | { gated: false, why: string }}
 */
export function gateApplies({ mode, lane, frontend, rust }) {
  if (!isOn(mode)) return { gated: false, why: `CI_PR_VIEWER_SELECT is ${JSON.stringify(String(mode ?? ''))}` };
  if (frontend !== 'true' && rust !== 'true') return { gated: false, why: 'no frontend or Rust change' };
  return { gated: lane === 'fast' ? 'selected' : 'shards' };
}

/**
 * What to post, or why nothing is posted.
 * @param {{ phase: 'entry'|'final'|'shards', mode?: string, headRepo?: string, repo?: string,
 *   event?: string, lane?: string, batch?: string, noop?: string, frontend?: string, rust?: string,
 *   shardsResult?: string, jobStatus?: string, selectOutcome?: string, run?: string,
 *   downloadOutcome?: string, runOutcome?: string,
 *   result?: { files: number, passed: boolean, failedFiles?: string[], passedOnRetry?: string[], timedOut?: boolean, notStarted?: boolean } | null }} input
 * @returns {{ post: false, reason: string } | { post: true, state: 'pending'|'success'|'failure', description: string }}
 */
export function decideStatus(input) {
  const { phase, mode, headRepo, repo } = input;
  if (!repo || headRepo !== repo) return { post: false, reason: 'the head is not in this repository (fork PR): its token cannot write statuses, so the merge queue run is the gate' };
  const post = (state, description) => ({ post: true, state, description: clip(description) });
  if (phase === 'entry' || phase === 'shards') {
    if (input.event !== 'pull_request') return { post: false, reason: `a ${input.event || 'unknown'} run has no PR head to gate` };
    if (input.batch === 'true') return { post: false, reason: 'a Mergify batch PR is the queue run itself' };
    if (input.noop === 'true') return { post: false, reason: 'a no-op edit replays the earlier verdict, which stands' };
    const gate = gateApplies(input);
    if (phase === 'entry') {
      if (!gate.gated) return post('success', `Not gated on this run (${gate.why})`);
      return post('pending', gate.gated === 'selected' ? `Selected viewer tests running; ${STUCK}` : `Full lane: waiting for the viewer shards; ${STUCK}`);
    }
    if (gate.gated !== 'shards') return { post: false, reason: 'the viewer shards do not gate this run' };
    if (input.shardsResult === 'success') return post('success', 'Full lane: every viewer shard passed');
    if (input.shardsResult === 'failure') return post('failure', 'Full lane: a viewer shard failed; see the run');
    return { post: false, reason: `the viewer shards ended ${input.shardsResult || 'unknown'}: the pending status stays` };
  }
  if (!isOn(mode)) return { post: false, reason: 'CI_PR_VIEWER_SELECT is not `on`; this run posted "not gated" from the changes job' };
  if (input.jobStatus === 'cancelled') return { post: false, reason: 'cancelled: the pending status stays, and a newer run on this sha posts its own' };
  const { selectOutcome, run, runOutcome, result } = input;
  if (selectOutcome !== 'success') return post('failure', `The selection step ended ${selectOutcome || 'unrun'}; ${RERUN}`);
  if (run === 'false') return post('success', 'No viewer test file selected for this change');
  if (run !== 'true') return post('failure', `The selection step published no run decision (run=${JSON.stringify(String(run ?? ''))}); ${RERUN}`);
  if (input.downloadOutcome && input.downloadOutcome !== 'success') {
    return post('failure', `Build artifacts unavailable (kept 1 day; download ${input.downloadOutcome}); ${RERUN}`);
  }
  if (runOutcome !== 'success' || !result) return post('failure', `The selected tests did not report (step ${runOutcome || 'unrun'}); ${RERUN}`);
  if (result.passed) {
    const retried = result.passedOnRetry?.length ?? 0;
    return post('success', `${plural(result.files, 'selected file')} passed${retried > 0 ? ` (${retried} after a retry)` : ''}`);
  }
  if (result.notStarted) return post('failure', `No job time left to run the selected tests; ${RERUN}`);
  if (result.timedOut) return post('failure', `The selected tests timed out (${plural(result.files, 'file')}); ${RERUN}`);
  const failed = result.failedFiles ?? [];
  if (failed.length === 0) return post('failure', `${plural(result.files, 'selected file')} ran; a failure no file could be tied to`);
  return post('failure', `${failed.length} of ${plural(result.files, 'selected file')} failed: ${failed.join(', ')}`);
}

function readResult(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.log(`::warning::result.json is unreadable (${err.message})`);
    return null;
  }
}

async function api(env, method, path, body) {
  // Bounded through the body read: an API that stalls must fail the post in
  // seconds, well inside the `changes` job's five minutes, so --entry still
  // fails open rather than dying with its job.
  const res = await fetch(`${env.GITHUB_API_URL || 'https://api.github.com'}/${path}`, {
    method,
    signal: AbortSignal.timeout(env.STATUS_API_TIMEOUT_MS ? Number(env.STATUS_API_TIMEOUT_MS) : 15_000),
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

/** The job's own page, else the run's (one read; any error falls back). */
async function targetUrl(env) {
  const runUrl = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
  if (!env.JOB_NAME) return runUrl;
  try {
    const { jobs } = await api(env, 'GET', `repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT || 1}/jobs?per_page=100`);
    return jobs.find((j) => j.name === env.JOB_NAME)?.html_url ?? runUrl;
  } catch (err) {
    console.log(`[ci-viewer-select-status] job URL lookup failed (${err.message}); linking the run`);
    return runUrl;
  }
}

function attemptUrl(url, attempt) {
  const target = new URL(url);
  target.searchParams.set('attempt', attempt);
  return target.href;
}

// The Actions run record pins the historical PR head. The associated PR
// record can advance after the cancelled run, so don't use its current head.
async function cancelledHead(env) {
  const { GITHUB_REPOSITORY: repo, HEAD_REPO: headRepo,
    CANCELLED_RUN_ID: id, CANCELLED_RUN_ATTEMPT: attempt } = env;
  if (!repo || repo !== headRepo) return '';
  if (!/^\d+$/.test(id ?? '') || !/^\d+$/.test(attempt ?? '')) {
    throw new Error('Invalid cancelled Test run identity');
  }
  const run = await api(env, 'GET', `repos/${repo}/actions/runs/${id}`);
  if (String(run.run_attempt) !== attempt || run.conclusion !== 'cancelled' ||
      run.event !== 'pull_request' || run.head_repository?.full_name !== repo) return '';
  if (!/^[0-9a-f]{40}$/.test(run.head_sha ?? '')) throw new Error('Invalid cancelled Test head SHA');
  return run.head_sha;
}

async function listTestRuns(env, path, sha) {
  const perPage = 100;
  const query = `${path}/actions/workflows/test.yml/runs?event=pull_request&head_sha=${sha}&per_page=${perPage}`;
  const first = await api(env, 'GET', query);
  const { total_count: count, workflow_runs: runs } = first;
  // GitHub caps filtered workflow-run listings at 1,000. A capped or
  // inconsistent listing cannot establish which attempt started last.
  if (!Number.isSafeInteger(count) || count < 0 || count >= 1_000 || !Array.isArray(runs) ||
      runs.length !== Math.min(count, perPage)) throw new Error('Incomplete Test run listing');
  for (let page = 2; runs.length < count; page += 1) {
    const next = await api(env, 'GET', `${query}&page=${page}`);
    if (next.total_count !== count || !Array.isArray(next.workflow_runs) ||
        next.workflow_runs.length !== Math.min(count - runs.length, perPage)) throw new Error('Incomplete Test run listing');
    runs.push(...next.workflow_runs);
  }
  if (new Set(runs.map(({ id }) => id)).size !== count) throw new Error('Duplicate Test runs in paginated listing');
  return runs;
}

async function postCancellation(env) {
  const sha = await cancelledHead(env);
  if (!sha || sha !== env.HEAD_SHA) return 0;
  const { GITHUB_REPOSITORY: repo, CANCELLED_RUN_ID: id, CANCELLED_RUN_ATTEMPT: attempt } = env;
  const path = `repos/${repo}`;
  const runPrefix = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/actions/runs/`;

  const { statuses } = await api(env, 'GET', `${path}/commits/${sha}/status?per_page=100`);
  const current = statuses.find(({ context }) => context === STATUS_CONTEXT);
  if (current?.state === 'failure' || current?.state === 'error') return 0;
  // Legacy first-attempt posts had bare run or job links.
  const owner = current?.target_url?.startsWith(runPrefix)
    ? current.target_url.slice(runPrefix.length).match(/^(\d+)(?:\/job\/\d+)?(?:\?attempt=(\d+))?$/)
    : null;
  const ownerAttempt = owner?.[2] ?? '1';
  if (owner?.[1] === id && (BigInt(ownerAttempt) > BigInt(attempt) ||
      (current?.state === 'success' && ownerAttempt === attempt))) return 0;

  const { jobs } = await api(env, 'GET', `${path}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`);
  if (jobs.find(({ name }) => name === 'Detect changes')?.steps?.some(
    ({ name, conclusion }) => name === 'Record no-op edit decision' && conclusion === 'success',
  )) return 0;
  // Cancelled while still waiting for its turn (every PR text edit queues a run
  // behind the one in flight): no job ran, so the verdict on this sha stands.
  if (jobs.length === 0 && current?.state === 'success') return 0;

  // The API lists by run creation. A rerun can start after a higher run ID.
  // The status writers share a concurrency group through this check and POST.
  const runs = await listTestRuns(env, path, sha);
  const sameRepo = runs.filter((candidate) => candidate.head_repository?.full_name === repo);
  const cancelled = sameRepo.find((run) => String(run.id) === id && String(run.run_attempt) === attempt);
  if (cancelled?.conclusion !== 'cancelled') return 0;
  const started = (run) => Date.parse(run.run_started_at);
  const cancelledStart = started(cancelled);
  const ownerRun = owner && sameRepo.find(
    (run) => String(run.id) === owner[1] && String(run.run_attempt) === ownerAttempt,
  );
  // A stale listing can miss the status owner's attempt, even at a lower ID.
  if (owner && owner[1] !== id && !ownerRun) return 0;
  const canSettleTie = !current || (current.state === 'pending' &&
    ownerRun?.conclusion === 'cancelled' && started(ownerRun) === cancelledStart);
  // Creation times and run IDs cannot establish when an attempt started.
  // An absent status or a pending status owned by the tied attempts can
  // be settled once every attempt at that start time is confirmed cancelled.
  if (!Number.isFinite(cancelledStart) || !sameRepo.every((run) => {
    if (run === cancelled) return true;
    const start = started(run);
    return start < cancelledStart || (canSettleTie && start === cancelledStart && run.conclusion === 'cancelled');
  })) return 0;

  await api(env, 'POST', `${path}/statuses/${sha}`, {
    state: 'failure',
    context: STATUS_CONTEXT,
    description: 'Test was cancelled before the viewer verdict; re-run all jobs or push',
    target_url: attemptUrl(`${runPrefix}${id}`, attempt),
  });
  return 0;
}

export async function main(argv, env = process.env) {
  const [cmd, dir] = argv;
  if (cmd === '--cancelled-head') {
    const sha = await cancelledHead(env);
    if (sha) appendFileSync(env.GITHUB_OUTPUT, `sha=${sha}\n`);
    return 0;
  }
  if (cmd === '--cancelled') return postCancellation(env);
  if (cmd !== '--entry' && cmd !== '--shards' && !(cmd === '--final' && dir)) throw new Error('usage: --entry | --shards | --final <dir> | --cancelled-head | --cancelled');
  const phase = cmd.slice(2);
  const decision = decideStatus({
    phase,
    mode: env.CI_PR_VIEWER_SELECT,
    headRepo: env.HEAD_REPO,
    repo: env.GITHUB_REPOSITORY,
    event: env.EVENT,
    lane: env.LANE,
    batch: env.BATCH,
    noop: env.NOOP,
    frontend: env.FRONTEND,
    rust: env.RUST,
    shardsResult: env.SHARDS_RESULT,
    jobStatus: env.JOB_STATUS,
    selectOutcome: env.SELECT_OUTCOME,
    run: env.SELECT_RUN,
    downloadOutcome: env.DOWNLOAD_OUTCOME,
    runOutcome: env.RUN_OUTCOME,
    result: phase === 'final' ? readResult(dir) : null,
  });
  if (!decision.post) {
    console.log(`[ci-viewer-select-status] not posting: ${decision.reason}`);
    return 0;
  }
  if (!/^[0-9a-f]{40}$/.test(env.HEAD_SHA ?? '')) throw new Error(`HEAD_SHA is not a commit sha: ${JSON.stringify(env.HEAD_SHA)}`);
  const body = { state: decision.state, context: STATUS_CONTEXT, description: decision.description,
    target_url: attemptUrl(await targetUrl(env), env.GITHUB_RUN_ATTEMPT || '1') };
  try {
    await api(env, 'POST', `repos/${env.GITHUB_REPOSITORY}/statuses/${env.HEAD_SHA}`, body);
  } catch (err) {
    console.log(`::warning title=${STATUS_CONTEXT}::could not post the ${decision.state} status: ${err.message}`);
    return phase === 'entry' ? 0 : 1;
  }
  console.log(`[ci-viewer-select-status] ${STATUS_CONTEXT}: ${decision.state} on ${env.HEAD_SHA}: ${decision.description}`);
  return 0;
}

if (isMainEntry(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }, (err) => {
    console.error(`[ci-viewer-select-status] ERROR: ${err.message}`);
    // As a failed post: --entry must not turn the `changes` job red.
    process.exitCode = process.argv[2] === '--entry' ? 0 : 1;
  });
}
