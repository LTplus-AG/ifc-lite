/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fail fast: act on a real failure before the required aggregate reports.
 *
 * ifc-lite's required `Build + WASM + Rust + Node` only reports once every job
 * it `needs` has finished, and fails if any of them failed. A job that failed
 * in minute 10 therefore held the batch (and every batch stacked on it) until
 * the slowest job finished, an hour later. `queue_ref.fail_fast_jobs` lists the
 * jobs that aggregate gates (absent or empty: this module does nothing). Once
 * one of them ends `failure` or `timed_out` on the tip of the bottom batch,
 * the aggregate is certain to fail, and this module acts on it the way
 * plan-failure.ts acts on the aggregate:
 *
 * - `pr` or `unknown`: ask `classify_unknown` now (with the kill switch on, its
 *   default applies at once). An answer or default of `pr` ejects the culprit
 *   and discards the batch now; any other answer waits for the run. `pr` goes
 *   through the decision too: the aggregate's failure reaches C-5 as its
 *   "Gate on dependencies" step, which is `unknown`, so a gated job's failure
 *   has always been decided by `classify_unknown`. classify.ts has no `pr`
 *   signatures; its only `pr` is the catch-all "a named step failed", which is
 *   no stronger evidence here than there. When the run finishes, C-5 reuses
 *   this decision instead of asking again (plan-failure.ts `askUnknown`).
 * - `flake-suspect`, `infra`: nothing early. The run finishes and C-5 judges
 *   the aggregate unchanged: "Gate on dependencies" is `unknown`, so a
 *   `classify_unknown` decision, and a `flake` answer reruns the failed jobs
 *   once. GitHub reruns failed jobs only once a run has completed. Cancelling
 *   the run to rerun it sooner would restart every long job still going from
 *   scratch (no time saved for the slowest lane) and add a cancelled-then-
 *   rerun attempt the failure policy was never built to judge.
 *
 * Only the bottom batch (the one on `main`) fails fast. A stacked batch holds
 * the PRs below it, so its gated job can fail because of a PR in a batch that
 * is still testing; acting on it would eject the wrong PR. Upper batches wait
 * for their aggregate, or are rebuilt when the batch below fails, as before.
 *
 * What counts: only jobs matching the policy list, whose latest attempt reads
 * `completed` with conclusion `failure` or `timed_out`, in a run still going
 * (a completed run is judged by the aggregate itself). A job retrying inside
 * itself (CI_SHARD_RETRY on the viewer shards) has no conclusion until its
 * retry is over, so a first attempt that failed never counts. `cancelled` and
 * `skipped` never count: the gate passes a skip, and a cancellation is not the
 * PR's doing.
 *
 * Records go in `batch.failures` under `early:<runId>#<attempt>`, apart from
 * the keys plan-failure.ts uses.
 */

import { classifyBatch } from './classify.js';
import { jobNameMatches } from './glob.js';
import { latestJobs, settledJob } from './plan-batches.js';
import type { PlanContext } from './plan-context.js';
import { EARLY_KEY_PREFIX, decisionVerdict, ejectCulprit, openUnknownDecision, verdictClass, type FailureOutcome } from './plan-failure.js';
import type { BatchMemory, JobState } from './world.js';

export { EARLY_KEY_PREFIX } from './plan-failure.js';

const EARLY_FAILING = new Set<JobState['conclusion']>(['failure', 'timed_out']);

export interface EarlyFailure {
  failed: JobState[];
  runs: Array<{ runId: number; attempt: number }>;
}

