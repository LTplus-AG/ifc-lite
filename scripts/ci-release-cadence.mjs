#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Version Packages PR (`changeset-release/main`) on a cadence.
 *
 * WHY. The release PR enters Mergify's `release` queue through its
 * `mergify-trial` label, and that queue's priority rule has
 * `allow_checks_interruption` (.mergify.yml): every entry cancels the checks
 * running for the PRs already queued. changesets/action rewrites the PR after
 * every merge to `main`, and release.yml re-labels it each time while
 * CI_RELEASE_LANE is `on`, so on 2026-11-29 the release PRs #11546, #11975 and
 * #12006 entered the queue five times, each entry interrupting the queue. PRs
 * stacked behind a release entry were also refused by the late-changeset gate
 * (#11907, #11933, #11920, #11231): they carry changesets the release did not
 * consume.
 *
 * WHAT CHANGES with CI_RELEASE_CADENCE=on (and CI_RELEASE_LANE=on, which stays
 * the switch for queueing the release PR at all):
 *   - `--regenerated`, run whenever the release PR is rewritten (release.yml
 *     after changesets/action, release-pr-freshness.yml on a push to
 *     changeset-release/main): takes `mergify-trial` OFF. That alone takes the
 *     PR out: `label=mergify-trial` is a `release` queue condition, and Mergify
 *     re-evaluates queue conditions while a PR is queued.
 *   - `--scheduled`, run by release-pr-cadence.yml at 09:00 and 17:00 UTC (and
 *     by hand): labels the open release PR `mergify-trial`, unless there is no
 *     open release PR, it is a draft, a check on its head is red, or its head
 *     moved while the checks were read. So the queue is interrupted at most
 *     twice a day, at known times.
 * NO `@mergifyio queue` / `dequeue` COMMENTS: the label is the whole
 * mechanism. A bot `dequeue` is sticky in Mergify (the PR stays out until a
 * `queue` command), so it would outlive a rollback of this variable.
 * Only `mergify-trial` is ever added or removed. Every other label, `unqueued`
 * included, is left as it is.
 *
 * THE SWITCH is the repo variable `CI_RELEASE_CADENCE`:
 *   unset / `off` / anything else   today's behaviour: release.yml labels the
 *                                   release PR on every regeneration while
 *                                   CI_RELEASE_LANE=on; both modes here do nothing.
 *   `on`                            the cadence above (needs CI_RELEASE_LANE=on;
 *                                   with the lane off or shadow nothing is
 *                                   labelled or unlabelled, as today).
 * Compared case-insensitively, as Actions' `==` does, so the workflow `if:`s
 * and this script agree on every value.
 *
 * ROLLBACK: set CI_RELEASE_CADENCE to `off` (or delete it). The next
 * regeneration labels the release PR again. To queue the PR currently open at
 * once, add `mergify-trial` to it by hand (or dispatch Release PR cadence
 * before flipping the variable).
 *
 *   node scripts/ci-release-cadence.mjs --regenerated
 *   node scripts/ci-release-cadence.mjs --scheduled
 *
 * Inputs: REPO (owner/name), CI_RELEASE_LANE, CI_RELEASE_CADENCE, GH_TOKEN for
 * `gh`; `--regenerated` also takes PR (optional: found by head ref if unset).
 */

import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

import { isMainEntry } from './lib/is-main-entry.mjs';
import { RELEASE_HEAD_REF } from './lib/release-queue-route.mjs';

/** The label the `release` queue's entry rule requires (.mergify.yml; a test pins it). */
export const QUEUE_LABEL = 'mergify-trial';
/** Never touched by this script (a test pins that no call names it). */
export const KEEP_LABEL = 'unqueued';
/** release-pr-cadence.yml's schedule (a test pins the workflow to it). */
export const CADENCE_CRONS = ['0 9 * * *', '0 17 * * *'];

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
  if (norm(cadence) !== 'on') return 'CI_RELEASE_CADENCE is not on: today\'s behaviour, release.yml labels the release PR on every regeneration while CI_RELEASE_LANE=on';
  if (norm(lane) !== 'on') return 'CI_RELEASE_LANE is not on: the release PR is not queued at all, so the cadence neither labels nor unlabels it';
  return null;
}

/**
 * Regeneration: what to do with the label.
 * @param {{ lane?: string, cadence?: string, labels: string[] }} input
 * @returns {{ action: 'remove'|'none', reason: string }}
 */
