#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Version Packages PR (`changeset-release/main`) on a cadence.
 *
 * The production queue tests each release directly against main. Repeated
 * regeneration should not request a new slot every time main moves.
 * The cadence dates to #12205, when repeated entries interrupted other PRs.
 *
 * WHAT CHANGES with CI_RELEASE_CADENCE=on (and CI_RELEASE_LANE=on, which stays
 * the switch for queueing the release PR at all):
 *   - version-packages.yml runs the same window-aware decision after refresh,
 *     on its existing runner. Release PR cadence remains the cron backstop.
 *   - `--scheduled`, run by release-pr-cadence.yml and by version-packages.yml
 *     (the latter with `--automatic` even when manually dispatched), labels
 *     the open release PR `queue` once per WINDOW: the
 *     window opens at 09:00 and at 17:00 UTC and runs until the next one opens.
 *     A window is SERVED once a release PR (the open one, or one that merged
 *     since) was labelled in it, or a person took the label off the open one
 *     in it ("not now", whenever the label went on); a served window labels
 *     nothing more. Nor does it automatically label a held PR, a draft, a
 *     PR with a red check on its head, or one whose head moved while the checks were read; those are
 *     retried on the next run.
 *   - Once labelled, the PR keeps the label through every regeneration until
 *     it lands. Nothing strips it.
 *   - Neither path labels while a recovery fence is active
 *     (lib/release-recovery-fence.mjs), by hand or not.
 * So the queue is entered once per window, and from then on only until that
 * release lands. Between a landing and the next window nothing is labelled.
 *
 * WHY WINDOWS, NOT SLOTS (2026-12-01/02, release PR #12205). The first version
 * labelled at two crons, `0 9` and `0 17`. GitHub scheduled events are
 * best-effort: those fired once in 24 hours (runs at 11-30 21:50, 12-01 07:30,
 * 12-02 06:24 UTC), so whole slots were lost. A run every 15 minutes that asks
 * "is the current window served yet?" survives dropped or late runs when
 * another attempt reaches the window. Version Packages refreshes now also
 * try this decision, without a separate workflow dispatch or runner.
 *
 * WHY THE LABEL STAYS. The first version also took the label off on every
 * regeneration. #12205 was labelled at 06:25:10; a merge to main regenerated it
 * and the label came off at 06:36:48, long before the queue could land it.
 * main moves about every 30 minutes and queue entry to merge takes hours, so
 * that release could never land. Holding the regeneration instead is not an
 * option: a release PR that is stale against main lands a release commit that
 * still carries a changeset and publishes nothing, which is why
 * release-pr-freshness.yml drafts it (#5951). The queue checks freshness
 * and the label actor separately. This script only adds `queue`.
 *
 * THE SWITCH is the repo variable `CI_RELEASE_CADENCE`:
 *   unset / `off` / anything else   today's behaviour: version-packages.yml labels the
 *                                   release PR on every regeneration while
 *                                   CI_RELEASE_LANE=on; this script does nothing.
 *   `on`                            the cadence above (needs CI_RELEASE_LANE=on;
 *                                   with the lane off or shadow nothing is
 *                                   labelled, as today).
 * Compared case-insensitively, as Actions' `==` does, so the workflow `if:`s
 * and this script agree on every value.
 *
 * ROLLBACK: set CI_RELEASE_CADENCE to `off` (or delete it). The next
 * regeneration labels the release PR again. To queue the PR currently open at
 * once, add `queue` to it by hand (or dispatch Release PR cadence
 * before flipping the variable).
 *
 *   node scripts/ci-release-cadence.mjs --scheduled [--automatic]
 *
 * Inputs: REPO (owner/name), CI_RELEASE_LANE, CI_RELEASE_CADENCE, GH_TOKEN for
 * `gh`, GITHUB_EVENT_NAME (`workflow_dispatch` queues regardless of the window
 * unless `--automatic` is supplied by the version refresh).
 */

import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

import { isMainEntry } from './lib/is-main-entry.mjs';
import { recoveryFence } from './lib/release-recovery-fence.mjs';
import { RELEASE_HEAD_REF } from './lib/release-queue-route.mjs';

/** Production admission label from .github/queue-bot.yml, checked by the wiring test. */
export const QUEUE_LABEL = 'queue';
/** Queue-bot owns hold state; automatic checks never newly queue a held PR. */
export const HOLD_LABEL = 'queue:hold';
/** Never touched by this script (a test pins that no call names it). */
export const KEEP_LABEL = 'unqueued';
/** The UTC hours a window opens; each runs until the next one opens. */
export const WINDOW_HOURS_UTC = [9, 17];

/** Check-run conclusions that make the head red. Mergify's own check runs are ignored (see `redChecks`). */
export const RED_CONCLUSIONS = ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'];
/** Commit-status states that make the head red. */
export const RED_STATES = ['failure', 'error'];

const norm = (v) => String(v ?? '').toLowerCase();

/**
 * The switches alone, read before any API call: a reason to do nothing, or
 * null when both are on.
 * @param {{ lane?: string, cadence?: string }} input
 */
export function switchesOff({ lane, cadence }) {
  if (norm(cadence) !== 'on') return 'CI_RELEASE_CADENCE is not on: today\'s behaviour, version-packages.yml labels the release PR on every regeneration while CI_RELEASE_LANE=on';
  if (norm(lane) !== 'on') return 'CI_RELEASE_LANE is not on: the release PR is not queued at all, so the cadence labels nothing';
  return null;
}

/**
 * When the window `now` falls in opened: the latest WINDOW_HOURS_UTC hour at
 * or before `now`, today or yesterday.
 * @param {Date} now
 * @returns {Date}
 */
export function windowStart(now) {
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const starts = [-1, 0].flatMap((d) => WINDOW_HOURS_UTC.map((h) => day + d * 86_400_000 + h * 3_600_000));
  return new Date(Math.max(...starts.filter((t) => t <= now.getTime())));
}

/**
 * Why the window that opened at `start` needs nothing more, or null: a
 * release PR (the open one, or one that merged since the window opened) was
 * labelled QUEUE_LABEL since then, or a person took it off the open one. One
 * queue entry per window, so neither a label taken off by hand nor the
 * successor of a release that landed is labelled again before the next window.
 * A removal holds the window even when the label went on in an earlier one:
 * taking it off is a person saying "not now". The caller passes only removals
 * by a person from the open PR. A merge alone does not serve it: a PR labelled
 * yesterday that lands today used up yesterday's window.
 * @param {{ start: Date, events?: {number: number, event: 'labeled'|'unlabeled', at: string}[] }} input
 */
export function windowServed({ start, events = [] }) {
  const hit = events.find((e) => Date.parse(e.at) >= start.getTime());
  if (!hit) return null;
  const what = hit.event === 'unlabeled' ? `had ${QUEUE_LABEL} removed` : `was labelled ${QUEUE_LABEL}`;
  return `#${hit.number} ${what} at ${hit.at}, in the window that opened ${start.toISOString().slice(0, 16).replace('T', ' ')} UTC; the next window queues again`;
}

/**
 * The red checks on a head. Mergify's own check runs (its queue and rule
 * summaries) are left out: leaving the queue leaves one of them cancelled, and that
 * must not keep the PR out of the next slot.
 * @param {{ checkRuns: {name: string, status?: string, conclusion?: string|null, app?: string|null}[], statuses: {context: string, state: string}[] }} input
 * @returns {string[]} `name (conclusion)` per red check, sorted
 */
export function redChecks({ checkRuns, statuses }) {
  const red = [];
  for (const c of checkRuns) {
    if (norm(c.app) === 'mergify') continue;
    if (RED_CONCLUSIONS.includes(norm(c.conclusion))) red.push(`${c.name} (${c.conclusion})`);
  }
  for (const s of statuses) if (RED_STATES.includes(norm(s.state))) red.push(`${s.context} (${s.state})`);
  return red.sort();
}

/**
 * One scheduled run.
 * @param {{ lane?: string, cadence?: string, manual?: boolean, fence?: string|null, pr: null|{number: number, draft: boolean, labels: string[]},
 *   served?: string|null, checkRuns?: object[], statuses?: object[] }} input
 *   `fence`: `recoveryFence`'s answer. A fence skips scheduled and manual runs alike.
 *   `served`: `windowServed`'s answer (null for a manual run, which always queues).
 * @returns {{ action: 'queue'|'skip', addLabel?: boolean, warn?: boolean, reason: string }}
 *   `warn` marks a skip someone should look at (red checks).
 */
export function decideScheduled({ lane, cadence, manual = false, fence = null, pr, served = null, checkRuns = [], statuses = [] }) {
  const skip = (reason, warn = false) => ({ action: 'skip', warn, reason });
  const off = switchesOff({ lane, cadence });
  if (off) return skip(off);
  if (fence) return skip(fence);
  if (!pr) return skip('no open release PR');
  // Labelled is queued (or re-entering after a regeneration): it stays so until it lands.
  if (pr.labels.includes(QUEUE_LABEL)) return { action: 'queue', addLabel: false, reason: `#${pr.number}: already labelled ${QUEUE_LABEL}; it keeps the label until it lands (the queue checks readiness separately)` };
  if (!manual && pr.labels.includes(HOLD_LABEL)) return skip(`#${pr.number} is on hold; the next run retries after the hold is released`);
  if (served) return skip(`#${pr.number}: window served: ${served}`);
  // Routine (freshness drafts it while main moves), and retried every run: no warning.
  if (pr.draft) return skip(`#${pr.number} is a draft (release-pr-freshness drafts it while it is stale against main; hold a release with /queue hold, not a draft or by removing the label); the next run retries`);
  const red = redChecks({ checkRuns, statuses });
  if (red.length > 0) return skip(`#${pr.number} has red checks: ${red.slice(0, 5).join(', ')}${red.length > 5 ? `, and ${red.length - 5} more` : ''}`, true);
  return { action: 'queue', addLabel: true, reason: `#${pr.number}: labelled ${QUEUE_LABEL}` };
}

// ------------------------------------------------------------------ the CLI

/** True for a gh failure worth retrying: a 5xx answer or a dropped connection. */
export const isTransientGhError = (error) =>
  /HTTP 5\d\d|ECONNRESET|ETIMEDOUT|EAI_AGAIN|connection reset|unexpected EOF|i\/o timeout|TLS handshake timeout/i.test(
    `${error?.stderr ?? ''}\n${error?.message ?? ''}`,
  );

/**
 * `gh api`, retried twice (2 s, then 5 s) on transient errors, so one GitHub
 * hiccup in 96 scheduled runs a day does not file a scheduled-failure report.
 * The only write is adding a label, which is idempotent.
 */
export function ghApiWithRetry(args, exec = execFileSync, sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)) {
  const delays = [2000, 5000];
  for (let attempt = 0; ; attempt++) {
    try {
      return exec('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      if (attempt >= delays.length || !isTransientGhError(error)) throw error;
      process.stderr.write(`gh api ${args[0]}: transient error, retrying in ${delays[attempt] / 1000} s\n`);
      sleep(delays[attempt]);
    }
  }
}

const ghApi = (args) => ghApiWithRetry(args);
const jsonLines = (text) => text.split('\n').filter(Boolean).map((l) => JSON.parse(l));

/** The open release PR in this repository, or null. */
export function findReleasePr(api, repo) {
  const owner = repo.split('/')[0];
  const out = api([`repos/${repo}/pulls?state=open&base=main&head=${owner}:${RELEASE_HEAD_REF}`, '--jq', '.[0] // empty | {number, draft, sha: .head.sha, labels: [.labels[].name]}']).trim();
  return out ? JSON.parse(out) : null;
}

function readPr(api, repo, number) {
  return JSON.parse(api([`repos/${repo}/pulls/${number}`, '--jq', '{number, draft, sha: .head.sha, labels: [.labels[].name]}']));
}

function readChecks(api, repo, sha) {
  return {
    checkRuns: jsonLines(api(['--paginate', `repos/${repo}/commits/${sha}/check-runs?per_page=100&filter=latest`, '--jq', '.check_runs[] | {name, status, conclusion, app: .app.slug}'])),
    statuses: jsonLines(api(['--paginate', `repos/${repo}/commits/${sha}/status?per_page=100`, '--jq', '.statuses[] | {context, state}'])),
  };
}

/** The release PR that merged last, as {number, mergedAt}, or null. */
function readLastReleaseMerge(api, repo) {
  const owner = repo.split('/')[0];
  const out = api([`repos/${repo}/pulls?state=closed&base=main&head=${owner}:${RELEASE_HEAD_REF}&sort=created&direction=desc&per_page=5`, '--jq', '[.[] | select(.merged_at != null) | {number, mergedAt: .merged_at}] | max_by(.mergedAt) // empty']).trim();
  return out ? JSON.parse(out) : null;
}

/**
 * Every time QUEUE_LABEL was added to `number`, as {event, at}; with
 * `removals`, also every time a person (not a bot) took it off.
 */
function readQueueLabelEvents(api, repo, number, removals) {
  const removed = removals ? ' or (.event == "unlabeled" and .actor.type != "Bot")' : '';
  return jsonLines(api(['--paginate', `repos/${repo}/issues/${number}/events?per_page=100`, '--jq', `.[] | select(.label.name == "${QUEUE_LABEL}" and (.event == "labeled"${removed})) | {event, at: .created_at}`]));
}

/** The same history guard for cron and version refresh, including a landed predecessor. */
function readServedWindow(api, repo, pr, now) {
  const start = windowStart(now);
  const merged = readLastReleaseMerge(api, repo);
  const numbers = merged && Date.parse(merged.mergedAt) >= start.getTime() ? [merged.number, pr.number] : [pr.number];
  return windowServed({ start, events: numbers.flatMap((number) => readQueueLabelEvents(api, repo, number, number === pr.number).map((e) => ({ number, ...e }))) });
}

/**
 * @param {string[]} argv
 * @param {Record<string, string|undefined>} env
 * @param {(args: string[]) => string} api `gh api` with these arguments
 * @param {Date} now
 * @returns {{ code: number, line: string }}
 */
export function run(argv, env = process.env, api = ghApi, now = new Date(), readFence = recoveryFence) {
  const repo = env.REPO;
  if (!repo || !repo.includes('/')) throw new Error('REPO (owner/name) is required');
  if (argv[0] !== '--scheduled') throw new Error('--scheduled is required');
  if (argv.length > 2 || (argv.length === 2 && argv[1] !== '--automatic')) throw new Error('expected --scheduled [--automatic]');
  // A manual Version Packages dispatch is still an automatic cadence check.
  const manual = env.GITHUB_EVENT_NAME === 'workflow_dispatch' && argv[1] !== '--automatic';
  const switches = { lane: env.CI_RELEASE_LANE, cadence: env.CI_RELEASE_CADENCE, manual };
  let line;
  let warning = null;
  // The switches first: with either off, no API call at all.
  const off = switchesOff(switches);
  if (off) {
    line = `release-pr-cadence (scheduled): nothing done: ${off}`;
  } else {
    // A fence is read before any API call and holds every later decision.
    switches.fence = readFence();
    const pr = switches.fence ? null : findReleasePr(api, repo);
    // Each read only while the decision so far would still add the label.
    let d = decideScheduled({ ...switches, pr });
    const adding = () => d.action === 'queue' && d.addLabel;
    if (adding() && !manual) d = decideScheduled({ ...switches, pr, served: readServedWindow(api, repo, pr, now) });
    if (adding()) d = decideScheduled({ ...switches, pr, ...readChecks(api, repo, pr.sha) });
    // Cron and refresh may overlap. Recheck history after reading checks so
    // a new queue event or human removal observed meanwhile serves the window.
    // This is not a lock: GitHub's add-label operation is idempotent for the
    // same PR and the last merged predecessor is checked for a successor.
    if (adding() && !manual) d = decideScheduled({ ...switches, pr, served: readServedWindow(api, repo, pr, now) });
    if (adding()) {
      // The checks judged pr.sha. A regeneration since then would be labelled
      // unjudged: skip, the next run judges the new head.
      const latest = readPr(api, repo, pr.number);
      if (latest.sha !== pr.sha || latest.draft) {
        d = { action: 'skip', warn: false, reason: `#${pr.number} moved while its checks were read (${pr.sha.slice(0, 9)} -> ${latest.sha.slice(0, 9)}${latest.draft ? ', now a draft' : ''}); the next run judges the new head` };
      } else {
        // Another runner may have added the label, or a maintainer applied
        // a hold while we read checks. Neither should produce a new add.
        d = decideScheduled({ ...switches, pr: latest });
        if (adding()) api([`repos/${repo}/issues/${pr.number}/labels`, '-f', `labels[]=${QUEUE_LABEL}`]);
      }
    }
    line = `release-pr-cadence (scheduled${manual ? ', by hand' : ''}): ${d.action === 'queue' ? 'queued' : 'skipped'}: ${d.reason}`;
    if (d.warn) warning = d.reason;
  }
  if (warning) console.log(`::warning title=Release PR cadence skipped a run::${warning}`);
  console.log(line);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  return { code: 0, line };
}

if (isMainEntry(import.meta.url)) {
  try {
    process.exitCode = run(process.argv.slice(2)).code;
  } catch (err) {
    console.error(`[ci-release-cadence] ERROR: ${err.message}`);
    process.exitCode = 1;
  }
}