/** Gated jobs that already failed in a run still going on `refSha`; null when none. */
export function earlyFailure(ctx: PlanContext, refSha: string): EarlyFailure | null {
  const { failFastJobs, requiredChecks } = ctx.policy.queueRef;
  if (failFastJobs.length === 0) return null;
  const failed: JobState[] = [];
  const runs = new Map<number, number>();
  for (const [name, hit] of latestJobs(refSha, ctx.world.runs)) {
    const { run } = hit;
    if (run.status === 'completed' || requiredChecks.includes(name)) continue;
    // A conclusion is final even while GitHub still reports the job `in_progress`:
    // settledJob reads it as completed, as the aggregate's own evaluation does.
    const job = settledJob(hit.job, run);
    if (job === null || !EARLY_FAILING.has(job.conclusion)) continue;
    if (!jobNameMatches(name, failFastJobs)) continue;
    failed.push(job);
    runs.set(run.runId, run.attempt);
  }
  if (failed.length === 0) return null;
  return { failed, runs: [...runs.entries()].map(([runId, attempt]) => ({ runId, attempt })).sort((a, b) => a.runId - b.runId) };
}

export function earlyKey(e: EarlyFailure): string {
  return EARLY_KEY_PREFIX + e.runs.map((r) => `${r.runId}#${r.attempt}`).join(',');
}

/** Acts on an early real failure of the bottom testing batch, whose required checks are still pending. */
export function handleEarlyFailure(ctx: PlanContext, b: BatchMemory): FailureOutcome {
  if (b.refSha === null) return 'keep';
  const early = earlyFailure(ctx, b.refSha);
  if (early === null) return 'keep';
  const key = earlyKey(early);
  const note = ' (failed before the run finished; the required aggregate gates it)';
  const prior = b.failures?.[key];

  // Unread jobs (log excerpt budget spent elsewhere) are never treated as evidence;
  // classify only the failures that already have full read results.
  const readJobs = early.failed.filter((j) => j.logError?.stage !== 'not-read');
  if (readJobs.length === 0) return 'keep';

  if (prior?.action === 'decide') {
    const verdict = decisionVerdict(ctx, prior.decisionId ?? '');
    if (verdict === null) return 'keep';
    if (verdictClass(verdict) === 'pr') {
      return ejectCulprit(ctx, b, { failed: readJobs }, key, { class: 'pr', rule: `${prior.rule}; classify_unknown ${prior.decisionId ?? ''} answered ${verdict}` }, note);
    }
    // Prior decision settled non-pr (`flake`/`infra`): a distinct gated job that fails later
    // in the same run must still be classified instead of reusing the earlier verdict.
    if (prior.failedJobs === undefined) return 'keep';
    const covered = new Set(prior.failedJobs);
    const fresh = readJobs.filter((j) => !covered.has(j.name));
    if (fresh.length === 0) return 'keep';
    return judgeJobs(ctx, b, fresh, key, note, prior.failedJobs);
  }
  if (prior) return 'keep';

  return judgeJobs(ctx, b, readJobs, key, note, []);
}

function judgeJobs(
  ctx: PlanContext,
  b: BatchMemory,
  jobs: readonly JobState[],
  key: string,
  note: string,
  covered: readonly string[],
): FailureOutcome {
  const cls = classifyBatch(jobs, ctx.policy);
  if (cls.class !== 'pr' && cls.class !== 'unknown') return 'keep';
  const rule = cls.class === 'pr' ? `${cls.rule}, no signature (gated by the required aggregate)` : cls.rule;

  const hp = ctx.policy.hooks.classifyUnknown;
  const culprit = b.entries.find((e) => !e.merged);
  const failedJobs = [...new Set([...covered, ...jobs.map((j) => j.name)])].sort();
  // Kill switch on: nobody can answer, the default applies now.
  if (!ctx.grokAvailable || hp.deadlineS === 0 || !culprit) {
    if (verdictClass(hp.default) !== 'pr') {
      if (b.failures?.[key]) b.failures[key].failedJobs = failedJobs;
      return 'keep';
    }
    return ejectCulprit(ctx, b, { failed: [...jobs] }, key, { class: 'pr', rule: `${rule}; classify_unknown default ${hp.default}` }, note);
  }
  openUnknownDecision(ctx, b, key, rule, culprit, failedJobs);
  return 'keep';
}