export function decideRegenerated({ lane, cadence, labels }) {
  const none = (reason) => ({ action: 'none', reason });
  const off = switchesOff({ lane, cadence });
  if (off) return none(off);
  if (!labels.includes(QUEUE_LABEL)) return none(`not labelled ${QUEUE_LABEL}; it waits for the next cadence slot`);
  return { action: 'remove', reason: `regenerated: ${QUEUE_LABEL} removed, so it leaves the queue until the next cadence slot` };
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
 * The scheduled slot.
 * @param {{ lane?: string, cadence?: string, pr: null|{number: number, draft: boolean, labels: string[]},
 *   checkRuns?: object[], statuses?: object[] }} input
 * @returns {{ action: 'queue'|'skip', addLabel?: boolean, warn?: boolean, reason: string }}
 *   `warn` marks a skip someone should look at (a draft or red checks).
 */
export function decideScheduled({ lane, cadence, pr, checkRuns = [], statuses = [] }) {
  const skip = (reason, warn = false) => ({ action: 'skip', warn, reason });
  const off = switchesOff({ lane, cadence });
  if (off) return skip(off);
  if (!pr) return skip('no open release PR');
  if (pr.draft) return skip(`#${pr.number} is a draft (stale against main, or drafted by hand)`, true);
  const red = redChecks({ checkRuns, statuses });
  if (red.length > 0) return skip(`#${pr.number} has red checks: ${red.slice(0, 5).join(', ')}${red.length > 5 ? `, and ${red.length - 5} more` : ''}`, true);
  const addLabel = !pr.labels.includes(QUEUE_LABEL);
  return { action: 'queue', addLabel, reason: `#${pr.number}: ${addLabel ? `labelled ${QUEUE_LABEL}` : `already labelled ${QUEUE_LABEL}, nothing to add`}` };
}

// ------------------------------------------------------------------ the CLI

const ghApi = (args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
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

/**
 * @param {string[]} argv
 * @param {Record<string, string|undefined>} env
 * @param {(args: string[]) => string} api `gh api` with these arguments
 * @returns {{ code: number, line: string }}
 */
export function run(argv, env = process.env, api = ghApi) {
  const repo = env.REPO;
  if (!repo || !repo.includes('/')) throw new Error('REPO (owner/name) is required');
  const switches = { lane: env.CI_RELEASE_LANE, cadence: env.CI_RELEASE_CADENCE };
  let line;
  let warning = null;
  if (argv[0] !== '--regenerated' && argv[0] !== '--scheduled') throw new Error('one of --regenerated or --scheduled is required');
  const mode = argv[0].slice(2);
  // The switches first: with either off, no API call at all.
  const off = switchesOff(switches);
  if (off) {
    line = `release-pr-cadence (${mode}): nothing done: ${off}`;
  } else if (mode === 'regenerated') {
    const pr = env.PR ? readPr(api, repo, env.PR) : findReleasePr(api, repo);
    if (!pr) {
      line = 'release-pr-cadence (regenerated): no open release PR; nothing to hold';
    } else {
      const d = decideRegenerated({ ...switches, labels: pr.labels });
      if (d.action === 'remove') {
        // A 404 means it is already gone (a concurrent run): fine.
        try {
          api(['-X', 'DELETE', `repos/${repo}/issues/${pr.number}/labels/${QUEUE_LABEL}`]);
        } catch (err) {
          if (!/404|Not Found|Label does not exist/i.test(String(err.stderr ?? err.message))) throw err;
        }
      }
      line = `release-pr-cadence (regenerated) #${pr.number}: ${d.reason}`;
    }
  } else {
    const pr = findReleasePr(api, repo);
    // Only a slot that could queue needs the checks.
    const pre = decideScheduled({ ...switches, pr });
    let d = pre.action === 'queue' ? decideScheduled({ ...switches, pr, ...readChecks(api, repo, pr.sha) }) : pre;
    if (d.action === 'queue' && d.addLabel) {
      // The checks judged pr.sha. A regeneration since then would be labelled
      // unjudged (and, if its Release run already held it, re-queued): skip,
      // the next slot judges the new head.
      const now = readPr(api, repo, pr.number);
      if (now.sha !== pr.sha || now.draft) {
        d = { action: 'skip', warn: false, reason: `#${pr.number} moved while its checks were read (${pr.sha.slice(0, 9)} -> ${now.sha.slice(0, 9)}${now.draft ? ', now a draft' : ''}); the next slot judges the new head` };
      } else {
        api([`repos/${repo}/issues/${pr.number}/labels`, '-f', `labels[]=${QUEUE_LABEL}`]);
      }
    }
    line = `release-pr-cadence (scheduled): ${d.action === 'queue' ? 'queued' : 'skipped'}: ${d.reason}`;
    if (d.warn) warning = d.reason;
  }
  if (warning) console.log(`::warning title=Release PR cadence skipped a slot::${warning}`);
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
