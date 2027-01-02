/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * What a check on a PR waits for, read from the workflow file itself: used by
 * `lanesBehindUnfinishedJobs` in `pr-review-signal-lanes.mjs`.
 */

import { jobCheckNames, parseWorkflowJobs } from './pr-review-signal-workflow.mjs';

/**
 * Expanded check name -> the check names of every non-root job it `needs`,
 * directly or through another job. GitHub creates a job's check run only when
 * its `needs` have finished, so until one of these is done, the lane cannot
 * have appeared yet.
 *
 * Root jobs (`needs: []`, e.g. `Detect changes`) are walked through but never
 * returned as early-exit blockers: the fast fan-out root posts commit statuses
 * like `PR viewer selection: pending` at its end and spawns the first wave of
 * lanes, so waiting that one short tick avoids racing queue readiness and still
 * verifies the root fan-out.
 *
 * @param {string} text - workflow file contents.
 * @param {{ exclude?: Iterable<string> }} [opts] - job KEYS to leave out.
 * @returns {Map<string, string[]>} lanes with only root (or no) `needs` have no entry.
 */
export function upstreamLanes(text, opts = {}) {
  const exclude = new Set(opts.exclude ?? []);
  const jobs = new Map(parseWorkflowJobs(text).map((job) => [job.key, job]));
  const upstream = (key, seen) => {
    for (const need of jobs.get(key)?.needs ?? []) {
      if (!jobs.has(need) || seen.has(need)) continue;
      seen.add(need);
      upstream(need, seen);
    }
    return seen;
  };
  const out = new Map();
  for (const job of jobs.values()) {
    if (exclude.has(job.key)) continue;
    // An excluded job may carry a name nothing can expand; it is never waited on.
    // Root jobs (`needs.length === 0`) are never early-exit blockers (see JSDoc).
    const lanes = [...upstream(job.key, new Set())]
      .filter((key) => !exclude.has(key) && jobs.get(key).needs.length > 0)
      .flatMap((key) => jobCheckNames(jobs.get(key)).names);
    if (lanes.length > 0) for (const name of jobCheckNames(job).names) out.set(name, lanes);
  }
  return out;
}

/**
 * The workflow's own `name:`, which GitHub stamps on every check run it publishes.
 *
 * @param {string} text - workflow file contents.
 * @returns {string | null}
 */
export function workflowName(text) {
  const m = /^name:[ \t]*(['"]?)([^\n]*?)\1[ \t]*$/m.exec(text);
  return m && m[2] !== '' ? m[2] : null;
}
